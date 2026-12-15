import { SqliteNativeTokenRead } from "./infra/trading/sqlite-native-token-read.js";
import { resolveCollectionTraitMapper } from "./application/collection-extensions/index.js";
import { CollectionViewsUseCase } from "./application/use-cases/collections/collection-views.js";
import {
    requestTraitCatalogRebuild,
    getTraitCatalogRebuild,
} from "@artgod/shared/database/trait-catalog-rebuilds";
import { RUNTIME_READY_MESSAGE } from "@artgod/shared/runtime/readiness";
import { flushPendingLogReports } from "@artgod/shared/observability/log-reporting";
import { InspectBootstrapSampleUseCase } from "./application/use-cases/bootstrap/inspect-bootstrap-sample.js";
import {
    ACCEPTED_MUTATION_UNIT,
    readAcceptedResult,
} from "./infra/security/sqlite-accepted-operation.js";
import { CommandTargetResolver } from "./application/security/command-targets.js";
import { InstalledCommandExecutor } from "./application/security/installed-command-executor.js";
import { startBackendCommandPublisher } from "./infra/queue/backend-command-publisher.js";
import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { DEFAULT_PAGE_LIMIT } from "@artgod/shared/config/pagination";
import {
    getPublicCollectionScopes,
    isPublicDeployment,
    type PublicCollectionScope,
} from "@artgod/shared/config/deployment";
import { PublicMediaAdmission } from "./application/use-cases/collections/public-media-admission.js";
import { OpenSeaContractLookupClient } from "@artgod/shared/network/opensea-contract-lookup";
import { initRuntimeApm } from "@artgod/shared/observability/apm";
import {
    SqliteActivitiesReadModel,
    SqliteChainsReadModel,
    SqliteCollectionsReadModel,
} from "@artgod/shared/read-models";
import { CreateBootstrapRunUseCase } from "./application/use-cases/bootstrap/create-bootstrap-run.js";
import { StartPreparedCollectionBootstrapUseCase } from "./application/use-cases/bootstrap/start-prepared-collection-bootstrap.js";
import { ApplyBootstrapRunStepActionUseCase } from "./application/use-cases/bootstrap/apply-bootstrap-run-step-action.js";
import { GetBootstrapRunDetailUseCase } from "./application/use-cases/bootstrap/get-bootstrap-run-detail.js";
import { GetBootstrapStatusUseCase } from "./application/use-cases/bootstrap/get-bootstrap-status.js";
import { ListBootstrapRunsUseCase } from "./application/use-cases/bootstrap/list-bootstrap-runs.js";
import { ProbeCollectionContractUseCase } from "./application/use-cases/bootstrap/probe-collection-contract.js";
import { EstimateBootstrapImageCacheUseCase } from "./application/use-cases/bootstrap/estimate-bootstrap-image-cache.js";
import { ProbeOpenSeaCollectionSlugUseCase } from "./application/use-cases/bootstrap/probe-opensea-collection-slug.js";
import { OpenSeaCollectionIdentityVerifier } from "./application/open-sea/open-sea-collection-identity-verifier.js";
import { RetryBootstrapRunFailedTasksUseCase } from "./application/use-cases/bootstrap/retry-bootstrap-run-failed-tasks.js";
import { logger } from "@artgod/shared/utils";
import { GetDefaultChainUseCase } from "./application/use-cases/chains/get-default-chain.js";
import { GetRuntimeConfigUseCase } from "./application/use-cases/config/get-runtime-config.js";
import { GetCollectionActivityUseCase } from "./application/use-cases/activities/get-collection-activity.js";
import { GetActivityEventPreviewUseCase } from "./application/use-cases/activities/get-activity-event-preview.js";
import { GetTokenActivityUseCase } from "./application/use-cases/activities/get-token-activity.js";
import { GetCollectionCustomizationUseCase } from "./application/use-cases/collections/get-collection-customization.js";
import {
    CachedGetTokenPreview,
    type TokenPreviewWarmupPort,
} from "./application/use-cases/collections/cached-get-token-preview.js";
import {
    PublicCollectionDetailCache,
    PublicCollectionDetailCaches,
    type PublicCollectionDefaultMediaModePort,
    isCollectionDetailDefaultQueryCacheEligible,
} from "./application/use-cases/collections/cached-get-collection-detail.js";
import {
    GetCollectionDetailUseCase,
    type GetCollectionDetailInput,
    type GetCollectionDetailPort,
} from "./application/use-cases/collections/get-collection-detail.js";
import { GetCollectionHoldersUseCase } from "./application/use-cases/collections/get-collection-holders.js";
import { GetCollectionTraitCatalogUseCase } from "./application/use-cases/collections/get-collection-trait-catalog.js";
import { GetTokenDetailUseCase } from "./application/use-cases/collections/get-token-detail.js";
import { GetTokenCardUseCase } from "./application/use-cases/collections/get-token-card.js";
import { GetPriceHistoryUseCase } from "./application/use-cases/collections/get-price-history.js";
import { GetPriceChartContextUseCase } from "./application/use-cases/collections/get-price-chart-context.js";
import { SqlitePriceHistoryRead } from "./infra/collections/sqlite-price-history-read.js";
import { CachedPriceHistoryRead } from "./infra/collections/cached-price-history-read.js";
import { BLUR_BETH_ADDRESS } from "@artgod/shared/market-data/fills";
import { PRICE_HISTORY_CURRENCY_SYMBOL } from "@artgod/shared/types/price-history";
import {
    GetTokenPreviewUseCase,
    type GetTokenPreviewPort,
} from "./application/use-cases/collections/get-token-preview.js";
import { GetTokenUriUseCase } from "./application/use-cases/collections/get-token-uri.js";
import { PurgeCollectionUseCase } from "./application/use-cases/collections/purge-collection.js";
import { StartOpenSeaCollectionSyncUseCase } from "./application/use-cases/collections/start-opensea-collection-sync.js";
import { UpdateOpenSeaStreamIngestionUseCase } from "./application/use-cases/collections/update-opensea-stream-ingestion.js";
import { UpdateCollectionCustomizationUseCase } from "./application/use-cases/collections/update-collection-customization.js";
import { ListCollectionsUseCase } from "./application/use-cases/collections/list-collections.js";
import {
    GetSyncBackfillStateUseCase,
    type SyncBackfillReadPort,
    type ChainRefResolverPort,
    type ChainHeadPort,
} from "./application/use-cases/sync-backfill/get-sync-backfill-state.js";
import {
    CachedGetPublicBlockspace,
    PublicBlockspaceCaches,
    PUBLIC_BLOCKSPACE_CACHE_LIMITS,
} from "./application/use-cases/sync-backfill/cached-get-public-blockspace.js";
import { ScheduleSyncBackfillUseCase } from "./application/use-cases/sync-backfill/schedule-sync-backfill.js";
import { GetRuntimeHealthUseCase } from "./application/use-cases/health/get-runtime-health.js";
import { ResolveOwnerRefUseCase } from "./application/use-cases/owners/resolve-owner-ref.js";
import { ListCollectionBiddingBidBookUseCase } from "./application/use-cases/trading/list-collection-bidding-bid-book.js";
import { ListCollectionBiddingPriceTiersUseCase } from "./application/use-cases/trading/list-collection-bidding-price-tiers.js";
import { ListBiddingJobCeilingPrefillsUseCase } from "./application/use-cases/trading/list-bidding-job-ceiling-prefills.js";
import { GetTokenBiddingJobUseCase } from "./application/use-cases/trading/get-token-bidding-job.js";
import { GetTokenBiddingBidBookUseCase } from "./application/use-cases/trading/get-token-bidding-bid-book.js";
import { BiddingJobTargetLookupUseCase } from "./application/use-cases/trading/bidding-job-target-lookup.js";
import { UpsertTokenBiddingJobUseCase } from "./application/use-cases/trading/upsert-token-bidding-job.js";
import { UpsertTraitBiddingJobUseCase } from "./application/use-cases/trading/upsert-trait-bidding-job.js";
import { LookupBatchTokenBiddingJobsUseCase } from "./application/use-cases/trading/lookup-batch-token-bidding-jobs.js";
import { UpsertBatchTokenBiddingJobsUseCase } from "./application/use-cases/trading/upsert-batch-token-bidding-jobs.js";
import { UpsertCollectionBiddingJobUseCase } from "./application/use-cases/trading/upsert-collection-bidding-job.js";
import { UpsertCollectionBiddingPriceTierUseCase } from "./application/use-cases/trading/upsert-collection-bidding-price-tier.js";
import { UpdateCollectionBiddingSettingsUseCase } from "./application/use-cases/trading/update-collection-bidding-settings.js";
import { PreviewBiddingPriceTierReapplyUseCase } from "./application/use-cases/trading/preview-bidding-price-tier-reapply.js";
import { ApplyBiddingPriceTierReapplyUseCase } from "./application/use-cases/trading/apply-bidding-price-tier-reapply.js";
import { ArchiveBiddingJobUseCase } from "./application/use-cases/trading/archive-bidding-job.js";
import { ArchiveTokenBiddingJobUseCase } from "./application/use-cases/trading/archive-token-bidding-job.js";
import { ArchiveCollectionBiddingPriceTierUseCase } from "./application/use-cases/trading/archive-collection-bidding-price-tier.js";
import type { BackendConfig } from "./config.js";
import { loadBackendConfig } from "./config.js";
import { BiddingCompetitionPresetsUseCase } from "./application/use-cases/trading/bidding-competition-presets.js";
import { BiddingCompetitionPresetReapplyUseCase } from "./application/use-cases/trading/bidding-competition-preset-reapply.js";
import { SqliteBiddingCompetitionPresetsRepository } from "./infra/trading/sqlite-bidding-competition-presets-repository.js";
import { createApiApp } from "./http-app.js";
import {
    createNoopBackendHttpObservability,
    type BackendHttpObservability,
} from "./http/common/observability.js";
import { SqliteBootstrapCommandQueue } from "./infra/bootstrap/sqlite-bootstrap-command-queue.js";
import { MemoryQueryCache } from "./infra/cache/memory.js";
import { SqliteBootstrapRunsRepository } from "./infra/bootstrap/sqlite-bootstrap-runs.js";
import { OpenSeaCollectionSlugProbeAdapter } from "./infra/bootstrap/opensea-collection-slug-probe.js";
import { ViemBootstrapContractProbe } from "./infra/bootstrap/viem-bootstrap-contract-probe.js";
import { SharpBootstrapImageCacheEstimateAdapter } from "./infra/media/sharp-bootstrap-image-cache-estimate.js";
import { BuiltInCollectionExtensionResolver } from "./infra/collection-extensions/built-in-collection-extension-resolver.js";
import { ExtensionAwareCollectionCustomization } from "./infra/collections/extension-aware-collection-customization.js";
import { ExtensionAwareCollectionDetailRead } from "./infra/collections/extension-aware-collection-detail-read.js";
import { ExtensionActivityEventPreviewRead } from "./infra/collections/extension-activity-event-preview.js";
import { ExtensionAwareTokenUriRead } from "./infra/collections/extension-aware-token-uri-read.js";
import { SqliteCollectionPurgeRepository } from "./infra/collections/sqlite-collection-purge-repository.js";
import { SqliteOpenSeaCollectionSyncRepository } from "./infra/collections/sqlite-opensea-collection-sync-repository.js";
import { SqliteOpenSeaStreamIngestionRepository } from "./infra/collections/sqlite-opensea-stream-ingestion-repository.js";
import { SqliteCollectionSettingsRepository } from "./infra/collections/sqlite-collection-settings-repository.js";
import { SqliteCollectionCustomizationRecords } from "./infra/collections/sqlite-collection-customization-records.js";
import { SqliteCollectionExtensionRecords } from "./infra/collections/sqlite-collection-extension-records.js";
import { NatsRuntimeHealthAdapter } from "./infra/runtime-health/nats-runtime-health.js";
import {
    startSqliteHealthSampling,
    SqliteRuntimeHealthAdapter,
} from "./infra/runtime-health/sqlite-runtime-health.js";
import { ViemBackendRpcClient } from "./infra/rpc/viem-backend-rpc.js";
import { SqliteTokenImageCacheCommandQueue } from "./infra/media/sqlite-token-image-cache-command-queue.js";
import { SqliteTokenImageCacheMaintenance } from "./infra/media/sqlite-token-image-cache-maintenance.js";
import { SqliteSyncBackfillCommandQueue } from "./infra/sync-backfill/sqlite-sync-backfill-command-queue.js";
import { SqliteOpenSeaCommandQueue } from "./infra/offchain/sqlite-opensea-command-queue.js";
import { SqlitePublicBlockspaceCoverage } from "./infra/sync-backfill/sqlite-public-blockspace-coverage.js";
import { SqliteSyncBackfillRepository } from "./infra/sync-backfill/sqlite-sync-backfill-repository.js";
import { NatsTradingJobCommandSignalPublisher } from "./infra/trading/nats-trading-job-command-signals.js";
import { SqliteBiddingBidBookRepository } from "./infra/trading/sqlite-bidding-bid-book-repository.js";
import { SqliteBiddingJobCeilingPrefillsRead } from "./infra/trading/sqlite-bidding-job-ceiling-prefills-read.js";
import { SqliteBiddingJobsRepository } from "./infra/trading/sqlite-bidding-jobs-repository.js";
import { SqliteBiddingPriceTiersRepository } from "./infra/trading/sqlite-bidding-price-tiers-repository.js";
import {
    QUERY_CACHE_PROVIDERS,
    type QueryCachePort,
} from "./ports/query-cache.js";
import { initBackendMetrics } from "./observability/metrics.js";
import {
    initializeRuntimeSecurity,
    getRuntimeBootstrap,
    releaseRuntimeParentChannel,
} from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { CanonicalBiddingPolicyUseCase } from "./application/use-cases/trading/canonical-bidding-policy.js";
import { SqliteBiddingPolicy } from "./infra/security/sqlite-bidding-policy.js";
import { registerCanonicalBiddingPolicyRoutes } from "./http/handlers/trading/canonical-bidding-policy.js";
import { authorizeApplicationPort } from "./application/security/authorized-application.js";
import { NativeApplicationAuthority } from "./infra/security/native-application-authority.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export async function startBackendServer(
    config: BackendConfig,
): Promise<FastifyInstance> {
    // Authenticate startup before migrations or any local-state access.
    const bootstrap = getRuntimeBootstrap();
    setDbPath(config.dbPath);
    const migrationRunner = createMigrationRunner();
    await migrationRunner.runMigrations();

    const runtimeApm = await initRuntimeApm({
        enabled: config.apm.enabled,
        serviceNamespace: config.apm.serviceNamespace,
        chainId: config.defaultChainId,
        worker: "api",
        logComponent: "BackendApm",
        tracerName: "artgod.backend",
        spanProfiles: config.apm.spanProfiles,
        traces: config.apm.traces,
        profiles: config.apm.profiles,
    });
    const runtimeMetrics = await initBackendMetrics({
        enabled: config.metrics.enabled,
        host: config.metrics.host,
        port: config.metrics.port,
        chainId: config.defaultChainId,
        deploymentMode: config.deployment.mode,
    });

    let app: FastifyInstance | undefined;
    let commands: ReturnType<typeof startBackendCommandPublisher> | undefined;
    try {
        app = createBackendApp(config, {
            apm: runtimeApm.apm,
            metrics: runtimeMetrics.metrics,
            deploymentMode: config.deployment.mode,
        });
        let stopStorageHealth: (() => void) | undefined;
        app.addHook("onClose", async () => {
            stopStorageHealth?.();
            await commands?.stop();
            flushPendingLogReports();
            await runtimeMetrics.stop();
            await runtimeApm.stop();
        });
        commands = startBackendCommandPublisher(config);
        await app.listen({
            port: bootstrap
                ? Number(new URL(bootstrap.backend.url).port)
                : config.port,
            host: bootstrap
                ? new URL(bootstrap.backend.url).hostname
                : config.host,
        });
        stopStorageHealth = startSqliteHealthSampling(
            db.raw.name,
            runtimeMetrics.metrics,
        );
        return app;
    } catch (error) {
        if (app) await app.close();
        else {
            await commands?.stop();
            flushPendingLogReports();
            await runtimeMetrics.stop();
            await runtimeApm.stop();
        }
        throw error;
    }
}

