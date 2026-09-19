import { OrderbookTelemetry } from "../infra/observability/orderbook-telemetry.js";
import type { Metrics } from "@artgod/shared/observability/metrics";
import { mapWithConcurrency } from "../application/bounded-workers.js";
import {
    ORDERBOOK_JOB,
    isPreviousPriceNotice,
    MARKET_WORK_STAGE,
} from "../domain/orderbook.js";
import { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import { warnStreamOutboxFailure } from "../infra/observability/opensea-stream-publications.js";
import { RUNTIME_READY_MESSAGE } from "@artgod/shared/runtime/readiness";
import { OrderMutationProgress } from "../infra/domain/orders-reporting.js";
import { flushPendingLogReports } from "@artgod/shared/observability/log-reporting";
import {
    SYNC_WORK_CLASS,
    decodeSyncWorkClass,
} from "@artgod/shared/types/sync-work-class";
import { gapConsumerName } from "@artgod/shared/queue/nats-job-stream";
import {
    bindRpcValidationFactory,
    connectIndexerRpcBudget,
} from "./rpc-budget.js";
import { natsJobConsumerName } from "../domain/nats-consumers.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { initializeRuntimeSecurity } from "@artgod/shared/security/runtime-bootstrap";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { db, setDbPath } from "@artgod/shared/database";
import { zeroAddress } from "viem";
import { SqliteDailyListingPrices } from "../infra/storage/sqlite-daily-listing-prices.js";
import { SqliteMarketDataMaintenance } from "../infra/storage/sqlite-market-data-maintenance.js";
import { startMarketDataMaintenanceLoop } from "./market-data-maintenance-loop.js";
import {
    MarketDataObservability,
    MARKET_DATA_MAINTENANCE_ACTION,
} from "../infra/storage/market-data-observability.js";
import { logger } from "@artgod/shared/utils";
import {
    isImageCachePolicyActive,
    type ImageCachePolicyConfig,
} from "@artgod/shared/media/token-image-cache";
import {
    TOKEN_IMAGE_CACHE_JOB_KIND,
    buildTokenImageCacheRefreshCollectionJobId,
    type TokenImageCacheRefreshCollectionPayload,
    type TokenImageCacheRefreshTokenPayload,
} from "@artgod/shared/media/token-image-cache-jobs";
import { loadConfig } from "../config/index.js";
import { SqliteCollectionExtensions } from "../infra/collection-extensions/sqlite.js";
import { installedCatalogMapper } from "../application/collection-extensions/trait-catalog.js";
import { CanonicalSyncJobAdmission } from "../application/canonical-sync-job-admission.js";
import { SqliteStorage } from "../infra/storage/sqlite.js";
import { runWorker } from "../application/worker-runner.js";
import { enqueueMetadataRefreshFollowups } from "../application/metadata/refresh-followups.js";
import { createMetadataRefreshRangeHandler } from "../application/metadata/refresh-range.js";
import { SqliteMetadataRangeTokens } from "../infra/metadata/sqlite-metadata-range-tokens.js";
import {
    publishMetadataImageRefreshes,
    retainMetadataImageRefreshes,
} from "../application/metadata/image-refresh.js";
import { startMetadataPendingPoller } from "../application/metadata/pending-poller.js";
import { createMetadataPendingFollowups } from "../application/metadata/pending-followups.js";
import { startQueueOutboxDrainer } from "../application/queue-outbox/drainer.js";
import type { JobEnvelope } from "../domain/jobs.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import {
    ACTIVITY_JOB_KIND,
    type ActivityUpsertPayload,
} from "../domain/activity-jobs.js";
import {
    DOMAIN_JOB_KIND,
    METADATA_REFRESH_SOURCE,
    METADATA_STATS_RECOMPUTE_REASON,
    type DomainSyncPayload,
    type MetadataRefreshPayload,
    type MetadataRefreshRangePayload,
    type MetadataStatsRecomputePayload,
} from "../domain/domain-jobs.js";
import { METADATA_REFRESH_RUN_ID_SCOPE } from "../domain/metadata-refresh-followups.js";
import { QUEUE_NAMES } from "../domain/queues.js";
import {
    makerUpdateQueue,
    orderConsumerName,
    ORDER_PROCESSING_POLICY,
    ORDER_UPDATE_WORKER_POLICY,
} from "../domain/order-processing.js";
import { FairOrderValidationAdmission } from "../infra/orders/fair-validation-admission.js";
import { OrderValidationDemandProgress } from "../infra/orders/order-validation-demand-reporting.js";
import { DomainProcessingMetrics } from "../infra/observability/domain-processing-metrics.js";
import { ApplyOrderUpdate } from "../application/orders/apply-order-update.js";
import { orderUpdateHandler } from "../infra/queue/order-update-handler.js";
import { UnsupportedJob } from "../domain/unsupported-job.js";
import { SqliteOrdersDomain } from "../infra/domain/orders.js";
import type { DomainSyncContext } from "../ports/domain-handlers.js";
import { createMetadataDomain } from "./create-metadata-domain.js";
import { SqliteMetadataStatsDomain } from "../infra/domain/metadata-stats.js";
import { SqliteMetadataRefreshFollowups } from "../infra/metadata/sqlite-refresh-followups.js";
import { HttpMetadataFetcher } from "../infra/metadata/http-fetcher.js";
import { SharpTokenImageCache } from "../infra/media/sharp-token-image-cache.js";
import { SqliteImageCachePolicyResolver } from "../infra/media/sqlite-image-cache-policy.js";
import { SqliteTokenImageCacheRecords } from "../infra/media/sqlite-token-image-cache-records.js";
import { ViemTokenUriResolver } from "../infra/metadata/viem-token-uri.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { SqliteActivityDomain } from "../infra/domain/activities.js";
import { ViemRpcProvider } from "../infra/rpc/viem.js";
import {
    INDEXER_RPC_ENDPOINT_ID_PREFIX,
    INDEXER_RPC_OBSERVABILITY_COMPONENT,
} from "../infra/rpc/observability.js";
import { SqliteConduitRegistry } from "../infra/conduits/sqlite.js";
import { validateSeaportOrder } from "../application/offchain/seaport-validate.js";
import {
    createSeaportValidationBatchFactory,
    createSeaportOrderValidationFactory,
} from "../application/offchain/seaport-validation-batch.js";
import {
    AdmitOrderValidation,
    ValidateOrderDemand,
    startOrderValidationDemand,
} from "../application/orders/validate-order-demand.js";
import { SqliteOrderValidationDemand } from "../infra/orders/sqlite-order-validation-demand.js";
import { RevalidateMakerOrders } from "../application/orders/revalidate-maker.js";
import { startMakerRevalidationRecovery } from "../application/orders/recover-maker-revalidations.js";
import { SqliteMakerRevalidations } from "../infra/orders/sqlite-maker-revalidations.js";
import type { QueuePort } from "../ports/queue.js";
import type { TokenImageCachePort } from "../ports/token-image-cache.js";
import {
    ORDER_JOB_KIND,
    type OrderUpdateByMakerPayload,
    type OrderUpsertPayload,
} from "../domain/order-jobs.js";
import { initRuntimeApm } from "@artgod/shared/observability/apm";
import { SqliteQueueOutbox } from "../infra/queue/sqlite-queue-outbox.js";
import { startOrderbookWork } from "../application/offchain/orderbook-work.js";

