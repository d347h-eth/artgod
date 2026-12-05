import { QUEUE_NAMES } from "../domain/queues.js";
import {
    isMarketDelivery,
    withinDeliveryDeadline,
} from "./market-delivery-deadline.js";
import {
    isMarketDeliveryQueue,
    ORDERBOOK_POLICY as marketPolicy,
} from "../domain/orderbook.js";
import { AUTOMATIC_GAP_WORK_POLICY } from "../domain/sync-work.js";
import type { JobEnvelope } from "../domain/jobs.js";
import type { QueueName } from "../domain/queues.js";
import { JobDeferred } from "../domain/job-deferred.js";
import {
    UnsupportedJob,
    UNSUPPORTED_JOB_POLICY,
    UNSUPPORTED_JOB_LOG,
} from "../domain/unsupported-job.js";
import { logger } from "@artgod/shared/utils";
import type { QueueDeliveryOrigin } from "../ports/queue.js";
import type { QueueMessage, QueuePort } from "../ports/queue.js";
import {
    DEAD_LETTER_KIND,
    type DeadLetterPayload,
} from "../domain/dead-letter.js";
import { NOOP_APM, type ApmPort } from "@artgod/shared/observability/apm";
import {
    SYNC_WORK_CLASS,
    decodeSyncWorkClass,
    type SyncWorkClass,
} from "@artgod/shared/types/sync-work-class";
import { gapConsumerName } from "@artgod/shared/queue/nats-job-stream";
import { getRpcBudgetDeferral } from "@artgod/shared/evm/rpc-budget";

export type WorkerOptions = {
    queue: QueueName;
    consumerName: string;
    maxInFlight?: number;
    ackWaitMs?: number;
    extendLeaseMs?: number;
    maxAttempts?: number;
    deadLetterQueue?: QueueName;
    retryDelayMs?: number;
    workClass?: SyncWorkClass;
    acceptGapWork?: boolean;
};

export type WorkerRuntimeHooks = {
    apm?: ApmPort;
    spanName?: string;
    marketFailures?: {
        obsolete?(job: JobEnvelope): boolean;
        fail(job: JobEnvelope): number;
        park(job: JobEnvelope, error: unknown): boolean | void;
    };
    admission?: { isCurrent(job: JobEnvelope): boolean };
    workScope?: { run<T>(workClass: SyncWorkClass, task: () => T): T };
};

