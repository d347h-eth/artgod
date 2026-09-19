import { enqueueBackendQueueEnvelope } from "../queue/sqlite-backend-command-outbox.js";
import { SYNC_BACKFILL_QUEUE_NAME } from "@artgod/shared/queue/sync-backfill-jobs";
import {
    BACKFILL_ORDER_MAINTENANCE_POLICY,
    BACKFILL_SOURCE,
    type BackfillOrderMaintenancePolicy,
    type BackfillSource,
} from "@artgod/shared/types/sync-backfill";
import type { SyncBackfillRangeCommand } from "../../application/use-cases/sync-backfill/schedule-sync-backfill.js";

type BackfillSyncPayload = {
    fromBlock: number;
    toBlock: number;
    source: BackfillSource;
    orderMaintenancePolicy: BackfillOrderMaintenancePolicy;
};

type JobEnvelope<TPayload> = {
    jobId: string;
    kind: string;
    queue: string;
    payload: TPayload;
    attempt: number;
    scheduledAt: number;
    chainId: number;
    collectionId?: number;
};

const QUEUE_NAMES = {
    BackfillSync: SYNC_BACKFILL_QUEUE_NAME,
} as const;

const SYNC_JOB_KIND = {
    BackfillRange: "sync.backfill.range",
} as const;

export class SqliteSyncBackfillCommandQueue {
    publishBackfillRanges(commands: SyncBackfillRangeCommand[]): void {
        const nonce = Date.now();
        for (const command of commands) {
            const envelope: JobEnvelope<BackfillSyncPayload> = {
                jobId: buildBackfillJobId(command, nonce),
                kind: SYNC_JOB_KIND.BackfillRange,
                queue: QUEUE_NAMES.BackfillSync,
                payload: {
                    fromBlock: command.fromBlock,
                    toBlock: command.toBlock,
                    source: BACKFILL_SOURCE.ManualHistorical,
                    orderMaintenancePolicy:
                        BACKFILL_ORDER_MAINTENANCE_POLICY.SkipGlobalMakerRevalidation,
                },
                attempt: 0,
                scheduledAt: Date.now(),
                chainId: command.chainId,
                collectionId: command.collectionId ?? undefined,
            };
            enqueueBackendQueueEnvelope(envelope);
        }
    }
}

function buildBackfillJobId(
    command: SyncBackfillRangeCommand,
    nonce: number,
): string {
    const scope = command.collectionId ?? "all";
    return `sync:manual:${command.chainId}:${scope}:${command.fromBlock}-${command.toBlock}:${nonce}`;
}
