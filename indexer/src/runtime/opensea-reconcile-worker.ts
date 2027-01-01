import { OrderbookTelemetry } from "../infra/observability/orderbook-telemetry.js";
import { QUEUE_NAMES } from "../domain/queues.js";
import { embeddedPassiveMarkets } from "@artgod/shared/extensions/built-ins";
import { RUNTIME_READY_MESSAGE } from "@artgod/shared/runtime/readiness";
import { natsJobConsumerName } from "../domain/nats-consumers.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { initializeRuntimeSecurity } from "@artgod/shared/security/runtime-bootstrap";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { setDbPath } from "@artgod/shared/database";
import { logger } from "@artgod/shared/utils";
import { loadOrderbookConfig } from "../config/opensea.js";
import { runWorker } from "../application/worker-runner.js";
import {
    fetchQueue,
    VenueReader,
    startVenueReaders,
} from "../application/offchain/market-fetch.js";
import { OpenSeaMarketScheduling } from "../application/offchain/opensea-reconcile.js";
import { OpenSeaReconcilePolicy } from "../domain/opensea-reconcile-policy.js";
import { OpenSeaOrderbookSync } from "../application/offchain/opensea-orderbook-sync.js";
import { VvvListingsOrderbookSync } from "../application/offchain/vvv-listings-orderbook-sync.js";
import {
    OPENSEA_JOB_KIND,
    OPENSEA_ORDERBOOK_RUN_KIND,
    type OpenSeaReconcileCollectionPayload,
} from "../domain/opensea-jobs.js";
import { OPENSEA_RECONCILE_WORKER_POLICY } from "../config/opensea-reconcile-worker.js";
import {
    ORDERBOOK_JOB,
    ORDERBOOK_VENUE,
    ORDERBOOK_POLICY,
} from "../domain/orderbook.js";
import { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import { SqliteOpenSeaOrderbookRuns } from "../infra/offchain/sqlite-orderbook-runs.js";
import { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import { OpenSeaApiAdapter } from "../infra/offchain/opensea-api.js";
import { VvvListingsApiAdapter } from "../infra/offchain/vvv-listings-api.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { initRuntimeApm } from "@artgod/shared/observability/apm";

async function main() {
    try {
        await initializeRuntimeSecurity(
            RUNTIME_SECURITY.roles.indexerOpenSeaReconcile,
        );
        const config = loadOrderbookConfig();
        setDbPath(config.dbPath);
        const runtimeApm = await initRuntimeApm({
            enabled: config.apm.enabled,
            serviceNamespace: config.apm.serviceNamespace,
            spanProfiles: config.apm.spanProfiles,
            worker: "opensea-reconcile-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.reconcileWorker,
            worker: "opensea-reconcile-worker",
            chainId: config.chainId,
        });
        const bookTelemetry = new OrderbookTelemetry(
            runtimeApm.apm,
            runtimeMetrics.metrics,
        );
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        let queue: NatsJetStreamQueue | undefined;
        let recover = () => {};
        let unsubscribeReconnect: (() => void) | undefined;
        const collections = new SqliteCollectionRegistry();
        const runs = new SqliteOpenSeaOrderbookRuns(),
            book = new SqliteOrderbook();
        const vvv = new VvvListingsOrderbookSync(
            new VvvListingsApiAdapter(bookTelemetry),
            book,
            bookTelemetry,
        );
        const readers = new Map<string, VenueReader>();
        if (
            embeddedPassiveMarkets(config.chainId).some(
                (m) => m.venue === ORDERBOOK_VENUE.Vvv,
            )
        )
            readers.set(
                ORDERBOOK_VENUE.Vvv,
                new VenueReader(
                    config.chainId,
                    ORDERBOOK_VENUE.Vvv,
                    runs,
                    vvv.read,
                    config.vvvReconcileIntervalMs,
                    undefined,
                    bookTelemetry,
                ),
            );
        let os: OpenSeaMarketScheduling | undefined;
        if (config.openSeaError)
            logger.warn("OpenSea reader disabled", {
                reason: config.openSeaError,
            });
        if (config.openSea) {
            try {
                const settings = config.openSea.opensea;
                os = new OpenSeaMarketScheduling(
                    collections,
                    runs,
                    new OpenSeaReconcilePolicy(settings),
                    settings.reconcileIntervalMs,
                );
                const sync = new OpenSeaOrderbookSync(
                    new OpenSeaApiAdapter(settings, undefined, bookTelemetry),
                    book,
                    bookTelemetry,
                );
                readers.set(
                    ORDERBOOK_VENUE.OpenSea,
                    new VenueReader(
                        config.chainId,
                        ORDERBOOK_VENUE.OpenSea,
                        runs,
                        async (claim, guard, signal, finish) => {
                            const collection = collections.getCollection(
                                config.chainId,
                                claim.market.collectionId,
                            );
                            if (
                                !collection ||
                                collection.openseaSlug !== claim.market.slug
                            )
                                return;
                            collections.markOpenSeaReconcileStarted(
                                config.chainId,
                                collection.id,
                            );
                            await sync.syncCollection(
                                collection,
                                OPENSEA_ORDERBOOK_RUN_KIND.Reconcile,
                                claim.fetchId,
                                guard,
                                signal,
                                () => {
                                    collections.markOpenSeaReady(
                                        config.chainId,
                                        collection.id,
                                    );
                                    collections.markOpenSeaReconcileCompleted(
                                        config.chainId,
                                        collection.id,
                                    );
                                    finish();
                                },
                            );
                        },
                        settings.reconcileIntervalMs,
                        undefined,
                        bookTelemetry,
                    ),
                );
            } catch (error) {
                logger.warn("OpenSea reader configuration failed", {
                    error: String(error),
                });
            }
        }
        const stopReaders = startVenueReaders(
            readers,
            (venue, reader) =>
                queue &&
                runWorker<
                    { fetchId: number } | OpenSeaReconcileCollectionPayload
                >(
                    queue,
                    {
                        queue: fetchQueue(venue),
                        consumerName: natsJobConsumerName(
                            fetchQueue(venue),
                            config.chainId,
                        ),
                        ...OPENSEA_RECONCILE_WORKER_POLICY,
                        maxAttempts: ORDERBOOK_POLICY.attempts,
                        deadLetterQueue: QUEUE_NAMES.DeadLetter,
                        retryDelayMs: 1000,
                    },
                    async (job) => {
                        if (job.chainId !== config.chainId) return;
                        if (job.kind === ORDERBOOK_JOB.Fetch) {
                            if (
                                !job.payload ||
                                !("fetchId" in job.payload) ||
                                !Number.isSafeInteger(job.payload.fetchId) ||
                                job.payload.fetchId <= 0
                            )
                                throw new Error(
                                    "Invalid orderbook fetch identity",
                                );
                            return reader.check(job.payload.fetchId);
                        }
                        // Old manual/scheduled wakes still enter the durable run owner.
                        if (
                            venue === ORDERBOOK_VENUE.OpenSea &&
                            job.kind === OPENSEA_JOB_KIND.ReconcileCollection &&
                            "collectionId" in job.payload
                        ) {
                            await os?.legacy(
                                { ...job, payload: job.payload },
                                reader,
                            );
                        }
                    },
                    { apm: runtimeApm.apm, spanName: "worker.orderbook.fetch" },
                ),
            (wake) => {
                recover = wake;
                return () => unsubscribeReconnect?.();
            },
            ORDERBOOK_POLICY.idleMs,
            (venue) => book.promoteConfirmations(venue, config.chainId),
        );
        logger.info(RUNTIME_READY_MESSAGE.OpenSeaReconcileWorker, {
            component: "OpenSeaReconcileWorker",
            action: "main",
        });
        const shutdown = async () => {
            await stopReaders();
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            await queue?.close();
            process.exit(0);
        };

        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
        queue = await NatsJetStreamQueue.connect({
            ...config.queue,
            waitOnFirstConnect: true,
        });
        unsubscribeReconnect = queue.onReconnect(recover);
        recover();
    } catch (error) {
        logger.error("OpenSea reconcile worker failed", {
            component: "OpenSeaReconcileWorker",
            action: "main",
            error: String(error),
        });
        process.exit(1);
    }
}

main();
