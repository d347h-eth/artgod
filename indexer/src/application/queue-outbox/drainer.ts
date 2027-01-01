import {
    OUTBOX_RETRY,
    outboxRetryDelayMs,
} from "@artgod/shared/queue/outbox-retry";
import { logger } from "@artgod/shared/utils";
import {
    assertJobEnvelope,
    type JobEnvelope,
    type QueuePublication,
} from "../../domain/jobs.js";
import type { QueueName } from "../../domain/queues.js";
import { QueuePublicationRejected, type QueuePort } from "../../ports/queue.js";
import {
    assertQueueOutboxPublicationQueue,
    QUEUE_OUTBOX_STATUS,
    QUEUE_OUTBOX_RETRY_POLICY,
    type QueueOutboxRetryPolicy,
    type QueueOutboxStatus,
} from "../../domain/queue-outbox.js";
import {
    observeBestEffort,
    observeProcessing,
    type ProcessingObservability,
    type ProcessingObserver,
} from "../processing-observability.js";

export const QUEUE_OUTBOX_OPERATION = {
    Drain: "queueOutbox.drain",
    Publish: "queueOutbox.publish",
} as const;

export interface QueueOutboxObserver extends ProcessingObserver {
    publication(queueName: QueueName, status: QueueOutboxStatus): void;
}

export type QueueOutboxDrainRecord = {
    outboxId: number;
    queueName: QueueName;
    jobJson: string;
    attempts: number;
    disposable?: boolean;
    retryPolicy: QueueOutboxRetryPolicy;
};

// QueueOutboxDrainPort is the application boundary for persisted publications.
export interface QueueOutboxDrainPort {
    listDue(nowMs: number, limit: number): QueueOutboxDrainRecord[];
    markSent(outboxId: number, publication?: QueuePublication): void;
    // Required sync follow-ups need retention until broker acceptance, not a
    // permanent delivery receipt. Other workflows retain their sent receipts.
    removeDisposablePublication(outboxId: number): void;
    markFailed(input: {
        outboxId: number;
        attempts: number;
        nextAttemptAt: number;
        lastError: string;
        terminal: boolean;
    }): void;
}

// QueueOutboxDrainerOptions tunes polling and publication retry limits/delays.
export type QueueOutboxDrainerOptions = {
    pollMs?: number;
    limit?: number;
    maxAttempts?: number;
    retryBaseDelayMs?: number;
    retryMaxDelayMs?: number;
    onPage?: (count: number) => void;
    stopping?: () => boolean;
    onRetryDue?: (at: number) => void;
    onPublishFailure?: (
        job: JobEnvelope,
        error: unknown,
        attempt: number,
    ) => void;
    observability?: ProcessingObservability & {
        observer?: QueueOutboxObserver;
    };
};

// Ordinary jobs have bounded attempts. Required publications retain the
// same identity across transient failures and lost acceptance replies.
export const QUEUE_OUTBOX_DRAINER_DEFAULTS = {
    PollMs: 1_000,
    Limit: 100,
    ...OUTBOX_RETRY,
    StopWaitMs: 10,
} as const;

const QUEUE_OUTBOX_DRAINER_LOG_COMPONENT = "QueueOutboxDrainer";
const QUEUE_OUTBOX_DRAINER_LOG_ACTION = {
    Drain: "drain",
    Start: "start",
    Stop: "stop",
} as const;

// Starts the background queue-outbox publisher owned by the domain worker.
export function startQueueOutboxDrainer(
    outbox: QueueOutboxDrainPort,
    queue: Pick<QueuePort, "publish"> & {
        onPublicationWake?: (wake: () => void) => () => void;
    },
    options: QueueOutboxDrainerOptions = {},
): () => Promise<void> {
    const pollMs = options.pollMs ?? QUEUE_OUTBOX_DRAINER_DEFAULTS.PollMs;
    let running = false;
    let stopped = false;

    let again = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAt = Infinity;
    const wake = () => {
        again = true;
        void tick();
    };
    const onRetryDue = (at: number) => {
        if (at >= retryAt || stopped) return;
        clearTimeout(retryTimer);
        retryAt = at;
        retryTimer = setTimeout(
            () => {
                retryAt = Infinity;
                wake();
            },
            Math.max(0, at - Date.now()),
        );
    };
    const tick = async () => {
        if (running || stopped) {
            return;
        }
        running = true;
        try {
            do {
                again = false;
                const processed = await drainQueueOutbox(outbox, queue, {
                    ...options,
                    stopping: () => stopped,
                    onRetryDue,
                    onPage: (count) => {
                        if (
                            count >=
                            (options.limit ??
                                QUEUE_OUTBOX_DRAINER_DEFAULTS.Limit)
                        )
                            again = true;
                    },
                });
                if (processed > 0) again = true;
                if (again && !stopped)
                    await new Promise<void>((resolve) => setImmediate(resolve));
            } while (again && !stopped);
        } catch (error) {
            logger.warn("Queue outbox drain failed", {
                component: QUEUE_OUTBOX_DRAINER_LOG_COMPONENT,
                action: QUEUE_OUTBOX_DRAINER_LOG_ACTION.Drain,
                error: String(error),
            });
        } finally {
            running = false;
        }
    };

    const unsubscribe = queue.onPublicationWake?.(wake);
    const interval = setInterval(() => {
        void tick();
    }, pollMs);
    void tick();
    logger.info("Queue outbox drainer started", {
        component: QUEUE_OUTBOX_DRAINER_LOG_COMPONENT,
        action: QUEUE_OUTBOX_DRAINER_LOG_ACTION.Start,
        pollMs,
    });

    return async () => {
        stopped = true;
        unsubscribe?.();
        clearTimeout(retryTimer);
        clearInterval(interval);
        while (running) {
            await sleep(QUEUE_OUTBOX_DRAINER_DEFAULTS.StopWaitMs);
        }
        logger.info("Queue outbox drainer stopped", {
            component: QUEUE_OUTBOX_DRAINER_LOG_COMPONENT,
            action: QUEUE_OUTBOX_DRAINER_LOG_ACTION.Stop,
        });
    };
}