export function createBackendApp(
    config: BackendConfig,
    observability?: BackendHttpObservability,
): FastifyInstance {
    const backendObservability =
        observability ??
        createNoopBackendHttpObservability(config.deployment.mode);
    const chainsReadModel = new SqliteChainsReadModel();
    const collectionsReadModel = new SqliteCollectionsReadModel(
        [ZERO_ADDRESS, config.wethAddress],
        backendObservability.apm,
        {
            ipfsGatewayOrigin: config.ipfs.gatewayOrigin,
        },
    );
    const activitiesReadModel = new SqliteActivitiesReadModel(
        backendObservability.apm,
    );
    const backendRpcClient = new ViemBackendRpcClient(
        config.rpc.endpoints,
        backendObservability.apm,
        backendObservability.metrics,
        {
            retryPolicy: config.rpc.retryPolicy,
            resilience: config.rpc.resilience,
        },
    );
    const collectionExtensionRecords = new SqliteCollectionExtensionRecords();
    const collectionCustomizationRecords =
        new SqliteCollectionCustomizationRecords();
    const extensionAwareCollectionsReadModel =
        new ExtensionAwareCollectionDetailRead(
            collectionsReadModel,
            collectionExtensionRecords,
            backendObservability.apm,
            backendRpcClient,
        );
    const extensionAwareCollectionCustomization =
        new ExtensionAwareCollectionCustomization(
            collectionExtensionRecords,
            collectionCustomizationRecords,
        );
    const extensionActivityEventPreviewRead =
        new ExtensionActivityEventPreviewRead(
            collectionExtensionRecords,
            backendRpcClient,
            backendObservability.apm,
        );
    const extensionAwareTokenUriRead = new ExtensionAwareTokenUriRead(
        collectionExtensionRecords,
        backendRpcClient,
    );
    const biddingJobsRepository = new SqliteBiddingJobsRepository();
    const biddingJobCeilingPrefillsRead =
        new SqliteBiddingJobCeilingPrefillsRead();
    const biddingBidBookRepository = new SqliteBiddingBidBookRepository(
        backendObservability.apm,
        {
            runtimeHeartbeatStaleMs: config.bidding.runtimeHeartbeat.staleMs,
            snapshotStaleMs: config.bidding.bidBookSnapshotStaleMs,
        },
    );
    const biddingPriceTiersRepository = new SqliteBiddingPriceTiersRepository();
    const collectionSettingsRepository =
        new SqliteCollectionSettingsRepository();
    const syncBackfillRepository = new SqliteSyncBackfillRepository(
        backendObservability.apm,
    );
    const syncBackfillCommandQueue = new SqliteSyncBackfillCommandQueue();
    const collectionPurgeRepository = new SqliteCollectionPurgeRepository();
    const openSeaCollectionSyncRepository =
        new SqliteOpenSeaCollectionSyncRepository();
    const openSeaStreamIngestionRepository =
        new SqliteOpenSeaStreamIngestionRepository();
    const tradingJobCommandSignalPublisher =
        new NatsTradingJobCommandSignalPublisher(
            config.natsUrl,
            config.natsStreamPrefix,
        );
    const bootstrapRunsRepository = new SqliteBootstrapRunsRepository();
    const bootstrapCommandQueue = new SqliteBootstrapCommandQueue();
    const openSeaCommandQueue = new SqliteOpenSeaCommandQueue();
    const tokenImageCacheCommandQueue = new SqliteTokenImageCacheCommandQueue();
    const tokenImageCacheMaintenance = new SqliteTokenImageCacheMaintenance(
        config.mediaCache.tokenImagesDir,
    );
    const builtInCollectionExtensionResolver =
        new BuiltInCollectionExtensionResolver();
    const bootstrapContractProbe = new ViemBootstrapContractProbe(
        backendRpcClient,
        config.ipfs.gatewayOrigin,
        config.httpFetch,
    );
    const bootstrapImageCacheEstimate =
        new SharpBootstrapImageCacheEstimateAdapter({
            ipfsGatewayOrigin: config.ipfs.gatewayOrigin,
            maxSourceBytes: config.bootstrap.imageCacheMaxSourceBytes,
            fetchResilience: config.httpFetch,
        });
    const openSeaCollectionSlugProbe = config.openseaApi
        ? new OpenSeaCollectionSlugProbeAdapter(
              new OpenSeaContractLookupClient(config.openseaApi),
              Math.min(
                  config.httpFetch.requestTimeoutMs,
                  RUNTIME_SECURITY.limits.upstreamHeaderTimeoutSeconds * 1000,
              ),
          )
        : null;
    const openSeaCollectionIdentityVerifier = openSeaCollectionSlugProbe
        ? new OpenSeaCollectionIdentityVerifier(openSeaCollectionSlugProbe)
        : null;
    const createBootstrapRunUseCase = new CreateBootstrapRunUseCase(
        config.defaultChainId,
        config.integrations.opensea,
        chainsReadModel,
        bootstrapRunsRepository,
        builtInCollectionExtensionResolver,
        extensionAwareCollectionCustomization,
        bootstrapCommandQueue,
        ACCEPTED_MUTATION_UNIT,
    );
    const startPreparedCollectionBootstrapUseCase =
        new StartPreparedCollectionBootstrapUseCase(
            config.defaultChainId,
            config.integrations.opensea,
            chainsReadModel,
            bootstrapRunsRepository,
            builtInCollectionExtensionResolver,
            extensionAwareCollectionCustomization,
            bootstrapCommandQueue,
            ACCEPTED_MUTATION_UNIT,
        );
    const probeCollectionContractUseCase = new ProbeCollectionContractUseCase(
        config.defaultChainId,
        chainsReadModel,
        bootstrapContractProbe,
        builtInCollectionExtensionResolver,
    );
    const inspectBootstrapSampleUseCase = new InspectBootstrapSampleUseCase(
        config.defaultChainId,
        chainsReadModel,
        bootstrapContractProbe,
        builtInCollectionExtensionResolver,
        config.ipfs.gatewayOrigin,
    );
    const estimateBootstrapImageCacheUseCase =
        new EstimateBootstrapImageCacheUseCase(
            config.defaultChainId,
            chainsReadModel,
            bootstrapImageCacheEstimate,
        );
    const probeOpenSeaCollectionSlugUseCase =
        new ProbeOpenSeaCollectionSlugUseCase(
            config.defaultChainId,
            config.integrations.opensea,
            chainsReadModel,
            openSeaCollectionIdentityVerifier,
        );
    const getBootstrapStatusUseCase = new GetBootstrapStatusUseCase(
        config.defaultChainId,
        chainsReadModel,
        bootstrapRunsRepository,
    );
    const listBootstrapRunsUseCase = new ListBootstrapRunsUseCase(
        config.defaultChainId,
        chainsReadModel,
        bootstrapRunsRepository,
    );
    const getBootstrapRunDetailUseCase = new GetBootstrapRunDetailUseCase(
        config.defaultChainId,
        config.integrations.opensea,
        chainsReadModel,
        bootstrapRunsRepository,
    );
    const retryBootstrapRunFailedTasksUseCase =
        new RetryBootstrapRunFailedTasksUseCase(
            config.defaultChainId,
            chainsReadModel,
            bootstrapRunsRepository,
            bootstrapCommandQueue,
            ACCEPTED_MUTATION_UNIT,
        );
    const applyBootstrapRunStepActionUseCase =
        new ApplyBootstrapRunStepActionUseCase(
            config.defaultChainId,
            chainsReadModel,
            bootstrapRunsRepository,
            bootstrapCommandQueue,
            ACCEPTED_MUTATION_UNIT,
        );
    const getDefaultChainUseCase = new GetDefaultChainUseCase(
        config.defaultChainId,
        chainsReadModel,
    );
    const getRuntimeConfigUseCase = new GetRuntimeConfigUseCase(
        config.integrations.opensea,
        config.blockExplorer,
        config.bidding.bidBookLiveRefresh,
        config.bidding.trustOpenSeaSignedZoneTraitOffers,
        config.deployment,
    );
    const listCollectionsUseCase = new ListCollectionsUseCase(
        config.defaultChainId,
        chainsReadModel,
        collectionsReadModel,
    );
    const getSyncBackfillStateUseCase = new GetSyncBackfillStateUseCase(
        config.defaultChainId,
        chainsReadModel,
        syncBackfillRepository,
        backendRpcClient,
        backendObservability.apm,
    );
    const publicGetSyncBackfillStateUseCase =
        maybeCreatePublicBlockspaceUseCase(
            config,
            syncBackfillRepository,
            chainsReadModel,
            backendRpcClient,
            backendObservability.apm,
        );
    const scheduleSyncBackfillUseCase = new ScheduleSyncBackfillUseCase(
        config.defaultChainId,
        config.sync.backfillBatchSize,
        chainsReadModel,
        syncBackfillRepository,
        syncBackfillCommandQueue,
        backendObservability.apm,
        ACCEPTED_MUTATION_UNIT,
    );
    const purgeCollectionUseCase = new PurgeCollectionUseCase(
        config.defaultChainId,
        chainsReadModel,
        collectionsReadModel,
        collectionPurgeRepository,
        tokenImageCacheMaintenance,
        ACCEPTED_MUTATION_UNIT,
    );
    const startOpenSeaCollectionSyncUseCase =
        new StartOpenSeaCollectionSyncUseCase(
            config.defaultChainId,
            config.integrations.opensea,
            chainsReadModel,
            openSeaCollectionSyncRepository,
            openSeaCommandQueue,
            openSeaCollectionIdentityVerifier,
            ACCEPTED_MUTATION_UNIT,
        );
    const updateOpenSeaStreamIngestionUseCase =
        new UpdateOpenSeaStreamIngestionUseCase(
            config.defaultChainId,
            chainsReadModel,
            openSeaStreamIngestionRepository,
        );
    const resolveOwnerRefUseCase = new ResolveOwnerRefUseCase(
        config.defaultChainId,
        chainsReadModel,
        backendRpcClient,
    );
    const getCollectionDetailUseCase = new GetCollectionDetailUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
        backendObservability.apm,
    );
    const priceHistoryRead = new SqlitePriceHistoryRead([
        {
            address: ZERO_ADDRESS,
            symbol: PRICE_HISTORY_CURRENCY_SYMBOL.Eth,
        },
        {
            address: config.wethAddress,
            symbol: PRICE_HISTORY_CURRENCY_SYMBOL.Weth,
        },
        ...(config.defaultChainId === 1
            ? [
                  {
                      address: BLUR_BETH_ADDRESS,
                      symbol: PRICE_HISTORY_CURRENCY_SYMBOL.Beth,
                  },
              ]
            : []),
    ]);
    const getPriceChartContextUseCase = new GetPriceChartContextUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
    );
    const getPriceHistoryUseCase = new GetPriceHistoryUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        isPublicDeployment(config.deployment.mode) &&
            config.queryCache.provider === QUERY_CACHE_PROVIDERS.Memory
            ? new CachedPriceHistoryRead(
                  priceHistoryRead,
                  new MemoryQueryCache({
                      maxEntries: getPublicCollectionScopes(config.deployment)
                          .length,
                  }),
                  config.queryCache.publicCollection.detailRefreshMs,
              )
            : priceHistoryRead,
    );
    const getCollectionTraitCatalogUseCase =
        new GetCollectionTraitCatalogUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            backendObservability.apm,
        );
    const getTokenPreviewUseCase = new GetTokenPreviewUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
    );
    const publicCollection = createPublicCollectionDefaultMediaModePort(
        config,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
    );
    const tokenPreview = maybeCreateCachedGetTokenPreviewPort(
        config,
        getTokenPreviewUseCase,
        publicCollection.requiresView,
    );
    const collectionDetail = maybeCreateCollectionDetailPort(
        config,
        getCollectionDetailUseCase,
        publicCollection,
        tokenPreview.warmup,
    );
    const getCollectionActivityUseCase = new GetCollectionActivityUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        activitiesReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
        backendObservability.apm,
    );
    const getActivityEventPreviewUseCase = new GetActivityEventPreviewUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionActivityEventPreviewRead,
    );
    const getCollectionCustomizationUseCase =
        new GetCollectionCustomizationUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            extensionAwareCollectionCustomization,
        );
    const getCollectionHoldersUseCase = new GetCollectionHoldersUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
    );
    const getTokenDetailUseCase = new GetTokenDetailUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
    );
    const getTokenCardUseCase = new GetTokenCardUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
    );
    const getTokenActivityUseCase = new GetTokenActivityUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        activitiesReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareCollectionCustomization,
    );
    const getTokenUriUseCase = new GetTokenUriUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        extensionAwareTokenUriRead,
    );
    const updateCollectionCustomizationUseCase =
        new UpdateCollectionCustomizationUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            extensionAwareCollectionCustomization,
            {
                deleteCollectionImageCache: (input) =>
                    tokenImageCacheMaintenance.enqueueCollectionImageCacheDeletion(
                        input,
                    ),
                publishCollectionImageCacheRefresh: (input) =>
                    tokenImageCacheCommandQueue.publishCollectionImageCacheRefresh(
                        input,
                    ),
            },
            ACCEPTED_MUTATION_UNIT,
        );
    const listCollectionBiddingBidBookUseCase =
        new ListCollectionBiddingBidBookUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            extensionAwareCollectionCustomization,
            biddingBidBookRepository,
            biddingPriceTiersRepository,
            backendObservability.apm,
        );
    const listCollectionBiddingPriceTiersUseCase =
        new ListCollectionBiddingPriceTiersUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingPriceTiersRepository,
            collectionSettingsRepository,
        );
    const listBiddingJobCeilingPrefillsUseCase =
        new ListBiddingJobCeilingPrefillsUseCase(
            config.defaultChainId,
            chainsReadModel,
            biddingJobCeilingPrefillsRead,
        );
    const nativeTokenRead = new SqliteNativeTokenRead(
        extensionAwareCollectionsReadModel,
    );
    const getTokenBiddingJobUseCase = new GetTokenBiddingJobUseCase(
        config.defaultChainId,
        chainsReadModel,
        nativeTokenRead,
        biddingJobsRepository,
    );
    const getTokenBiddingBidBookUseCase = new GetTokenBiddingBidBookUseCase(
        config.defaultChainId,
        chainsReadModel,
        nativeTokenRead,
        biddingBidBookRepository,
    );
    const biddingJobTargetLookupUseCase = new BiddingJobTargetLookupUseCase(
        config.defaultChainId,
        chainsReadModel,
        nativeTokenRead,
        biddingJobsRepository,
    );
    const upsertTokenBiddingJobUseCase = new UpsertTokenBiddingJobUseCase(
        config.defaultChainId,
        chainsReadModel,
        nativeTokenRead,
        biddingJobsRepository,
        biddingPriceTiersRepository,
        tradingJobCommandSignalPublisher,
        ACCEPTED_MUTATION_UNIT,
    );
    const upsertTraitBiddingJobUseCase = new UpsertTraitBiddingJobUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        collectionsReadModel,
        biddingJobsRepository,
        biddingPriceTiersRepository,
        tradingJobCommandSignalPublisher,
    );
    const upsertBatchTokenBiddingJobsUseCase =
        new UpsertBatchTokenBiddingJobsUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingBidBookRepository,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPublisher,
        );
    const lookupBatchTokenBiddingJobsUseCase =
        new LookupBatchTokenBiddingJobsUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingBidBookRepository,
            biddingJobsRepository,
        );
    const upsertCollectionBiddingJobUseCase =
        new UpsertCollectionBiddingJobUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPublisher,
        );
    const upsertCollectionBiddingPriceTierUseCase =
        new UpsertCollectionBiddingPriceTierUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingPriceTiersRepository,
        );
    const updateCollectionBiddingSettingsUseCase =
        new UpdateCollectionBiddingSettingsUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            collectionSettingsRepository,
        );
    const previewBiddingPriceTierReapplyUseCase =
        new PreviewBiddingPriceTierReapplyUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
        );
    const applyBiddingPriceTierReapplyUseCase =
        new ApplyBiddingPriceTierReapplyUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPublisher,
        );
    const archiveTokenBiddingJobUseCase = new ArchiveTokenBiddingJobUseCase(
        config.defaultChainId,
        chainsReadModel,
        nativeTokenRead,
        biddingJobsRepository,
        tradingJobCommandSignalPublisher,
        ACCEPTED_MUTATION_UNIT,
    );
    const archiveBiddingJobUseCase = new ArchiveBiddingJobUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        biddingJobsRepository,
        tradingJobCommandSignalPublisher,
    );
    const archiveCollectionBiddingPriceTierUseCase =
        new ArchiveCollectionBiddingPriceTierUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            biddingPriceTiersRepository,
        );
    const runtimeHealthUseCase = new GetRuntimeHealthUseCase(
        new SqliteRuntimeHealthAdapter(),
        new NatsRuntimeHealthAdapter(config.natsUrl),
        `${config.natsStreamPrefix}-jobs`,
    );
    const competitionPresetsRepository =
        new SqliteBiddingCompetitionPresetsRepository();
    const competitionPresetsUseCase = new BiddingCompetitionPresetsUseCase(
        config.defaultChainId,
        chainsReadModel,
        extensionAwareCollectionsReadModel,
        collectionsReadModel,
        collectionsReadModel,
        competitionPresetsRepository,
    );
    const competitionPresetReapplyUseCase =
        new BiddingCompetitionPresetReapplyUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            competitionPresetsRepository,
            biddingJobsRepository,
            collectionsReadModel,
            tradingJobCommandSignalPublisher,
        );
    const installedRuntime = getRuntimeBootstrap();
    const app = createApiApp(
        createBootstrapRunUseCase,
        startPreparedCollectionBootstrapUseCase,
        probeCollectionContractUseCase,
        inspectBootstrapSampleUseCase,
        estimateBootstrapImageCacheUseCase,
        probeOpenSeaCollectionSlugUseCase,
        listBootstrapRunsUseCase,
        getBootstrapRunDetailUseCase,
        getBootstrapStatusUseCase,
        retryBootstrapRunFailedTasksUseCase,
        applyBootstrapRunStepActionUseCase,
        getDefaultChainUseCase,
        getRuntimeConfigUseCase,
        listCollectionsUseCase,
        getSyncBackfillStateUseCase,
        scheduleSyncBackfillUseCase,
        purgeCollectionUseCase,
        startOpenSeaCollectionSyncUseCase,
        updateOpenSeaStreamIngestionUseCase,
        resolveOwnerRefUseCase,
        getCollectionActivityUseCase,
        getActivityEventPreviewUseCase,
        getTokenActivityUseCase,
        getCollectionCustomizationUseCase,
        getCollectionTraitCatalogUseCase,
        collectionDetail.port,
        getCollectionHoldersUseCase,
        getPriceHistoryUseCase,
        getPriceChartContextUseCase,
        getTokenCardUseCase,
        getTokenDetailUseCase,
        tokenPreview.port,
        getTokenUriUseCase,
        updateCollectionCustomizationUseCase,
        listCollectionBiddingBidBookUseCase,
        listCollectionBiddingPriceTiersUseCase,
        listBiddingJobCeilingPrefillsUseCase,
        getTokenBiddingJobUseCase,
        getTokenBiddingBidBookUseCase,
        biddingJobTargetLookupUseCase,
        upsertTokenBiddingJobUseCase,
        upsertTraitBiddingJobUseCase,
        lookupBatchTokenBiddingJobsUseCase,
        upsertBatchTokenBiddingJobsUseCase,
        upsertCollectionBiddingJobUseCase,
        upsertCollectionBiddingPriceTierUseCase,
        updateCollectionBiddingSettingsUseCase,
        previewBiddingPriceTierReapplyUseCase,
        applyBiddingPriceTierReapplyUseCase,
        archiveBiddingJobUseCase,
        archiveTokenBiddingJobUseCase,
        archiveCollectionBiddingPriceTierUseCase,
        runtimeHealthUseCase,
        config.mediaCache.tokenImagesDir,
        config.userlandUiDistDir,
        config.security,
        config.deployment,
        backendObservability,
        publicGetSyncBackfillStateUseCase,
        competitionPresetsUseCase,
        competitionPresetReapplyUseCase,
        new CollectionViewsUseCase(
            config.defaultChainId,
            chainsReadModel,
            extensionAwareCollectionsReadModel,
            { requestTraitCatalogRebuild, getTraitCatalogRebuild },
        ),
        isPublicDeployment(config.deployment.mode)
            ? new PublicMediaAdmission(
                  getPublicCollectionScopes(config.deployment),
                  config.defaultChainId,
                  chainsReadModel,
                  collectionsReadModel,
              )
            : null,
        installedRuntime
            ? new InstalledCommandExecutor(
                  new CommandTargetResolver(
                      config.defaultChainId,
                      chainsReadModel,
                      biddingJobsRepository,
                  ),
                  readAcceptedResult,
                  ACCEPTED_MUTATION_UNIT,
              )
            : undefined,
    );
    if (installedRuntime) {
        const policy = new CanonicalBiddingPolicyUseCase(
            new SqliteBiddingPolicy(),
            config.defaultChainId,
            installedRuntime.epoch,
        );
        registerCanonicalBiddingPolicyRoutes(
            app,
            policy,
            authorizeApplicationPort(
                policy,
                RUNTIME_SECURITY.scopes.biddingRead,
                new NativeApplicationAuthority(installedRuntime),
                "canonicalBiddingPolicy",
            ),
        );
    }
    collectionDetail.lifecycle?.start();
    app.addHook("preClose", async () => {
        await Promise.all([
            publicGetSyncBackfillStateUseCase?.stop(),
            collectionDetail.lifecycle?.stop(),
            tokenPreview.lifecycle?.stop(),
        ]);
    });
    app.addHook("onClose", async () => {
        await tradingJobCommandSignalPublisher.close();
    });
    return app;
}