const ORDER_UPDATE_BY_MAKER_LEASE_EXTENSION_MS = 10_000;

async function main() {
    let stopping = false;
    try {
        await initializeRuntimeSecurity(RUNTIME_SECURITY.roles.indexerDomain);
        const config = loadConfig();
        setDbPath(config.dbPath);
        const runtimeApm = await initRuntimeApm({
            enabled: config.apm.enabled,
            serviceNamespace: config.apm.serviceNamespace,
            spanProfiles: config.apm.spanProfiles,
            worker: "domain-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.domainWorker,
            worker: "domain-worker",
            chainId: config.chainId,
        });
        const processingMetrics = new DomainProcessingMetrics(
            runtimeMetrics.metrics,
        );
        const processingObservability = {
            apm: runtimeApm.apm,
            observer: processingMetrics,
        };
        const bookTelemetry = new OrderbookTelemetry(
            runtimeApm.apm,
            runtimeMetrics.metrics,
        );
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        const book = new SqliteOrderbook();
        const queueReady = NatsJetStreamQueue.connect({
            natsUrl: config.queue.natsUrl,
            streamPrefix: config.queue.streamPrefix,
            waitOnFirstConnect: true,
        });
        const rpcReady = queueReady.then(() =>
            connectDomainRpc(config, runtimeMetrics.metrics),
        );
        // Local settlement only admits validation demand. RPC consumers are attached
        // below, once their actual validator and budget are available.
        const listingCurrencies = [zeroAddress, config.tokens.wethAddress];
        const listingPrices = new SqliteDailyListingPrices(
            db,
            listingCurrencies,
        );
        const activityDomain = new SqliteActivityDomain(listingPrices);
        const ordersDomain = new SqliteOrdersDomain(
            config.tokens.wethAddress,
            async (order) => (await rpcReady).validateOrder(order),
            config.debugPayloads,
            undefined,
            async (input) => (await rpcReady).createValidationBatch(input),
            new OrderMutationProgress(config.chainId),
            listingPrices,
            activityDomain,
        );
        const stopSettlement = startOrderbookWork(
            MARKET_WORK_STAGE.Settle,
            config.chainId,
            book,
            (work) =>
                ordersDomain.settlePreparedPlacement(work, book, bookTelemetry),
            bookTelemetry,
        );
        const marketDataMaintenance = new SqliteMarketDataMaintenance(db);
        const storageObservability = new MarketDataObservability(
            runtimeMetrics.metrics,
        );

        const stopMaintenance = startMarketDataMaintenanceLoop({
            removeObsoleteOrders: (now) =>
                marketDataMaintenance.maintainBatch(now) +
                book.maintain(now * 1000),
            refreshListingPrices: (now) => listingPrices.refreshBatch(now),
            onPass: (duration) =>
                storageObservability.observeMaintenance(duration),
            onError: (error) => {
                logger.warn("Market data maintenance batch failed", {
                    component: "IndexerDomainWorker",
                    action: MARKET_DATA_MAINTENANCE_ACTION,
                    error: String(error),
                });
            },
        });

        let stopConnected: (() => Promise<void>) | undefined;
        const shutdown = async () => {
            if (stopping) return;
            stopping = true;
            logger.info("Domain worker shutting down", {
                component: "IndexerDomainWorker",
                action: "shutdown",
            });
            stopMaintenance();
            await stopSettlement();
            await stopConnected?.();
            flushPendingLogReports();
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            process.exit(0);
        };
        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);

        const [queue, { rpc, rpcAllocation, conduits }] = await Promise.all([
            queueReady,
            rpcReady,
        ]);
        if (stopping) return;
        let stopConsumers: (() => Promise<void>) | undefined;
        stopConnected = async () => {
            rpcAllocation.budget.stopWaiting();
            await stopConsumers?.();
            await rpcAllocation.budget.close();
            await queue.close();
        };
        const orderValidationStore = new SqliteOrderValidationDemand(
            ordersDomain,
        );
        const makerRevalidationStore = new SqliteMakerRevalidations(
            ordersDomain,
            orderValidationStore,
        );
        const admitOrderValidation = new AdmitOrderValidation(
            config.chainId,
            orderValidationStore,
            processingObservability,
        );
        const createOrderSnapshot = bindRpcValidationFactory(
            rpcAllocation.workScope,
            createSeaportOrderValidationFactory({
                chainId: config.chainId,
                rpc,
                conduits,
                conduitController: config.seaport.conduitController,
            }),
        );
        const validationAdmission = new FairOrderValidationAdmission(
            ORDER_PROCESSING_POLICY.concurrentValidations,
            processingObservability,
        );
        const applyOrderUpdate = new ApplyOrderUpdate({
            chainId: config.chainId,
            validation: admitOrderValidation,
            lifecycle: ordersDomain,
            observability: processingObservability,
        });
        const orderValidation = new ValidateOrderDemand({
            chainId: config.chainId,
            store: orderValidationStore,
            createSnapshot: createOrderSnapshot,
            admission: validationAdmission,
            observability: processingObservability,
        });
        const makerRevalidations = new RevalidateMakerOrders({
            store: makerRevalidationStore,
            createSnapshot: createOrderSnapshot,
            admission: validationAdmission,
            observability: processingObservability,
            replayBoundary: (consumerName) =>
                queue.getReplayBoundary(consumerName),
        });
        const metadataResolver = new ViemTokenUriResolver({
            endpoints: config.rpc.endpoints,
            metrics: runtimeMetrics.metrics,
            component: INDEXER_RPC_OBSERVABILITY_COMPONENT.Metadata,
            endpointIdPrefix: INDEXER_RPC_ENDPOINT_ID_PREFIX.Metadata,
            retryPolicy: config.rpc.retryPolicy,
            resilience: config.rpc.resilience,
            requestBudget: rpcAllocation.requestBudget,
        });
        const metadataFetcher = new HttpMetadataFetcher({
            fetchResilience: config.httpFetch,
            metrics: runtimeMetrics.metrics,
        });
        const metadataDomain = createMetadataDomain(
            metadataResolver,
            metadataFetcher,
            config.debugPayloads,
        );
        const collectionExtensions = new SqliteCollectionExtensions(
            config.debugPayloads,
        );
        const resolveCatalog = installedCatalogMapper(collectionExtensions);
        const metadataStatsDomain = new SqliteMetadataStatsDomain(
            resolveCatalog,
        );
        const queueOutbox = new SqliteQueueOutbox();
        const syncJobAdmission = new CanonicalSyncJobAdmission(
            new SqliteStorage(),
        );
        const metadataRefreshFollowups = new SqliteMetadataRefreshFollowups(
            queueOutbox,
            resolveCatalog,
        );
        const stopQueueOutboxDrainer = startQueueOutboxDrainer(
            queueOutbox,
            queue,
            {
                observability: processingObservability,
                onPublishFailure: warnStreamOutboxFailure,
            },
        );
        const imageCachePolicyResolver = new SqliteImageCachePolicyResolver(
            collectionExtensions,
        );
        const tokenImageCacheRecords = new SqliteTokenImageCacheRecords();
        const tokenImageCache = new SharpTokenImageCache({
            rootDir: config.mediaCache.tokenImagesDir,
            ipfsGatewayOrigin: config.ipfs.gatewayOrigin,
            maxSourceBytes: config.bootstrap.imageCacheMaxSourceBytes,
            fetchResilience: config.httpFetch,
        });
        const stopMetadataPending = startMetadataPendingPoller({
            chainId: config.chainId,
            metadata: metadataDomain,
            workScope: rpcAllocation.workScope,
            metrics: runtimeMetrics.metrics,
            afterWrite: createMetadataPendingFollowups({
                chainId: config.chainId,
                followups: metadataRefreshFollowups,
                extensions: collectionExtensions,
                imagePolicy: imageCachePolicyResolver,
                outbox: queueOutbox,
            }),
        });
        const makerQueues = [
            QUEUE_NAMES.OrdersUpdateByMaker,
            QUEUE_NAMES.OrdersUpdateByToken,
        ] as const;

        const stopOrders = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.OrdersDomain,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.OrdersDomain,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<DomainSyncPayload>) => {
                if (job.kind !== DOMAIN_JOB_KIND.OrdersSync) return;
                await ordersDomain.handleDomainSync(toDomainContext(job));
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.ordersDomain.consume",
            },
        );

        const stopMakerConsumers: Array<() => Promise<void>> = [];
        for (const queueName of makerQueues)
            stopMakerConsumers.push(
                await runWorker(
                    queue,
                    {
                        acceptGapWork: true,
                        queue: queueName,
                        consumerName: orderConsumerName(
                            queueName,
                            config.chainId,
                        ),
                        // A provider behind an event height needs time to catch up.
                        // Release the slot while retaining this queue's finite budget.
                        ...ORDER_UPDATE_WORKER_POLICY,
                        extendLeaseMs: ORDER_UPDATE_BY_MAKER_LEASE_EXTENSION_MS,
                        maxAttempts: 5,
                        deadLetterQueue: QUEUE_NAMES.DeadLetter,
                    },
                    async (
                        job: JobEnvelope<OrderUpdateByMakerPayload>,
                        origin,
                    ) => {
                        if (
                            job.kind !== ORDER_JOB_KIND.UpdateByMaker ||
                            job.chainId !== config.chainId ||
                            !job.payload ||
                            job.payload.chainId !== config.chainId ||
                            (queueName === QUEUE_NAMES.OrdersUpdateByToken &&
                                makerUpdateQueue(job.payload) !== queueName)
                        )
                            throw new UnsupportedJob(
                                "Unsupported maker queue envelope",
                            );
                        await makerRevalidations.execute({
                            jobId: job.jobId,
                            payload: job.payload.continuation
                                ? job.payload
                                : {
                                      ...job.payload,
                                      workClass: decodeSyncWorkClass(
                                          job.workClass,
                                      ),
                                  },
                            requiredAt: job.scheduledAt,
                            admissionOnly:
                                decodeSyncWorkClass(job.workClass) ===
                                    SYNC_WORK_CLASS.GapRepair &&
                                !job.payload.continuation,
                            origin,
                        });
                    },
                    {
                        workScope: rpcAllocation.workScope,
                        apm: runtimeApm.apm,
                        admission: syncJobAdmission,
                        spanName:
                            queueName === QUEUE_NAMES.OrdersUpdateByMaker
                                ? "worker.ordersUpdateByMaker.consume"
                                : "worker.ordersUpdateByToken.consume",
                    },
                ),
            );

        const stopMakerRecovery = startMakerRevalidationRecovery({
            store: makerRevalidationStore,
            observability: processingObservability,
            isPublicationPending: (publication, queueName, workClass) =>
                queue.isPublicationPending(
                    publication,
                    workClass === SYNC_WORK_CLASS.GapRepair
                        ? gapConsumerName(
                              orderConsumerName(queueName, config.chainId),
                          )
                        : orderConsumerName(queueName, config.chainId),
                ),
            replayBoundaries: () =>
                Promise.all(
                    makerQueues.flatMap((queueName) => [
                        queue.getReplayBoundary(
                            orderConsumerName(queueName, config.chainId),
                        ),
                        queue.getReplayBoundary(
                            gapConsumerName(
                                orderConsumerName(queueName, config.chainId),
                            ),
                        ),
                    ]),
                ),
        });

        const stopIdConsumers: Array<() => Promise<void>> = [];
        for (const queueName of [
            QUEUE_NAMES.OrdersUpdateById,
            QUEUE_NAMES.OrderLifecycle,
        ] as const)
            stopIdConsumers.push(
                await runWorker(
                    queue,
                    {
                        acceptGapWork: true,
                        queue: queueName,
                        consumerName: orderConsumerName(
                            queueName,
                            config.chainId,
                        ),
                        ...ORDER_UPDATE_WORKER_POLICY,
                    },
                    orderUpdateHandler({
                        chainId: config.chainId,
                        queueName,
                        apply: applyOrderUpdate,
                    }),
                    {
                        workScope: rpcAllocation.workScope,
                        apm: runtimeApm.apm,
                        admission: syncJobAdmission,
                        spanName:
                            queueName === QUEUE_NAMES.OrdersUpdateById
                                ? "worker.ordersUpdateById.consume"
                                : "worker.orderLifecycle.consume",
                    },
                ),
            );

        const stopOrderValidation = startOrderValidationDemand(
            orderValidation,
            new OrderValidationDemandProgress(config.chainId),
        );
        const stopOrderUpserts = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.OrdersUpsert,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.OrdersUpsert,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<OrderUpsertPayload>) => {
                if (
                    isPreviousPriceNotice(
                        job,
                        ORDERBOOK_JOB.Apply,
                        config.chainId,
                    )
                )
                    return;
                if (job.kind !== ORDER_JOB_KIND.Upsert)
                    throw new UnsupportedJob(
                        "Unrecognized order upsert delivery",
                    );
                await ordersDomain.handleOrderUpsert({
                    ...job.payload,
                    observedAt:
                        job.payload.observedAt ??
                        Math.floor(job.scheduledAt / 1000),
                });
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.ordersUpsert.consume",
            },
        );

        const stopMetadata = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.MetadataDomain,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.MetadataDomain,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<DomainSyncPayload>) => {
                if (job.kind !== DOMAIN_JOB_KIND.MetadataSync) return;
                const result = await metadataDomain.handleDomainSync(
                    toDomainContext(job),
                    (updated) =>
                        retainMetadataImageRefreshes({
                            outbox: queueOutbox,
                            policy: imageCachePolicyResolver,
                            chainId: job.chainId,
                            updatedTokens: [updated],
                            traceId: job.traceId ?? job.jobId,
                            workClass: job.workClass,
                            source: METADATA_REFRESH_SOURCE.Onchain,
                        }),
                );
                const statsReason = deriveMetadataStatsReason(
                    job.payload.sourceJobId,
                );
                enqueueMetadataRefreshFollowups({
                    followups: metadataRefreshFollowups,
                    collectionExtensions,
                    chainId: job.chainId,
                    updatedTokens: result.updatedTokens,
                    runScope: METADATA_REFRESH_RUN_ID_SCOPE.MetadataSync,
                    artifactReason: statsReason,
                    statsReason,
                    sourceJobId: job.jobId,
                    workClass: job.workClass,
                    traceId: job.traceId ?? job.jobId,
                    source: METADATA_REFRESH_SOURCE.Onchain,
                });
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.metadataDomain.consume",
            },
        );

        const handleMetadataRefreshRange = createMetadataRefreshRangeHandler({
            queue,
            metadata: metadataDomain,
            tokens: new SqliteMetadataRangeTokens(),
            followups: metadataRefreshFollowups,
            extensions: collectionExtensions,
            imagePolicy: imageCachePolicyResolver,
            chunkSize: config.metadata.refreshRangeChunkSize,
        });
        const stopMetadataRefresh = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.MetadataRefresh,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.MetadataRefresh,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (
                job: JobEnvelope<
                    MetadataRefreshPayload | MetadataRefreshRangePayload
                >,
            ) => {
                if (job.kind === DOMAIN_JOB_KIND.MetadataRefresh) {
                    const payload = job.payload as MetadataRefreshPayload;
                    const updated =
                        await metadataDomain.handleMetadataRefresh(payload);
                    if (updated) {
                        enqueueMetadataRefreshFollowups({
                            followups: metadataRefreshFollowups,
                            collectionExtensions,
                            chainId: job.chainId,
                            updatedTokens: [updated],
                            runScope:
                                METADATA_REFRESH_RUN_ID_SCOPE.MetadataRefresh,
                            artifactReason: payload.reason,
                            statsReason:
                                METADATA_STATS_RECOMPUTE_REASON.MetadataRefresh,
                            sourceJobId: job.jobId,
                            workClass: job.workClass,
                            traceId: job.traceId ?? job.jobId,
                            source: payload.source,
                        });
                        await publishMetadataImageRefreshes({
                            queue,
                            policy: imageCachePolicyResolver,
                            chainId: job.chainId,
                            updatedTokens: [updated],
                            workClass: job.workClass,
                            traceId: job.traceId ?? job.jobId,
                            source: payload.source,
                        });
                    }
                    return;
                }
                if (job.kind === DOMAIN_JOB_KIND.MetadataRefreshRange) {
                    await handleMetadataRefreshRange(
                        job as JobEnvelope<MetadataRefreshRangePayload>,
                    );
                }
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.metadataRefresh.consume",
            },
        );

        const stopMetadataStats = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.MetadataStats,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.MetadataStats,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<MetadataStatsRecomputePayload>) => {
                if (job.kind !== DOMAIN_JOB_KIND.MetadataStatsRecompute) return;
                await metadataStatsDomain.handleRecompute(job.payload);
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.metadataStats.consume",
            },
        );

        const stopTokenImageCache = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.TokenImageCache,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.TokenImageCache,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (
                job: JobEnvelope<
                    | TokenImageCacheRefreshTokenPayload
                    | TokenImageCacheRefreshCollectionPayload
                >,
            ) => {
                if (job.kind === TOKEN_IMAGE_CACHE_JOB_KIND.RefreshToken) {
                    await handleTokenImageCacheRefreshJob(
                        tokenImageCacheRecords,
                        tokenImageCache,
                        imageCachePolicyResolver,
                        job.payload as TokenImageCacheRefreshTokenPayload,
                    );
                    return;
                }
                if (job.kind === TOKEN_IMAGE_CACHE_JOB_KIND.RefreshCollection) {
                    await handleCollectionImageCacheRefreshJob(
                        queue,
                        tokenImageCacheRecords,
                        tokenImageCache,
                        imageCachePolicyResolver,
                        job.payload as TokenImageCacheRefreshCollectionPayload,
                        config.bootstrap.imageCacheBatchSize,
                        config.bootstrap.imageCacheConcurrency,
                        job.traceId ?? job.jobId,
                    );
                }
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.tokenImageCache.consume",
            },
        );

        const stopActivity = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.ActivityDomain,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.ActivityDomain,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<DomainSyncPayload>) => {
                if (job.kind !== DOMAIN_JOB_KIND.ActivitySync) return;
                await activityDomain.handleDomainSync(toDomainContext(job));
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.activityDomain.consume",
            },
        );
        const stopActivityUpsert = await runWorker(
            queue,
            {
                acceptGapWork: true,
                queue: QUEUE_NAMES.ActivityUpsert,
                consumerName: natsJobConsumerName(
                    QUEUE_NAMES.ActivityUpsert,
                    config.chainId,
                ),
                maxInFlight: 1,
                maxAttempts: 5,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
            },
            async (job: JobEnvelope<ActivityUpsertPayload>) => {
                if (
                    job.kind !== ACTIVITY_JOB_KIND.Upsert ||
                    job.chainId !== config.chainId ||
                    !job.payload ||
                    job.payload.chainId !== job.chainId
                )
                    throw new UnsupportedJob("Invalid activity upsert");
                await activityDomain.handleActivityUpsert(job.payload);
            },
            {
                workScope: rpcAllocation.workScope,
                apm: runtimeApm.apm,
                admission: syncJobAdmission,
                spanName: "worker.activityUpsert.consume",
            },
        );

        logger.info(RUNTIME_READY_MESSAGE.DomainWorker, {
            component: "IndexerDomainWorker",
            action: "main",
        });

        stopConsumers = async () => {
            await stopMakerRecovery();
            await stopOrderValidation();
            await stopMetadataPending();
            await stopOrders();
            for (const stop of stopMakerConsumers) await stop();
            for (const stop of stopIdConsumers) await stop();
            await stopOrderUpserts();
            await stopMetadata();
            await stopMetadataRefresh();
            await stopMetadataStats();
            await stopTokenImageCache();
            await stopActivity();
            await stopActivityUpsert();
            await stopQueueOutboxDrainer();
        };
    } catch (error) {
        if (stopping) return;
        logger.error("Domain worker startup failed", {
            component: "IndexerDomainWorker",
            action: "main",
            error: String(error),
        });
        process.exit(1);
    }
}

