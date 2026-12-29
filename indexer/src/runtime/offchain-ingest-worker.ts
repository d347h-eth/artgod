import { OrderbookTelemetry } from "../infra/observability/orderbook-telemetry.js";
import { UnsupportedJob } from "../domain/unsupported-job.js";
import {
    MARKET_WORK_STAGE,
    ORDERBOOK_JOB,
    isPreviousPriceNotice,
} from "../domain/orderbook.js";
import { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import { checkMarketAttemptDeadline } from "../application/market-work-deadline.js";
import { preparePlacement } from "../application/offchain/placement-terms.js";
import { startOrderbookWork } from "../application/offchain/orderbook-work.js";
import { RUNTIME_READY_MESSAGE } from "@artgod/shared/runtime/readiness";
import { natsJobConsumerName } from "../domain/nats-consumers.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { initializeRuntimeSecurity } from "@artgod/shared/security/runtime-bootstrap";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { setDbPath } from "@artgod/shared/database";
import { logger } from "@artgod/shared/utils";
import { loadIngestConfig } from "../config/index.js";
import { runWorker } from "../application/worker-runner.js";
import { dispatchOffchainPayload } from "../application/offchain/dispatch.js";
import { shouldProcessOffchainPayload } from "../application/offchain/ingestion-gate.js";
import type { JobEnvelope } from "../domain/jobs.js";
import {
    OFFCHAIN_JOB_KIND,
    type OffchainOrderRawPayload,
} from "../domain/offchain-jobs.js";
import { QUEUE_NAMES } from "../domain/queues.js";
import { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import { SqliteOffchainObservationStore } from "../infra/offchain/sqlite-observations.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import { SqliteTokenSetRegistry } from "../infra/token-sets/sqlite.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { initRuntimeApm } from "@artgod/shared/observability/apm";

const OFFCHAIN_INGEST_WORKER_COMPONENT = "OffchainIngestWorker";
const OFFCHAIN_INGEST_WORKER_ACTION = {
    Main: "main",
    Consume: "consume",
    Shutdown: "shutdown",
} as const;

async function main() {
    try {
        await initializeRuntimeSecurity(
            RUNTIME_SECURITY.roles.indexerOffchainIngest,
        );
        const config = loadIngestConfig();
        setDbPath(config.dbPath);
        const runtimeApm = await initRuntimeApm({
            enabled: config.apm.enabled,
            serviceNamespace: config.apm.serviceNamespace,
            spanProfiles: config.apm.spanProfiles,
            worker: "offchain-ingest-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.offchainIngestWorker,
            worker: "offchain-ingest-worker",
            chainId: config.chainId,
        });
        const bookTelemetry = new OrderbookTelemetry(
            runtimeApm.apm,
            runtimeMetrics.metrics,
        );
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        const collections = new SqliteCollectionRegistry();
        const book = new SqliteOrderbook();
        const tokenSets = new SqliteTokenSetRegistry(
            checkMarketAttemptDeadline,
        );
        const observations = new SqliteOffchainObservationStore();

        const recordRaw = config.offchain.persistRawObservations
            ? (raw: OffchainOrderRawPayload) =>
                  observations.recordObservation(raw)
            : undefined;
        const stopPreparation = startOrderbookWork(
            MARKET_WORK_STAGE.Prepare,
            config.chainId,
            book,
            (work) =>
                preparePlacement(
                    work,
                    book,
                    tokenSets,
                    config.tokens.wethAddress,
                    recordRaw,
                ),
            bookTelemetry,
        );
        const queue = await NatsJetStreamQueue.connect({
            ...config.queue,
            waitOnFirstConnect: true,
        });

        const stopIngest = await runWorker(
            queue,
            {
                queue: QUEUE_NAMES.OffchainOrdersRaw,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.OffchainOrdersRaw,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<OffchainOrderRawPayload>) => {
                if (
                    isPreviousPriceNotice(
                        job,
                        ORDERBOOK_JOB.Raw,
                        config.chainId,
                    )
                )
                    return;
                if (job.kind !== OFFCHAIN_JOB_KIND.OrderRaw)
                    throw new UnsupportedJob(
                        "Unrecognized offchain raw delivery",
                    );
                if (!shouldProcessOffchainPayload(collections, job.payload)) {
                    logger.info("Offchain payload skipped by collection gate", {
                        component: OFFCHAIN_INGEST_WORKER_COMPONENT,
                        action: OFFCHAIN_INGEST_WORKER_ACTION.Consume,
                        chainId: job.payload.chainId,
                        collectionId: job.payload.collectionId,
                        source: job.payload.source,
                        channel: job.payload.channel,
                        eventType: job.payload.eventType,
                    });
                    return;
                }

                recordRaw?.(job.payload);

                const result = await dispatchOffchainPayload(
                    queue,
                    tokenSets,
                    job.payload,
                    config.tokens.wethAddress,
                );
                if (result.handled) return;

                logger.debug("Offchain payload ignored", {
                    component: OFFCHAIN_INGEST_WORKER_COMPONENT,
                    action: OFFCHAIN_INGEST_WORKER_ACTION.Consume,
                    chainId: job.payload.chainId,
                    collectionId: job.payload.collectionId,
                    source: job.payload.source,
                    eventType: job.payload.eventType,
                });
            },
            {
                apm: runtimeApm.apm,
                spanName: "worker.offchainIngest.consume",
            },
        );

        logger.info(RUNTIME_READY_MESSAGE.OffchainIngestWorker, {
            component: OFFCHAIN_INGEST_WORKER_COMPONENT,
            action: OFFCHAIN_INGEST_WORKER_ACTION.Main,
            persistRawObservations: config.offchain.persistRawObservations,
        });

        const shutdown = async () => {
            logger.info("Offchain ingest worker shutting down", {
                component: OFFCHAIN_INGEST_WORKER_COMPONENT,
                action: OFFCHAIN_INGEST_WORKER_ACTION.Shutdown,
            });
            await stopIngest();
            await stopPreparation();
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            await queue.close();
            process.exit(0);
        };

        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
    } catch (error) {
        logger.error("Offchain ingest worker startup failed", {
            component: OFFCHAIN_INGEST_WORKER_COMPONENT,
            action: OFFCHAIN_INGEST_WORKER_ACTION.Main,
            error: String(error),
        });
        process.exit(1);
    }
}

main();
