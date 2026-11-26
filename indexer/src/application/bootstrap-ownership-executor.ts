import { readMatchingBlock } from "./sync-blocks.js";
import { ChainSyncConflict } from "../domain/chain-sync.js";
import type { RpcProviderPort } from "../ports/rpc.js";
import { setImmediate } from "node:timers/promises";
import {
    BOOTSTRAP_STEP_KEY,
    BOOTSTRAP_RUN_STATUS,
    type BootstrapTaskCounts,
} from "@artgod/shared/bootstrap/pipeline";
import { BOOTSTRAP_RUN_EVENT_CODE } from "@artgod/shared/bootstrap/run-events";
import { getRpcBudgetDeferral } from "@artgod/shared/evm/rpc-budget";
import { logger } from "@artgod/shared/utils";
import type {
    BootstrapSnapshotClaim,
    BootstrapSnapshotLeasePort,
} from "../ports/bootstrap-steps.js";
import type { BootstrapTokenOwnershipPort } from "./bootstrap-token-enumeration.js";
import { mapWithConcurrency } from "./bounded-workers.js";
import { getRetryDelayMs, type RetryPolicy } from "../domain/retry.js";
import {
    bootstrapSnapshotIdentity,
    type BootstrapSnapshotPort,
    type BootstrapOwnershipTask,
} from "../ports/bootstrap.js";
import type { BootstrapRunsPort } from "../ports/bootstrap-runs.js";
import type { BootstrapStepsPort } from "../ports/bootstrap-steps.js";
import type { CollectionRegistryPort } from "../ports/collections.js";

const FAILURE_CODE = "ownership_snapshot_failed";
const SKIP_REASON = "snapshot already current";
const STEP = BOOTSTRAP_STEP_KEY.Ownership;
export const OWNERSHIP_PASS = {
    Settled: "settled",
    More: "more",
    Waiting: "waiting",
} as const;
type OwnershipPass = (typeof OWNERSHIP_PASS)[keyof typeof OWNERSHIP_PASS];
class OwnershipLeaseLost extends Error {}

export class BootstrapOwnershipExecutor {
    constructor(
        private readonly ownership: BootstrapTokenOwnershipPort,
        private readonly rpc: Pick<RpcProviderPort, "getBlock">,
        private readonly snapshots: Pick<
            BootstrapSnapshotPort,
            | "getOwnershipTaskCounts"
            | "getMetadataTaskCounts"
            | "seedMissingOwnershipPage"
            | "listOwnershipTasksDueNow"
            | "markOwnershipTaskSucceeded"
            | "markOwnershipTaskRetry"
            | "hasCompleteOwnershipSnapshot"
            | "finalizeSnapshot"
        >,
        private readonly steps: BootstrapSnapshotLeasePort &
            Pick<
                BootstrapStepsPort,
                | "getStep"
                | "updateStepProgress"
                | "markStepFailedTerminal"
                | "markStepSucceeded"
                | "markStepSkipped"
            >,
        private readonly runs: Pick<
            BootstrapRunsPort,
            "updateRunStatus" | "appendRunEvent"
        >,
        private readonly collections: Pick<
            CollectionRegistryPort,
            "getCollection" | "markBootstrapSnapshotProgress"
        >,
        private readonly concurrency: number,
    ) {}

