import { DEAD_LETTER_ARCHIVE_KIND } from "./dead-letter.js";
import { type QueueName, QUEUE_NAMES } from "./queues.js";
import type { ChainBlockReference } from "./chain-sync.js";
import type { SyncWorkClass } from "@artgod/shared/types/sync-work-class";

/** Opaque stream incarnation plus delivery position, without SDK/driver types. */
export type QueueDeliveryOrigin = {
    streamId: string;
    consumerName: string;
    sequence: number;
};
export type QueueReplayBoundary = {
    streamId: string;
    consumerName: string;
    ackFloor: number;
};

/** Broker evidence for a durable publication, scoped to one stream incarnation. */
export type QueuePublication = { streamId: string; sequence: number };

export type JobEnvelope<TPayload = unknown> = {
    jobId: string;
    kind: string;
    queue: QueueName;
    payload: TPayload;
    attempt: number;
    scheduledAt: number;
    traceId?: string;
    collectionId?: number;
    chainId: number;
    // Optional solely for old persisted envelopes, which decode as main work.
    workClass?: SyncWorkClass;
    // Event-specific sync hints must still refer to the retained canonical block
    // at consumer admission, including when publication races with rollback.
    onchainBlock?: ChainBlockReference;
};

/** Apply the same envelope rules before outbox publication and after delivery. */
export function assertJobEnvelope(data: JobEnvelope, queue: QueueName): void {
    if (
        !data ||
        typeof data !== "object" ||
        typeof data.jobId !== "string" ||
        !data.jobId ||
        typeof data.kind !== "string" ||
        !data.kind ||
        data.queue !== queue ||
        !Number.isSafeInteger(data.chainId) ||
        (data.chainId <= 0 &&
            !(
                data.chainId === 0 &&
                data.kind === DEAD_LETTER_ARCHIVE_KIND &&
                queue === QUEUE_NAMES.DeadLetter
            )) ||
        !Number.isSafeInteger(data.scheduledAt) ||
        data.scheduledAt < 0
    )
        throw new Error("Invalid queue envelope");
    if (
        data.attempt != null &&
        (!Number.isSafeInteger(data.attempt) || data.attempt < 0)
    )
        throw new Error("Invalid queue attempt");
}
