import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { resolveMetadataSource } from "@artgod/shared/media/metadata-url-override";
import {
    getHttpFetchRetryDelayMs,
    HTTP_RETRYABLE_STATUS,
} from "@artgod/shared/network/http-fetch-resilience";
import type { Metrics } from "@artgod/shared/observability/metrics";
import { logger } from "@artgod/shared/utils";
import type { MetadataUpdatedToken } from "../../domain/metadata.js";
import type { CollectionExtensionInstallPort } from "../../ports/collection-extensions.js";
import type { MetadataProbePort } from "../../ports/metadata.js";
import type {
    MetadataPollScope,
    MetadataPollStore,
} from "../../ports/metadata-store.js";
import type { RpcProviderPort } from "../../ports/rpc.js";
import { resolveIndexerCollectionExtension } from "./index.js";
import {
    METADATA_POLL_ASSESSMENT as ASSESSMENT,
    type CollectionMetadataPoll,
    type MetadataPollRejection,
} from "./types.js";

export const METADATA_POLL = {
    component: "CollectionMetadataPoll",
    requests: "metadata.poll.requests",
    rateLimited: "Metadata polling rate limited",
    failed: "Metadata polling failed",
    rejected: "Metadata candidate rejected",
    completed: "Metadata sweep completed",
    idleMs: 30_000,
    cooldownMs: 60_000,
    maxCooldownMs: 300_000,
    failureThreshold: 3,
    intervalMs: 1_000,
} as const;
export const METADATA_POLL_RESULT = {
    Unchanged: ASSESSMENT.Unchanged,
    Rejected: ASSESSMENT.Rejected,
    Updated: "updated",
    Superseded: "superseded",
    RateLimited: "rate_limited",
    Failed: "failed",
} as const;
type Result = (typeof METADATA_POLL_RESULT)[keyof typeof METADATA_POLL_RESULT];

function failureDelayMs(failures: number, threshold: number) {
    if (failures < threshold) return 0;
    return getHttpFetchRetryDelayMs(failures - threshold + 1, {
        baseDelayMs: METADATA_POLL.cooldownMs,
        maxDelayMs: METADATA_POLL.maxCooldownMs,
    });
}

type PollInput = {
    chainId: number;
    installs: Pick<CollectionExtensionInstallPort, "listEnabledInstalls">;
    store: MetadataPollStore;
    rpc: Pick<RpcProviderPort, "readContract">;
    fetcher: MetadataProbePort;
    metrics: Metrics;
    afterWrite(updated: MetadataUpdatedToken, observationId: string): void;
};

/** One serial lane across enabled installs. Nothing is retained until a confirmed transition. */
export function startMetadataPoller(input: PollInput): () => Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const running = run(input, signal).catch((error) => {
        if (!signal.aborted) throw error;
    });
    return async () => {
        controller.abort();
        await running;
    };
}

