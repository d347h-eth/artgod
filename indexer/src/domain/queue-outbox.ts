import { QUEUE_NAMES, type QueueName } from "./queues.js";
import {
    decodeSyncWorkClass,
    SYNC_WORK_CLASS,
    type SyncWorkClass,
} from "@artgod/shared/types/sync-work-class";

// Sync fanout and its descendants can carry either work class. The domain
// worker drains all producers' rows with grants derived from this contract.
export const QUEUE_OUTBOX_GAP_PUBLICATION_QUEUES = [
    QUEUE_NAMES.ActivityDomain,
    QUEUE_NAMES.OrdersDomain,
    QUEUE_NAMES.MetadataDomain,
    QUEUE_NAMES.OrdersUpdateByMaker,
    QUEUE_NAMES.OrdersUpdateById,
    QUEUE_NAMES.OrdersUpdateByToken,
    QUEUE_NAMES.OrderLifecycle,
    QUEUE_NAMES.MetadataRefresh,
    QUEUE_NAMES.MetadataStats,
    QUEUE_NAMES.CollectionExtensionArtifacts,
    QUEUE_NAMES.TokenImageCache,
] as const satisfies readonly QueueName[];

// Stream events, retained pre-upgrade inline orders and failure reports
// always use main delivery, including failures of background jobs.
export const QUEUE_OUTBOX_PUBLICATION_QUEUES = [
    ...QUEUE_OUTBOX_GAP_PUBLICATION_QUEUES,
    QUEUE_NAMES.ActivityUpsert,
    QUEUE_NAMES.OffchainOrdersRaw,
    QUEUE_NAMES.OrdersUpsert,
    QUEUE_NAMES.DeadLetter,
] as const satisfies readonly QueueName[];

type QueueOutboxPublicationQueue =
    (typeof QUEUE_OUTBOX_PUBLICATION_QUEUES)[number];
const publicationQueues: ReadonlySet<QueueName> = new Set(
    QUEUE_OUTBOX_PUBLICATION_QUEUES,
);
const gapPublicationQueues: ReadonlySet<QueueName> = new Set(
    QUEUE_OUTBOX_GAP_PUBLICATION_QUEUES,
);

// A new producer must extend the owning contract before committing work that
// the installed domain publisher cannot deliver.
export function assertQueueOutboxPublicationQueue(
    queue: QueueName,
    workClass?: SyncWorkClass,
): asserts queue is QueueOutboxPublicationQueue {
    const allowed =
        decodeSyncWorkClass(workClass) === SYNC_WORK_CLASS.GapRepair
            ? gapPublicationQueues
            : publicationQueues;
    if (!allowed.has(queue))
        throw new Error(
            `Queue is not an outbox publication destination: ${queue} (${workClass ?? SYNC_WORK_CLASS.Main})`,
        );
}

// Queue outbox statuses are persisted by the generic queue publication guard.
export const QUEUE_OUTBOX_STATUS = {
    Pending: "pending",
    Sent: "sent",
    FailedRetry: "failed_retry",
    FailedTerminal: "failed_terminal",
} as const;

// QueueOutboxStatus is the serialized delivery state of one outbox row.
export type QueueOutboxStatus =
    (typeof QUEUE_OUTBOX_STATUS)[keyof typeof QUEUE_OUTBOX_STATUS];

// Required publications retry transient failures until acceptance. Rejected
// or malformed publications remain in the outbox for repair.
export const QUEUE_OUTBOX_RETRY_POLICY = {
    Bounded: "bounded",
    Required: "required",
} as const;
export type QueueOutboxRetryPolicy =
    (typeof QUEUE_OUTBOX_RETRY_POLICY)[keyof typeof QUEUE_OUTBOX_RETRY_POLICY];