main();

async function connectDomainRpc(
    config: ReturnType<typeof loadConfig>,
    metrics: Metrics,
) {
    const rpcAllocation = await connectIndexerRpcBudget(config, {
        owner: false,
        metrics: config.metrics.enabled ? metrics : undefined,
    });
    const rpc = new ViemRpcProvider({
        endpoints: config.rpc.endpoints,
        logChunkSize: config.sync.logChunkSize,
        metrics: metrics,
        component: INDEXER_RPC_OBSERVABILITY_COMPONENT.DomainHttp,
        endpointIdPrefix: INDEXER_RPC_ENDPOINT_ID_PREFIX.DomainHttp,
        retryPolicy: config.rpc.retryPolicy,
        resilience: config.rpc.resilience,
        requestBudget: rpcAllocation.requestBudget,
    });
    const conduits = new SqliteConduitRegistry();
    const validateOrder = (order: Parameters<typeof validateSeaportOrder>[3]) =>
        validateSeaportOrder(rpc, conduits, config.seaport, order);
    const createValidationBatch = createSeaportValidationBatchFactory({
        chainId: config.chainId,
        wethAddress: config.tokens.wethAddress,
        rpc,
        conduits,
        conduitController: config.seaport.conduitController,
    });
    return {
        rpcAllocation,
        rpc,
        conduits,
        validateOrder,
        createValidationBatch,
    };
}