async function run(input: PollInput, signal: AbortSignal) {
    const { chainId, store, metrics } = input;
    const { component, idleMs, cooldownMs, intervalMs } = METADATA_POLL;
    const pause = (ms: number) => sleep(ms, undefined, { signal, ref: false });
    let nextRequestAt = 0;
    // Keep the offset stable across sweeps but vary it across short desktop sessions.
    const offset = Math.random();
    let failures = 0;
    let throttles = 0;

    async function sweep(
        scope: MetadataPollScope,
        policy: CollectionMetadataPoll,
    ) {
        const collection = store.activePollCollection(scope);
        if (!collection) return idleMs;
        const ids = store.pollTokenIds(scope).filter(policy.includes);
        if (!ids.length) return idleMs;
        const start = performance.now();
        const first = Math.floor(offset * ids.length);
        const readUri = policy.createUriReader(input.rpc);
        const { collectionId, extensionKey } = scope;
        const context = { component, chainId, collectionId, extensionKey };
        const count = (result: Result, n = 1) =>
            metrics.increment(METADATA_POLL.requests, n, {
                extension: extensionKey,
                result,
            });
        for (const result of Object.values(METADATA_POLL_RESULT))
            count(result, 0);
        const warned = new Set<MetadataPollRejection>();
        let updated = 0,
            rejected = 0;
        for (let i = 0; i < ids.length; i++) {
            signal.throwIfAborted();
            const tokenId = ids[(first + i) % ids.length]!;
            const source = await resolveMetadataSource(
                collection.metadataUrlOverride,
                tokenId,
                () => readUri(tokenId),
            );
            if (!source) throw new Error("Missing metadata source");
            // Wait before checking live state, but start the interval only after
            // SQLite returns. A slow eligibility read must not earn a second GET.
            while (nextRequestAt > performance.now())
                await pause(Math.ceil(nextRequestAt - performance.now()));
            signal.throwIfAborted();
            const active = store.activePollCollection(scope);
            if (
                !active ||
                active.metadataUrlOverride !== collection.metadataUrlOverride
            )
                return idleMs;
            const token = store.pollToken(scope, tokenId);
            if (!token) continue;
            nextRequestAt = performance.now() + intervalMs;
            const probe = await input.fetcher.probeMetadata(
                source.uri,
                {
                    imageSourceField: active.imageSourceField,
                    animationSourceField: active.animationSourceField,
                    mediaOverride: source.mediaOverride,
                },
                signal,
            );
            signal.throwIfAborted();
            if (!probe.metadata) {
                const { status, retryAfterMs, failure, detail } = probe;
                const limited =
                    status === HTTP_RETRYABLE_STATUS.TooManyRequests;
                throttles = limited ? throttles + 1 : 0;
                failures = limited ? 0 : failures + 1;
                const localBackoffMs = limited
                    ? failureDelayMs(throttles, 1)
                    : failureDelayMs(failures, METADATA_POLL.failureThreshold);
                const serverDelayMs = retryAfterMs ?? 0;
                const delayMs = Math.max(localBackoffMs, serverDelayMs);
                count(
                    limited
                        ? METADATA_POLL_RESULT.RateLimited
                        : METADATA_POLL_RESULT.Failed,
                );
                if (delayMs > 0 || failures === 1) {
                    logger.warn(
                        limited
                            ? METADATA_POLL.rateLimited
                            : METADATA_POLL.failed,
                        {
                            ...context,
                            tokenId,
                            failure,
                            error: detail,
                            status,
                            failures: limited ? throttles : failures,
                            delayMs,
                        },
                    );
                }
                if (delayMs > 0) await pause(delayMs);
                continue;
            }
            failures = 0;
            throttles = 0;
            const { metadata } = probe;
            const assessment = policy.assess(tokenId, metadata);
            if (assessment.kind !== ASSESSMENT.Transition) {
                count(assessment.kind);
                if (assessment.kind === ASSESSMENT.Rejected) {
                    rejected++;
                    if (!warned.has(assessment.reason)) {
                        warned.add(assessment.reason);
                        logger.warn(METADATA_POLL.rejected, {
                            ...context,
                            tokenId,
                            reason: assessment.reason,
                        });
                    }
                }
                continue;
            }
            let applied: boolean;
            try {
                const observationId = randomUUID();
                applied = store.applyPolledMetadata(
                    scope,
                    token,
                    metadata,
                    (result) => input.afterWrite(result, observationId),
                );
            } catch (error) {
                // A failed transaction leaves this token eligible for the next sweep.
                count(METADATA_POLL_RESULT.Failed);
                logger.warn(METADATA_POLL.failed, {
                    ...context,
                    tokenId,
                    delayMs: cooldownMs,
                    error: String(error),
                });
                await pause(cooldownMs);
                continue;
            }
            count(
                applied
                    ? METADATA_POLL_RESULT.Updated
                    : METADATA_POLL_RESULT.Superseded,
            );
            if (applied) updated++;
        }
        const durationMs = Math.floor(performance.now() - start);
        logger.info(METADATA_POLL.completed, {
            ...context,
            candidates: ids.length,
            updated,
            rejected,
            durationMs,
        });
        return Math.max(0, policy.minimumSweepMs - durationMs);
    }

    while (!signal.aborted) {
        let delayMs: number = idleMs;
        try {
            for (const install of input.installs.listEnabledInstalls(chainId)) {
                const policy =
                    resolveIndexerCollectionExtension(install)?.metadataPoll;
                if (!install.enabled || !policy || policy.chainId !== chainId)
                    continue;
                delayMs = await sweep(
                    {
                        chainId,
                        collectionId: install.collectionId,
                        extensionKey: install.extensionKey,
                        contract: policy.contract,
                        trait: policy.trait,
                    },
                    policy,
                );
            }
        } catch (error) {
            if (signal.aborted) return;
            delayMs = cooldownMs;
            logger.warn(METADATA_POLL.failed, {
                component,
                chainId,
                delayMs,
                error: String(error),
            });
        }
        await pause(delayMs);
    }
}
