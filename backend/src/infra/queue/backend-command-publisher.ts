import { randomUUID } from "node:crypto";
import { connect, JSONCodec, type NatsConnection } from "nats";
import { logger } from "@artgod/shared/utils";
import { getRuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import { resolveNatsConnectionOptions } from "@artgod/shared/security/nats-runtime";
import { resolveNatsJobSubject } from "@artgod/shared/queue/nats-job-stream";
import { SqliteTokenImageCacheMaintenance } from "../media/sqlite-token-image-cache-maintenance.js";
import {
    BACKEND_COMMAND_ACTION,
    BACKEND_DELIVERY_POLICY as policy,
    SqliteBackendCommandOutbox,
    type BackendQueueEnvelope,
    type ClaimedBackendCommand,
} from "./sqlite-backend-command-outbox.js";
import { ensureNatsJobStream } from "./nats-job-stream.js";

/** One supervisor-owned publisher resumes durable accepted work after restart. */
export function startBackendCommandPublisher(config: {
    natsUrl: string;
    natsStreamPrefix: string;
    mediaCache: { tokenImagesDir: string };
}): { stop(): Promise<void> } {
    const owner = `${getRuntimeBootstrap()?.epoch ?? "development"}:${randomUUID()}`;
    const outbox = new SqliteBackendCommandOutbox(owner);
    const media = new SqliteTokenImageCacheMaintenance(
        config.mediaCache.tokenImagesDir,
    );
    outbox.recoverPreviousOwner();
    let stopped = false;
    let connection: NatsConnection | undefined;
    const brokerTimeout = policy.BrokerTimeoutMs;
    const interrupted = new Error("Publisher stopped");
    let cancelAttempt: (() => void) | undefined;
    function delay(ms: number) {
        return new Promise<void>((resolve) => setTimeout(resolve, ms));
    }

    async function deliver(
        command: ClaimedBackendCommand,
        signal: AbortSignal,
    ) {
        if (!outbox.isCurrent(command))
            throw new Error("Delivery no longer active");
        if (command.action === BACKEND_COMMAND_ACTION.deleteImageCache) {
            await media.deleteCollectionImageCacheDirectory(
                command.payload as { chainId: number; collectionId: number },
                {
                    commandId: command.commandId,
                    detached: command.cacheDetached,
                    markDetached: () => outbox.markCacheDetached(command),
                },
            );
            return;
        }

        if (!connection || connection.isClosed()) {
            const pending = await connect({
                ...resolveNatsConnectionOptions(config.natsUrl),
                timeout: brokerTimeout,
            });
            // A late connection must not replace the connection of a later attempt.
            if (stopped || signal.aborted) {
                await pending.close();
                throw new Error("Publisher stopped during connection");
            }
            connection = pending;
            const manager = await pending.jetstreamManager({
                timeout: brokerTimeout,
            });
            signal.throwIfAborted();
            await ensureNatsJobStream(manager, config.natsStreamPrefix);
        }
        signal.throwIfAborted();
        if (stopped || !outbox.isCurrent(command))
            throw new Error("Delivery no longer active");
        const envelope = command.payload as BackendQueueEnvelope;
        await connection
            .jetstream()
            .publish(
                resolveNatsJobSubject(config.natsStreamPrefix, envelope.queue),
                JSONCodec().encode(envelope),
                { msgID: envelope.jobId, timeout: brokerTimeout },
            );
    }

    async function attempt(
        command: ClaimedBackendCommand,
    ): Promise<Error | undefined> {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const deadline = new Promise<never>((_, reject) => {
            const interrupt = (error: Error) => {
                controller.abort(error);
                reject(error);
            };
            cancelAttempt = () => interrupt(interrupted);
            timer = setTimeout(
                () => interrupt(new Error("Backend delivery timed out")),
                policy.AttemptTimeoutMs,
            );
        });
        try {
            await Promise.race([deliver(command, controller.signal), deadline]);
            return undefined;
        } catch (error) {
            if (command.action === BACKEND_COMMAND_ACTION.publish) {
                // Drop the old connection, including any unsent buffered work.
                const previous = connection;
                connection = undefined;
                void previous?.close().catch(() => undefined);
            }
            return error instanceof Error ? error : new Error(String(error));
        } finally {
            cancelAttempt = undefined;
            clearTimeout(timer!);
        }
    }

    const loop = (async () => {
        let nextCleanup = 0;
        // If SQLite is busy after an external result, retry only its settlement.
        let pending:
            | { command: ClaimedBackendCommand; error?: Error }
            | undefined;
        while (!stopped) {
            try {
                if (!pending) {
                    const now = Date.now();
                    if (now >= nextCleanup) {
                        nextCleanup = now + policy.CleanupIntervalMs;
                        try {
                            if (outbox.prune(now))
                                nextCleanup =
                                    now + policy.CleanupContinuationMs;
                        } catch (error) {
                            logger.warn("Backend delivery cleanup failed", {
                                error: String(error),
                            });
                        }
                    }
                    const command = outbox.claim();
                    if (!command) {
                        await delay(policy.PollMs);
                        continue;
                    }
                    pending = { command, error: await attempt(command) };
                }
                const { command, error } = pending;
                if (error === interrupted) {
                    outbox.release(command);
                } else if (
                    outbox.settle(command, error) &&
                    error &&
                    command.attempt < policy.MaxAttempts
                ) {
                    logger.warn(
                        "Backend command delivery scheduled for retry",
                        {
                            component: "BackendCommandPublisher",
                            commandId: command.commandId,
                            attempt: command.attempt,
                            error: String(error),
                        },
                    );
                }
                pending = undefined;
            } catch (error) {
                // A failed shutdown settlement must not be reported as clean.
                if (stopped && pending) throw error;
                logger.warn("Backend command queue unavailable", {
                    component: "BackendCommandPublisher",
                    operation: pending ? "settle" : "claim",
                    error: String(error),
                });
                await delay(policy.RetryBaseDelayMs);
            }
        }
    })();
    return {
        async stop() {
            stopped = true;
            cancelAttempt?.();
            try {
                await loop;
            } finally {
                await connection?.close();
            }
        },
    };
}