function maybeCreatePublicBlockspaceUseCase(
    config: BackendConfig,
    port: SyncBackfillReadPort,
    chainRefResolverPort: ChainRefResolverPort,
    head: ChainHeadPort,
    apm: BackendHttpObservability["apm"],
): PublicBlockspaceCaches | null {
    if (
        !isPublicDeployment(config.deployment.mode) ||
        config.queryCache.provider === QUERY_CACHE_PROVIDERS.Disabled
    )
        return null;
    return new PublicBlockspaceCaches(
        getPublicCollectionScopes(config.deployment).map((scope) => ({
            scope,
            cache: new CachedGetPublicBlockspace(
                {
                    chainId: chainRefResolverPort.resolveChainRef(
                        scope.chainRef,
                        config.defaultChainId,
                    ).publicChainId,
                    collectionRef: scope.collectionRef,
                },
                config.queryCache.publicBlockspace.refreshMs,
                chainRefResolverPort,
                new SqlitePublicBlockspaceCoverage(config.dbPath, port, apm),
                head,
                () =>
                    new MemoryQueryCache({
                        maxEntries: PUBLIC_BLOCKSPACE_CACHE_LIMITS.maxResponses,
                    }),
                apm,
            ),
        })),
    );
}

function maybeCreateCollectionDetailPort(
    config: BackendConfig,
    port: GetCollectionDetailPort,
    defaultMediaModePort: PublicCollectionDefaultMediaModePort,
    tokenPreviewWarmupPort: TokenPreviewWarmupPort | null,
): {
    port: GetCollectionDetailPort;
    lifecycle: PublicCollectionDetailCaches | null;
} {
    if (
        !isPublicDeployment(config.deployment.mode) ||
        config.queryCache.provider === QUERY_CACHE_PROVIDERS.Disabled
    ) {
        return {
            port,
            lifecycle: null,
        };
    }

    const cachedPort = new PublicCollectionDetailCaches(
        port,
        getPublicCollectionScopes(config.deployment).map((scope) => ({
            scope,
            cache: new PublicCollectionDetailCache(
                port,
                defaultMediaModePort,
                tokenPreviewWarmupPort,
                {
                    defaultInput: createPublicCollectionDetailCacheInput(scope),
                    refreshMs:
                        config.queryCache.publicCollection.detailRefreshMs,
                    previewWarmRefreshMs:
                        config.queryCache.publicCollection.previewWarmRefreshMs,
                },
            ),
        })),
    );

    return {
        port: cachedPort,
        lifecycle: cachedPort,
    };
}