function deriveMetadataStatsReason(
    sourceJobId: string,
): MetadataStatsRecomputePayload["reason"] {
    if (sourceJobId.startsWith("sync:reorg:")) {
        return METADATA_STATS_RECOMPUTE_REASON.ReorgResync;
    }
    return METADATA_STATS_RECOMPUTE_REASON.MetadataSync;
}

function toDomainContext(
    job: JobEnvelope<DomainSyncPayload>,
): DomainSyncContext {
    return {
        chainId: job.chainId,
        collectionId: job.collectionId ?? null,
        fromBlock: job.payload.fromBlock,
        toBlock: job.payload.toBlock,
        mode: job.payload.mode,
        projection: job.payload.projection,
        sourceJobId: job.payload.sourceJobId,
        sourceKind: job.payload.sourceKind,
    };
}

async function handleTokenImageCacheRefreshJob(
    records: SqliteTokenImageCacheRecords,
    tokenImageCache: TokenImageCachePort,
    imageCachePolicyResolver: SqliteImageCachePolicyResolver,
    payload: TokenImageCacheRefreshTokenPayload,
): Promise<void> {
    const policy = imageCachePolicyResolver.getImageCachePolicyConfig(payload);
    if (!shouldProcessImageCachePayload(policy, payload)) {
        return;
    }
    const currentSource = records.getTokenImageSource(payload);
    if (currentSource?.sourceImageUrl !== payload.sourceImageUrl) {
        return;
    }

    const result = await tokenImageCache.cacheTokenImage({
        chainId: payload.chainId,
        collectionId: payload.collectionId,
        tokenId: payload.tokenId,
        sourceImageUrl: payload.sourceImageUrl,
        requestedMaxDimension: payload.requestedMaxDimension,
    });
    const stored = records.upsertTokenImageCache({
        chainId: payload.chainId,
        collectionId: payload.collectionId,
        tokenId: payload.tokenId,
        sourceImageUrl: payload.sourceImageUrl,
        requestedMaxDimension: payload.requestedMaxDimension,
        ...result,
    });
    if (!stored) {
        await tokenImageCache.deleteCachedTokenImage(result.relativePath);
    }
}

