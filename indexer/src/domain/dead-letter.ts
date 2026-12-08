import { QUEUE_NAMES } from "./queues.js";
import type { JobEnvelope } from "./jobs.js";

export const DEAD_LETTER_KIND = "dead-letter" as const;

export type DeadLetterPayload = {
    original: JobEnvelope<unknown>;
    error: string;
    failedAt: number;
};

export const DEAD_LETTER_ARCHIVE_KIND = "dead-letter.archive";

export function retainsOrderbookFailure(queue: string, malformed = true) {
    return (
        queue === QUEUE_NAMES.OffchainOrdersRaw ||
        queue === QUEUE_NAMES.OrdersUpsert ||
        queue === QUEUE_NAMES.OrderLifecycle ||
        (malformed &&
            (queue === QUEUE_NAMES.ActivityUpsert ||
                queue === QUEUE_NAMES.OrdersUpdateByToken))
    );
}
