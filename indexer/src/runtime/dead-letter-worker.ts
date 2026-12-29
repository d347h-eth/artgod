import { natsJobConsumerName } from "../domain/nats-consumers.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { initializeRuntimeSecurity } from "@artgod/shared/security/runtime-bootstrap";
import { logger } from "@artgod/shared/utils";
import { setDbPath } from "@artgod/shared/database";
import { loadQueueWorkerConfig } from "../config/index.js";
import { runWorker } from "../application/worker-runner.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import type { JobEnvelope } from "../domain/jobs.js";
import {
    DEAD_LETTER_KIND,
    DEAD_LETTER_ARCHIVE_KIND,
    type DeadLetterPayload,
} from "../domain/dead-letter.js";
import { QUEUE_NAMES } from "../domain/queues.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { initRuntimeApm } from "@artgod/shared/observability/apm";
import { OFFCHAIN_JOB_KIND } from "../domain/offchain-jobs.js";
import { getOpenSeaSaleDiagnosticContext } from "../application/offchain/opensea-sale-diagnostics.js";

async function main() {
    try {
        await initializeRuntimeSecurity(
            RUNTIME_SECURITY.roles.indexerDeadLetter,
        );
        const config = loadQueueWorkerConfig();
        setDbPath(config.dbPath);
        const runtimeApm = await initRuntimeApm({
            enabled: config.apm.enabled,
            serviceNamespace: config.apm.serviceNamespace,
            spanProfiles: config.apm.spanProfiles,
            worker: "dead-letter-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.deadLetterWorker,
            worker: "dead-letter-worker",
            chainId: config.chainId,
        });
        const queue = await NatsJetStreamQueue.connect({
            natsUrl: config.queue.natsUrl,
            streamPrefix: config.queue.streamPrefix,
        });

        const stop = await runWorker(
            queue,
            {
                queue: QUEUE_NAMES.DeadLetter,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.DeadLetter,
                    config.chainId,
                ),
                maxInFlight: 1,
            },
            async (job: JobEnvelope<DeadLetterPayload>) => {
                if (job.kind === DEAD_LETTER_ARCHIVE_KIND) {
                    logger.error("Dead-letter original archived", {
                        jobId: job.jobId,
                        ...job.payload,
                    });
                    return;
                }
                if (job.kind !== DEAD_LETTER_KIND) return;
                const sale =
                    job.payload.original.kind === OFFCHAIN_JOB_KIND.OrderRaw
                        ? getOpenSeaSaleDiagnosticContext(
                              job.payload.original.payload,
                          )
                        : null;
                logger.error("Dead-letter job received", {
                    component: "IndexerDeadLetter",
                    action: "handle",
                    jobId: job.jobId,
                    failedAt: job.payload.failedAt,
                    error: job.payload.error,
                    originalJobId: job.payload.original.jobId,
                    originalKind: job.payload.original.kind,
                    originalQueue: job.payload.original.queue,
                    originalAttempt: job.payload.original.attempt,
                    ...(sale ? { openseaSale: sale } : {}),
                });
            },
            {
                apm: runtimeApm.apm,
                spanName: "worker.deadLetter.consume",
            },
        );

        logger.info("Dead-letter worker ready", {
            component: "IndexerDeadLetter",
            action: "main",
        });

        const shutdown = async () => {
            logger.info("Dead-letter worker shutting down", {
                component: "IndexerDeadLetter",
                action: "shutdown",
            });
            await stop();
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            await queue.close();
            process.exit(0);
        };

        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
    } catch (error) {
        logger.error("Dead-letter worker startup failed", {
            component: "IndexerDeadLetter",
            action: "main",
            error: String(error),
        });
        process.exit(1);
    }
}

main();