function maybeCreateCachedGetTokenPreviewPort(
    config: BackendConfig,
    port: GetTokenPreviewPort,
    requiresView: (scope: PublicCollectionScope) => boolean,
): {
    port: GetTokenPreviewPort;
    warmup: TokenPreviewWarmupPort | null;
    lifecycle: CachedGetTokenPreview | null;
} {
    const cache = createQueryCache(
        config.queryCache.provider,
        config.queryCache.tokenPreview.maxEntries,
    );
    if (!isPublicDeployment(config.deployment.mode) || !cache) {
        return {
            port,
            warmup: null,
            lifecycle: null,
        };
    }

    const cachedPort = new CachedGetTokenPreview(cache, port, {
        requiresView,
        freshMs: config.queryCache.tokenPreview.freshMs,
        staleMs: config.queryCache.tokenPreview.staleMs,
        warmupConcurrency: config.queryCache.tokenPreview.warmupConcurrency,
    });

    return {
        port: cachedPort,
        warmup: cachedPort,
        lifecycle: cachedPort,
    };
}

function createQueryCache(
    provider: BackendConfig["queryCache"]["provider"],
    maxEntries: number,
): QueryCachePort | null {
    if (provider === QUERY_CACHE_PROVIDERS.Disabled) {
        return null;
    }
    if (provider === QUERY_CACHE_PROVIDERS.Memory) {
        return new MemoryQueryCache({
            maxEntries,
        });
    }
    throw new Error(`Unsupported BACKEND_QUERY_CACHE_PROVIDER: ${provider}`);
}

