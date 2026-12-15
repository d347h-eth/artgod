import type { CollectionViewsUseCase } from "./application/use-cases/collections/collection-views.js";
import { CollectionViewsHttpAdapter } from "./http/handlers/collections/collection-views.js";
import type { PublicMediaAdmissionPort } from "./application/use-cases/collections/public-media-admission.js";
import type { InspectBootstrapSampleUseCase } from "./application/use-cases/bootstrap/inspect-bootstrap-sample.js";
import { InspectBootstrapSampleHttpAdapter } from "./http/handlers/bootstrap/inspect-bootstrap-sample.js";
import { CATALOG_MUTATION_RESOURCE } from "./application/security/catalog-mutation-resources.js";
import { BIDDING_MUTATION_RESOURCE } from "./application/security/command-targets.js";
import type { InstalledCommandExecutor } from "./application/security/installed-command-executor.js";
import Fastify, { type FastifyInstance } from "fastify";
import {
    isPublicDeployment,
    getPublicCollectionScopes,
} from "@artgod/shared/config/deployment";
import { getRuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import {
    RUNTIME_SECURITY,
    type SessionScope,
} from "@artgod/shared/security/runtime-contract";
import { NativeApplicationAuthority } from "./infra/security/native-application-authority.js";
import {
    authorizeApplicationPort,
    type AuthorizedApplicationPort,
} from "./application/security/authorized-application.js";
import { registerRuntimeSecurity } from "./http/common/runtime-security.js";
import type { CreateBootstrapRunUseCase } from "./application/use-cases/bootstrap/create-bootstrap-run.js";
import type { StartPreparedCollectionBootstrapUseCase } from "./application/use-cases/bootstrap/start-prepared-collection-bootstrap.js";
import type { ApplyBootstrapRunStepActionUseCase } from "./application/use-cases/bootstrap/apply-bootstrap-run-step-action.js";
import type { GetBootstrapRunDetailUseCase } from "./application/use-cases/bootstrap/get-bootstrap-run-detail.js";
import type { GetBootstrapStatusUseCase } from "./application/use-cases/bootstrap/get-bootstrap-status.js";
import type { ListBootstrapRunsUseCase } from "./application/use-cases/bootstrap/list-bootstrap-runs.js";
import type { ProbeCollectionContractUseCase } from "./application/use-cases/bootstrap/probe-collection-contract.js";
import type { EstimateBootstrapImageCacheUseCase } from "./application/use-cases/bootstrap/estimate-bootstrap-image-cache.js";
import type { ProbeOpenSeaCollectionSlugUseCase } from "./application/use-cases/bootstrap/probe-opensea-collection-slug.js";
import type { RetryBootstrapRunFailedTasksUseCase } from "./application/use-cases/bootstrap/retry-bootstrap-run-failed-tasks.js";
import type { GetDefaultChainUseCase } from "./application/use-cases/chains/get-default-chain.js";
import type { GetRuntimeConfigUseCase } from "./application/use-cases/config/get-runtime-config.js";
import type { GetCollectionActivityUseCase } from "./application/use-cases/activities/get-collection-activity.js";
import type { GetActivityEventPreviewUseCase } from "./application/use-cases/activities/get-activity-event-preview.js";
import type { GetTokenActivityUseCase } from "./application/use-cases/activities/get-token-activity.js";
import type { GetCollectionCustomizationUseCase } from "./application/use-cases/collections/get-collection-customization.js";
import type { GetCollectionDetailPort } from "./application/use-cases/collections/get-collection-detail.js";
import type { GetCollectionHoldersUseCase } from "./application/use-cases/collections/get-collection-holders.js";
import type { GetCollectionTraitCatalogPort } from "./application/use-cases/collections/get-collection-trait-catalog.js";
import type { GetTokenDetailUseCase } from "./application/use-cases/collections/get-token-detail.js";
import type { GetTokenCardUseCase } from "./application/use-cases/collections/get-token-card.js";
import { GetTokenCardHttpAdapter } from "./http/handlers/collections/get-token-card.js";
import type { GetPriceHistoryPort } from "./application/use-cases/collections/get-price-history.js";
import { GetPriceHistoryHttpAdapter } from "./http/handlers/collections/get-price-history.js";
import type { GetPriceChartContextPort } from "./application/use-cases/collections/get-price-chart-context.js";
import { GetPriceChartContextHttpAdapter } from "./http/handlers/collections/get-price-chart-context.js";
import type { GetTokenPreviewPort } from "./application/use-cases/collections/get-token-preview.js";
import type { GetTokenUriUseCase } from "./application/use-cases/collections/get-token-uri.js";
import type { PurgeCollectionUseCase } from "./application/use-cases/collections/purge-collection.js";
import type { StartOpenSeaCollectionSyncUseCase } from "./application/use-cases/collections/start-opensea-collection-sync.js";
import type { UpdateOpenSeaStreamIngestionUseCase } from "./application/use-cases/collections/update-opensea-stream-ingestion.js";
import type { UpdateCollectionCustomizationUseCase } from "./application/use-cases/collections/update-collection-customization.js";
import type { ListCollectionsUseCase } from "./application/use-cases/collections/list-collections.js";
import type {
    GetSyncBackfillRangeSummaryInput,
    GetSyncBackfillRangeSummaryOutput,
    GetSyncBackfillStateInput,
    GetSyncBackfillStateOutput,
} from "./application/use-cases/sync-backfill/get-sync-backfill-state.js";
import type {
    ScheduleSyncBackfillInput,
    ScheduleSyncBackfillOutput,
} from "./application/use-cases/sync-backfill/schedule-sync-backfill.js";
import type { GetRuntimeHealthUseCase } from "./application/use-cases/health/get-runtime-health.js";
import type { ResolveOwnerRefUseCase } from "./application/use-cases/owners/resolve-owner-ref.js";
import type { ListCollectionBiddingBidBookUseCase } from "./application/use-cases/trading/list-collection-bidding-bid-book.js";
import type { ListCollectionBiddingPriceTiersUseCase } from "./application/use-cases/trading/list-collection-bidding-price-tiers.js";
import type { ListBiddingJobCeilingPrefillsUseCase } from "./application/use-cases/trading/list-bidding-job-ceiling-prefills.js";
import type { GetTokenBiddingJobUseCase } from "./application/use-cases/trading/get-token-bidding-job.js";
import type { GetTokenBiddingBidBookUseCase } from "./application/use-cases/trading/get-token-bidding-bid-book.js";
import type { BiddingJobTargetLookupUseCase } from "./application/use-cases/trading/bidding-job-target-lookup.js";
import type { UpsertTokenBiddingJobUseCase } from "./application/use-cases/trading/upsert-token-bidding-job.js";
import type { UpsertTraitBiddingJobUseCase } from "./application/use-cases/trading/upsert-trait-bidding-job.js";
import type { LookupBatchTokenBiddingJobsUseCase } from "./application/use-cases/trading/lookup-batch-token-bidding-jobs.js";
import type { UpsertBatchTokenBiddingJobsUseCase } from "./application/use-cases/trading/upsert-batch-token-bidding-jobs.js";
import type { UpsertCollectionBiddingJobUseCase } from "./application/use-cases/trading/upsert-collection-bidding-job.js";
import type { UpsertCollectionBiddingPriceTierUseCase } from "./application/use-cases/trading/upsert-collection-bidding-price-tier.js";
import type { UpdateCollectionBiddingSettingsUseCase } from "./application/use-cases/trading/update-collection-bidding-settings.js";
import type { PreviewBiddingPriceTierReapplyUseCase } from "./application/use-cases/trading/preview-bidding-price-tier-reapply.js";
import type { ApplyBiddingPriceTierReapplyUseCase } from "./application/use-cases/trading/apply-bidding-price-tier-reapply.js";
import type { ArchiveBiddingJobUseCase } from "./application/use-cases/trading/archive-bidding-job.js";
import type { ArchiveTokenBiddingJobUseCase } from "./application/use-cases/trading/archive-token-bidding-job.js";
import type { ArchiveCollectionBiddingPriceTierUseCase } from "./application/use-cases/trading/archive-collection-bidding-price-tier.js";
import { CreateBootstrapRunHttpAdapter } from "./http/handlers/bootstrap/create-bootstrap-run.js";
import { ApplyBootstrapRunStepActionHttpAdapter } from "./http/handlers/bootstrap/apply-bootstrap-run-step-action.js";
import { GetBootstrapRunDetailHttpAdapter } from "./http/handlers/bootstrap/get-bootstrap-run-detail.js";
import { GetBootstrapStatusHttpAdapter } from "./http/handlers/bootstrap/get-bootstrap-status.js";
import { ListBootstrapRunsHttpAdapter } from "./http/handlers/bootstrap/list-bootstrap-runs.js";
import { ProbeCollectionContractHttpAdapter } from "./http/handlers/bootstrap/probe-collection-contract.js";
import { EstimateBootstrapImageCacheHttpAdapter } from "./http/handlers/bootstrap/estimate-bootstrap-image-cache.js";
import { ProbeOpenSeaCollectionSlugHttpAdapter } from "./http/handlers/bootstrap/probe-opensea-collection-slug.js";
import { RetryBootstrapRunFailedTasksHttpAdapter } from "./http/handlers/bootstrap/retry-bootstrap-run-failed-tasks.js";
import { GetDefaultChainHttpAdapter } from "./http/handlers/chains/get-default-chain.js";
import { GetRuntimeConfigHttpAdapter } from "./http/handlers/config/get-runtime-config.js";
import { GetCollectionActivityHttpAdapter } from "./http/handlers/activities/get-collection-activity.js";
import { GetActivityEventPreviewHttpAdapter } from "./http/handlers/activities/get-activity-event-preview.js";
import { GetTokenActivityHttpAdapter } from "./http/handlers/activities/get-token-activity.js";
import { GetCollectionCustomizationHttpAdapter } from "./http/handlers/collections/get-collection-customization.js";
import { GetCollectionDetailHttpAdapter } from "./http/handlers/collections/get-collection-detail.js";
import { GetCollectionHoldersHttpAdapter } from "./http/handlers/collections/get-collection-holders.js";
import { GetCollectionTraitCatalogHttpAdapter } from "./http/handlers/collections/get-collection-trait-catalog.js";
import { GetTokenDetailHttpAdapter } from "./http/handlers/collections/get-token-detail.js";
import { GetTokenPreviewHttpAdapter } from "./http/handlers/collections/get-token-preview.js";
import { GetTokenUriHttpAdapter } from "./http/handlers/collections/get-token-uri.js";
import { PurgeCollectionHttpAdapter } from "./http/handlers/collections/purge-collection.js";
import { ProbeCollectionOpenSeaSlugHttpAdapter } from "./http/handlers/collections/probe-collection-opensea-slug.js";
import { StartCollectionBootstrapHttpAdapter } from "./http/handlers/collections/start-collection-bootstrap.js";
import { StartCollectionOpenSeaSyncHttpAdapter } from "./http/handlers/collections/start-collection-opensea-sync.js";
import { UpdateCollectionOpenSeaStreamIngestionHttpAdapter } from "./http/handlers/collections/update-collection-opensea-stream-ingestion.js";
import { UpdateCollectionCustomizationHttpAdapter } from "./http/handlers/collections/update-collection-customization.js";
import { ListCollectionsHttpAdapter } from "./http/handlers/collections/list-collections.js";
import { GetBlockspaceRangeSummaryHttpAdapter } from "./http/handlers/blockspace/get-blockspace-range-summary.js";
import { GetBlockspaceStateHttpAdapter } from "./http/handlers/blockspace/get-blockspace-state.js";
import { ScheduleBlockspaceBackfillHttpAdapter } from "./http/handlers/blockspace/schedule-blockspace-backfill.js";
import { GetRuntimeHealthHttpAdapter } from "./http/handlers/health/get-runtime-health.js";
import { ResolveOwnerRefHttpAdapter } from "./http/handlers/owners/resolve-owner-ref.js";
import { ListCollectionBiddingBidBookHttpAdapter } from "./http/handlers/trading/list-collection-bidding-bid-book.js";
import { ListCollectionBiddingPriceTiersHttpAdapter } from "./http/handlers/trading/list-collection-bidding-price-tiers.js";
import { ListBiddingJobCeilingPrefillsHttpAdapter } from "./http/handlers/trading/list-bidding-job-ceiling-prefills.js";
import { GetTokenBiddingJobHttpAdapter } from "./http/handlers/trading/get-token-bidding-job.js";
import { GetTokenBiddingBidBookHttpAdapter } from "./http/handlers/trading/get-token-bidding-bid-book.js";
import { LookupBiddingJobTargetHttpAdapter } from "./http/handlers/trading/lookup-bidding-job-target.js";
import { UpsertTokenBiddingJobHttpAdapter } from "./http/handlers/trading/upsert-token-bidding-job.js";
import { UpsertTraitBiddingJobHttpAdapter } from "./http/handlers/trading/upsert-trait-bidding-job.js";
import { LookupBatchTokenBiddingJobsHttpAdapter } from "./http/handlers/trading/lookup-batch-token-bidding-jobs.js";
import { UpsertBatchTokenBiddingJobsHttpAdapter } from "./http/handlers/trading/upsert-batch-token-bidding-jobs.js";
import { UpsertCollectionBiddingJobHttpAdapter } from "./http/handlers/trading/upsert-collection-bidding-job.js";
import { UpsertCollectionBiddingPriceTierHttpAdapter } from "./http/handlers/trading/upsert-collection-bidding-price-tier.js";
import { UpdateCollectionBiddingSettingsHttpAdapter } from "./http/handlers/trading/update-collection-bidding-settings.js";
import { PreviewBiddingPriceTierReapplyHttpAdapter } from "./http/handlers/trading/preview-bidding-price-tier-reapply.js";
import { ApplyBiddingPriceTierReapplyHttpAdapter } from "./http/handlers/trading/apply-bidding-price-tier-reapply.js";
import { ArchiveBiddingJobHttpAdapter } from "./http/handlers/trading/archive-bidding-job.js";
import { ArchiveTokenBiddingJobHttpAdapter } from "./http/handlers/trading/archive-token-bidding-job.js";
import { ArchiveCollectionBiddingPriceTierHttpAdapter } from "./http/handlers/trading/archive-collection-bidding-price-tier.js";
import { createCommonHttpHandlers } from "./http/common/handlers.js";
import { registerApiErrorHandlers } from "./http/common/error-handlers.js";
import { registerApiResponseHeaders } from "./http/common/response-headers.js";
import {
    createIssueCsrfTokenHandler,
    registerApiSecurityHooks,
} from "./http/common/security.js";
import {
    createNoopBackendHttpObservability,
    registerBackendHttpObservabilityHooks,
    type BackendHttpObservability,
} from "./http/common/observability.js";
import { registerUserlandStaticRoutes } from "./http/common/userland-static.js";
import { registerTokenImageCacheStaticRoutes } from "./http/common/token-image-cache-static.js";
import {
    BiddingCompetitionPresetsHttpAdapter,
    type BiddingCompetitionPresetsPort,
} from "./http/handlers/trading/bidding-competition-presets.js";
import {
    BiddingCompetitionPresetReapplyHttpAdapter,
    type BiddingCompetitionPresetReapplyPort,
} from "./http/handlers/trading/bidding-competition-preset-reapply.js";
import { registerApiRoutes } from "./http-routes.js";
import type {
    BackendDeploymentConfig,
    BackendSecurityConfig,
} from "./config.js";

type MaybePromise<T> = T | Promise<T>;

type GetSyncBackfillStatePort = {
    getState(
        input: GetSyncBackfillStateInput,
    ): MaybePromise<GetSyncBackfillStateOutput>;
    getRangeSummary(
        input: GetSyncBackfillRangeSummaryInput,
    ): MaybePromise<GetSyncBackfillRangeSummaryOutput>;
};

type ScheduleSyncBackfillPort = {
    scheduleBackfill(
        input: ScheduleSyncBackfillInput,
    ): MaybePromise<ScheduleSyncBackfillOutput>;
};

export function createApiApp(
    createBootstrapRunUseCase: CreateBootstrapRunUseCase,
    startPreparedCollectionBootstrapUseCase: StartPreparedCollectionBootstrapUseCase,
    probeCollectionContractUseCase: ProbeCollectionContractUseCase,
    inspectBootstrapSampleUseCase: InspectBootstrapSampleUseCase,
    estimateBootstrapImageCacheUseCase: EstimateBootstrapImageCacheUseCase,
    probeOpenSeaCollectionSlugUseCase: ProbeOpenSeaCollectionSlugUseCase,
    listBootstrapRunsUseCase: ListBootstrapRunsUseCase,
    getBootstrapRunDetailUseCase: GetBootstrapRunDetailUseCase,
    getBootstrapStatusUseCase: GetBootstrapStatusUseCase,
    retryBootstrapRunFailedTasksUseCase: RetryBootstrapRunFailedTasksUseCase,
    applyBootstrapRunStepActionUseCase: ApplyBootstrapRunStepActionUseCase,
    getDefaultChainUseCase: GetDefaultChainUseCase,
    getRuntimeConfigUseCase: GetRuntimeConfigUseCase,
    listCollectionsUseCase: ListCollectionsUseCase,
    getSyncBackfillStateUseCase: GetSyncBackfillStatePort,
    scheduleSyncBackfillUseCase: ScheduleSyncBackfillPort,
    purgeCollectionUseCase: PurgeCollectionUseCase,
    startOpenSeaCollectionSyncUseCase: StartOpenSeaCollectionSyncUseCase,
    updateOpenSeaStreamIngestionUseCase: UpdateOpenSeaStreamIngestionUseCase,
    resolveOwnerRefUseCase: ResolveOwnerRefUseCase,
    getCollectionActivityUseCase: GetCollectionActivityUseCase,
    getActivityEventPreviewUseCase: GetActivityEventPreviewUseCase,
    getTokenActivityUseCase: GetTokenActivityUseCase,
    getCollectionCustomizationUseCase: GetCollectionCustomizationUseCase,
    getCollectionTraitCatalogUseCase: GetCollectionTraitCatalogPort,
    getCollectionDetailUseCase: GetCollectionDetailPort,
    getCollectionHoldersUseCase: GetCollectionHoldersUseCase,
    getPriceHistoryUseCase: GetPriceHistoryPort,
    getPriceChartContextUseCase: GetPriceChartContextPort,
    getTokenCardUseCase: GetTokenCardUseCase,
    getTokenDetailUseCase: GetTokenDetailUseCase,
    getTokenPreviewUseCase: GetTokenPreviewPort,
    getTokenUriUseCase: GetTokenUriUseCase,
    updateCollectionCustomizationUseCase: UpdateCollectionCustomizationUseCase,
    listCollectionBiddingBidBookUseCase: ListCollectionBiddingBidBookUseCase,
    listCollectionBiddingPriceTiersUseCase: ListCollectionBiddingPriceTiersUseCase,
    listBiddingJobCeilingPrefillsUseCase: ListBiddingJobCeilingPrefillsUseCase,
    getTokenBiddingJobUseCase: GetTokenBiddingJobUseCase,
    getTokenBiddingBidBookUseCase: GetTokenBiddingBidBookUseCase,
    biddingJobTargetLookupUseCase: BiddingJobTargetLookupUseCase,
    upsertTokenBiddingJobUseCase: UpsertTokenBiddingJobUseCase,
    upsertTraitBiddingJobUseCase: UpsertTraitBiddingJobUseCase,
    lookupBatchTokenBiddingJobsUseCase: LookupBatchTokenBiddingJobsUseCase,
    upsertBatchTokenBiddingJobsUseCase: UpsertBatchTokenBiddingJobsUseCase,
    upsertCollectionBiddingJobUseCase: UpsertCollectionBiddingJobUseCase,
    upsertCollectionBiddingPriceTierUseCase: UpsertCollectionBiddingPriceTierUseCase,
    updateCollectionBiddingSettingsUseCase: UpdateCollectionBiddingSettingsUseCase,
    previewBiddingPriceTierReapplyUseCase: PreviewBiddingPriceTierReapplyUseCase,
    applyBiddingPriceTierReapplyUseCase: ApplyBiddingPriceTierReapplyUseCase,
    archiveBiddingJobUseCase: ArchiveBiddingJobUseCase,
    archiveTokenBiddingJobUseCase: ArchiveTokenBiddingJobUseCase,
    archiveCollectionBiddingPriceTierUseCase: ArchiveCollectionBiddingPriceTierUseCase,
    getRuntimeHealthUseCase: GetRuntimeHealthUseCase,
    tokenImageCacheDir: string,
    userlandUiDistDir: string | null,
    securityConfig: BackendSecurityConfig,
    deploymentConfig: BackendDeploymentConfig,
    observability: BackendHttpObservability = createNoopBackendHttpObservability(
        deploymentConfig.mode,
    ),
    publicGetSyncBackfillStateUseCase: GetSyncBackfillStatePort | null = null,
    competitionPresetsPort: BiddingCompetitionPresetsPort | null = null,
    competitionPresetReapplyPort: BiddingCompetitionPresetReapplyPort | null = null,
    collectionViews: CollectionViewsUseCase | null = null,
    publicMediaAdmission: PublicMediaAdmissionPort | null = null,
    commands?: InstalledCommandExecutor,
): FastifyInstance {
    const isPublic = isPublicDeployment(deploymentConfig.mode);
    const includePrivateBiddingContext = !isPublic;

    const bootstrap = getRuntimeBootstrap();
    if (bootstrap) {
        securityConfig = {
            allowedHosts: [new URL(bootstrap.userlandOrigin).hostname],
            allowedOrigins: [bootstrap.userlandOrigin],
            csrfCookieSecure: true,
        };
    }
    const authority = bootstrap
        ? new NativeApplicationAuthority(bootstrap)
        : undefined;
    if (bootstrap && !bootstrap.tls.server)
        throw new Error("Backend requires its generation server identity");
    const app = Fastify({
        logger: false,
        ...(bootstrap
            ? {
                  https: {
                      ca: bootstrap.tls.caPem,
                      cert: bootstrap.tls.server!.certificatePem,
                      key: bootstrap.tls.server!.privateKeyPem,
                      requestCert: true,
                      rejectUnauthorized: true,
                      minVersion: "TLSv1.3" as const,
                  },
              }
            : {}),
    }) as unknown as FastifyInstance;
    if (bootstrap && authority) {
        if (!commands)
            throw new Error("Installed Backend requires command recovery");
        registerRuntimeSecurity(app, bootstrap, authority);
    }

    // Every port handed to an inbound adapter receives the same authority wrapper.
    function secure<T extends object>(
        port: T,
        scope: SessionScope,
        resource: string,
        write?: "atomic" | "useCase",
    ): T | AuthorizedApplicationPort<T> {
        if (!authority) return port;
        return authorizeApplicationPort(
            port,
            scope,
            authority,
            resource,
            write
                ? (operation, input) =>
                      commands!.execute(
                          operation,
                          resource,
                          input,
                          write === "atomic",
                      )
                : undefined,
        );
    }

    const commonHandlers = createCommonHttpHandlers();
    const createBootstrapRunAdapter = new CreateBootstrapRunHttpAdapter(
        secure(
            createBootstrapRunUseCase,
            RUNTIME_SECURITY.scopes.catalogConfigure,
            CATALOG_MUTATION_RESOURCE.createBootstrap,
            "useCase",
        ),
    );
    const startCollectionBootstrapAdapter =
        new StartCollectionBootstrapHttpAdapter(
            secure(
                startPreparedCollectionBootstrapUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.startBootstrap,
                "useCase",
            ),
        );
    const probeCollectionContractAdapter =
        new ProbeCollectionContractHttpAdapter(
            secure(
                probeCollectionContractUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "probeCollectionContractUseCase",
            ),
        );
    const inspectBootstrapSampleAdapter = new InspectBootstrapSampleHttpAdapter(
        secure(
            inspectBootstrapSampleUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "inspectBootstrapSampleUseCase",
        ),
    );
    const estimateBootstrapImageCacheAdapter =
        new EstimateBootstrapImageCacheHttpAdapter(
            secure(
                estimateBootstrapImageCacheUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "estimateBootstrapImageCacheUseCase",
            ),
        );
    const probeOpenSeaCollectionSlugAdapter =
        new ProbeOpenSeaCollectionSlugHttpAdapter(
            secure(
                probeOpenSeaCollectionSlugUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "probeOpenSeaCollectionSlugUseCase",
            ),
        );
    const listBootstrapRunsAdapter = new ListBootstrapRunsHttpAdapter(
        secure(
            listBootstrapRunsUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "listBootstrapRunsUseCase",
        ),
    );
    const getBootstrapRunDetailAdapter = new GetBootstrapRunDetailHttpAdapter(
        secure(
            getBootstrapRunDetailUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getBootstrapRunDetailUseCase",
        ),
    );
    const getBootstrapStatusAdapter = new GetBootstrapStatusHttpAdapter(
        secure(
            getBootstrapStatusUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getBootstrapStatusUseCase",
        ),
    );
    const retryBootstrapRunFailedTasksAdapter =
        new RetryBootstrapRunFailedTasksHttpAdapter(
            secure(
                retryBootstrapRunFailedTasksUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.retryBootstrap,
                "useCase",
            ),
        );
    const applyBootstrapRunStepActionAdapter =
        new ApplyBootstrapRunStepActionHttpAdapter(
            secure(
                applyBootstrapRunStepActionUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.bootstrapStep,
                "useCase",
            ),
        );
    const getDefaultChainAdapter = new GetDefaultChainHttpAdapter(
        secure(
            getDefaultChainUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getDefaultChainUseCase",
        ),
    );
    const getRuntimeConfigAdapter = new GetRuntimeConfigHttpAdapter(
        secure(
            getRuntimeConfigUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getRuntimeConfigUseCase",
        ),
    );
    const listCollectionsAdapter = new ListCollectionsHttpAdapter(
        secure(
            listCollectionsUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "listCollectionsUseCase",
        ),
    );
    const probeCollectionOpenSeaSlugAdapter =
        new ProbeCollectionOpenSeaSlugHttpAdapter(
            secure(
                startOpenSeaCollectionSyncUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.openSeaSync,
            ),
        );
    const startCollectionOpenSeaSyncAdapter =
        new StartCollectionOpenSeaSyncHttpAdapter(
            secure(
                startOpenSeaCollectionSyncUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.openSeaSync,
                "useCase",
            ),
        );
    const updateCollectionOpenSeaStreamIngestionAdapter =
        new UpdateCollectionOpenSeaStreamIngestionHttpAdapter(
            secure(
                updateOpenSeaStreamIngestionUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.streamIngestion,
                "atomic",
            ),
        );
    const getBlockspaceStateAdapter = new GetBlockspaceStateHttpAdapter(
        secure(
            getSyncBackfillStateUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getSyncBackfillStateUseCase",
        ),
    );
    const getBlockspaceRangeSummaryAdapter =
        new GetBlockspaceRangeSummaryHttpAdapter(
            secure(
                getSyncBackfillStateUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "getSyncBackfillStateUseCase",
            ),
        );
    const publicCollectionRef =
        deploymentConfig.publicCollectionScope?.collectionRef ?? null;
    const publicBlockspaceStatePort =
        publicGetSyncBackfillStateUseCase ?? getSyncBackfillStateUseCase;
    const publicGetBlockspaceStateAdapter = isPublic
        ? new GetBlockspaceStateHttpAdapter(
              secure(
                  publicBlockspaceStatePort,
                  RUNTIME_SECURITY.scopes.catalogRead,
                  "publicBlockspaceStatePort",
              ),
              publicCollectionRef,
              "selected",
          )
        : null;
    const publicGetBlockspaceRangeSummaryAdapter = isPublic
        ? new GetBlockspaceRangeSummaryHttpAdapter(
              secure(
                  publicBlockspaceStatePort,
                  RUNTIME_SECURITY.scopes.catalogRead,
                  "publicBlockspaceStatePort",
              ),
              publicCollectionRef,
          )
        : null;
    const scheduleBlockspaceBackfillAdapter =
        new ScheduleBlockspaceBackfillHttpAdapter(
            secure(
                scheduleSyncBackfillUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.backfill,
                "useCase",
            ),
        );
    const purgeCollectionAdapter = new PurgeCollectionHttpAdapter(
        secure(
            purgeCollectionUseCase,
            RUNTIME_SECURITY.scopes.catalogConfigure,
            CATALOG_MUTATION_RESOURCE.purge,
            "useCase",
        ),
    );
    const resolveOwnerRefAdapter = new ResolveOwnerRefHttpAdapter(
        secure(
            resolveOwnerRefUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "resolveOwnerRefUseCase",
        ),
    );
    const getCollectionActivityAdapter = new GetCollectionActivityHttpAdapter(
        secure(
            getCollectionActivityUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getCollectionActivityUseCase",
        ),
    );
    const getActivityEventPreviewAdapter =
        new GetActivityEventPreviewHttpAdapter(
            secure(
                getActivityEventPreviewUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "getActivityEventPreviewUseCase",
            ),
        );
    const getTokenActivityAdapter = new GetTokenActivityHttpAdapter(
        secure(
            getTokenActivityUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getTokenActivityUseCase",
        ),
    );
    const getCollectionCustomizationAdapter =
        new GetCollectionCustomizationHttpAdapter(
            secure(
                getCollectionCustomizationUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "getCollectionCustomizationUseCase",
            ),
        );
    const getCollectionTraitCatalogAdapter =
        new GetCollectionTraitCatalogHttpAdapter(
            secure(
                getCollectionTraitCatalogUseCase,
                RUNTIME_SECURITY.scopes.catalogRead,
                "getCollectionTraitCatalogUseCase",
            ),
        );
    const getCollectionDetailAdapter = new GetCollectionDetailHttpAdapter(
        secure(
            getCollectionDetailUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getCollectionDetailUseCase",
        ),
    );
    const getCollectionHoldersAdapter = new GetCollectionHoldersHttpAdapter(
        secure(
            getCollectionHoldersUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getCollectionHoldersUseCase",
        ),
    );
    const getTokenDetailAdapter = new GetTokenDetailHttpAdapter(
        secure(
            getTokenDetailUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getTokenDetailUseCase",
        ),
    );
    const getTokenCardAdapter = new GetTokenCardHttpAdapter(
        secure(
            getTokenCardUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getTokenCardUseCase",
        ),
    );
    const getPriceHistoryAdapter = new GetPriceHistoryHttpAdapter(
        secure(
            getPriceHistoryUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getPriceHistoryUseCase",
        ),
    );
    const getPriceChartContextAdapter = new GetPriceChartContextHttpAdapter(
        secure(
            getPriceChartContextUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getPriceChartContextUseCase",
        ),
    );
    const getTokenPreviewAdapter = new GetTokenPreviewHttpAdapter(
        secure(
            getTokenPreviewUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getTokenPreviewUseCase",
        ),
    );
    const getTokenUriAdapter = new GetTokenUriHttpAdapter(
        secure(
            getTokenUriUseCase,
            RUNTIME_SECURITY.scopes.catalogRead,
            "getTokenUriUseCase",
        ),
    );
    const updateCollectionCustomizationAdapter =
        new UpdateCollectionCustomizationHttpAdapter(
            secure(
                updateCollectionCustomizationUseCase,
                RUNTIME_SECURITY.scopes.catalogConfigure,
                CATALOG_MUTATION_RESOURCE.customization,
                "useCase",
            ),
        );
    const listCollectionBiddingBidBookAdapter =
        new ListCollectionBiddingBidBookHttpAdapter(
            secure(
                listCollectionBiddingBidBookUseCase,
                RUNTIME_SECURITY.scopes.biddingRead,
                "listCollectionBiddingBidBookUseCase",
            ),
            includePrivateBiddingContext,
        );
    const listCollectionBiddingPriceTiersAdapter =
        new ListCollectionBiddingPriceTiersHttpAdapter(
            secure(
                listCollectionBiddingPriceTiersUseCase,
                RUNTIME_SECURITY.scopes.biddingRead,
                "listCollectionBiddingPriceTiersUseCase",
            ),
        );
    const listBiddingJobCeilingPrefillsAdapter =
        new ListBiddingJobCeilingPrefillsHttpAdapter(
            secure(
                listBiddingJobCeilingPrefillsUseCase,
                RUNTIME_SECURITY.scopes.biddingRead,
                "listBiddingJobCeilingPrefillsUseCase",
            ),
        );
    const getTokenBiddingJobAdapter = new GetTokenBiddingJobHttpAdapter(
        secure(
            getTokenBiddingJobUseCase,
            RUNTIME_SECURITY.scopes.biddingRead,
            "getTokenBiddingJobUseCase",
        ),
    );
    const getTokenBiddingBidBookAdapter = new GetTokenBiddingBidBookHttpAdapter(
        secure(
            getTokenBiddingBidBookUseCase,
            RUNTIME_SECURITY.scopes.biddingRead,
            "getTokenBiddingBidBookUseCase",
        ),
        includePrivateBiddingContext,
    );
    const lookupBiddingJobTargetAdapter = new LookupBiddingJobTargetHttpAdapter(
        secure(
            biddingJobTargetLookupUseCase,
            RUNTIME_SECURITY.scopes.biddingRead,
            "biddingJobTargetLookupUseCase",
        ),
    );
    const upsertTokenBiddingJobAdapter = new UpsertTokenBiddingJobHttpAdapter(
        secure(
            upsertTokenBiddingJobUseCase,
            RUNTIME_SECURITY.scopes.biddingConfigure,
            BIDDING_MUTATION_RESOURCE.token,
            "useCase",
        ),
    );
    const upsertTraitBiddingJobAdapter = new UpsertTraitBiddingJobHttpAdapter(
        secure(
            upsertTraitBiddingJobUseCase,
            RUNTIME_SECURITY.scopes.biddingConfigure,
            BIDDING_MUTATION_RESOURCE.trait,
            "atomic",
        ),
    );
    const lookupBatchTokenBiddingJobsAdapter =
        new LookupBatchTokenBiddingJobsHttpAdapter(
            secure(
                lookupBatchTokenBiddingJobsUseCase,
                RUNTIME_SECURITY.scopes.biddingRead,
                "lookupBatchTokenBiddingJobsUseCase",
            ),
            includePrivateBiddingContext,
        );
    const upsertBatchTokenBiddingJobsAdapter =
        new UpsertBatchTokenBiddingJobsHttpAdapter(
            secure(
                upsertBatchTokenBiddingJobsUseCase,
                RUNTIME_SECURITY.scopes.biddingConfigure,
                BIDDING_MUTATION_RESOURCE.batch,
                "atomic",
            ),
            includePrivateBiddingContext,
        );
    const upsertCollectionBiddingJobAdapter =
        new UpsertCollectionBiddingJobHttpAdapter(
            secure(
                upsertCollectionBiddingJobUseCase,
                RUNTIME_SECURITY.scopes.biddingConfigure,
                BIDDING_MUTATION_RESOURCE.collection,
                "atomic",
            ),
        );
    const upsertCollectionBiddingPriceTierAdapter =
        new UpsertCollectionBiddingPriceTierHttpAdapter(
            secure(
                upsertCollectionBiddingPriceTierUseCase,
                RUNTIME_SECURITY.scopes.biddingConfigure,
                BIDDING_MUTATION_RESOURCE.tier,
                "atomic",
            ),
        );
    const updateCollectionBiddingSettingsAdapter =
        new UpdateCollectionBiddingSettingsHttpAdapter(
            secure(
                updateCollectionBiddingSettingsUseCase,
                RUNTIME_SECURITY.scopes.biddingConfigure,
                BIDDING_MUTATION_RESOURCE.settings,
                "atomic",
            ),
        );
    const previewBiddingPriceTierReapplyAdapter =
        new PreviewBiddingPriceTierReapplyHttpAdapter(
            secure(
                previewBiddingPriceTierReapplyUseCase,
                RUNTIME_SECURITY.scopes.biddingRead,
                "previewBiddingPriceTierReapplyUseCase",
            ),
        );
    const applyBiddingPriceTierReapplyAdapter =
        new ApplyBiddingPriceTierReapplyHttpAdapter(
            secure(
                applyBiddingPriceTierReapplyUseCase,
                RUNTIME_SECURITY.scopes.biddingConfigure,
                BIDDING_MUTATION_RESOURCE.reapplyTier,
                "atomic",
            ),
        );
    const archiveTokenBiddingJobAdapter = new ArchiveTokenBiddingJobHttpAdapter(
        secure(
            archiveTokenBiddingJobUseCase,
            RUNTIME_SECURITY.scopes.biddingConfigure,
            BIDDING_MUTATION_RESOURCE.archiveToken,
            "useCase",
        ),
    );
    const archiveBiddingJobAdapter = new ArchiveBiddingJobHttpAdapter(
        secure(
            archiveBiddingJobUseCase,
            RUNTIME_SECURITY.scopes.biddingConfigure,
            BIDDING_MUTATION_RESOURCE.archiveJob,
            "atomic",
        ),
    );
    const archiveCollectionBiddingPriceTierAdapter =
        new ArchiveCollectionBiddingPriceTierHttpAdapter(
            secure(
                archiveCollectionBiddingPriceTierUseCase,
                RUNTIME_SECURITY.scopes.biddingConfigure,
                BIDDING_MUTATION_RESOURCE.archiveTier,
                "atomic",
            ),
        );
    const getRuntimeHealthAdapter = new GetRuntimeHealthHttpAdapter(
        getRuntimeHealthUseCase,
    );
    const issueCsrfTokenHandler = createIssueCsrfTokenHandler(securityConfig);

    registerApiResponseHeaders(app, securityConfig);
    registerBackendHttpObservabilityHooks(app, observability);
    registerApiSecurityHooks(app, securityConfig, Boolean(bootstrap));
    registerApiRoutes(
        app,
        commonHandlers,
        issueCsrfTokenHandler,
        createBootstrapRunAdapter,
        startCollectionBootstrapAdapter,
        probeCollectionContractAdapter,
        inspectBootstrapSampleAdapter,
        estimateBootstrapImageCacheAdapter,
        probeOpenSeaCollectionSlugAdapter,
        listBootstrapRunsAdapter,
        getBootstrapRunDetailAdapter,
        getBootstrapStatusAdapter,
        retryBootstrapRunFailedTasksAdapter,
        applyBootstrapRunStepActionAdapter,
        getDefaultChainAdapter,
        getRuntimeConfigAdapter,
        listCollectionsAdapter,
        getBlockspaceStateAdapter,
        getBlockspaceRangeSummaryAdapter,
        publicGetBlockspaceStateAdapter,
        publicGetBlockspaceRangeSummaryAdapter,
        scheduleBlockspaceBackfillAdapter,
        purgeCollectionAdapter,
        probeCollectionOpenSeaSlugAdapter,
        startCollectionOpenSeaSyncAdapter,
        updateCollectionOpenSeaStreamIngestionAdapter,
        resolveOwnerRefAdapter,
        getCollectionActivityAdapter,
        getActivityEventPreviewAdapter,
        getTokenActivityAdapter,
        getCollectionCustomizationAdapter,
        getCollectionTraitCatalogAdapter,
        getCollectionDetailAdapter,
        getCollectionHoldersAdapter,
        getPriceHistoryAdapter,
        getPriceChartContextAdapter,
        getTokenCardAdapter,
        getTokenDetailAdapter,
        getTokenPreviewAdapter,
        getTokenUriAdapter,
        updateCollectionCustomizationAdapter,
        listCollectionBiddingBidBookAdapter,
        listCollectionBiddingPriceTiersAdapter,
        listBiddingJobCeilingPrefillsAdapter,
        getTokenBiddingJobAdapter,
        getTokenBiddingBidBookAdapter,
        lookupBiddingJobTargetAdapter,
        upsertTokenBiddingJobAdapter,
        upsertTraitBiddingJobAdapter,
        lookupBatchTokenBiddingJobsAdapter,
        upsertBatchTokenBiddingJobsAdapter,
        upsertCollectionBiddingJobAdapter,
        upsertCollectionBiddingPriceTierAdapter,
        updateCollectionBiddingSettingsAdapter,
        previewBiddingPriceTierReapplyAdapter,
        applyBiddingPriceTierReapplyAdapter,
        archiveBiddingJobAdapter,
        archiveTokenBiddingJobAdapter,
        archiveCollectionBiddingPriceTierAdapter,
        getRuntimeHealthAdapter,
        {
            publicCollectionScopes: isPublic
                ? getPublicCollectionScopes(deploymentConfig)
                : null,
            fixedPublicCollectionRef: publicCollectionRef,
            includeAdminRoutes: !isPublic,
            includeCsrfRoute: !isPublic,
            observability,
        },
        competitionPresetsPort
            ? new BiddingCompetitionPresetsHttpAdapter({
                  listCompetitionPresets: (input) =>
                      secure(
                          competitionPresetsPort,
                          RUNTIME_SECURITY.scopes.biddingRead,
                          BIDDING_MUTATION_RESOURCE.presets,
                      ).listCompetitionPresets(input),
                  upsertCompetitionPreset: (input) =>
                      secure(
                          competitionPresetsPort,
                          RUNTIME_SECURITY.scopes.biddingConfigure,
                          BIDDING_MUTATION_RESOURCE.presets,
                          "atomic",
                      ).upsertCompetitionPreset(input),
                  archiveCompetitionPreset: (input) =>
                      secure(
                          competitionPresetsPort,
                          RUNTIME_SECURITY.scopes.biddingConfigure,
                          BIDDING_MUTATION_RESOURCE.presets,
                          "atomic",
                      ).archiveCompetitionPreset(input),
              })
            : null,
        competitionPresetReapplyPort
            ? new BiddingCompetitionPresetReapplyHttpAdapter({
                  previewCompetitionPresetReapply: (input) =>
                      secure(
                          competitionPresetReapplyPort,
                          RUNTIME_SECURITY.scopes.biddingRead,
                          BIDDING_MUTATION_RESOURCE.reapplyPreset,
                      ).previewCompetitionPresetReapply(input),
                  applyCompetitionPresetReapply: (input) =>
                      secure(
                          competitionPresetReapplyPort,
                          RUNTIME_SECURITY.scopes.biddingConfigure,
                          BIDDING_MUTATION_RESOURCE.reapplyPreset,
                          "atomic",
                      ).applyCompetitionPresetReapply(input),
              })
            : null,
        collectionViews
            ? new CollectionViewsHttpAdapter(
                  secure(
                      collectionViews,
                      RUNTIME_SECURITY.scopes.catalogRead,
                      CATALOG_MUTATION_RESOURCE.collectionViews,
                  ),
                  secure(
                      collectionViews,
                      RUNTIME_SECURITY.scopes.catalogConfigure,
                      CATALOG_MUTATION_RESOURCE.collectionViews,
                      "atomic",
                  ),
                  !isPublic,
              )
            : null,
    );
    registerTokenImageCacheStaticRoutes(
        app,
        tokenImageCacheDir,
        isPublic
            ? (publicMediaAdmission ?? { isPublished: () => false })
            : null,
    );
    if (userlandUiDistDir) {
        registerUserlandStaticRoutes(app, userlandUiDistDir);
    }
    registerApiErrorHandlers(app);

    return app;
}
