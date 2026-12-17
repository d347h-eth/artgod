import {
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_STEP_KEY,
    BOOTSTRAP_METADATA_SKIPPED_MESSAGE,
    settledBootstrapTaskCount,
} from "@artgod/shared/bootstrap/pipeline";
import {
    METADATA_REFRESH_REASON,
    METADATA_REFRESH_SOURCE,
} from "../domain/domain-jobs.js";
import { getRetryDelayMs, type RetryPolicy } from "../domain/retry.js";
import type { BootstrapSnapshotPort } from "../ports/bootstrap.js";
import type {
    BootstrapSnapshotClaim,
    BootstrapStepsPort,
} from "../ports/bootstrap-steps.js";
import { mapWithConcurrency } from "./bounded-workers.js";
import type { MetadataDomain } from "./metadata/domain.js";

const STEP = BOOTSTRAP_STEP_KEY.Metadata;

/** Process a bounded page under the same lease used by enumeration and ownership.
 * A skip revokes this lease, including for tasks already selected in memory. */
export async function processBootstrapMetadataBatch(input: {
    claim: BootstrapSnapshotClaim;
    steps: Pick<
        BootstrapStepsPort,
        | "ownsSnapshotLease"
        | "writeSnapshotStep"
        | "updateStepProgress"
        | "markStepSkipped"
        | "markStepSucceeded"
    >;
    storage: Pick<
        BootstrapSnapshotPort,
        | "listMetadataTasksDueNow"
        | "markMetadataTaskSucceeded"
        | "markMetadataTaskRetry"
        | "getMetadataTaskCounts"
    >;
    metadata: Pick<MetadataDomain, "handleMetadataRefresh">;
    batchSize: number;
    concurrency: number;
    retry: RetryPolicy;
    onSettled: () => void;
}) {
    const { claim, steps, storage, metadata, retry } = input;
    const { run, anchor } = claim;
    const { runId, chainId, collectionId } = run;
    const ownsLease = () => steps.ownsSnapshotLease(claim, STEP);
    const bestEffort = run.metadataMode === BOOTSTRAP_METADATA_MODE.BestEffort;
    const tasks = storage.listMetadataTasksDueNow(
        runId,
        Date.now(),
        Math.max(1, input.batchSize),
    );
    let revoked = false;
    await mapWithConcurrency(
        tasks,
        Math.max(1, input.concurrency),
        async (task) => {
            if (revoked) return;
            const attempts = task.attempts + 1;
            let error = "Metadata URI or payload unavailable";
            try {
                const updated = await metadata.handleMetadataRefresh(
                    {
                        chainId,
                        collectionId,
                        tokenId: task.tokenId,
                        standard: run.requestStandard,
                        metadataUrl: null,
                        imageSourceField: run.imageSourceField,
                        animationSourceField: run.animationSourceField,
                        blockNumber: anchor.anchorBlock,
                        blockHash: anchor.anchorHash,
                        blockTimestamp: anchor.anchorTimestamp,
                        reason: METADATA_REFRESH_REASON.BootstrapSnapshot,
                        source: METADATA_REFRESH_SOURCE.Bootstrap,
                    },
                    {
                        canBegin: ownsLease,
                        // A successfully persisted token cannot be mistaken for an unfinished task by skip.
                        afterWrite: () =>
                            storage.markMetadataTaskSucceeded(
                                runId,
                                task.tokenId,
                                attempts,
                            ),
                    },
                );
                if (updated) return;
            } catch (cause) {
                error = String(cause);
            }
            const terminal =
                bestEffort && attempts >= Math.max(1, retry.maxAttempts);
            revoked = !steps.writeSnapshotStep(claim, STEP, () =>
                storage.markMetadataTaskRetry(
                    runId,
                    task.tokenId,
                    attempts,
                    terminal
                        ? 0
                        : Date.now() + getRetryDelayMs(attempts, retry),
                    error,
                    terminal,
                ),
            );
        },
    );
    const counts = storage.getMetadataTaskCounts(runId);
    const complete =
        !counts.pending &&
        !counts.retry &&
        (bestEffort || !counts.failedTerminal);
    const written = steps.writeSnapshotStep(claim, STEP, () => {
        const progress = {
            completed: settledBootstrapTaskCount(counts),
            total: counts.total,
        };
        steps.updateStepProgress(runId, STEP, progress);
        if (!complete) return;
        input.onSettled();
        if (counts.skipped)
            steps.markStepSkipped(
                runId,
                STEP,
                BOOTSTRAP_METADATA_SKIPPED_MESSAGE,
            );
        else steps.markStepSucceeded(runId, STEP, progress);
    });
    return { processed: tasks.length, counts, complete: written && complete };
}