function createPublicCollectionDefaultMediaModePort(
    config: BackendConfig,
    chainRefResolverPort: {
        resolveChainRef(
            chainRef: string | undefined,
            defaultPublicChainId: number,
        ): { publicChainId: number };
    },
    collectionDetailReadPort: {
        resolveCollectionRef(
            chainId: number,
            collectionRef: string,
        ): { collectionId: number; extensions?: { key: string }[] };
        getCollectionMediaState(params: {
            chainId: number;
            collectionId: number;
            mediaMode?: string;
        }): { defaultMode: string };
    },
) {
    const resolveCollection = (scope: PublicCollectionScope) => {
        const chain = chainRefResolverPort.resolveChainRef(
            scope.chainRef,
            config.defaultChainId,
        );
        const collection = collectionDetailReadPort.resolveCollectionRef(
            chain.publicChainId,
            scope.collectionRef,
        );
        return { chain, collection };
    };
    return {
        requiresView(scope: PublicCollectionScope): boolean {
            const { collection } = resolveCollection(scope);
            return Boolean(
                resolveCollectionTraitMapper(collection.extensions ?? []),
            );
        },
        getDefaultMediaMode(scope: PublicCollectionScope): string {
            const { chain, collection } = resolveCollection(scope);
            const media = collectionDetailReadPort.getCollectionMediaState({
                chainId: chain.publicChainId,
                collectionId: collection.collectionId,
            });
            return media.defaultMode;
        },
    };
}

