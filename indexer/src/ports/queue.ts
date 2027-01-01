import type { QueueName } from "../domain/queues.js";
import type { SyncWorkClass } from "@artgod/shared/types/sync-work-class";
import type {
    JobEnvelope,
    QueueDeliveryOrigin,
    QueuePublication,
} from "../domain/jobs.js";
export type {
    QueueDeliveryOrigin,
    QueueReplayBoundary,
} from "../domain/jobs.js";

export type QueueMessage<TPayload> = {
    data: JobEnvelope<TPayload>;
    origin?: QueueDeliveryOrigin;
    retainFailure?: (
        report: JobEnvelope<
            import("../domain/dead-letter.js").DeadLetterPayload
        >,
    ) => Promise<void>;
    ack: () => Promise<void>;
    nack: (opts?: { delayMs?: number; reason?: string }) => Promise<void>;
    touch: () => Promise<void>;
};

export type SubscribeOptions = {
    consumerName: string;
    maxInFlight?: number;
    ackWaitMs?: number;
    workClass?: SyncWorkClass;
};

// Replaying the same bytes with the same permissions cannot publish this row.
export class QueuePublicationRejected extends Error {}

export interface QueuePort {
    publish<TPayload>(
        queue: QueueName,
        message: JobEnvelope<TPayload>,
    ): Promise<void | QueuePublication>;
    subscribe<TPayload>(
        queue: QueueName,
        handler: (message: QueueMessage<TPayload>) => Promise<void>,
        options: SubscribeOptions,
    ): Promise<() => Promise<void>>;
    close(): Promise<void>;
}
