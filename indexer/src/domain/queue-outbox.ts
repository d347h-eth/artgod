import { QUEUE_NAMES, type QueueName } from "./queues.js";

// Every durable producer shares the domain worker's publisher. Keep this
// persistence contract and its concrete broker grants together: sync commits
// retain range/event fanout, maker runs retain continuations, and metadata
// refresh runs retain extension-artifact and final-stats work.
export const QUEUE_OUTBOX_PUBLICATION_QUEUES = [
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
] as const satisfies readonly QueueName[];

type QueueOutboxPublicationQueue =
    (typeof QUEUE_OUTBOX_PUBLICATION_QUEUES)[number];
const publicationQueues: ReadonlySet<QueueName> = new Set(
    QUEUE_OUTBOX_PUBLICATION_QUEUES,
);

// A new producer must extend the owning contract before committing work that
// the installed domain publisher cannot deliver.
export function assertQueueOutboxPublicationQueue(
    queue: QueueName,
): asserts queue is QueueOutboxPublicationQueue {
    if (!publicationQueues.has(queue))
        throw new Error(
            `Queue is not an outbox publication destination: ${queue}`,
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

// Required publications retry until broker acceptance or their owner's purge/rollback.
export const QUEUE_OUTBOX_RETRY_POLICY = {
    Bounded: "bounded",
    Required: "required",
} as const;
export type QueueOutboxRetryPolicy =
    (typeof QUEUE_OUTBOX_RETRY_POLICY)[keyof typeof QUEUE_OUTBOX_RETRY_POLICY];