function createPublicCollectionDetailCacheInput(scope: {
    chainRef: string;
    collectionRef: string;
}): GetCollectionDetailInput {
    const input = {
        chainRef: scope.chainRef,
        collectionRef: scope.collectionRef,
        tokenStatus: "listed",
        limit: DEFAULT_PAGE_LIMIT,
        traits: [],
        traitRanges: [],
    } satisfies GetCollectionDetailInput;

    if (!isCollectionDetailDefaultQueryCacheEligible(input)) {
        throw new Error("Invalid public collection detail cache input");
    }

    return input;
}

async function main() {
    await initializeRuntimeSecurity(RUNTIME_SECURITY.roles.backend);
    const config = loadBackendConfig(process.env);
    const app = await startBackendServer(config);
    const address = app.server.address();

    logger.info(RUNTIME_READY_MESSAGE.BackendApi, {
        component: "BackendApi",
        action: "startup",
        port:
            address && typeof address === "object" ? address.port : config.port,
        defaultChainId: config.defaultChainId,
    });

    const shutdown = () => {
        logger.info("Backend API shutting down", {
            component: "BackendApi",
            action: "shutdown",
        });
        void app
            .close()
            .finally(releaseRuntimeParentChannel)
            .catch((error) => {
                logger.error("Backend API shutdown failed", {
                    component: "BackendApi",
                    action: "shutdown",
                    error: String(error),
                });
                process.exitCode = 1;
            });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
}

if (isEntrypoint()) {
    main().catch((error) => {
        logger.error("Backend startup failed", {
            component: "BackendApi",
            action: "startup",
            error: String(error),
        });
        process.exit(1);
    });
}

function isEntrypoint(): boolean {
    if (!process.argv[1]) return false;
    return import.meta.url === pathToFileURL(process.argv[1]).href;
}