// Publishes every due outbox row and advances durable delivery state.
export async function drainQueueOutbox(
    outbox: QueueOutboxDrainPort,
    queue: Pick<QueuePort, "publish">,
    options: QueueOutboxDrainerOptions = {},
): Promise<number> {
    const hooks = options.observability;
    return observeProcessing(
        hooks,
        QUEUE_OUTBOX_OPERATION.Drain,
        {},
        async () => {
            const limit = options.limit ?? QUEUE_OUTBOX_DRAINER_DEFAULTS.Limit;
            const due = outbox.listDue(Date.now(), limit);
            options.onPage?.(due.length);
            let published = 0;
            for (const row of due) {
                if (options.stopping?.()) break;
                const attempts = row.attempts + 1;
                try {
                    await observeProcessing(
                        hooks,
                        QUEUE_OUTBOX_OPERATION.Publish,
                        { queue: row.queueName, attempt: attempts },
                        async () => {
                            const job = decodePublication(row);
                            let publication: void | QueuePublication;
                            try {
                                publication = await queue.publish(
                                    row.queueName,
                                    job,
                                );
                            } catch (error) {
                                observeBestEffort(() =>
                                    options.onPublishFailure?.(
                                        job,
                                        error,
                                        attempts,
                                    ),
                                );
                                throw error;
                            }
                            if (
                                row.disposable ||
                                row.retryPolicy ===
                                    QUEUE_OUTBOX_RETRY_POLICY.Required
                            )
                                outbox.removeDisposablePublication(
                                    row.outboxId,
                                );
                            else
                                outbox.markSent(
                                    row.outboxId,
                                    publication ?? undefined,
                                );
                        },
                    );
                    published += 1;
                    observeBestEffort(() =>
                        hooks?.observer?.publication(
                            row.queueName,
                            QUEUE_OUTBOX_STATUS.Sent,
                        ),
                    );
                } catch (error) {
                    const terminal =
                        error instanceof QueuePublicationRejected ||
                        (row.retryPolicy !==
                            QUEUE_OUTBOX_RETRY_POLICY.Required &&
                            attempts >=
                                (options.maxAttempts ??
                                    QUEUE_OUTBOX_DRAINER_DEFAULTS.MaxAttempts));
                    const nextAttemptAt = terminal
                        ? 0
                        : Date.now() + resolveRetryDelayMs(attempts, options);
                    if (!terminal) options.onRetryDue?.(nextAttemptAt);
                    outbox.markFailed({
                        outboxId: row.outboxId,
                        attempts,
                        nextAttemptAt,
                        lastError: String(error),
                        terminal,
                    });
                    observeBestEffort(() =>
                        hooks?.observer?.publication(
                            row.queueName,
                            terminal
                                ? QUEUE_OUTBOX_STATUS.FailedTerminal
                                : QUEUE_OUTBOX_STATUS.FailedRetry,
                        ),
                    );
                }
            }
            return published;
        },
    );
}

function decodePublication(row: QueueOutboxDrainRecord): JobEnvelope {
    try {
        const job = JSON.parse(row.jobJson) as JobEnvelope;
        assertJobEnvelope(job, row.queueName);
        assertQueueOutboxPublicationQueue(row.queueName, job.workClass);
        return job;
    } catch (error) {
        // A parser exception can contain a slice of the original payload.
        throw new QueuePublicationRejected("Invalid outbox envelope", {
            cause: error,
        });
    }
}

function resolveRetryDelayMs(
    attempts: number,
    options: QueueOutboxDrainerOptions,
): number {
    return outboxRetryDelayMs(
        attempts,
        options.retryBaseDelayMs,
        options.retryMaxDelayMs,
    );
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