    async process(
        claim: BootstrapSnapshotClaim,
        batchSize: number,
        retry: RetryPolicy,
    ): Promise<OwnershipPass> {
        const { run } = claim;
        const write = (operation: () => void) => {
            if (!this.steps.writeSnapshotStep(claim, STEP, operation))
                throw new OwnershipLeaseLost();
        };
        try {
            const metadataCount = this.snapshots.getMetadataTaskCounts(
                run.runId,
            ).total;
            const expected =
                this.steps.getStep(run.runId, BOOTSTRAP_STEP_KEY.Enumeration)
                    ?.progressTotal ?? metadataCount;
            if (expected < 1 || expected !== metadataCount) {
                write(() =>
                    this.fail(
                        claim,
                        "The retained snapshot is incomplete. Start a new bootstrap for this collection.",
                    ),
                );
                return OWNERSHIP_PASS.Settled;
            }
            // New enumerations seed both task sets per page. Older runs can already
            // have a partially completed ownership queue; preserve its successful rows.
            if (
                this.snapshots.getOwnershipTaskCounts(run.runId).total <
                expected
            ) {
                let after = "";
                for (;;) {
                    let last: string | null = null;
                    write(() => {
                        last = this.snapshots.seedMissingOwnershipPage(
                            run.runId,
                            after,
                            batchSize,
                        );
                    });
                    if (last === null) break;
                    after = last;
                    await setImmediate();
                }
            }
            const tasks = this.snapshots.listOwnershipTasksDueNow(
                run.runId,
                Date.now(),
                batchSize,
            );
            await mapWithConcurrency(tasks, this.concurrency, async (task) => {
                // Stop new RPC admissions after a pause or replacement of this claim.
                if (!this.steps.ownsSnapshotLease(claim, STEP))
                    throw new OwnershipLeaseLost();
                await this.processToken(claim, task, retry, write);
            });
            const counts = this.snapshots.getOwnershipTaskCounts(run.runId);
            write(() =>
                this.steps.updateStepProgress(run.runId, STEP, {
                    completed: counts.succeeded + counts.failedTerminal,
                    total: counts.total,
                }),
            );
            if (counts.pending || counts.retry)
                return this.snapshots.listOwnershipTasksDueNow(
                    run.runId,
                    Date.now(),
                    1,
                ).length
                    ? OWNERSHIP_PASS.More
                    : OWNERSHIP_PASS.Waiting;
            if (counts.failedTerminal || counts.succeeded !== expected) {
                write(() =>
                    this.fail(
                        claim,
                        "Bootstrap ownership snapshot has terminal failures or incomplete ownership evidence",
                        counts,
                    ),
                );
                return OWNERSHIP_PASS.Settled;
            }
            // The last holder may have been read by a previous process. Recheck
            // canonicality immediately before publishing the completed snapshot.
            try {
                await readMatchingBlock(
                    this.rpc,
                    {
                        number: claim.anchor.anchorBlock,
                        hash: claim.anchor.anchorHash,
                    },
                    "Bootstrap anchor changed. Start a new bootstrap for this collection.",
                );
            } catch (error) {
                if (!(error instanceof ChainSyncConflict)) throw error;
                write(() => this.fail(claim, error.message, counts));
                return OWNERSHIP_PASS.Settled;
            }
            const identity = bootstrapSnapshotIdentity(claim);
            let published = false;
            write(() => {
                if (
                    !this.snapshots.hasCompleteOwnershipSnapshot(
                        identity,
                        expected,
                    )
                ) {
                    this.fail(
                        claim,
                        "Bootstrap ownership snapshot has incomplete anchored balances",
                        counts,
                    );
                    return;
                }
                const collection = this.collections.getCollection(
                    run.chainId,
                    run.collectionId,
                );
                if (!collection)
                    throw new Error(
                        "Collection missing during ownership finalization",
                    );
                // Never replace balances after catch-up. At the same height the
                // verified hash still matters, so publish the exact anchored state.
                if (
                    collection.bootstrapLastSyncedBlock !== null &&
                    collection.bootstrapLastSyncedBlock >
                        claim.anchor.anchorBlock
                ) {
                    this.steps.markStepSkipped(run.runId, STEP, SKIP_REASON);
                    return;
                }
                this.snapshots.finalizeSnapshot(identity);
                if (
                    !this.collections.markBootstrapSnapshotProgress(
                        run.chainId,
                        run.collectionId,
                        claim.anchor.anchorBlock,
                    )
                )
                    throw new Error(
                        "Collection missing during ownership finalization",
                    );
                this.steps.markStepSucceeded(run.runId, STEP, {
                    completed: expected,
                    total: expected,
                });
                published = true;
            });
            if (published)
                logger.info("Bootstrap ownership snapshot completed", {
                    runId: run.runId,
                    chainId: run.chainId,
                    collectionId: run.collectionId,
                    anchorBlock: claim.anchor.anchorBlock,
                    tokenCount: expected,
                });
            return OWNERSHIP_PASS.Settled;
        } catch (error) {
            if (error instanceof OwnershipLeaseLost)
                return OWNERSHIP_PASS.Waiting;
            throw error;
        }
    }
    private async processToken(
        claim: BootstrapSnapshotClaim,
        task: BootstrapOwnershipTask,
        retry: RetryPolicy,
        write: (operation: () => void) => void,
    ): Promise<void> {
        const { run, anchor } = claim;
        const attempts = task.attempts + 1;
        let owner: string | null;
        try {
            if (
                task.chainId !== run.chainId ||
                task.collectionId !== run.collectionId ||
                task.contract !== run.requestAddress.toLowerCase() ||
                task.anchorBlock !== anchor.anchorBlock ||
                task.anchorHash !== anchor.anchorHash ||
                task.anchorTimestamp !== anchor.anchorTimestamp
            )
                throw new Error(
                    "Ownership task belongs to a different bootstrap anchor",
                );
            owner =
                task.anchorOwner ??
                (await this.ownership.readOwner({
                    contract: task.contract,
                    tokenId: task.tokenId,
                    block: {
                        chainId: run.chainId,
                        blockNumber: anchor.anchorBlock,
                        blockHash: anchor.anchorHash,
                    },
                }));
            if (owner === null)
                throw new Error(
                    "Enumerated token is absent at the bootstrap anchor",
                );
        } catch (error) {
            if (getRpcBudgetDeferral(error)) throw error;
            const failedTerminal = attempts >= retry.maxAttempts;
            write(() =>
                this.snapshots.markOwnershipTaskRetry({
                    runId: run.runId,
                    tokenId: task.tokenId,
                    attempts,
                    failedTerminal,
                    nextAttemptAt: failedTerminal
                        ? 0
                        : Date.now() + getRetryDelayMs(attempts, retry),
                    lastError: String(error),
                }),
            );
            return;
        }
        write(() =>
            this.snapshots.markOwnershipTaskSucceeded({
                runId: run.runId,
                tokenId: task.tokenId,
                attempts,
                owner,
            }),
        );
    }
    private fail(
        { run }: BootstrapSnapshotClaim,
        message: string,
        counts?: BootstrapTaskCounts,
    ): void {
        this.steps.markStepFailedTerminal({
            runId: run.runId,
            stepKey: STEP,
            attempts: Math.max(1, counts?.failedTerminal ?? 0),
            error: message,
        });
        this.runs.updateRunStatus(run.runId, BOOTSTRAP_RUN_STATUS.Failed, {
            code: FAILURE_CODE,
            message,
        });
        this.runs.appendRunEvent({
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            eventCode: BOOTSTRAP_RUN_EVENT_CODE.RunFailed,
            eventLevel: "error",
            message,
            payloadJson: JSON.stringify(counts ?? {}),
        });
    }
}