export async function runWorker<TPayload>(
    queue: QueuePort,
    options: WorkerOptions,
    handler: (
        job: JobEnvelope<TPayload>,
        origin?: QueueDeliveryOrigin,
    ) => Promise<void>,
    runtimeHooks?: WorkerRuntimeHooks,
): Promise<() => Promise<void>> {
    if (options.acceptGapWork) {
        const main = await runWorker(
            queue,
            {
                ...options,
                acceptGapWork: false,
                workClass: SYNC_WORK_CLASS.Main,
            },
            handler,
            runtimeHooks,
        );
        try {
            const gap = await runWorker(
                queue,
                {
                    ...options,
                    acceptGapWork: false,
                    workClass: SYNC_WORK_CLASS.GapRepair,
                    consumerName: gapConsumerName(options.consumerName),
                    maxInFlight: 1,
                    extendLeaseMs:
                        options.extendLeaseMs ??
                        Math.max(
                            1,
                            Math.min(
                                AUTOMATIC_GAP_WORK_POLICY.LeaseRenewMaxMs,
                                Math.floor((options.ackWaitMs ?? 30_000) / 3),
                            ),
                        ),
                    retryDelayMs:
                        options.retryDelayMs ??
                        AUTOMATIC_GAP_WORK_POLICY.RetryDelayMs,
                    // Broker deliveries include quota deferrals; they cannot count as terminal failures.
                    maxAttempts: undefined,
                },
                handler,
                runtimeHooks,
            );
            return async () => {
                await Promise.all([main(), gap()]);
            };
        } catch (error) {
            await main();
            throw error;
        }
    }
    return queue.subscribe<TPayload>(
        options.queue,
        async (message: QueueMessage<TPayload>) => {
            const apm = runtimeHooks?.apm ?? NOOP_APM;
            const spanName = runtimeHooks?.spanName ?? "queue.consume";
            await apm.withSpan(
                spanName,
                {
                    queue: options.queue,
                    consumer: options.consumerName,
                    jobId: message.data.jobId,
                    jobKind: message.data.kind,
                    chainId: message.data.chainId,
                    attempt: message.data.attempt ?? 0,
                },
                async () => {
                    const now = Date.now();
                    if (message.data.scheduledAt > now) {
                        await message.nack({
                            delayMs: message.data.scheduledAt - now,
                        });
                        return;
                    }

                    let leaseTimer: ReturnType<typeof setInterval> | undefined;
                    if (options.extendLeaseMs) {
                        leaseTimer = setInterval(() => {
                            message.touch().catch(() => {});
                        }, options.extendLeaseMs);
                    }

                    try {
                        if (
                            isMarketDelivery(message.data) &&
                            runtimeHooks?.marketFailures?.obsolete?.(
                                message.data,
                            )
                        ) {
                            await message.ack();
                            return;
                        }
                        if (
                            !runtimeHooks?.admission ||
                            runtimeHooks.admission.isCurrent(message.data)
                        )
                            if (runtimeHooks?.workScope)
                                await runtimeHooks.workScope.run(
                                    decodeSyncWorkClass(message.data.workClass),
                                    () =>
                                        withinDeliveryDeadline(
                                            message.data,
                                            () =>
                                                handler(
                                                    message.data,
                                                    message.origin,
                                                ),
                                        ),
                                );
                            else
                                await withinDeliveryDeadline(message.data, () =>
                                    handler(message.data, message.origin),
                                );
                        await message.ack();
                    } catch (err) {
                        const budgetDeferral = getRpcBudgetDeferral(err);
                        if (budgetDeferral) {
                            await message.nack({
                                delayMs: budgetDeferral.retryAfterMs,
                            });
                            return;
                        }
                        if (
                            err instanceof UnsupportedJob &&
                            !isMarketDeliveryQueue(options.queue)
                        ) {
                            logger.error(UNSUPPORTED_JOB_LOG, {
                                queue: options.queue,
                                consumer: options.consumerName,
                                jobId: message.data.jobId,
                                reason: err.message,
                            });
                            await message.nack({
                                delayMs: UNSUPPORTED_JOB_POLICY.retryMs,
                            });
                            return;
                        }
                        if (err instanceof JobDeferred) {
                            await message.nack({ delayMs: err.delayMs });
                            return;
                        }
                        const market = isMarketDelivery(message.data);
                        const expired =
                            market &&
                            Date.now() >=
                                message.data.scheduledAt +
                                    marketPolicy.deadlineMs;
                        const maxAttempts = market
                            ? marketPolicy.attempts
                            : (options.maxAttempts ??
                              (isMarketDeliveryQueue(options.queue)
                                  ? marketPolicy.attempts
                                  : undefined));
                        const deadLetterQueue =
                            market || isMarketDeliveryQueue(options.queue)
                                ? QUEUE_NAMES.DeadLetter
                                : options.deadLetterQueue;
                        const attempt =
                            market && runtimeHooks?.marketFailures
                                ? runtimeHooks.marketFailures.fail(message.data)
                                : (message.data.attempt ?? 1);

                        if (
                            maxAttempts !== undefined &&
                            deadLetterQueue &&
                            (expired || attempt >= maxAttempts)
                        ) {
                            const payload: DeadLetterPayload = {
                                original: message.data as JobEnvelope<unknown>,
                                error: String(err),
                                failedAt: Date.now(),
                            };
                            const dlqJob: JobEnvelope<DeadLetterPayload> = {
                                jobId: `dlq:${message.origin?.streamId ?? options.queue}:${message.origin?.sequence ?? message.data.jobId}`,
                                kind: DEAD_LETTER_KIND,
                                queue: deadLetterQueue,
                                payload,
                                attempt: 0,
                                scheduledAt: Date.now(),
                                chainId: message.data.chainId,
                            };
                            if (message.retainFailure) {
                                try {
                                    await message.retainFailure(
                                        dlqJob,
                                        market
                                            ? () =>
                                                  runtimeHooks?.marketFailures?.park(
                                                      message.data,
                                                      err,
                                                  )
                                            : undefined,
                                    );
                                } catch (storageError) {
                                    logger.error(
                                        "Dead-letter custody unavailable",
                                        {
                                            origin: message.origin,
                                            queue: options.queue,
                                            jobId: message.data.jobId,
                                            error: String(storageError),
                                        },
                                    );
                                    await message.nack({
                                        delayMs: Math.min(
                                            UNSUPPORTED_JOB_POLICY.retryMs,
                                            (options.retryDelayMs ?? 1000) *
                                                2 **
                                                    Math.min(
                                                        Math.max(
                                                            0,
                                                            message.data
                                                                .attempt - 1,
                                                        ),
                                                        8,
                                                    ),
                                        ),
                                    });
                                    return;
                                }
                            } else await queue.publish(deadLetterQueue, dlqJob);
                            await message.ack();
                            return;
                        }

                        if (options.retryDelayMs !== undefined)
                            logger.warn("Queue work failed; retry retained", {
                                queue: options.queue,
                                jobId: message.data.jobId,
                                attempt,
                                reason: String(err),
                            });
                        await message.nack({
                            reason: String(err),
                            ...(market
                                ? {
                                      delayMs: Math.min(
                                          30000,
                                          1000 * 2 ** Math.min(attempt - 1, 5),
                                      ),
                                  }
                                : options.retryDelayMs !== undefined
                                  ? { delayMs: options.retryDelayMs }
                                  : {}),
                        });
                    } finally {
                        if (leaseTimer) clearInterval(leaseTimer);
                    }
                },
            );
        },
        {
            consumerName: options.consumerName,
            workClass: options.workClass,
            maxInFlight: options.maxInFlight,
            ackWaitMs: options.ackWaitMs,
        },
    );
}