async function handleCollectionImageCacheRefreshJob(
    queue: QueuePort,
    records: SqliteTokenImageCacheRecords,
    tokenImageCache: TokenImageCachePort,
    imageCachePolicyResolver: SqliteImageCachePolicyResolver,
    payload: TokenImageCacheRefreshCollectionPayload,
    batchSize: number,
    concurrency: number,
    traceId: string,
): Promise<void> {
    const policy = imageCachePolicyResolver.getImageCachePolicyConfig(payload);
    if (!shouldProcessImageCachePayload(policy, payload)) {
        return;
    }

    const limit = Math.max(1, batchSize);
    const sources = records.listCollectionImageSources({
        chainId: payload.chainId,
        collectionId: payload.collectionId,
        cursorTokenId: payload.cursorTokenId,
        limit,
    });
    await mapWithConcurrency(
        sources,
        Math.max(1, concurrency),
        async (source) => {
            try {
                const result = await tokenImageCache.cacheTokenImage({
                    chainId: payload.chainId,
                    collectionId: payload.collectionId,
                    tokenId: source.tokenId,
                    sourceImageUrl: source.sourceImageUrl,
                    requestedMaxDimension: payload.requestedMaxDimension,
                });
                const stored = records.upsertTokenImageCache({
                    chainId: payload.chainId,
                    collectionId: payload.collectionId,
                    tokenId: source.tokenId,
                    sourceImageUrl: source.sourceImageUrl,
                    requestedMaxDimension: payload.requestedMaxDimension,
                    ...result,
                });
                if (!stored) {
                    await tokenImageCache.deleteCachedTokenImage(
                        result.relativePath,
                    );
                }
            } catch (error) {
                logger.warn("Token image cache refresh failed", {
                    component: "IndexerDomainWorker",
                    action: "handleCollectionImageCacheRefreshJob",
                    chainId: payload.chainId,
                    collectionId: payload.collectionId,
                    tokenId: source.tokenId,
                    error: String(error),
                });
            }
        },
    );

    if (sources.length < limit) {
        return;
    }
    const nextCursorTokenId = sources[sources.length - 1]?.tokenId ?? null;
    if (!nextCursorTokenId) {
        return;
    }

    const nextPayload: TokenImageCacheRefreshCollectionPayload = {
        ...payload,
        cursorTokenId: nextCursorTokenId,
    };
    const nextJob: JobEnvelope<TokenImageCacheRefreshCollectionPayload> = {
        jobId: buildTokenImageCacheRefreshCollectionJobId(nextPayload),
        kind: TOKEN_IMAGE_CACHE_JOB_KIND.RefreshCollection,
        queue: QUEUE_NAMES.TokenImageCache,
        payload: nextPayload,
        attempt: 0,
        scheduledAt: Date.now(),
        chainId: payload.chainId,
        collectionId: payload.collectionId,
        traceId,
    };
    await queue.publish(QUEUE_NAMES.TokenImageCache, nextJob);
}

function shouldProcessImageCachePayload(
    policy: ImageCachePolicyConfig,
    payload: {
        imageCacheMode: ImageCachePolicyConfig["imageCacheMode"];
        requestedMaxDimension: number | null;
    },
): boolean {
    return (
        isImageCachePolicyActive(policy) &&
        policy.imageCacheMode === payload.imageCacheMode &&
        policy.maxDimension === payload.requestedMaxDimension
    );
}
