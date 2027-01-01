import { DEFAULT_IPFS_GATEWAY_ORIGIN } from "@artgod/shared/media/token-resource-uri";
import {
    seedAppliedMarketOrder,
    seedAppliedMarketOrders,
} from "@artgod/shared/testing/applied-market";
import { SqliteBiddingJobsRepository } from "./infra/trading/sqlite-bidding-jobs-repository.js";
import { SqliteNativeTokenRead } from "./infra/trading/sqlite-native-token-read.js";
import { TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND } from "@artgod/shared/types";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    buildCollectionViewsPath,
    buildTraitCatalogRebuildsPath,
} from "@artgod/shared/http/collection-routes";
import {
    TRAIT_CATALOG,
    TRAIT_CATALOG_QUERY,
    TRAIT_CATALOG_REBUILD_STATUS,
} from "@artgod/shared/types/trait-catalog";
import { CollectionViewsUseCase } from "./application/use-cases/collections/collection-views.js";
import {
    getTraitCatalogRebuild,
    requestTraitCatalogRebuild,
} from "@artgod/shared/database/trait-catalog-rebuilds";
import {
    buildLookupBatchTokenBiddingJobsPath,
    buildCompetitionPresetsPath,
    buildCompetitionPresetReapplyPreviewPath,
    buildCompetitionPresetReapplyPath,
} from "@artgod/shared/http/trading-routes";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { BiddingJobView } from "./application/use-cases/trading/types.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { ACCEPTED_MUTATION_UNIT } from "./infra/security/sqlite-accepted-operation.js";
import {
    MARKET_DATA_STORAGE_POLICY,
    listingDayIdentity,
} from "@artgod/shared/market-data/storage-policy";
import {
    getSettingDefault,
    getSettingDefaultBoolean,
    getSettingDefaultNumber,
} from "@artgod/shared/config/generated-settings-defaults";
import {
    MAX_BIDDING_QUANTITY,
    DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
    DEFAULT_BIDDING_BID_BOOK_SNAPSHOT_STALE_MS,
    DEFAULT_BIDDING_RUNTIME_HEARTBEAT_INTERVAL_MS,
    DEFAULT_BIDDING_RUNTIME_HEARTBEAT_STALE_MS,
    DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
} from "@artgod/shared/config/bidding";
import { APP_DEPLOYMENT_MODE } from "@artgod/shared/config/deployment";
import { getDefaultRpcEndpointResilienceConfig } from "@artgod/shared/config/rpc-resilience";
import { getDefaultHttpFetchResilienceConfig } from "@artgod/shared/config/http-fetch-resilience";
import { BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION } from "@artgod/shared/config/bootstrap";
import { BOOTSTRAP_API_QUERY_PARAM } from "@artgod/shared/http/bootstrap-routes";
import { IMAGE_CACHE_MODE } from "@artgod/shared/media/token-image-cache";
import { TOKEN_METADATA_ANIMATION_SOURCE_FIELD } from "@artgod/shared/media/token-metadata-animation-source";
import { TOKEN_METADATA_IMAGE_SOURCE_FIELD } from "@artgod/shared/media/token-metadata-image-source";
import {
    BOOTSTRAP_RUN_EVENT_CODE,
    serializeBootstrapEnumerationProgressEventPayload,
} from "@artgod/shared/bootstrap/run-events";
import { OPENSEA_COLLECTION_SLUG_PROBE_STATUS } from "@artgod/shared/opensea/collection-slug-probe";
import {
    BOOTSTRAP_ENUMERATION_MODE,
    BOOTSTRAP_FLOW_STEP_STATE,
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_RUN_STATUS,
    BOOTSTRAP_RUN_STATUSES,
    BOOTSTRAP_STEP_ACTION,
    BOOTSTRAP_STEP_KEY,
    BOOTSTRAP_STEP_STATUS,
    BOOTSTRAP_TASK_STATUS,
    serializeBootstrapStepDependencies,
    type BootstrapStepKey,
    type BootstrapStepStatus,
} from "@artgod/shared/bootstrap/pipeline";
import { SqliteBootstrapRunsRepository } from "./infra/bootstrap/sqlite-bootstrap-runs.js";
import {
    BOOTSTRAP_NON_FAILED_RUN_CONFLICT_MESSAGE,
    BootstrapConflictError,
} from "./application/use-cases/bootstrap/types.js";
import type { RpcRetryPolicy } from "@artgod/shared/evm/rpc-resilience";
import { TOKEN_SET_SCHEMA_KIND } from "@artgod/shared/types/token-sets";
import {
    TERRAFORMS_ANTENNA_ATTRIBUTE_KEY,
    TERRAFORMS_ANTENNA_ATTRIBUTE_VALUES,
    TERRAFORMS_BEACON_EVENT_GROUP_OPTIONS,
    TERRAFORMS_BEACON_EVENT_GROUPS,
    TERRAFORMS_BEACON_EVENT_TYPES,
    TERRAFORMS_BIOME_ATTRIBUTE_KEY,
    TERRAFORMS_CHROMA_ATTRIBUTE_KEY,
    TERRAFORMS_EVENT_RENDER_MODE_OPTIONS,
    TERRAFORMS_EXTENSION_ARTIFACT_REFS,
    TERRAFORMS_EXTENSION_EVENT_KEYS,
    TERRAFORMS_EXTENSION_EVENT_MEDIA_REFS,
    TERRAFORMS_EXTENSION_KEY,
    TERRAFORMS_LEVEL_ATTRIBUTE_KEY,
    TERRAFORMS_MAIN_READ_FUNCTIONS,
    TERRAFORMS_MEDIA_MODE_OPTIONS,
    TERRAFORMS_MEDIA_MODES,
    TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED,
    TERRAFORMS_MEDIA_PREFERENCE_LABEL,
    TERRAFORMS_MEDIA_VARIANT_OPTIONS,
    TERRAFORMS_MEDIA_VARIANTS,
    TERRAFORMS_MODE_ATTRIBUTE_KEY,
    TERRAFORMS_MODE_ATTRIBUTE_VALUES,
    TERRAFORMS_RENDERER_SEED_ATTRIBUTE_KEY,
    TERRAFORMS_SEASON_ATTRIBUTE_VALUES,
    TERRAFORMS_SEASONS_ATTRIBUTE_KEY,
    TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
    TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES,
    TERRAFORMS_TRAIT_SUMMARY_TEMPLATE,
    TERRAFORMS_ZONE_ATTRIBUTE_KEY,
} from "@artgod/shared/extensions/terraforms";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    nft111kTraitCatalog,
    NFT111K_EXTENSION_KEY,
    NFT111K_MAINNET_CHAIN_ID,
    NFT111K_MAINNET_CONTRACT_ADDRESS,
} from "@artgod/shared/extensions/111k";
import {
    BOOTSTRAP_STREAM_CONTENT_TYPE,
    BOOTSTRAP_STREAM_RECORD,
} from "@artgod/shared/bootstrap/operation-output";
import {
    TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    TOKEN_ATTRIBUTE_SOURCE_KIND,
} from "@artgod/shared/types/token-attributes";
import {
    ACTIVITY_KIND,
    LISTING_HISTORY_POLICY,
    ACTIVITY_FEED_QUERY_PARAMS,
    ACTIVITY_SCOPE_KIND,
    ACTIVITY_SOURCE_KIND,
    COLLECTION_STANDARD,
    COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER,
    COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS,
    COLLECTION_BIDDING_BID_SCOPE_FILTER,
    COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE,
    TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE,
    TRADING_BIDDING_BID_BOOK_PRICE_KIND,
    TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND,
    TRADING_BIDDING_BID_BOOK_SOURCE,
    TRADING_BIDDING_BID_SCOPE_KIND,
    TRADING_BIDDING_JOB_RUNTIME_BID_POSITION,
    TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT,
    TRADING_BOT_LIFECYCLE_STATUS,
    TRADING_BOT_KIND,
    TRADING_BOT_RUNTIME_STATE,
    TRADING_BIDDING_TIER_SELECTION_MODE,
    TRADING_BIDDING_JOB_PRICING_SOURCE_KIND,
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
    OPENSEA_STREAM_INGESTION_STATUS,
    type CollectionStatus,
    type OpenSeaCollectionStatus,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_TARGET_KIND,
    TRADING_JOB_STATUS,
    COLLECTION_CUSTOMIZATION_FEATURE_KEY,
    COLLECTION_CUSTOMIZATION_SOURCE_KIND,
    COLLECTION_MEDIA_SOURCE,
    defaultMediaPurposePolicyConfig,
} from "@artgod/shared/types";
import {
    COLLECTION_MEDIA_MODE_OPTIONS,
    COLLECTION_MEDIA_MODES,
    COLLECTION_MEDIA_PREFERENCE_VALUES,
    COLLECTION_MEDIA_QUERY_PARAMS,
    EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND,
} from "@artgod/shared/extensions";
import {
    buildProbeCollectionOpenSeaSlugPath,
    buildStartCollectionBootstrapPath,
    buildStartCollectionOpenSeaSyncPath,
    buildUpdateCollectionOpenSeaStreamIngestionPath,
    buildTokenCardPath,
    buildPriceChartContextPath,
} from "@artgod/shared/http/collection-routes";
import type { BackendSecurityConfig } from "./config.js";
import { QUERY_CACHE_PROVIDERS } from "./ports/query-cache.js";
import { GetPriceHistoryUseCase } from "./application/use-cases/collections/get-price-history.js";
import { GetPriceChartContextUseCase } from "./application/use-cases/collections/get-price-chart-context.js";
import { SqlitePriceHistoryRead } from "./infra/collections/sqlite-price-history-read.js";
import {
    QUERY_CACHE_DEBUG_AGE_HEADER_NAME,
    QUERY_CACHE_DEBUG_HEADER_NAME,
    QUERY_CACHE_DEBUG_TTL_HEADER_NAME,
} from "./utils/query-cache-debug.js";
import {
    OPENSEA_API_KEY_ENV,
    type OpenSeaIntegrationStatus,
} from "@artgod/shared/config/opensea-integration";
import { getDefaultOpenSeaHttpConfig } from "@artgod/shared/config/opensea-http";
import { getDefaultBlockExplorerConfig } from "@artgod/shared/config/block-explorer";
import {
    bootstrapTestContract,
    bootstrapTestSample,
    BOOTSTRAP_TEST_OBSERVATION,
} from "@artgod/shared/testing/bootstrap-probe";
import { InspectBootstrapSampleUseCase } from "./application/use-cases/bootstrap/inspect-bootstrap-sample.js";

const MILADY_ADDRESS = "0x1111111111111111111111111111111111111111";
const DEFAULT_CHAIN_ID = 1;
const DEFAULT_CHAIN_REF = "ethereum";
const TERRAFORMS_ADDRESS = "0x2222222222222222222222222222222222222222";
const EMBEDDED_TERRAFORMS_MAIN_ADDRESS =
    "0x4e1f41613c9084fdb9e34e11fae9412427480e56";
const PREPARED_BOOTSTRAP_COLLECTION_SLUG = "prepared-bootstrap-target";
const PREPARED_BOOTSTRAP_ADDRESS = "0x3333333333333333333333333333333333333333";
const OPENSEA_SYNC_COLLECTION_SLUG = "opensea-sync-target";
const OPENSEA_SYNC_ADDRESS = "0x4444444444444444444444444444444444444444";
const OPENSEA_SYNC_SCOPE_START_TOKEN_ID = "462000000";
const OPENSEA_SYNC_SCOPE_TOTAL_SUPPLY = 400;
const OPENSEA_SYNC_SAMPLE_TOKEN_ID = "462000001";
const OPENSEA_SYNC_PREVIOUS_ERROR = "previous OpenSea sync failed";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const WETH_ADDRESS = "0xc02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const API_SECURITY_CONFIG: BackendSecurityConfig = {
    allowedHosts: ["127.0.0.1", "localhost", "::1", "artgod.network"],
    allowedOrigins: [
        "http://127.0.0.1:42710",
        "http://localhost:42710",
        "http://127.0.0.1:42701",
        "http://localhost:42701",
        "http://tauri.localhost",
        "tauri://localhost",
        "https://artgod.network",
    ],
    csrfCookieSecure: false,
};
const ENABLED_OPENSEA_INTEGRATION: OpenSeaIntegrationStatus = {
    enabled: true,
    mode: "auto",
    reason: null,
    missingKeys: [],
    requiredKeys: [OPENSEA_API_KEY_ENV],
};
// Keeps API cache-header assertions from waiting through production RPC backoff.
const API_TEST_RPC_RETRY_POLICY: RpcRetryPolicy = {
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
};
const API_TEST_OPENSEA_API_CONFIG = {
    apiKey: "test-opensea-api-key",
    ...getDefaultOpenSeaHttpConfig(),
};

function defaultImageCachePolicyUpdateBody() {
    return {
        selectedSource: "user" as const,
        userConfig: {
            imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
            maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
        },
    };
}

function defaultMediaPurposePolicyUpdateBody() {
    return {
        selectedSource: "user" as const,
        userConfig: defaultMediaPurposePolicyConfig(),
    };
}

let dbPath = "";
let app: FastifyInstance | null = null;
let publicApp: FastifyInstance | null = null;
let cachedApp: FastifyInstance | null = null;
let syncBackfillStateInputs: unknown[] = [];
let syncBackfillRangeInputs: unknown[] = [];
let bootstrapStartInputs: unknown[] = [];
let bootstrapImageCacheProcessInputs: unknown[] = [];
let openSeaSlugProbeInputs: unknown[] = [];
let openSeaBootstrapInputs: unknown[] = [];
let bootstrapStartFailure: Error | null = null;
let openSeaBootstrapFailure: Error | null = null;

beforeAll(async () => {
    dbPath = path.join(
        os.tmpdir(),
        `artgod-backend-api-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`,
    );
    process.env.ARTGOD_DB_PATH = dbPath;
    setDbPath(dbPath);

    const migrationRunner = createMigrationRunner();
    await migrationRunner.runMigrations();
    seedData();

    const appModule = await import("./http-app.js");
    const backendAppModule = await import("./index.js");
    const chainsUseCaseModule =
        await import("./application/use-cases/chains/get-default-chain.js");
    const runtimeConfigUseCaseModule =
        await import("./application/use-cases/config/get-runtime-config.js");
    const listCollectionsUseCaseModule =
        await import("./application/use-cases/collections/list-collections.js");
    const purgeCollectionUseCaseModule =
        await import("./application/use-cases/collections/purge-collection.js");
    const collectionDetailUseCaseModule =
        await import("./application/use-cases/collections/get-collection-detail.js");
    const collectionTraitCatalogUseCaseModule =
        await import("./application/use-cases/collections/get-collection-trait-catalog.js");
    const collectionActivityUseCaseModule =
        await import("./application/use-cases/activities/get-collection-activity.js");
    const activityEventPreviewUseCaseModule =
        await import("./application/use-cases/activities/get-activity-event-preview.js");
    const collectionHoldersUseCaseModule =
        await import("./application/use-cases/collections/get-collection-holders.js");
    const tokenDetailUseCaseModule =
        await import("./application/use-cases/collections/get-token-detail.js");
    const { GetTokenCardUseCase } =
        await import("./application/use-cases/collections/get-token-card.js");
    const tokenPreviewUseCaseModule =
        await import("./application/use-cases/collections/get-token-preview.js");
    const tokenUriUseCaseModule =
        await import("./application/use-cases/collections/get-token-uri.js");
    const tokenActivityUseCaseModule =
        await import("./application/use-cases/activities/get-token-activity.js");
    const runtimeHealthUseCaseModule =
        await import("./application/use-cases/health/get-runtime-health.js");
    const resolveOwnerRefUseCaseModule =
        await import("./application/use-cases/owners/resolve-owner-ref.js");
    const sqliteRuntimeHealthModule =
        await import("./infra/runtime-health/sqlite-runtime-health.js");
    const readModels = await import("@artgod/shared/read-models");
    const collectionExtensionRecordsModule =
        await import("./infra/collections/sqlite-collection-extension-records.js");
    const collectionPurgeRepositoryModule =
        await import("./infra/collections/sqlite-collection-purge-repository.js");
    const collectionCustomizationRecordsModule =
        await import("./infra/collections/sqlite-collection-customization-records.js");
    const extensionAwareCustomizationModule =
        await import("./infra/collections/extension-aware-collection-customization.js");
    const extensionAwareReadModule =
        await import("./infra/collections/extension-aware-collection-detail-read.js");
    const getCollectionCustomizationUseCaseModule =
        await import("./application/use-cases/collections/get-collection-customization.js");
    const updateCollectionCustomizationUseCaseModule =
        await import("./application/use-cases/collections/update-collection-customization.js");

    const chainsReadModel = new readModels.SqliteChainsReadModel();
    const baseCollectionsReadModel = new readModels.SqliteCollectionsReadModel([
        ZERO_ADDRESS,
        WETH_ADDRESS,
    ]);
    const collectionExtensionRecords =
        new collectionExtensionRecordsModule.SqliteCollectionExtensionRecords();
    const collectionPurgeRepository =
        new collectionPurgeRepositoryModule.SqliteCollectionPurgeRepository();
    const collectionCustomizationRecords =
        new collectionCustomizationRecordsModule.SqliteCollectionCustomizationRecords();
    const backendExtensionRpc = {
        async readContract<T = unknown>(params: {
            address: `0x${string}`;
            abi: readonly unknown[];
            functionName: string;
            args?: readonly unknown[];
            blockNumber?: number;
        }): Promise<T> {
            if (
                params.functionName === TERRAFORMS_MAIN_READ_FUNCTIONS.TokenHtml
            ) {
                return "<html><body>terraforms-live</body></html>" as T;
            }
            throw new Error(
                `Unexpected backend extension RPC read: ${params.functionName}`,
            );
        },
        async getStorageAt() {
            return "0x02" as const;
        },
        async getCurrentBlockNumber() {
            return 22_010_001;
        },
        async getBlockTimestamp() {
            return 1_700_000_000;
        },
    };
    const collectionsReadModel =
        new extensionAwareReadModule.ExtensionAwareCollectionDetailRead(
            baseCollectionsReadModel,
            collectionExtensionRecords,
            undefined,
            backendExtensionRpc,
        );
    const customizationReadModel =
        new extensionAwareCustomizationModule.ExtensionAwareCollectionCustomization(
            collectionExtensionRecords,
            collectionCustomizationRecords,
        );
    const activitiesReadModel = new readModels.SqliteActivitiesReadModel();
    const getDefaultChainUseCase =
        new chainsUseCaseModule.GetDefaultChainUseCase(1, chainsReadModel);
    const getRuntimeConfigUseCase =
        new runtimeConfigUseCaseModule.GetRuntimeConfigUseCase(
            ENABLED_OPENSEA_INTEGRATION,
            getDefaultBlockExplorerConfig(),
            DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
            DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
        );
    const listCollectionsUseCase =
        new listCollectionsUseCaseModule.ListCollectionsUseCase(
            1,
            chainsReadModel,
            baseCollectionsReadModel,
        );
    const purgeCollectionUseCase =
        new purgeCollectionUseCaseModule.PurgeCollectionUseCase(
            1,
            chainsReadModel,
            baseCollectionsReadModel,
            collectionPurgeRepository,
            {
                enqueueCollectionImageCacheDeletion() {},
            },
        );
    const resolveOwnerRefUseCase =
        new resolveOwnerRefUseCaseModule.ResolveOwnerRefUseCase(
            1,
            chainsReadModel,
            {
                async resolveEnsAddress(name: string) {
                    if (name === "vitalik.eth") {
                        return "0xD8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
                    }
                    return null;
                },
            },
        );
    const getCollectionDetailUseCase =
        new collectionDetailUseCaseModule.GetCollectionDetailUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            customizationReadModel,
        );
    const getCollectionTraitCatalogUseCase =
        new collectionTraitCatalogUseCaseModule.GetCollectionTraitCatalogUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
        );
    const getCollectionActivityUseCase =
        new collectionActivityUseCaseModule.GetCollectionActivityUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            activitiesReadModel,
            collectionsReadModel,
            customizationReadModel,
        );
    const getActivityEventPreviewUseCase =
        new activityEventPreviewUseCaseModule.GetActivityEventPreviewUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            {
                async getActivityEventPreview() {
                    throw new Error("Unexpected activity event preview");
                },
            },
        );
    const getCollectionCustomizationUseCase =
        new getCollectionCustomizationUseCaseModule.GetCollectionCustomizationUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            customizationReadModel,
        );
    const getCollectionHoldersUseCase =
        new collectionHoldersUseCaseModule.GetCollectionHoldersUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
        );
    const getPriceHistoryUseCase = new GetPriceHistoryUseCase(
        1,
        chainsReadModel,
        collectionsReadModel,
        new SqlitePriceHistoryRead([]),
    );
    const getPriceChartContextUseCase = new GetPriceChartContextUseCase(
        1,
        chainsReadModel,
        collectionsReadModel,
        customizationReadModel,
    );
    const getTokenDetailUseCase =
        new tokenDetailUseCaseModule.GetTokenDetailUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            customizationReadModel,
        );
    const getTokenCardUseCase = new GetTokenCardUseCase(
        1,
        chainsReadModel,
        collectionsReadModel,
        customizationReadModel,
    );
    const getTokenPreviewUseCase =
        new tokenPreviewUseCaseModule.GetTokenPreviewUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            customizationReadModel,
        );
    const getTokenUriUseCase = new tokenUriUseCaseModule.GetTokenUriUseCase(
        1,
        chainsReadModel,
        collectionsReadModel,
        {
            async getTokenUri() {
                return "data:application/json;base64,e30=";
            },
        },
    );
    const getTokenActivityUseCase =
        new tokenActivityUseCaseModule.GetTokenActivityUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            activitiesReadModel,
            collectionsReadModel,
            customizationReadModel,
        );
    const updateCollectionCustomizationUseCase =
        new updateCollectionCustomizationUseCaseModule.UpdateCollectionCustomizationUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            customizationReadModel,
            {
                async deleteCollectionImageCache() {},
                async publishCollectionImageCacheRefresh() {},
            },
        );
    const runtimeHealthUseCase =
        new runtimeHealthUseCaseModule.GetRuntimeHealthUseCase(
            new sqliteRuntimeHealthModule.SqliteRuntimeHealthAdapter(),
            {
                async assertJobsStreamExists(streamName: string) {
                    if (streamName !== "artgod-jobs") {
                        throw new Error(`Unexpected jobs stream ${streamName}`);
                    }
                },
            },
            "artgod-jobs",
        );
    const biddingJobsRepositoryModule =
        await import("./infra/trading/sqlite-bidding-jobs-repository.js");
    const biddingBidBookRepositoryModule =
        await import("./infra/trading/sqlite-bidding-bid-book-repository.js");
    const biddingPriceTiersRepositoryModule =
        await import("./infra/trading/sqlite-bidding-price-tiers-repository.js");
    const collectionSettingsRepositoryModule =
        await import("./infra/collections/sqlite-collection-settings-repository.js");
    const listCollectionBiddingBidBookUseCaseModule =
        await import("./application/use-cases/trading/list-collection-bidding-bid-book.js");
    const listCollectionBiddingPriceTiersUseCaseModule =
        await import("./application/use-cases/trading/list-collection-bidding-price-tiers.js");
    const getTokenBiddingJobUseCaseModule =
        await import("./application/use-cases/trading/get-token-bidding-job.js");
    const getTokenBiddingBidBookUseCaseModule =
        await import("./application/use-cases/trading/get-token-bidding-bid-book.js");
    const biddingJobTargetLookupUseCaseModule =
        await import("./application/use-cases/trading/bidding-job-target-lookup.js");
    const upsertTokenBiddingJobUseCaseModule =
        await import("./application/use-cases/trading/upsert-token-bidding-job.js");
    const upsertTraitBiddingJobUseCaseModule =
        await import("./application/use-cases/trading/upsert-trait-bidding-job.js");
    const lookupBatchTokenBiddingJobsUseCaseModule =
        await import("./application/use-cases/trading/lookup-batch-token-bidding-jobs.js");
    const upsertBatchTokenBiddingJobsUseCaseModule =
        await import("./application/use-cases/trading/upsert-batch-token-bidding-jobs.js");
    const upsertCollectionBiddingJobUseCaseModule =
        await import("./application/use-cases/trading/upsert-collection-bidding-job.js");
    const upsertCollectionBiddingPriceTierUseCaseModule =
        await import("./application/use-cases/trading/upsert-collection-bidding-price-tier.js");
    const updateCollectionBiddingSettingsUseCaseModule =
        await import("./application/use-cases/trading/update-collection-bidding-settings.js");
    const previewBiddingPriceTierReapplyUseCaseModule =
        await import("./application/use-cases/trading/preview-bidding-price-tier-reapply.js");
    const applyBiddingPriceTierReapplyUseCaseModule =
        await import("./application/use-cases/trading/apply-bidding-price-tier-reapply.js");
    const archiveBiddingJobUseCaseModule =
        await import("./application/use-cases/trading/archive-bidding-job.js");
    const archiveTokenBiddingJobUseCaseModule =
        await import("./application/use-cases/trading/archive-token-bidding-job.js");
    const archiveCollectionBiddingPriceTierUseCaseModule =
        await import("./application/use-cases/trading/archive-collection-bidding-price-tier.js");
    const biddingJobsRepository =
        new biddingJobsRepositoryModule.SqliteBiddingJobsRepository();
    const biddingBidBookRepository =
        new biddingBidBookRepositoryModule.SqliteBiddingBidBookRepository();
    const biddingPriceTiersRepository =
        new biddingPriceTiersRepositoryModule.SqliteBiddingPriceTiersRepository();
    const collectionSettingsRepository =
        new collectionSettingsRepositoryModule.SqliteCollectionSettingsRepository();
    const listCollectionBiddingBidBookUseCase =
        new listCollectionBiddingBidBookUseCaseModule.ListCollectionBiddingBidBookUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            customizationReadModel,
            biddingBidBookRepository,
            biddingPriceTiersRepository,
        );
    const listCollectionBiddingPriceTiersUseCase =
        new listCollectionBiddingPriceTiersUseCaseModule.ListCollectionBiddingPriceTiersUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingPriceTiersRepository,
            collectionSettingsRepository,
        );
    const nativeTokenRead = new SqliteNativeTokenRead(collectionsReadModel);
    const getTokenBiddingJobUseCase =
        new getTokenBiddingJobUseCaseModule.GetTokenBiddingJobUseCase(
            1,
            chainsReadModel,
            nativeTokenRead,
            biddingJobsRepository,
        );
    const getTokenBiddingBidBookUseCase =
        new getTokenBiddingBidBookUseCaseModule.GetTokenBiddingBidBookUseCase(
            1,
            chainsReadModel,
            nativeTokenRead,
            biddingBidBookRepository,
        );
    const biddingJobTargetLookupUseCase =
        new biddingJobTargetLookupUseCaseModule.BiddingJobTargetLookupUseCase(
            1,
            chainsReadModel,
            nativeTokenRead,
            biddingJobsRepository,
        );
    const tradingJobCommandSignalPort = {
        publishBiddingJobCommandsChanged: () => undefined,
    };
    const upsertTokenBiddingJobUseCase =
        new upsertTokenBiddingJobUseCaseModule.UpsertTokenBiddingJobUseCase(
            1,
            chainsReadModel,
            nativeTokenRead,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPort,
        );
    const upsertTraitBiddingJobUseCase =
        new upsertTraitBiddingJobUseCaseModule.UpsertTraitBiddingJobUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            baseCollectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPort,
        );
    const upsertBatchTokenBiddingJobsUseCase =
        new upsertBatchTokenBiddingJobsUseCaseModule.UpsertBatchTokenBiddingJobsUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingBidBookRepository,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPort,
        );
    const lookupBatchTokenBiddingJobsUseCase =
        new lookupBatchTokenBiddingJobsUseCaseModule.LookupBatchTokenBiddingJobsUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingBidBookRepository,
            biddingJobsRepository,
        );
    const upsertCollectionBiddingJobUseCase =
        new upsertCollectionBiddingJobUseCaseModule.UpsertCollectionBiddingJobUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPort,
        );
    const upsertCollectionBiddingPriceTierUseCase =
        new upsertCollectionBiddingPriceTierUseCaseModule.UpsertCollectionBiddingPriceTierUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingPriceTiersRepository,
        );
    const updateCollectionBiddingSettingsUseCase =
        new updateCollectionBiddingSettingsUseCaseModule.UpdateCollectionBiddingSettingsUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            collectionSettingsRepository,
        );
    const previewBiddingPriceTierReapplyUseCase =
        new previewBiddingPriceTierReapplyUseCaseModule.PreviewBiddingPriceTierReapplyUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
        );
    const applyBiddingPriceTierReapplyUseCase =
        new applyBiddingPriceTierReapplyUseCaseModule.ApplyBiddingPriceTierReapplyUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingJobsRepository,
            biddingPriceTiersRepository,
            tradingJobCommandSignalPort,
        );
    const archiveTokenBiddingJobUseCase =
        new archiveTokenBiddingJobUseCaseModule.ArchiveTokenBiddingJobUseCase(
            1,
            chainsReadModel,
            nativeTokenRead,
            biddingJobsRepository,
            tradingJobCommandSignalPort,
        );
    const archiveBiddingJobUseCase =
        new archiveBiddingJobUseCaseModule.ArchiveBiddingJobUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingJobsRepository,
            tradingJobCommandSignalPort,
        );
    const archiveCollectionBiddingPriceTierUseCase =
        new archiveCollectionBiddingPriceTierUseCaseModule.ArchiveCollectionBiddingPriceTierUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            biddingPriceTiersRepository,
        );
    const bootstrapRepositoryModule =
        await import("./infra/bootstrap/sqlite-bootstrap-runs.js");
    const collectionExtensionResolverModule =
        await import("./infra/collection-extensions/built-in-collection-extension-resolver.js");
    const createBootstrapUseCaseModule =
        await import("./application/use-cases/bootstrap/create-bootstrap-run.js");
    const startPreparedCollectionBootstrapUseCaseModule =
        await import("./application/use-cases/bootstrap/start-prepared-collection-bootstrap.js");
    const probeCollectionContractUseCaseModule =
        await import("./application/use-cases/bootstrap/probe-collection-contract.js");
    const estimateBootstrapImageCacheUseCaseModule =
        await import("./application/use-cases/bootstrap/estimate-bootstrap-image-cache.js");
    const probeOpenSeaCollectionSlugUseCaseModule =
        await import("./application/use-cases/bootstrap/probe-opensea-collection-slug.js");
    const getBootstrapStatusUseCaseModule =
        await import("./application/use-cases/bootstrap/get-bootstrap-status.js");
    const listBootstrapRunsUseCaseModule =
        await import("./application/use-cases/bootstrap/list-bootstrap-runs.js");
    const getBootstrapRunDetailUseCaseModule =
        await import("./application/use-cases/bootstrap/get-bootstrap-run-detail.js");
    const retryBootstrapRunFailedTasksUseCaseModule =
        await import("./application/use-cases/bootstrap/retry-bootstrap-run-failed-tasks.js");
    const applyBootstrapRunStepActionUseCaseModule =
        await import("./application/use-cases/bootstrap/apply-bootstrap-run-step-action.js");
    const startOpenSeaCollectionSyncUseCaseModule =
        await import("./application/use-cases/collections/start-opensea-collection-sync.js");
    const updateOpenSeaStreamIngestionUseCaseModule =
        await import("./application/use-cases/collections/update-opensea-stream-ingestion.js");
    const openSeaCollectionSyncRepositoryModule =
        await import("./infra/collections/sqlite-opensea-collection-sync-repository.js");
    const openSeaStreamIngestionRepositoryModule =
        await import("./infra/collections/sqlite-opensea-stream-ingestion-repository.js");

    const bootstrapRepository =
        new bootstrapRepositoryModule.SqliteBootstrapRunsRepository();
    const bootstrapQueueMock = {
        publishBootstrapStart(input: unknown) {
            bootstrapStartInputs.push(input);
            if (bootstrapStartFailure) {
                throw bootstrapStartFailure;
            }
        },
        publishBootstrapMetadataProcess() {},
        publishBootstrapImageCacheProcess(input: unknown) {
            bootstrapImageCacheProcessInputs.push(input);
        },
    };
    const openSeaQueueMock = {
        publishOpenSeaBootstrap(input: unknown) {
            openSeaBootstrapInputs.push(input);
            if (openSeaBootstrapFailure) {
                throw openSeaBootstrapFailure;
            }
        },
    };
    const builtInCollectionExtensionResolver =
        new collectionExtensionResolverModule.BuiltInCollectionExtensionResolver();
    const createBootstrapRunUseCase =
        new createBootstrapUseCaseModule.CreateBootstrapRunUseCase(
            1,
            ENABLED_OPENSEA_INTEGRATION,
            chainsReadModel,
            bootstrapRepository,
            builtInCollectionExtensionResolver,
            customizationReadModel,
            bootstrapQueueMock,
            ACCEPTED_MUTATION_UNIT,
        );
    const startPreparedCollectionBootstrapUseCase =
        new startPreparedCollectionBootstrapUseCaseModule.StartPreparedCollectionBootstrapUseCase(
            1,
            ENABLED_OPENSEA_INTEGRATION,
            chainsReadModel,
            bootstrapRepository,
            builtInCollectionExtensionResolver,
            customizationReadModel,
            bootstrapQueueMock,
            ACCEPTED_MUTATION_UNIT,
        );
    const probeCollectionContractUseCase =
        new probeCollectionContractUseCaseModule.ProbeCollectionContractUseCase(
            1,
            chainsReadModel,
            {
                async discoverContract(address) {
                    return bootstrapTestContract(
                        address === NFT111K_MAINNET_CONTRACT_ADDRESS
                            ? { enumerable: { supported: false, error: null } }
                            : {},
                    );
                },
            },
            builtInCollectionExtensionResolver,
        );
    const inspectBootstrapSampleUseCase = new InspectBootstrapSampleUseCase(
        1,
        chainsReadModel,
        {
            async observation() {
                return BOOTSTRAP_TEST_OBSERVATION;
            },
            async verifyObservation() {},
            async checkOwnership({ tokenId }) {
                return { tokenId, exists: true, error: null };
            },
            async readMetadata() {
                return bootstrapTestSample().sample;
            },
            async readProjectScope() {
                return null;
            },
        },
        builtInCollectionExtensionResolver,
        DEFAULT_IPFS_GATEWAY_ORIGIN,
    );
    const estimateBootstrapImageCacheUseCase =
        new estimateBootstrapImageCacheUseCaseModule.EstimateBootstrapImageCacheUseCase(
            1,
            chainsReadModel,
            {
                async estimateCacheOutput(input: {
                    sourceImageBytes: number | null;
                    maxDimension: number | null;
                }) {
                    const sourceBytes = input.sourceImageBytes ?? 4096;
                    const cachedBytes =
                        input.maxDimension === null
                            ? sourceBytes
                            : Math.max(1, Math.floor(sourceBytes / 2));
                    return {
                        sourceBytes,
                        cachedBytes,
                        contentType:
                            input.maxDimension === null
                                ? "image/png"
                                : "image/webp",
                        sampleCachedImageDataUrl:
                            input.maxDimension === null
                                ? "data:image/png;base64,Y2FjaGVk"
                                : "data:image/webp;base64,Y2FjaGVk",
                        sourceWidth: 2160,
                        sourceHeight: 2160,
                        width: input.maxDimension,
                        height: input.maxDimension,
                    };
                },
            },
        );
    const openSeaCollectionIdentityVerifier = {
        async resolveVerifiedSlug(input: {
            address: string;
            requestedSlug: string | null;
            sampleTokenId: string;
        }) {
            openSeaSlugProbeInputs.push(input);
            if (input.requestedSlug === "terraforms") {
                return input.address === TERRAFORMS_ADDRESS
                    ? input.requestedSlug
                    : null;
            }
            if (input.requestedSlug === OPENSEA_SYNC_COLLECTION_SLUG) {
                return input.address === OPENSEA_SYNC_ADDRESS
                    ? input.requestedSlug
                    : null;
            }
            if (input.address === TERRAFORMS_ADDRESS) return "terraforms";
            if (input.address === OPENSEA_SYNC_ADDRESS) {
                return OPENSEA_SYNC_COLLECTION_SLUG;
            }
            return null;
        },
    };
    const probeOpenSeaCollectionSlugUseCase =
        new probeOpenSeaCollectionSlugUseCaseModule.ProbeOpenSeaCollectionSlugUseCase(
            1,
            ENABLED_OPENSEA_INTEGRATION,
            chainsReadModel,
            openSeaCollectionIdentityVerifier,
        );
    const getBootstrapStatusUseCase =
        new getBootstrapStatusUseCaseModule.GetBootstrapStatusUseCase(
            1,
            chainsReadModel,
            bootstrapRepository,
        );
    const listBootstrapRunsUseCase =
        new listBootstrapRunsUseCaseModule.ListBootstrapRunsUseCase(
            1,
            chainsReadModel,
            bootstrapRepository,
        );
    const getBootstrapRunDetailUseCase =
        new getBootstrapRunDetailUseCaseModule.GetBootstrapRunDetailUseCase(
            1,
            ENABLED_OPENSEA_INTEGRATION,
            chainsReadModel,
            bootstrapRepository,
        );
    const retryBootstrapRunFailedTasksUseCase =
        new retryBootstrapRunFailedTasksUseCaseModule.RetryBootstrapRunFailedTasksUseCase(
            1,
            chainsReadModel,
            bootstrapRepository,
            bootstrapQueueMock,
            ACCEPTED_MUTATION_UNIT,
        );
    const applyBootstrapRunStepActionUseCase =
        new applyBootstrapRunStepActionUseCaseModule.ApplyBootstrapRunStepActionUseCase(
            1,
            chainsReadModel,
            bootstrapRepository,
            bootstrapQueueMock,
            ACCEPTED_MUTATION_UNIT,
        );
    const startOpenSeaCollectionSyncUseCase =
        new startOpenSeaCollectionSyncUseCaseModule.StartOpenSeaCollectionSyncUseCase(
            1,
            ENABLED_OPENSEA_INTEGRATION,
            chainsReadModel,
            new openSeaCollectionSyncRepositoryModule.SqliteOpenSeaCollectionSyncRepository(),
            openSeaQueueMock,
            openSeaCollectionIdentityVerifier,
            ACCEPTED_MUTATION_UNIT,
        );
    const updateOpenSeaStreamIngestionUseCase =
        new updateOpenSeaStreamIngestionUseCaseModule.UpdateOpenSeaStreamIngestionUseCase(
            1,
            chainsReadModel,
            new openSeaStreamIngestionRepositoryModule.SqliteOpenSeaStreamIngestionRepository(),
        );
    syncBackfillStateInputs = [];
    syncBackfillRangeInputs = [];
    const getSyncBackfillStateUseCase = {
        async getState(input: {
            collectionRef?: string | null;
            collectionOptions?: "all" | "selected";
        }) {
            syncBackfillStateInputs.push(input);
            const selectedCollection = input.collectionRef ?? "any";
            return {
                chain: {
                    id: 1,
                    type: "evm",
                    publicChainId: 1,
                    slug: "ethereum",
                    name: "Ethereum",
                    averageBlockTimeSeconds: 12,
                },
                context: {
                    selected: selectedCollection,
                    collections:
                        input.collectionOptions === "selected"
                            ? [
                                  {
                                      chainId: 1,
                                      collectionId: 1,
                                      slug: selectedCollection,
                                      address:
                                          "0x4e1f41613c9084fdb9e34e11fae9412427480e56",
                                      status: COLLECTION_STATUS.Live,
                                      deploymentBlock: 1,
                                      bootstrapAnchorBlock: null,
                                      bootstrapLastSyncedBlock: null,
                                  },
                              ]
                            : [],
                },
                range: {
                    fromBlock: 0,
                    toBlock: 0,
                    blockCount: 1,
                    bucketSize: 1,
                    gridCellCount: 1024,
                    canDrillDown: false,
                    time: {
                        from: {
                            blockNumber: 0,
                            timestamp: 100,
                            source: "db" as const,
                        },
                        to: {
                            blockNumber: 0,
                            timestamp: 100,
                            source: "db" as const,
                        },
                        durationSeconds: 0,
                    },
                },
                summary: {
                    genesisBlock: 0,
                    headBlock: 0,
                    headSource: "indexed" as const,
                    highestSyncedBlock: null,
                    syncedBlockCount: 0,
                    selectedRangeSyncedBlockCount: 0,
                },
                grid: [],
            };
        },
        async getRangeSummary(input: { collectionRef?: string | null }) {
            syncBackfillRangeInputs.push(input);
            const selectedCollection = input.collectionRef ?? "any";
            return {
                chain: {
                    id: 1,
                    type: "evm",
                    publicChainId: 1,
                    slug: "ethereum",
                    name: "Ethereum",
                    averageBlockTimeSeconds: 12,
                },
                context: { selected: selectedCollection },
                range: {
                    fromBlock: 0,
                    toBlock: 0,
                    blockCount: 1,
                    bucketSize: 1,
                    syncedBlockCount: 0,
                    time: {
                        from: {
                            blockNumber: 0,
                            timestamp: 100,
                            source: "db" as const,
                        },
                        to: {
                            blockNumber: 0,
                            timestamp: 100,
                            source: "db" as const,
                        },
                        durationSeconds: 0,
                    },
                },
            };
        },
    };
    const scheduleSyncBackfillUseCase = {
        async scheduleBackfill() {
            return {
                chain: {
                    id: 1,
                    type: "evm",
                    publicChainId: 1,
                    slug: "ethereum",
                    name: "Ethereum",
                    averageBlockTimeSeconds: 12,
                },
                collection: null,
                fromBlock: 0,
                toBlock: 0,
                queuedJobs: 1,
            };
        },
    };

    const competitionPresetsModule =
        await import("./application/use-cases/trading/bidding-competition-presets.js");
    const competitionRepositoryModule =
        await import("./infra/trading/sqlite-bidding-competition-presets-repository.js");
    const competitionReapplyModule =
        await import("./application/use-cases/trading/bidding-competition-preset-reapply.js");
    const competitionPresetsRepository =
        new competitionRepositoryModule.SqliteBiddingCompetitionPresetsRepository();
    const competitionPresetsUseCase =
        new competitionPresetsModule.BiddingCompetitionPresetsUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            baseCollectionsReadModel,
            collectionsReadModel,
            competitionPresetsRepository,
        );
    const competitionPresetReapplyUseCase =
        new competitionReapplyModule.BiddingCompetitionPresetReapplyUseCase(
            1,
            chainsReadModel,
            collectionsReadModel,
            competitionPresetsRepository,
            biddingJobsRepository,
            baseCollectionsReadModel,
            tradingJobCommandSignalPort,
        );
    app = appModule.createApiApp(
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
        getCollectionDetailUseCase,
        getCollectionHoldersUseCase,
        getPriceHistoryUseCase,
        getPriceChartContextUseCase,
        getTokenCardUseCase,
        getTokenDetailUseCase,
        getTokenPreviewUseCase,
        getTokenUriUseCase,
        updateCollectionCustomizationUseCase,
        listCollectionBiddingBidBookUseCase,
        listCollectionBiddingPriceTiersUseCase,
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
        "/tmp/artgod-api-test-media-cache",
        null,
        API_SECURITY_CONFIG,
        {
            mode: APP_DEPLOYMENT_MODE.Standard,
            publicCollectionScope: null,
        },
        undefined,
        null,
        competitionPresetsUseCase,
        competitionPresetReapplyUseCase,
        new CollectionViewsUseCase(1, chainsReadModel, collectionsReadModel, {
            getTraitCatalogRebuild,
            requestTraitCatalogRebuild,
        }),
    );
    publicApp = appModule.createApiApp(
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
        getCollectionDetailUseCase,
        getCollectionHoldersUseCase,
        getPriceHistoryUseCase,
        getPriceChartContextUseCase,
        getTokenCardUseCase,
        getTokenDetailUseCase,
        getTokenPreviewUseCase,
        getTokenUriUseCase,
        updateCollectionCustomizationUseCase,
        listCollectionBiddingBidBookUseCase,
        listCollectionBiddingPriceTiersUseCase,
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
        "/tmp/artgod-api-test-media-cache",
        null,
        API_SECURITY_CONFIG,
        {
            mode: APP_DEPLOYMENT_MODE.PublicSingleCollection,
            publicCollectionScope: {
                chainRef: "ethereum",
                collectionRef: "terraforms",
            },
        },
        undefined,
        null,
        competitionPresetsUseCase,
        competitionPresetReapplyUseCase,
        new CollectionViewsUseCase(1, chainsReadModel, collectionsReadModel, {
            getTraitCatalogRebuild,
            requestTraitCatalogRebuild,
        }),
    );
    cachedApp = backendAppModule.createBackendApp({
        host: "127.0.0.1",
        port: 42710,
        defaultChainId: 1,
        dbPath,
        rpc: {
            endpoints: [{ url: "https://rpc-a.example", weight: 1 }],
            retryPolicy: API_TEST_RPC_RETRY_POLICY,
            resilience: getDefaultRpcEndpointResilienceConfig(),
        },
        wethAddress: WETH_ADDRESS,
        natsUrl: "nats://127.0.0.1:42720",
        natsStreamPrefix: "artgod",
        userlandUiDistDir: null,
        ipfs: {
            gatewayOrigin: DEFAULT_IPFS_GATEWAY_ORIGIN,
        },
        mediaCache: {
            tokenImagesDir: "/tmp/artgod-api-test-media-cache",
        },
        blockExplorer: getDefaultBlockExplorerConfig(),
        httpFetch: getDefaultHttpFetchResilienceConfig(),
        security: API_SECURITY_CONFIG,
        deployment: {
            mode: APP_DEPLOYMENT_MODE.PublicSingleCollection,
            publicCollectionScope: {
                chainRef: "ethereum",
                collectionRef: "terraforms",
            },
        },
        queryCache: {
            provider: QUERY_CACHE_PROVIDERS.Memory,
            publicCollection: {
                detailRefreshMs: 5000,
                previewWarmRefreshMs: 600000,
            },
            publicBlockspace: {
                refreshMs: 5000,
            },
            tokenPreview: {
                maxEntries: 16,
                freshMs: 600_000,
                staleMs: 1_200_000,
                warmupConcurrency: 2,
            },
        },
        bootstrap: {
            imageCacheMaxSourceBytes: 26214400,
        },
        sync: {
            backfillBatchSize: 50,
        },
        metrics: {
            enabled: getSettingDefaultBoolean("BACKEND_METRICS_ENABLED"),
            host: "127.0.0.1",
            port: getSettingDefaultNumber("BACKEND_METRICS_PORT"),
        },
        apm: {
            enabled: getSettingDefaultBoolean("BACKEND_APM_ENABLED"),
            serviceNamespace: getSettingDefault(
                "BACKEND_APM_SERVICE_NAMESPACE",
            ),
            spanProfiles: {
                enabled: getSettingDefaultBoolean(
                    "BACKEND_APM_SPAN_PROFILES_ENABLED",
                ),
            },
            traces: {
                enabled: getSettingDefaultBoolean("BACKEND_APM_TRACES_ENABLED"),
                otlpHttpUrl: getSettingDefault("OBSERVABILITY_OTLP_HTTP_URL"),
            },
            profiles: {
                enabled: getSettingDefaultBoolean(
                    "BACKEND_APM_PROFILES_ENABLED",
                ),
                pyroscopeUrl: getSettingDefault("OBSERVABILITY_PYROSCOPE_URL"),
            },
        },
        integrations: {
            opensea: ENABLED_OPENSEA_INTEGRATION,
        },
        openseaApi: API_TEST_OPENSEA_API_CONFIG,
        bidding: {
            trustOpenSeaSignedZoneTraitOffers:
                DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
            bidBookLiveRefresh: DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
            bidBookSnapshotStaleMs: DEFAULT_BIDDING_BID_BOOK_SNAPSHOT_STALE_MS,
            runtimeHeartbeat: {
                intervalMs: DEFAULT_BIDDING_RUNTIME_HEARTBEAT_INTERVAL_MS,
                staleMs: DEFAULT_BIDDING_RUNTIME_HEARTBEAT_STALE_MS,
            },
        },
    });
    await app.ready();
    await publicApp.ready();
    await cachedApp.ready();
});

afterAll(async () => {
    await Promise.all([
        app?.close(),
        publicApp?.close(),
        cachedApp?.close(),
        fs.rm(dbPath, { force: true }),
        fs.rm(`${dbPath}-shm`, { force: true }),
        fs.rm(`${dbPath}-wal`, { force: true }),
    ]);
});

describe("backend api routes", () => {
    it("loads one card for a one-token page in a 17,001-token aggregate offer book", async () => {
        const { ExtensionAwareCollectionDetailRead } =
            await import("./infra/collections/extension-aware-collection-detail-read.js");
        const hydrate = vi.spyOn(
            ExtensionAwareCollectionDetailRead.prototype,
            "listCollectionTokenCardsByIds",
        );
        const collectionId =
            getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id;
        db.exec("SAVEPOINT aggregate_token_offers");
        try {
            clearTradingJobFixtures();
            db.prepare(
                "INSERT INTO collection_extension_installs(chain_id,collection_id,extension_key,config_json) VALUES(1,?,?,'{}')",
            ).run(collectionId, NFT111K_EXTENSION_KEY);
            seedIndexedTokenOffers(collectionId, 17_001);
            const response = await resolve(
                "GET",
                "/api/ethereum/milady/bidding/bids?limit=1",
            );
            expect(response.statusCode).toBe(200);
            expect(response.payload.tokenOfferCards).toMatchObject({
                totalItems: 17_001,
                totalOffers: 17_001,
                marketplaceBiddingSupportedTotalItems: 17_001,
                items: [{ tokenId: "110001" }],
            });
            expect(
                hydrate.mock.calls.map(([params]) => params.tokenIds),
            ).toEqual([["110001"]]);
        } finally {
            hydrate.mockRestore();
            db.exec("ROLLBACK TO aggregate_token_offers");
            db.exec("RELEASE aggregate_token_offers");
        }
    });
    it.each(Object.values(TRADING_BIDDING_BID_BOOK_SOURCE))(
        "looks up and saves the single matching token in a 33,001-token offer book from %s",
        async (source) => {
            const { ExtensionAwareCollectionDetailRead } =
                await import("./infra/collections/extension-aware-collection-detail-read.js");
            const collectionId =
                getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id;
            const base = "/api/ethereum/milady/bidding";
            const csrf = await issueAdminCsrf();
            const selection = {
                type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenOfferFilter,
                traits: [{ key: "Edition", value: "Proof" }],
                traitJoinMode: COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And,
            };
            db.exec("SAVEPOINT large_filtered_token_offers");
            const hydrate = vi.spyOn(
                ExtensionAwareCollectionDetailRead.prototype,
                "listCollectionTokenCardsByIds",
            );
            try {
                clearTradingJobFixtures();
                seedIndexedTokenOffers(collectionId, 33_001);
                if (source === TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot)
                    useBotSnapshotForTokenOffers(collectionId);
                db.prepare(
                    `
                    INSERT INTO token_attributes (chain_id, collection_id, contract_address, token_id, attribute_id, source_kind, source_key)
                    VALUES (1, ?, ?, '110001', ?, ?, ?)
                `,
                ).run(
                    collectionId,
                    MILADY_ADDRESS,
                    insertCollectionAttribute(
                        MILADY_ADDRESS,
                        "Edition",
                        "Proof",
                    ),
                    TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
                    TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
                );
                db.prepare(
                    "INSERT INTO collection_extension_installs(chain_id,collection_id,extension_key,config_json) VALUES(1,?,?,'{}')",
                ).run(collectionId, NFT111K_EXTENSION_KEY);
                for (const catalogEnabled of [true, false]) {
                    if (!catalogEnabled)
                        db.prepare(
                            "DELETE FROM collection_extension_installs WHERE collection_id=?",
                        ).run(collectionId);
                    const page = await resolve(
                        "GET",
                        base + "/bids?limit=1&traits=Edition:Proof",
                    );
                    expect(page.statusCode).toBe(200);
                    expect(page.payload.bidBook.state.source).toBe(source);
                    expect(page.payload.tokenOfferCards).toMatchObject({
                        totalItems: 1,
                        items: [{ tokenId: "110001" }],
                    });
                    hydrate.mockClear();
                    const lookup = await resolve(
                        "POST",
                        base + "/jobs/tokens/lookup",
                        { selection },
                        csrf,
                    );
                    expect(lookup.statusCode).toBe(200);
                    expect(lookup.payload.tokenIds).toEqual(["110001"]);
                    const saved = await resolve(
                        "PUT",
                        base + "/jobs/tokens/batch",
                        {
                            selection,
                            status: TRADING_JOB_STATUS.Paused,
                            floorEth: "0.1",
                            ceilingEth: "0.2",
                            deltaEth: "0.01",
                        },
                        csrf,
                    );
                    expect(saved.statusCode).toBe(200);
                    expect(saved.payload.jobs).toMatchObject([
                        {
                            status: TRADING_JOB_STATUS.Paused,
                            target: { tokenId: "110001" },
                        },
                    ]);
                    if (catalogEnabled) {
                        for (const [request] of hydrate.mock.calls)
                            expect(request.tokenIds).toEqual(["110001"]);
                    }
                }
            } finally {
                hydrate.mockRestore();
                db.exec("ROLLBACK TO large_filtered_token_offers");
                db.exec("RELEASE large_filtered_token_offers");
            }
        },
        30_000,
    );
    it("scopes collection reads, continuations and local rebuilds to the selected published view", async () => {
        const collectionId =
            getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id;
        const base = "/api/ethereum/milady";
        const discovery = buildCollectionViewsPath("ethereum", "milady");
        const rebuilds = buildTraitCatalogRebuildsPath("ethereum", "milady");
        const pin = { key: "Hat", value: "Beanie" };
        const view = {
            id: "fixture-view",
            label: "Beanies",
            parent: { id: "headwear", label: "Headwear" },
            pinnedTraits: [pin],
        };
        const mapperVersion = nft111kTraitCatalog.availableVersion(view);
        db.exec("SAVEPOINT collection_view_api_fixture");
        db.prepare(
            "INSERT INTO collection_extension_installs(chain_id,collection_id,extension_key,enabled,config_json) VALUES(1,?,?,1,'{}')",
        ).run(collectionId, NFT111K_EXTENSION_KEY);
        try {
            db.prepare(
                "INSERT INTO trait_catalog_views(chain_id,collection_id,view_id,descriptor_json) VALUES(1,?,?,?)",
            ).run(collectionId, view.id, JSON.stringify(view));
            const generation = Number(
                db
                    .prepare(
                        "INSERT INTO trait_catalog_generations(chain_id,collection_id,view_id,mapper_version) VALUES(1,?,?,?)",
                    )
                    .run(collectionId, view.id, mapperVersion).lastInsertRowid,
            );
            db.prepare(
                "UPDATE trait_catalog_views SET active_generation=? WHERE chain_id=1 AND collection_id=? AND view_id=?",
            ).run(generation, collectionId, view.id);
            for (const id of ["1", "2"]) {
                db.prepare(
                    "INSERT INTO trait_catalog_members(chain_id,collection_id,view_id,token_id,revision,scope_key) VALUES(1,?,?,?,1,?)",
                ).run(collectionId, view.id, id, pin.key);
            }
            db.prepare(
                "INSERT INTO trait_catalog_projections(chain_id,collection_id,view_id,generation,token_id,revision,tree_json) VALUES(1,?,?,?,'1',1,'[]')",
            ).run(collectionId, view.id, generation);
            db.prepare(
                "INSERT INTO trait_catalog_values(chain_id,collection_id,view_id,generation,token_id,field_id,label,value,native_key,native_value,native_field_key) VALUES(1,?,?,?,'1','Colour','Colour','quiet','Mood','Calm',NULL)",
            ).run(collectionId, view.id, generation);
            const query = new URLSearchParams({
                [TRAIT_CATALOG_QUERY.View]: view.id,
                [TRAIT_CATALOG_QUERY.Generation]: String(generation),
            });
            expect((await resolve("GET", discovery)).payload).toMatchObject({
                required: true,
                selectedViewId: null,
                views: [
                    {
                        id: view.id,
                        classified: 2,
                        ready: 1,
                        generation,
                        pinnedTraits: [pin],
                    },
                ],
            });
            expect(
                (await resolve("GET", discovery + "?token_id=1")).payload
                    .selectedViewId,
            ).toBe(view.id);
            const groupQuery = new URLSearchParams({
                [TRAIT_CATALOG_QUERY.Group]: view.parent.id,
            });
            expect(
                (await resolve("GET", discovery + "?" + groupQuery)).payload
                    .selectedGroupId,
            ).toBe(view.parent.id);
            const all = await resolve(
                "GET",
                base + "?token_status=all&limit=1",
            );
            expect(all.statusCode).toBe(200);
            expect(all.payload.tokens.totalItems).toBeGreaterThan(2);
            expect(all.payload.traits.facets).toEqual([]); // Hat and Mood belong to individual token views.
            expect(all.payload.catalogContext).toMatchObject({
                viewId: null,
                catalog: TRAIT_CATALOG.Canonical,
                nativeSelection: [],
            });
            const unknownFilter = await resolve(
                "GET",
                base + "?token_status=all&traits=Hat:Beanie",
            );
            expect(
                unknownFilter.payload.catalogContext.nativeSelection,
            ).toBeNull();
            const group = await resolve(
                "GET",
                base + "?" + groupQuery + "&token_status=all",
            );
            expect(group.statusCode).toBe(200);
            expect(group.payload.tokens.totalItems).toBe(2);
            expect(group.payload.catalogContext).toMatchObject({
                groupId: view.parent.id,
                catalog: TRAIT_CATALOG.Canonical,
                nativeSelection: null,
            });
            expect(
                (
                    await resolve(
                        "GET",
                        base +
                            "?" +
                            groupQuery +
                            "&cursor=" +
                            encodeURIComponent(all.payload.tokens.nextCursor),
                    )
                ).statusCode,
            ).toBe(400);
            for (const invalid of [
                new URLSearchParams({ [TRAIT_CATALOG_QUERY.Group]: "unknown" }),
                new URLSearchParams([...groupQuery, ...query]),
                new URLSearchParams([
                    ...groupQuery,
                    [TRAIT_CATALOG_QUERY.Catalog, TRAIT_CATALOG.Derived],
                ]),
                new URLSearchParams({
                    [TRAIT_CATALOG_QUERY.Generation]: String(generation),
                }),
            ])
                expect(
                    (await resolve("GET", base + "?" + invalid)).statusCode,
                ).toBe(400);
            expect(
                (await resolve("GET", base + "/1?" + groupQuery)).statusCode,
            ).toBe(200);
            expect(
                (await resolve("GET", base + "/10?" + groupQuery)).statusCode,
            ).toBe(404);
            const browse = await resolve(
                "GET",
                base + "?" + query + "&token_status=all&limit=1",
            );
            expect(browse.statusCode).toBe(200);
            expect(browse.payload.tokens).toMatchObject({
                totalItems: 2,
                items: [
                    {
                        tokenId: "1",
                        attributes: [{ key: "Colour", value: "quiet" }],
                    },
                ],
            });
            expect(browse.payload.traits.facets).toMatchObject([
                {
                    key: "Colour",
                    values: [
                        {
                            tokenCount: 1,
                            native: { key: "Mood", value: "Calm" },
                        },
                    ],
                },
            ]);
            // A higher offer on another token must not consume a slot or enter the total.
            const maker = "0x2424242424242424242424242424242424242424";
            for (const [tokenId, price] of [
                ["10", "3000000000000000000"],
                ["2", "2000000000000000000"],
                ["1", "1000000000000000000"],
            ]) {
                insertOrderFixture({
                    id: "scoped-card-" + tokenId,
                    side: "buy",
                    contract: MILADY_ADDRESS,
                    tokenId,
                    maker,
                    sourceScopeKind: "token",
                    price,
                    currency: WETH_ADDRESS,
                    sourceStatus: "active",
                    fillabilityStatus: "fillable",
                    validFrom: 1,
                    validUntil: 4_000_000_000,
                });
            }
            const offers =
                base +
                "/bidding/bids?" +
                query +
                "&maker=" +
                maker +
                "&limit=1";
            const first = await resolve("GET", offers);
            expect(first.statusCode).toBe(200);
            expect(first.payload.tokenOfferCards).toMatchObject({
                totalItems: 2,
                totalOffers: 2,
                items: [{ tokenId: "2" }],
            });
            const next = await resolve(
                "GET",
                offers +
                    "&cursor=" +
                    encodeURIComponent(
                        first.payload.tokenOfferCards.nextCursor,
                    ),
            );
            expect(next.payload.tokenOfferCards).toMatchObject({
                totalItems: 2,
                items: [{ tokenId: "1" }],
                nextCursor: null,
            });
            const filteredOffers = await resolve(
                "GET",
                offers + "&traits=Colour:quiet",
            );
            expect(filteredOffers.payload.tokenOfferCards).toMatchObject({
                totalItems: 1,
                totalOffers: 1,
                items: [{ tokenId: "1" }],
            });
            const customization = base + "/customization?" + query;
            const csrf = await issueAdminCsrf();
            const settings = {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: { rangeKeys: ["Rank"] },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: { template: "Card {Colour}" },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: { template: "Activity {Colour}" },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: defaultMediaPurposePolicyUpdateBody(),
            };
            db.prepare(
                "INSERT INTO trait_catalog_values(chain_id,collection_id,view_id,generation,token_id,field_id,label,value) VALUES(1,?,?,?,'1','Rank','Rank','7')",
            ).run(collectionId, view.id, generation);
            const update = await resolve("PUT", customization, settings, csrf);
            expect(update.statusCode).toBe(200);
            expect(
                update.payload.customization.traitFilterPresentation,
            ).toMatchObject({
                availableTraitKeys: ["Colour", "Rank"],
                effectiveConfig: { rangeKeys: ["Rank"] },
            });
            const preview = await resolve("GET", base + "/1/preview");
            expect(preview.payload.token).toMatchObject({
                traitSummary: "Card quiet",
                catalogScope: { id: view.id, generation },
            });
            expect(preview.payload.token).not.toHaveProperty("traitTree");
            expect(
                (
                    await resolve(
                        "GET",
                        buildTokenCardPath({
                            chainRef: "ethereum",
                            collectionRef: "milady",
                            tokenRef: "1",
                        }) +
                            "?" +
                            query,
                    )
                ).payload.token.traitSummary,
            ).toBe("Card quiet");
            expect(
                (await resolve("GET", base + "/activity?kind=sales&" + query))
                    .payload.included.tokensById["1"].traitSummary,
            ).toBe("Activity quiet");
            expect(
                (
                    await resolve("GET", base + "?token_status=all&" + query)
                ).payload.traits.facets.find(
                    (facet: { key: string }) => facet.key === "Rank",
                ),
            ).toMatchObject({ displayKind: "range" });
            const canonicalSettings = await resolve(
                "GET",
                customization + "&trait_catalog=" + TRAIT_CATALOG.Canonical,
            );
            expect(
                canonicalSettings.payload.customization.traitFilterPresentation
                    .availableTraitKeys,
            ).not.toContain("Rank");
            expect(
                canonicalSettings.payload.customization
                    .tokenCardTraitSummaryTemplate.effectiveConfig.template,
            ).toBe("");
            const badRange = await resolve(
                "PUT",
                customization,
                {
                    ...settings,
                    traitFilterPresentation: {
                        selectedSource: "user",
                        userConfig: { rangeKeys: ["Power"] },
                    },
                },
                csrf,
            );
            expect(badRange.statusCode).toBe(400);
            const cursor = encodeURIComponent(browse.payload.tokens.nextCursor);
            const canonical =
                base +
                "?" +
                query +
                "&token_status=all&trait_catalog=" +
                TRAIT_CATALOG.Canonical;
            expect(
                (await resolve("GET", canonical + "&cursor=" + cursor))
                    .statusCode,
            ).toBe(400);
            expect(
                (await resolve("GET", canonical)).payload.traits.facets.map(
                    (f: { key: string }) => f.key,
                ),
            ).toContain("Hat");
            // A client may repeat the visible pin in the request. Membership includes pending tokens.
            const pinnedOnly = await resolve(
                "GET",
                base + "?" + query + "&token_status=all&traits=Hat:Beanie",
            );
            expect(pinnedOnly.payload.tokens.totalItems).toBe(2);
            const selected = await resolve(
                "GET",
                base + "?" + query + "&token_status=all&traits=Colour:quiet",
            );
            expect(selected.payload.catalogContext).toMatchObject({
                viewId: view.id,
                generation,
                pinnedTraits: [pin],
                nativeSelection: [pin, { key: "Mood", value: "Calm" }],
            });
            expect(
                selected.payload.tokens.items.map(
                    (item: { tokenId: string }) => item.tokenId,
                ),
            ).toEqual(["1"]);
            const batch =
                buildLookupBatchTokenBiddingJobsPath({
                    chainRef: "ethereum",
                    collectionRef: "milady",
                }) +
                "?" +
                query;
            const auth = await issueAdminCsrf();
            const filtered = await resolve(
                "POST",
                batch,
                {
                    selection: {
                        type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenBrowserFilter,
                        tokenStatus: "all",
                        traits: [{ key: "Colour", value: "quiet" }],
                    },
                },
                auth,
            );
            expect(filtered.payload.tokenIds).toEqual(["1"]);
            const outside = await resolve(
                "POST",
                batch,
                {
                    selection: {
                        type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
                        tokenIds: ["1", "10"],
                    },
                },
                auth,
            );
            expect(outside.statusCode).toBe(422);
            const batchWrite = base + "/bidding/jobs/tokens/batch?" + query;
            const batchRequest = {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                selection: {
                    type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenBrowserFilter,
                    tokenStatus: "all",
                    traits: [],
                },
            };
            const pageSelection = {
                type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
                tokenIds: ["1", "2"],
            };
            const pageLookup = await resolve(
                "POST",
                batch,
                { selection: pageSelection },
                auth,
            );
            expect(pageLookup.payload.tokenIds).toEqual(pageSelection.tokenIds);
            db.exec("SAVEPOINT page_token_leaves_view");
            try {
                db.prepare(
                    "UPDATE trait_catalog_members SET view_id=NULL WHERE collection_id=? AND token_id='2'",
                ).run(collectionId);
                const commands = listTradingCommandKinds();
                for (const tokenIds of [pageSelection.tokenIds, ["2"]]) {
                    const moved = await resolve(
                        "PUT",
                        batchWrite,
                        {
                            ...batchRequest,
                            selection: { ...pageSelection, tokenIds },
                        },
                        auth,
                    );
                    expect(moved.statusCode).toBe(422);
                }
                expect(listTradingCommandKinds()).toEqual(commands);
            } finally {
                db.exec("ROLLBACK TO page_token_leaves_view");
                db.exec("RELEASE page_token_leaves_view");
            }
            const repository = SqliteBiddingJobsRepository.prototype;
            const write = repository.upsertTokenJobs;
            const commandKinds = listTradingCommandKinds();
            for (const [scopeQuery, changeScope] of [
                [
                    query,
                    () =>
                        db
                            .prepare(
                                "UPDATE trait_catalog_members SET view_id=NULL WHERE collection_id=? AND token_id='2'",
                            )
                            .run(collectionId),
                ],
                [
                    query,
                    () =>
                        db
                            .prepare(
                                "UPDATE trait_catalog_views SET active_generation=? WHERE collection_id=? AND view_id=?",
                            )
                            .run(generation + 1, collectionId, view.id),
                ],
                [
                    groupQuery,
                    () =>
                        db
                            .prepare(
                                "UPDATE trait_catalog_views SET descriptor_json=json_remove(descriptor_json, '$.parent') WHERE collection_id=? AND view_id=?",
                            )
                            .run(collectionId, view.id),
                ],
            ] as const) {
                db.exec("SAVEPOINT changed_batch_scope");
                const hook = vi
                    .spyOn(repository, "upsertTokenJobs")
                    .mockImplementationOnce(function (
                        this: SqliteBiddingJobsRepository,
                        inputs,
                        context,
                    ) {
                        // The reader has finished selecting both tokens before the indexer changes the scope.
                        changeScope();
                        return write.call(this, inputs, context);
                    });
                try {
                    const rejected = await resolve(
                        "PUT",
                        base + "/bidding/jobs/tokens/batch?" + scopeQuery,
                        batchRequest,
                        auth,
                    );
                    expect(hook).toHaveBeenCalledOnce();
                    expect(rejected.statusCode).toBe(422);
                    expect(listTradingCommandKinds()).toEqual(commandKinds);
                } finally {
                    hook.mockRestore();
                    db.exec("ROLLBACK TO changed_batch_scope");
                    db.exec("RELEASE changed_batch_scope");
                }
            }
            const accepted = await resolve(
                "PUT",
                batchWrite,
                batchRequest,
                auth,
            );
            expect(accepted.statusCode).toBe(200);
            expect(accepted.payload.tokenIds).toEqual(["1", "2"]);
            const pending = await resolve("GET", base + "/2?" + query);
            expect(pending.payload.token).toMatchObject({
                attributes: [],
                traitTree: null,
            });
            expect(
                (await resolve("GET", base + "/10?" + query)).statusCode,
            ).toBe(404);
            expect(
                (
                    await resolve("POST", rebuilds + "?" + query, {
                        mapperVersion,
                    })
                ).statusCode,
            ).toBe(403);
            const started = await resolve(
                "POST",
                rebuilds + "?" + query,
                { mapperVersion },
                await issueAdminCsrf(),
            );
            expect(started.payload.rebuild).toMatchObject({
                viewId: view.id,
                status: TRAIT_CATALOG_REBUILD_STATUS.Running,
                total: 2,
            });
            expect(
                (
                    await resolve(
                        "GET",
                        rebuilds + "/" + started.payload.rebuild.runId,
                    )
                ).payload.rebuild,
            ).toEqual(started.payload.rebuild);
            expect(
                (
                    await resolvePublic(
                        "GET",
                        buildCollectionViewsPath("ethereum", "terraforms"),
                    )
                ).payload.required,
            ).toBe(false);
            expect((await resolvePublic("GET", discovery)).statusCode).toBe(
                404,
            );
            expect(
                (
                    await resolvePublic(
                        "POST",
                        buildTraitCatalogRebuildsPath("ethereum", "terraforms"),
                        {},
                        await issueAdminCsrf(),
                    )
                ).statusCode,
            ).toBe(404);
        } finally {
            db.exec("ROLLBACK TO collection_view_api_fixture");
            db.exec("RELEASE collection_view_api_fixture");
        }
    });
    it("returns the default chain", async () => {
        const result = await resolve("GET", "/api/chains/default");
        expect(result.statusCode).toBe(200);
        expect(result.payload.chain.publicChainId).toBe(1);
        expect(result.payload.chain.slug).toBe("ethereum");
        expect(result.payload.chain.averageBlockTimeSeconds).toBe(12);
        expect(result.payload.chain.genesisBlockNumber).toBe(0);
        expect(result.payload.chain.genesisBlockTimestamp).toBe(1_438_269_973);
    });

    it("returns runtime integration config", async () => {
        const result = await resolve("GET", "/api/runtime/config");
        expect(result.statusCode).toBe(200);
        expect(result.payload.integrations.opensea).toEqual(
            ENABLED_OPENSEA_INTEGRATION,
        );
        expect(result.payload.blockExplorer).toEqual(
            getDefaultBlockExplorerConfig(),
        );
        expect(result.payload.bidding.bidBookLiveRefresh).toEqual(
            DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
        );
        expect(result.payload.bidding.trustOpenSeaSignedZoneTraitOffers).toBe(
            DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
        );
    });

    it("returns chain blockspace state on the local API", async () => {
        const result = await resolve("GET", "/api/ethereum/blockspace");

        expect(result.statusCode).toBe(200);
        expect(result.payload.range.gridCellCount).toBe(1024);
    });

    it("returns a blockspace range summary on the local API", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/blockspace/range?from_block=0&to_block=0",
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload.range).toMatchObject({
            fromBlock: 0,
            toBlock: 0,
            blockCount: 1,
            bucketSize: 1,
            syncedBlockCount: 0,
        });
    });

    it("returns public blockspace reads scoped to Terraforms", async () => {
        syncBackfillStateInputs = [];
        syncBackfillRangeInputs = [];

        const state = await resolvePublic(
            "GET",
            "/api/ethereum/blockspace?collection=any",
        );
        expect(state.statusCode).toBe(200);
        expect(syncBackfillStateInputs.at(-1)).toMatchObject({
            collectionRef: "terraforms",
            collectionOptions: "selected",
        });
        expect(state.payload.context.selected).toBe("terraforms");
        expect(state.payload.context.collections).toHaveLength(1);
        expect(state.payload.context.collections[0].slug).toBe("terraforms");

        const range = await resolvePublic(
            "GET",
            "/api/ethereum/blockspace/range?collection=any&from_block=0&to_block=0",
        );
        expect(range.statusCode).toBe(200);
        expect(syncBackfillRangeInputs.at(-1)).toMatchObject({
            collectionRef: "terraforms",
        });
        expect(range.payload.context.selected).toBe("terraforms");
    });

    it("marks cached public blockspace responses with query cache headers", async () => {
        const state = await resolveCached(
            "GET",
            "/api/ethereum/blockspace",
            undefined,
            {
                origin: "http://127.0.0.1:42701",
            },
        );
        expect(state.statusCode).toBe(200);
        expect(state.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()]).toBe(
            "miss",
        );
        const stateHit = await resolveCached("GET", "/api/ethereum/blockspace");
        expect(
            stateHit.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("hit");
        expect(
            state.headers[QUERY_CACHE_DEBUG_TTL_HEADER_NAME.toLowerCase()],
        ).toBe("5000");
        expect(
            Number(
                state.headers[QUERY_CACHE_DEBUG_AGE_HEADER_NAME.toLowerCase()],
            ),
        ).toBeGreaterThanOrEqual(0);
        expect(state.headers["access-control-expose-headers"]).toBeUndefined();

        const range = await resolveCached(
            "GET",
            "/api/ethereum/blockspace/range?from_block=0&to_block=0",
        );
        expect(range.statusCode).toBe(200);
        expect(range.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()]).toBe(
            "miss",
        );
        const rangeHit = await resolveCached(
            "GET",
            "/api/ethereum/blockspace/range?from_block=0&to_block=0",
        );
        expect(
            rangeHit.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("hit");
        expect(
            range.headers[QUERY_CACHE_DEBUG_TTL_HEADER_NAME.toLowerCase()],
        ).toBe("5000");
        expect(
            Number(
                range.headers[QUERY_CACHE_DEBUG_AGE_HEADER_NAME.toLowerCase()],
            ),
        ).toBeGreaterThanOrEqual(0);
    });

    it("resolves ENS owner refs on the public API", async () => {
        const result = await resolvePublic(
            "GET",
            "/api/ethereum/resolve-owner-ref?value=vitalik.eth",
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload).toEqual({
            input: "vitalik.eth",
            resolvedAddress: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
        });
    });

    it("limits public single-collection mode to Terraforms read routes", async () => {
        const terraforms = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms?token_status=all&limit=1",
        );
        expect(terraforms.statusCode).toBe(200);
        expect(terraforms.payload.collection.slug).toBe("terraforms");

        const nonPublicCollection = await resolvePublic(
            "GET",
            "/api/ethereum/milady?token_status=all&limit=1",
        );
        expect(nonPublicCollection.statusCode).toBe(404);
    });

    it("does not register admin routes in public single-collection mode", async () => {
        const collections = await resolvePublic(
            "GET",
            "/api/ethereum/collections?limit=10",
        );
        expect(collections.statusCode).toBe(404);

        const syncBackfillWriteGet = await resolvePublic(
            "GET",
            "/api/ethereum/blockspace/backfill",
        );
        expect(syncBackfillWriteGet.statusCode).toBe(404);

        const syncBackfillWritePost = await resolvePublic(
            "POST",
            "/api/ethereum/blockspace/backfill",
            { fromBlock: 0, toBlock: 0 },
        );
        expect(syncBackfillWritePost.statusCode).toBe(403);

        const bootstrapProbe = await resolvePublic(
            "GET",
            `/api/ethereum/collections/bootstrap/probe?address=${TERRAFORMS_ADDRESS}`,
        );
        expect(bootstrapProbe.statusCode).toBe(404);
        const bootstrapSample = await resolvePublic(
            "POST",
            "/api/ethereum/collections/bootstrap/sample",
            { address: TERRAFORMS_ADDRESS, requestedTokenId: "42" },
        );
        expect(bootstrapSample.statusCode).toBe(403);

        const customization = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms/customization",
        );
        expect(customization.statusCode).toBe(404);

        const csrf = await resolvePublic("GET", "/api/security/csrf");
        expect(csrf.statusCode).toBe(404);

        const biddingBids = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms/bidding/bids",
        );
        expect(biddingBids.statusCode).toBe(200);
        expect(biddingBids.payload.collection.slug).toBe("terraforms");
        expect(biddingBids.payload.bidBook).toBeDefined();

        const tokenBiddingJob = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms/7710/bidding/job",
        );
        expect(tokenBiddingJob.statusCode).toBe(404);

        const tokenBiddingBids = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms/7710/bidding/bids",
        );
        expect(tokenBiddingBids.statusCode).toBe(200);
        expect(tokenBiddingBids.payload.collection.slug).toBe("terraforms");
        expect(tokenBiddingBids.payload.bidBook).toBeDefined();
        expect(tokenBiddingBids.payload.bidBook).not.toHaveProperty(
            "biddingAuthorization",
        );

        const nonPublicBiddingBids = await resolvePublic(
            "GET",
            "/api/ethereum/milady/bidding/bids",
        );
        expect(nonPublicBiddingBids.statusCode).toBe(404);
    });

    it.each([
        COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER.Active,
        TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.Paused,
    ])(
        "rejects collection-scoped own-state %s and accepts supported scopes",
        async (state) => {
            const query = new URLSearchParams({
                [COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope]:
                    COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection,
                [COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.OwnState]: state,
            });
            const invalid = await resolve(
                "GET",
                `/api/ethereum/milady/bidding/bids?${query}`,
            );
            expect(invalid.statusCode).toBe(400);
            expect(invalid.payload).toMatchObject({
                error: "bad_request",
                message: "Use token or trait bids to filter by own bid state",
            });
            for (const scope of [
                COLLECTION_BIDDING_BID_SCOPE_FILTER.Token,
                COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits,
            ]) {
                query.set(
                    COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope,
                    scope,
                );
                const valid = await resolve(
                    "GET",
                    `/api/ethereum/milady/bidding/bids?${query}`,
                );
                expect(valid.statusCode).toBe(200);
                expect(valid.payload.scopeFilter).toBe(scope);
                expect(valid.payload.ownBidStateCounts).not.toBeNull();
            }
        },
    );

    it("keeps pricing filters private and restricted to token/trait scopes", async () => {
        const key = COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.PriceTier;
        for (const scope of [
            COLLECTION_BIDDING_BID_SCOPE_FILTER.Token,
            COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits,
        ]) {
            const query = new URLSearchParams({
                [COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS.BidScope]: scope,
                [key]: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
            });
            const privateResponse = await resolve(
                "GET",
                `/api/ethereum/milady/bidding/bids?${query}`,
            );
            expect(privateResponse.statusCode).toBe(200);
            expect(privateResponse.payload.ownPriceTierCounts).toBeDefined();
            const publicResponse = await resolvePublic(
                "GET",
                `/api/ethereum/terraforms/bidding/bids?${query}`,
            );
            expect(publicResponse.statusCode).toBe(400);
        }
        const invalid = await resolve(
            "GET",
            `/api/ethereum/milady/bidding/bids?bid_scope=collection&${key}=${TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual}`,
        );
        expect(invalid.statusCode).toBe(400);
        const publicResponse = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms/bidding/bids",
        );
        expect(publicResponse.payload.ownPriceTierCounts).toBeNull();
        expect(
            publicResponse.payload.bidBook.bids.every(
                (row: { ownJob?: unknown }) => !row.ownJob,
            ),
        ).toBe(true);
    });

    it("serves price history behind the same public collection scope guard", async () => {
        const allowed = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms/price-history",
        );
        expect(allowed.statusCode).toBe(200);
        expect(allowed.payload.unit).toBe("ETH");
        expect(
            (await resolvePublic("GET", "/api/ethereum/milady/price-history"))
                .statusCode,
        ).toBe(404);
        expect(
            (
                await resolve(
                    "GET",
                    "/api/ethereum/terraforms/price-history?bucket=invalid",
                )
            ).statusCode,
        ).toBe(400);
    });

    it("returns null for tokens without a job", async () => {
        clearTradingJobFixtures();

        const tokenJob = await resolve(
            "GET",
            "/api/ethereum/milady/1/bidding/job",
        );
        expect(tokenJob.statusCode).toBe(200);
        expect(tokenJob.payload.collection.slug).toBe("milady");
        expect(tokenJob.payload.tokenId).toBe("1");
        expect(tokenJob.payload.job).toBeNull();
    });

    it("reads bid book from indexed orders when a collection has no enabled bidding jobs", async () => {
        clearTradingJobFixtures();
        db.prepare("DELETE FROM orders WHERE id IN (?, ?, ?, ?, ?, ?)").run(
            "bid-book-collection",
            "bid-book-token-1",
            "bid-book-token-1-low",
            "bid-book-raw-biome-42",
            "bid-book-biome-42-terrain",
            "bid-book-stream-fallback",
        );
        insertOrderFixture({
            id: "bid-book-collection",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: null,
            sourceScopeKind: "collection",
            price: "100000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            rawRestData: makeOpenSeaBuyOrderPayload({
                orderId: "bid-book-collection",
                contract: MILADY_ADDRESS,
                priceWei: "100000000000000000",
                validFrom: 1,
                validUntil: 4_000_000_000,
            }),
        });
        insertOrderFixture({
            id: "bid-book-token-1",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: "1",
            sourceScopeKind: "token",
            price: "200000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            rawRestData: makeOpenSeaBuyOrderPayload({
                orderId: "bid-book-token-1",
                contract: MILADY_ADDRESS,
                tokenId: "1",
                priceWei: "200000000000000000",
                validFrom: 1,
                validUntil: 4_000_000_000,
            }),
        });
        insertOrderFixture({
            id: "bid-book-token-1-low",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: "1",
            sourceScopeKind: "token",
            price: "9000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            rawRestData: makeOpenSeaBuyOrderPayload({
                orderId: "bid-book-token-1-low",
                contract: MILADY_ADDRESS,
                tokenId: "1",
                priceWei: "9000000000000000",
                validFrom: 1,
                validUntil: 4_000_000_000,
            }),
        });
        insertOrderFixture({
            id: "bid-book-raw-biome-42",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: null,
            sourceScopeKind: "attribute",
            sourceEncodedTokenIds: "1,2,3",
            sourceSchemaJson: {
                kind: TOKEN_SET_SCHEMA_KIND.Attribute,
                data: {
                    collection: MILADY_ADDRESS,
                    attributes: [{ key: "Biome", value: "42" }],
                },
            },
            quantity: "2",
            price: "310000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            rawRestData: {
                order_hash: "bid-book-raw-biome-42",
                protocol_address: "0x0000000000000068f116a894984e2db1123eb395",
                remaining_quantity: 2,
                protocol_data: {
                    parameters: {
                        offerer: "0x9999999999999999999999999999999999999999",
                        offer: [
                            {
                                itemType: 1,
                                token: WETH_ADDRESS,
                                identifierOrCriteria: "0",
                                startAmount: "620000000000000000",
                                endAmount: "620000000000000000",
                            },
                        ],
                        consideration: [
                            {
                                itemType: 4,
                                token: MILADY_ADDRESS,
                                identifierOrCriteria:
                                    "113703377976973476812273708665395356499261988770439230068849221413098206214838",
                                startAmount: "2",
                                endAmount: "2",
                                recipient:
                                    "0x9999999999999999999999999999999999999999",
                            },
                        ],
                        orderType: 3,
                        endTime: "4000000000",
                    },
                },
                criteria: {
                    collection: { slug: "milady" },
                    contract: { address: MILADY_ADDRESS },
                    trait: null,
                    traits: null,
                    numeric_traits: [{ type: "Biome", min: 42, max: 42 }],
                    encoded_token_ids: "1,2,3",
                },
            },
        });
        insertOrderFixture({
            id: "bid-book-biome-42-terrain",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: null,
            sourceScopeKind: "attribute",
            price: "400000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            sourceSchemaJson: {
                kind: TOKEN_SET_SCHEMA_KIND.Attribute,
                data: {
                    collection: MILADY_ADDRESS,
                    attributes: [
                        { key: "Biome", value: "42" },
                        { key: "Mode", value: "Terrain" },
                    ],
                },
            },
            rawRestData: makeOpenSeaBuyOrderPayload({
                orderId: "bid-book-biome-42-terrain",
                contract: MILADY_ADDRESS,
                priceWei: "400000000000000000",
                traits: [
                    { type: "Biome", value: "42" },
                    { type: "Mode", value: "Terrain" },
                ],
                validFrom: 1,
                validUntil: 4_000_000_000,
            }),
        });
        insertOrderFixture({
            id: "bid-book-stream-fallback",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: null,
            maker: "0x8888888888888888888888888888888888888888",
            sourceScopeKind: "collection",
            price: "150000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            rawRestData: { order_hash: "bid-book-stream-fallback" },
            rawStreamData: makeOpenSeaBuyOrderPayload({
                orderId: "bid-book-stream-fallback",
                contract: MILADY_ADDRESS,
                priceWei: "150000000000000000",
                maker: "0x8888888888888888888888888888888888888888",
                validFrom: 1,
                validUntil: 4_000_000_000,
            }),
        });

        const tokenScopedBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids",
        );
        expect(tokenScopedBidBook.statusCode).toBe(200);
        expect(tokenScopedBidBook.payload.scopeFilter).toBe("token");
        const tokenScopedOrderIds = tokenScopedBidBook.payload.bidBook.bids.map(
            (bid: { orderId: string }) => bid.orderId,
        );
        expect(tokenScopedOrderIds).toContain("bid-book-token-1");
        expect(tokenScopedOrderIds).not.toContain("bid-book-token-1-low");
        expect(tokenScopedOrderIds).not.toContain("bid-book-collection");
        expect(tokenScopedOrderIds).not.toContain("bid-book-raw-biome-42");
        expect(tokenScopedOrderIds).not.toContain("bid-book-biome-42-terrain");
        const tokenOneOfferCard =
            tokenScopedBidBook.payload.tokenOfferCards.items.find(
                (card: { tokenId: string }) => card.tokenId === "1",
            );
        expect(tokenOneOfferCard).toMatchObject({
            tokenId: "1",
            offers: [{ orderId: "bid-book-token-1" }],
        });
        expect(tokenOneOfferCard.offers).toHaveLength(1);
        expect(tokenScopedBidBook.payload.tokenOfferCards.totalOffers).toBe(
            tokenScopedBidBook.payload.bidBook.bids.length,
        );

        const collectionBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection",
        );
        expect(collectionBidBook.statusCode).toBe(200);
        expect(collectionBidBook.payload.bidBook.state.source).toBe("orders");
        expect(collectionBidBook.payload.bidBook.state.updatedAt).toEqual(
            expect.any(String),
        );
        expect(collectionBidBook.payload.scopeFilter).toBe("collection");
        const collectionOrderIds = collectionBidBook.payload.bidBook.bids.map(
            (bid: { orderId: string }) => bid.orderId,
        );
        expect(collectionOrderIds).toContain("bid-book-collection");
        expect(collectionOrderIds).toContain("bid-book-stream-fallback");
        expect(collectionOrderIds).not.toContain("bid-book-token-1");
        expect(collectionOrderIds).not.toContain("bid-book-raw-biome-42");
        expect(collectionOrderIds).not.toContain("bid-book-biome-42-terrain");

        const makerFilteredCollectionBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection&maker=0x8888888888888888888888888888888888888888",
        );
        expect(makerFilteredCollectionBidBook.statusCode).toBe(200);
        expect(
            makerFilteredCollectionBidBook.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            ),
        ).toEqual(["bid-book-stream-fallback"]);

        const filteredCollectionBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=traits&traits=Biome:42",
        );
        expect(filteredCollectionBidBook.statusCode).toBe(200);
        expect(filteredCollectionBidBook.payload.scopeFilter).toBe("traits");
        const filteredOrderIds =
            filteredCollectionBidBook.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            );
        expect(filteredOrderIds).not.toContain("bid-book-collection");
        expect(filteredOrderIds).toContain("bid-book-biome-42-terrain");
        const rawTraitBid = filteredCollectionBidBook.payload.bidBook.bids.find(
            (bid: { orderId: string }) =>
                bid.orderId === "bid-book-raw-biome-42",
        );
        expect(rawTraitBid).toMatchObject({
            orderId: "bid-book-raw-biome-42",
            scope: {
                kind: "trait",
                label: "Biome=42",
                traits: [{ type: "Biome", value: "42" }],
            },
            price: {
                kind: TRADING_BIDDING_BID_BOOK_PRICE_KIND.Exact,
                wei: "310000000000000000",
                eth: "0.31",
            },
        });

        const strictTraitBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=traits&trait_join=and&traits=Biome:42",
        );
        expect(strictTraitBidBook.statusCode).toBe(200);
        const strictTraitOrderIds = strictTraitBidBook.payload.bidBook.bids.map(
            (bid: { orderId: string }) => bid.orderId,
        );
        expect(strictTraitOrderIds).toContain("bid-book-raw-biome-42");
        expect(strictTraitOrderIds).not.toContain("bid-book-biome-42-terrain");

        const exactMultiTraitBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=traits&trait_join=and&traits=Biome:42&traits=Mode:Terrain",
        );
        expect(exactMultiTraitBidBook.statusCode).toBe(200);
        const exactMultiTraitOrderIds =
            exactMultiTraitBidBook.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            );
        expect(exactMultiTraitOrderIds).toContain("bid-book-biome-42-terrain");
        expect(exactMultiTraitOrderIds).not.toContain("bid-book-raw-biome-42");

        const tokenBidBook = await resolve(
            "GET",
            "/api/ethereum/milady/1/bidding/bids",
        );
        expect(tokenBidBook.statusCode).toBe(200);
        expect(tokenBidBook.payload.bidBook.state.source).toBe("orders");
        const tokenOrderIds = tokenBidBook.payload.bidBook.bids.map(
            (bid: { orderId: string }) => bid.orderId,
        );
        expect(tokenOrderIds).toEqual(
            expect.arrayContaining(["bid-book-token-1", "bid-book-collection"]),
        );
        expect(tokenOrderIds.indexOf("bid-book-token-1")).toBeLessThan(
            tokenOrderIds.indexOf("bid-book-collection"),
        );
    });

    it("uses the active bot snapshot even when its projection is stale and falls back when the heartbeat expires", async () => {
        clearTradingJobFixtures();
        db.prepare("DELETE FROM orders WHERE id IN (?, ?)").run(
            "bid-book-runtime-orders",
            "bid-book-runtime-snapshot",
        );
        insertOrderFixture({
            id: "bid-book-runtime-orders",
            side: "buy",
            contract: MILADY_ADDRESS,
            tokenId: null,
            maker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            sourceScopeKind: "collection",
            price: "100000000000000000",
            currency: WETH_ADDRESS,
            sourceStatus: "active",
            fillabilityStatus: "fillable",
            validFrom: 1,
            validUntil: 4_000_000_000,
            rawRestData: makeOpenSeaBuyOrderPayload({
                orderId: "bid-book-runtime-orders",
                contract: MILADY_ADDRESS,
                priceWei: "100000000000000000",
                maker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                validFrom: 1,
                validUntil: 4_000_000_000,
            }),
        });

        const collection = getCollectionFixtureByAddress(MILADY_ADDRESS);
        db.prepare(
            "UPDATE collections SET opensea_slug = ? WHERE collection_id = ?",
        ).run("milady", collection.collection_id);
        db.prepare(
            "INSERT INTO trading_jobs " +
                "(job_id, bot_kind, chain_id, collection_id, status, target_kind, token_id, revision) " +
                "VALUES (?, ?, 1, ?, ?, ?, '1', 1)",
        ).run(
            "runtime-source-job",
            TRADING_BOT_KIND.Bidding,
            collection.collection_id,
            TRADING_JOB_STATUS.Enabled,
            TRADING_JOB_TARGET_KIND.Token,
        );
        db.prepare(
            "INSERT INTO trading_bidding_job_specs " +
                "(job_id, floor_wei, ceiling_wei, delta_wei) " +
                "VALUES (?, '100000000000000000', '200000000000000000', '10000000000000000')",
        ).run("runtime-source-job");
        db.prepare(
            "INSERT INTO trading_bidding_bid_book_rows " +
                "(chain_id, collection_id, order_id, source, scope_kind, scope_label, maker, is_own, price_wei, currency_address, snapshot_refreshed_at_ms) " +
                "VALUES (1, ?, ?, ?, ?, 'collection', '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 0, '300000000000000000', ?, ?)",
        ).run(
            collection.collection_id,
            "bid-book-runtime-snapshot",
            TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
            TRADING_BIDDING_BID_SCOPE_KIND.Collection,
            WETH_ADDRESS.toLowerCase(),
            Date.now(),
        );
        db.prepare(
            "INSERT INTO trading_bidding_collection_bid_book_state " +
                "(chain_id, collection_id, source, snapshot_refreshed_at_ms, projected_at, row_count, duration_ms, last_error) " +
                "VALUES (1, ?, ?, ?, ?, 1, 1, NULL)",
        ).run(
            collection.collection_id,
            TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
            Date.now(),
            new Date().toISOString(),
        );

        const noRuntimeHeartbeat = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection",
        );
        expect(noRuntimeHeartbeat.statusCode).toBe(200);
        expect(noRuntimeHeartbeat.payload.bidBook.state.source).toBe("orders");
        expect(noRuntimeHeartbeat.payload.bidBook.biddingBotStatus).toBe(
            TRADING_BOT_LIFECYCLE_STATUS.Inactive,
        );
        expect(
            noRuntimeHeartbeat.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            ),
        ).toContain("bid-book-runtime-orders");

        db.prepare(
            "INSERT INTO trading_bot_runtime_state " +
                "(bot_kind, chain_id, wallet_id, address, state, heartbeat_at, started_at, updated_at, last_error) " +
                "VALUES (?, 1, 'wallet-1', '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ?, ?, ?, ?, NULL)",
        ).run(
            TRADING_BOT_KIND.Bidding,
            TRADING_BOT_RUNTIME_STATE.Running,
            new Date().toISOString(),
            new Date().toISOString(),
            new Date().toISOString(),
        );

        const liveRuntime = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection",
        );
        expect(liveRuntime.statusCode).toBe(200);
        expect(liveRuntime.payload.bidBook.state.source).toBe("bot_snapshot");
        expect(liveRuntime.payload.bidBook.biddingBotStatus).toBe(
            TRADING_BOT_LIFECYCLE_STATUS.Active,
        );
        expect(
            liveRuntime.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            ),
        ).toContain("bid-book-runtime-snapshot");

        db.prepare(
            "UPDATE trading_bot_runtime_state " +
                "SET heartbeat_at = ?, updated_at = ? " +
                "WHERE bot_kind = ? AND chain_id = 1 AND wallet_id = 'wallet-1'",
        ).run(
            new Date(Date.now() - 31_000).toISOString(),
            new Date().toISOString(),
            TRADING_BOT_KIND.Bidding,
        );

        const staleHeartbeat = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection",
        );
        expect(staleHeartbeat.statusCode).toBe(200);
        expect(staleHeartbeat.payload.bidBook.state.source).toBe("orders");
        expect(staleHeartbeat.payload.bidBook.biddingBotStatus).toBe(
            TRADING_BOT_LIFECYCLE_STATUS.Inactive,
        );
        expect(staleHeartbeat.payload.bidBook.ownMakerAddress).toBe(
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        );
        const staleOwnOrder = staleHeartbeat.payload.bidBook.bids.find(
            (bid: { orderId: string }) =>
                bid.orderId === "bid-book-runtime-orders",
        );
        expect(staleOwnOrder?.maker).toMatchObject({
            label: "You",
            isOwn: true,
        });

        db.prepare(
            "UPDATE trading_bot_runtime_state " +
                "SET heartbeat_at = ?, updated_at = ? " +
                "WHERE bot_kind = ? AND chain_id = 1 AND wallet_id = 'wallet-1'",
        ).run(
            new Date().toISOString(),
            new Date().toISOString(),
            TRADING_BOT_KIND.Bidding,
        );

        db.prepare(
            "UPDATE trading_bidding_collection_bid_book_state " +
                "SET snapshot_refreshed_at_ms = ? " +
                "WHERE chain_id = 1 AND collection_id = ? AND source = ?",
        ).run(
            Date.now() - 121_000,
            collection.collection_id,
            TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
        );

        const staleProjection = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection",
        );
        expect(staleProjection.statusCode).toBe(200);
        expect(staleProjection.payload.bidBook.state.source).toBe(
            "bot_snapshot",
        );
        expect(
            staleProjection.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            ),
        ).toContain("bid-book-runtime-snapshot");
        expect(staleProjection.payload.bidBook.biddingBotStatus).toBe(
            TRADING_BOT_LIFECYCLE_STATUS.Active,
        );
    });

    it("enriches own bid rows with backend-owned position and job constraint signals", async () => {
        clearTradingJobFixtures();
        const collection = getCollectionFixtureByAddress(MILADY_ADDRESS);
        db.prepare(
            "DELETE FROM trading_bidding_bid_book_rows WHERE order_id IN (?, ?)",
        ).run("own-signal-bid", "opponent-signal-bid");

        db.prepare(
            "INSERT INTO trading_jobs " +
                "(job_id, bot_kind, chain_id, collection_id, status, target_kind, token_id, revision) " +
                "VALUES (?, ?, 1, ?, ?, ?, NULL, 1)",
        ).run(
            "own-signal-job",
            TRADING_BOT_KIND.Bidding,
            collection.collection_id,
            TRADING_JOB_STATUS.Enabled,
            TRADING_JOB_TARGET_KIND.Collection,
        );
        db.prepare(
            "INSERT INTO trading_bidding_job_specs " +
                "(job_id, floor_wei, ceiling_wei, delta_wei, quantity) " +
                "VALUES (?, '100000000000000000', '200000000000000000', '10000000000000000', 1)",
        ).run("own-signal-job");
        db.prepare(
            "INSERT INTO trading_bidding_job_runtime_state " +
                "(job_id, job_revision, current_price_wei, active_order_id, active_protocol_address, active_order_verified_at, active_expiration_time_ms, bid_position, bid_constraints_json, competitor_price_wei, updated_at) " +
                "VALUES (?, 1, '200000000000000000', ?, NULL, ?, NULL, ?, ?, '210000000000000000', ?)",
        ).run(
            "own-signal-job",
            "own-signal-bid",
            new Date().toISOString(),
            TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
            JSON.stringify([TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling]),
            new Date().toISOString(),
        );
        db.prepare(
            "INSERT INTO trading_bot_runtime_state " +
                "(bot_kind, chain_id, wallet_id, address, state, heartbeat_at, started_at, updated_at, last_error) " +
                "VALUES (?, 1, 'wallet-own-signal', '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ?, ?, ?, ?, NULL)",
        ).run(
            TRADING_BOT_KIND.Bidding,
            TRADING_BOT_RUNTIME_STATE.Running,
            new Date().toISOString(),
            new Date().toISOString(),
            new Date().toISOString(),
        );
        db.prepare(
            "INSERT INTO trading_bidding_bid_book_rows " +
                "(chain_id, collection_id, order_id, source, scope_kind, scope_label, maker, is_own, price_wei, currency_address, snapshot_refreshed_at_ms) " +
                "VALUES (1, ?, ?, ?, ?, 'collection', ?, 0, ?, ?, ?)",
        ).run(
            collection.collection_id,
            "own-signal-bid",
            TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
            TRADING_BIDDING_BID_SCOPE_KIND.Collection,
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "200000000000000000",
            WETH_ADDRESS.toLowerCase(),
            Date.now(),
        );
        db.prepare(
            "INSERT INTO trading_bidding_bid_book_rows " +
                "(chain_id, collection_id, order_id, source, scope_kind, scope_label, maker, is_own, price_wei, currency_address, snapshot_refreshed_at_ms) " +
                "VALUES (1, ?, ?, ?, ?, 'collection', ?, 0, ?, ?, ?)",
        ).run(
            collection.collection_id,
            "opponent-signal-bid",
            TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
            TRADING_BIDDING_BID_SCOPE_KIND.Collection,
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "210000000000000000",
            WETH_ADDRESS.toLowerCase(),
            Date.now(),
        );
        db.prepare(
            "INSERT INTO trading_bidding_collection_bid_book_state " +
                "(chain_id, collection_id, source, snapshot_refreshed_at_ms, projected_at, row_count, duration_ms, last_error) " +
                "VALUES (1, ?, ?, ?, ?, 2, 1, NULL)",
        ).run(
            collection.collection_id,
            TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot,
            Date.now(),
            new Date().toISOString(),
        );

        const response = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection",
        );
        expect(response.statusCode).toBe(200);
        const ownBid = response.payload.bidBook.bids.find(
            (bid: { orderId: string }) => bid.orderId === "own-signal-bid",
        );
        const opponentBid = response.payload.bidBook.bids.find(
            (bid: { orderId: string }) => bid.orderId === "opponent-signal-bid",
        );
        expect(ownBid).toMatchObject({
            maker: { label: "You", isOwn: true },
            ownJob: { jobId: "own-signal-job", priceTierId: null },
            ownStatus: {
                position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
                constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling],
                job: {
                    jobId: "own-signal-job",
                    revision: 1,
                    status: TRADING_JOB_STATUS.Enabled,
                },
            },
        });
        expect(opponentBid?.ownStatus).toBeNull();

        const makerFiltered = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/bids?bid_scope=collection&maker=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        );
        expect(
            makerFiltered.payload.bidBook.bids.map(
                (bid: { orderId: string }) => bid.orderId,
            ),
        ).toEqual(["own-signal-bid"]);
        expect(makerFiltered.payload.bidBook.bids[0]?.ownStatus?.position).toBe(
            TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
        );
    });

    it("renders the first created job intent before the bidding bot starts", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);

        const response = await resolve(
            "GET",
            "/api/ethereum/milady/1/bidding/bids",
        );
        expect(response.statusCode).toBe(200);
        expect(response.payload.bidBook.ownMakerAddress).toBeNull();
        expect(response.payload.bidBook.bids).toContainEqual(
            expect.objectContaining({
                materialization: {
                    kind: TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND.OwnJobIntent,
                    jobId: created.payload.job.jobId,
                    status: TRADING_JOB_STATUS.Enabled,
                    phase: TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.WaitingForBot,
                },
                maker: {
                    address: null,
                    label: "You",
                    isOwn: true,
                },
                placedAt: null,
                validUntil: null,
                ownStatus: null,
            }),
        );
    });

    it("refuses a receipt lookup when the backend has no installed command authority", async () => {
        clearTradingJobFixtures();
        const response = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Paused,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
            },
            {
                ...(await issueAdminCsrf()),
                [RUNTIME_SECURITY.headers.operationId]:
                    "receipt-only-test-operation",
                [RUNTIME_SECURITY.headers.operationRecovery]:
                    RUNTIME_SECURITY.operationRecovery.lookup,
            },
        );
        expect(response.statusCode).toBe(400);
        expect(
            db.prepare<[]>("SELECT 1 FROM trading_job_commands LIMIT 1").get(),
        ).toBeUndefined();
    });

    it("creates and updates token bidding jobs via admin routes", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);
        expect(created.payload.tokenId).toBe("1");
        expect(created.payload.job.status).toBe(TRADING_JOB_STATUS.Enabled);
        expect(created.payload.job.revision).toBe(1);
        expect(created.payload.job.target).toEqual({
            type: "token",
            tokenId: "1",
        });
        expect(created.payload.job.config).toEqual({
            floorEth: "0.1",
            ceilingEth: "0.2",
            deltaEth: "0.01",
            pricingSource: {
                kind: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
            },
        });

        const updated = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Paused,
                floorEth: "0.11",
                ceilingEth: "0.22",
                deltaEth: "0.02",
            },
            csrf,
        );
        expect(updated.statusCode).toBe(200);
        expect(updated.payload.job.status).toBe(TRADING_JOB_STATUS.Paused);
        expect(updated.payload.job.revision).toBe(2);
        expect(updated.payload.job.config).toEqual({
            floorEth: "0.11",
            ceilingEth: "0.22",
            deltaEth: "0.02",
            pricingSource: {
                kind: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
            },
        });

        const tokenJob = await resolve(
            "GET",
            "/api/ethereum/milady/1/bidding/job",
        );
        expect(tokenJob.statusCode).toBe(200);
        expect(tokenJob.payload.job.config).toEqual({
            floorEth: "0.11",
            ceilingEth: "0.22",
            deltaEth: "0.02",
            pricingSource: {
                kind: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual,
            },
        });
        expect(listTradingCommandKinds()).toEqual([
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            TRADING_JOB_COMMAND_KIND.JobPaused,
        ]);
    });

    it("creates price tiers and resolves tier-backed token jobs via admin routes", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const createdTier = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/price-tiers",
            {
                name: "base",
                status: TRADING_JOB_STATUS.Enabled,
                sortOrder: 0,
                parentTierId: null,
                floorConfig: {
                    kind: "fixed",
                    valueEth: "0.12",
                },
                ceilingConfig: {
                    kind: "floor_delta",
                    deltaKind: "absolute",
                    deltaEth: "0.03",
                },
                deltaEth: "0.01",
            },
            csrf,
        );
        expect(createdTier.statusCode).toBe(200);
        expect(createdTier.payload.tier).toMatchObject({
            name: "base",
            resolvedFloorEth: "0.12",
            resolvedCeilingEth: "0.15",
            deltaEth: "0.01",
        });

        const tiers = await resolve(
            "GET",
            "/api/ethereum/milady/bidding/price-tiers",
        );
        expect(tiers.statusCode).toBe(200);
        expect(tiers.payload.settings).toMatchObject({
            tierSelectionMode: TRADING_BIDDING_TIER_SELECTION_MODE.Buttons,
            defaultDeltaEth: "0.001",
        });
        expect(tiers.payload.tiers).toHaveLength(1);

        const createdJob = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Enabled,
                priceTierId: createdTier.payload.tier.tierId,
                deltaEth: "0.99",
            },
            csrf,
        );
        expect(createdJob.statusCode).toBe(200);
        expect(createdJob.payload.job.config).toMatchObject({
            floorEth: "0.12",
            ceilingEth: "0.15",
            deltaEth: "0.01",
            pricingSource: {
                kind: TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.PriceTier,
                tierId: createdTier.payload.tier.tierId,
                tierName: "base",
                resolvedFloorWei: "120000000000000000",
                resolvedCeilingWei: "150000000000000000",
                deltaWei: "10000000000000000",
            },
        });

        const updatedSettings = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/settings",
            {
                tierSelectionMode: TRADING_BIDDING_TIER_SELECTION_MODE.Dropdown,
                defaultDeltaEth: "0.004",
            },
            csrf,
        );
        expect(updatedSettings.statusCode).toBe(200);
        expect(updatedSettings.payload.settings).toMatchObject({
            tierSelectionMode: TRADING_BIDDING_TIER_SELECTION_MODE.Dropdown,
            defaultDeltaEth: "0.004",
        });

        const updatedTier = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/price-tiers",
            {
                tierId: createdTier.payload.tier.tierId,
                name: "base",
                status: TRADING_JOB_STATUS.Enabled,
                sortOrder: 0,
                parentTierId: null,
                floorConfig: {
                    kind: "fixed",
                    valueEth: "0.13",
                },
                ceilingConfig: {
                    kind: "floor_delta",
                    deltaKind: "absolute",
                    deltaEth: "0.04",
                },
                deltaEth: "0.02",
            },
            csrf,
        );
        expect(updatedTier.statusCode).toBe(200);

        const preview = await resolve(
            "GET",
            `/api/ethereum/milady/bidding/price-tiers/${createdTier.payload.tier.tierId}/reapply-preview`,
        );
        expect(preview.statusCode).toBe(200);
        expect(preview.payload.jobs).toHaveLength(1);
        expect(preview.payload.jobs[0]).toMatchObject({
            changed: true,
            before: {
                floorEth: "0.12",
                ceilingEth: "0.15",
                deltaEth: "0.01",
            },
            after: {
                floorEth: "0.13",
                ceilingEth: "0.17",
                deltaEth: "0.02",
            },
        });

        const reapply = () =>
            resolve(
                "POST",
                `/api/ethereum/milady/bidding/price-tiers/${createdTier.payload.tier.tierId}/reapply`,
                { jobIds: [createdJob.payload.job.jobId] },
                csrf,
            );
        await withUnavailableBiddingCollection(async () => {
            expect((await reapply()).statusCode).toBe(422);
        });
        const applied = await reapply();
        expect(applied.statusCode).toBe(200);
        expect(applied.payload.jobs[0].config).toMatchObject({
            floorEth: "0.13",
            ceilingEth: "0.17",
            deltaEth: "0.02",
        });
    });

    it("previews and reapplies selected extra-target jobs while preserving declarations and pinned alternatives", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();
        const path = buildCompetitionPresetsPath("ethereum", "milady");
        const definition = {
            targetTraits: [{ type: "Hat" }],
            extraCompetitionTraits: [{ type: "Mood", value: "Calm" }],
        };
        const v1 = (await resolve("PUT", path, definition, csrf)).payload
            .presets[0];
        const jobs: BiddingJobView[] = [];
        for (const [index, value] of ["Beanie", "Cap"].entries()) {
            const created = await resolve(
                "PUT",
                "/api/ethereum/milady/bidding/jobs/traits",
                {
                    status: index
                        ? TRADING_JOB_STATUS.Paused
                        : TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.1",
                    ceilingEth: "0.2",
                    deltaEth: "0.01",
                    quantity: index + 1,
                    targetTraits: [{ type: "Hat", value }],
                    competitionPresetVersionId: v1.versionId,
                },
                csrf,
            );
            expect(created.statusCode).toBe(200);
            jobs.push(created.payload.job);
        }
        const v2 = (
            await resolve(
                "PUT",
                path,
                {
                    ...definition,
                    presetId: v1.presetId,
                    expectedRevision: 1,
                    extraCompetitionTraits: [{ type: "Mood" }],
                },
                csrf,
            )
        ).payload.presets[0];
        const current = (
            await resolve(
                "PUT",
                "/api/ethereum/milady/bidding/jobs/traits",
                {
                    status: TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.15",
                    ceilingEth: "0.3",
                    deltaEth: "0.02",
                    quantity: 3,
                    targetTraits: [{ type: "Hat", value: "Beanie" }],
                    competitionPresetVersionId: v2.versionId,
                },
                csrf,
            )
        ).payload.job;
        const previewPath = buildCompetitionPresetReapplyPreviewPath(
            "ethereum",
            "milady",
            v1.presetId,
        );
        const applyPath = buildCompetitionPresetReapplyPath(
            "ethereum",
            "milady",
            v1.presetId,
        );
        const preview = await resolve("GET", previewPath);
        expect(preview.statusCode).toBe(200);
        expect(preview.payload.preset).toEqual(v2);
        expect(preview.payload.jobs).toHaveLength(3);
        expect(
            preview.payload.jobs.filter(
                (row: { changed: boolean }) => row.changed,
            ),
        ).toHaveLength(2);
        const selected = jobs[1];
        const body = {
            expectedRevision: 2,
            jobs: [
                {
                    jobId: selected.jobId,
                    expectedRevision: selected.revision,
                    versionId: v1.versionId,
                },
            ],
        };
        expect((await resolve("POST", applyPath, body)).statusCode).toBe(403);
        expect((await resolvePublic("GET", previewPath)).statusCode).toBe(404);
        expect(
            (await resolvePublic("POST", applyPath, body, csrf)).statusCode,
        ).toBe(404);
        await withUnavailableBiddingCollection(async () => {
            const enabled = jobs[0];
            const mixed = {
                ...body,
                jobs: [
                    ...body.jobs,
                    {
                        jobId: enabled.jobId,
                        expectedRevision: enabled.revision,
                        versionId: v1.versionId,
                    },
                ],
            };
            expect(
                (await resolve("POST", applyPath, mixed, csrf)).statusCode,
            ).toBe(422);
            expect(
                (await resolve("POST", applyPath, body, csrf)).statusCode,
            ).toBe(200);
        });
        const applied = await resolve("POST", applyPath, body, csrf);
        expect(applied.statusCode).toBe(200);
        expect(applied.payload.jobs).toHaveLength(1);
        expect(applied.payload.jobs[0]).toMatchObject({
            jobId: selected.jobId,
            target: selected.target,
            status: TRADING_JOB_STATUS.Paused,
            revision: selected.revision + 1,
            config: {
                ...selected.config,
                competitionPreset: {
                    ...selected.config.competitionPreset,
                    versionId: v2.versionId,
                    revision: 2,
                    extraCompetitionTraits: v2.extraCompetitionTraits,
                },
            },
        });
        const after = (await resolve("GET", previewPath)).payload.jobs;
        expect(
            after.find(
                (row: { job: { jobId: string } }) =>
                    row.job.jobId === jobs[0].jobId,
            ).before.versionId,
        ).toBe(v1.versionId);
        expect(
            after.find(
                (row: { job: { jobId: string } }) =>
                    row.job.jobId === current.jobId,
            ).job.revision,
        ).toBe(current.revision);
        expect((await resolve("POST", applyPath, body, csrf)).statusCode).toBe(
            422,
        );
    });

    it("rejects stale and malformed extra-target reapply selections without partial updates", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();
        const path = buildCompetitionPresetsPath("ethereum", "milady");
        const definition = {
            targetTraits: [{ type: "Hat" }],
            extraCompetitionTraits: [{ type: "Mood" }],
        };
        const v1 = (await resolve("PUT", path, definition, csrf)).payload
            .presets[0];
        for (const value of ["Beanie", "Cap"]) {
            await resolve(
                "PUT",
                "/api/ethereum/milady/bidding/jobs/traits",
                {
                    status: TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.1",
                    ceilingEth: "0.2",
                    deltaEth: "0.01",
                    targetTraits: [{ type: "Hat", value }],
                    competitionPresetVersionId: v1.versionId,
                },
                csrf,
            );
        }
        await resolve(
            "PUT",
            path,
            { ...definition, presetId: v1.presetId, expectedRevision: 1 },
            csrf,
        );
        const previewPath = buildCompetitionPresetReapplyPreviewPath(
            "ethereum",
            "milady",
            v1.presetId,
        );
        const applyPath = buildCompetitionPresetReapplyPath(
            "ethereum",
            "milady",
            v1.presetId,
        );
        const preview = (await resolve("GET", previewPath)).payload;
        const body = {
            expectedRevision: 2,
            jobs: preview.jobs.map(
                (row: {
                    job: { jobId: string; revision: number };
                    before: { versionId: string };
                }) => ({
                    jobId: row.job.jobId,
                    expectedRevision: row.job.revision,
                    versionId: row.before.versionId,
                }),
            ),
        };
        const changed = preview.jobs[1].job;
        await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/traits",
            {
                ...changed.config,
                status: changed.status,
                quantity: changed.target.quantity,
                targetTraits: changed.target.targetTraits,
                ceilingEth: "0.25",
            },
            csrf,
        );
        const before = (await resolve("GET", previewPath)).payload;
        const commands = db
            .prepare("SELECT * FROM trading_job_commands ORDER BY command_id")
            .all();
        const rejected = await resolve("POST", applyPath, body, csrf);
        expect(rejected.statusCode).toBe(422);
        expect(rejected.payload.message).toContain("Preview reapply again");
        expect((await resolve("GET", previewPath)).payload).toEqual(before);
        expect(
            db
                .prepare(
                    "SELECT * FROM trading_job_commands ORDER BY command_id",
                )
                .all(),
        ).toEqual(commands);
        for (const malformed of [
            {},
            { ...body, jobs: {} },
            { ...body, expectedRevision: 0 },
            { ...body, jobs: [null] },
            { ...body, jobs: [{ ...body.jobs[0], versionId: 123 }] },
        ]) {
            expect(
                (await resolve("POST", applyPath, malformed, csrf)).statusCode,
            ).toBe(400);
        }
        for (const invalid of [
            { ...body, jobs: [] },
            { ...body, jobs: [body.jobs[0], body.jobs[0]] },
            { ...body, jobs: [{ ...body.jobs[0], jobId: "unknown-job" }] },
        ]) {
            expect(
                (await resolve("POST", applyPath, invalid, csrf)).statusCode,
            ).toBe(422);
        }
        await resolve(
            "PUT",
            path,
            { ...definition, presetId: v1.presetId, expectedRevision: 2 },
            csrf,
        );
        expect(
            (await resolve("POST", applyPath, body, csrf)).payload.message,
        ).toContain("preset changed");
        await resolve(
            "DELETE",
            buildCompetitionPresetsPath("ethereum", "milady", v1.presetId),
            { expectedRevision: 3 },
            csrf,
        );
        expect((await resolve("GET", previewPath)).statusCode).toBe(422);
        expect(
            (
                await resolve(
                    "POST",
                    applyPath,
                    { ...body, expectedRevision: 3 },
                    csrf,
                )
            ).statusCode,
        ).toBe(422);
    });

    it("accepts wildcard source presets while keeping job targets concrete and enforcing source bounds", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();
        const path = buildCompetitionPresetsPath("ethereum", "milady");
        const definition = {
            targetTraits: [{ type: "Hat" }],
            extraCompetitionTraits: [{ type: "Mood", value: "Calm" }],
        };
        const saved = await resolve("PUT", path, definition, csrf);
        expect(saved.statusCode).toBe(200);
        const preset = saved.payload.presets[0];
        expect(preset.targetTraits).toEqual(definition.targetTraits);
        expect((await resolve("GET", path)).payload.presets[0]).toEqual(preset);
        for (const value of ["Beanie", "Cap"]) {
            const targetTraits = [{ type: "Hat", value }];
            const created = await resolve(
                "PUT",
                "/api/ethereum/milady/bidding/jobs/traits",
                {
                    status: TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.1",
                    ceilingEth: "0.2",
                    deltaEth: "0.01",
                    targetTraits,
                    competitionPresetVersionId: preset.versionId,
                },
                csrf,
            );
            expect(created.statusCode).toBe(200);
            expect(created.payload.job.target.targetTraits).toEqual(
                targetTraits,
            );
            expect(created.payload.job.config.competitionPreset.versionId).toBe(
                preset.versionId,
            );
        }
        expect(
            (
                await resolve(
                    "PUT",
                    path,
                    {
                        ...definition,
                        targetTraits: [
                            { type: "Hat" },
                            { type: "Mood" },
                            { type: "Other" },
                        ],
                    },
                    csrf,
                )
            ).statusCode,
        ).toBe(400);
        expect(
            (
                await resolve(
                    "PUT",
                    "/api/ethereum/milady/bidding/jobs/traits",
                    {
                        status: TRADING_JOB_STATUS.Enabled,
                        floorEth: "0.1",
                        ceilingEth: "0.2",
                        deltaEth: "0.01",
                        targetTraits: [{ type: "Mood", value: "Calm" }],
                        competitionPresetVersionId: preset.versionId,
                    },
                    csrf,
                )
            ).statusCode,
        ).toBe(422);
    });

    it("manages competition presets through protected routes and pins selected job versions", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();
        const path = buildCompetitionPresetsPath("ethereum", "milady");
        const definition = {
            targetTraits: [{ type: "Hat", value: "Beanie" }],
            extraCompetitionTraits: [{ type: "Mood", value: "Calm" }],
        };
        expect((await resolve("PUT", path, definition)).statusCode).toBe(403);
        const saved = await resolve("PUT", path, definition, csrf);
        expect(saved.statusCode).toBe(200);
        const v1 = saved.payload.presets[0];
        expect(v1).toMatchObject({
            revision: 1,
            targetTraits: definition.targetTraits,
            extraCompetitionTraits: definition.extraCompetitionTraits,
        });
        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/traits",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                targetTraits: definition.targetTraits,
                competitionPresetVersionId: v1.versionId,
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);
        expect(created.payload.job.config.competitionPreset.versionId).toBe(
            v1.versionId,
        );
        expect(created.payload.job.config).not.toHaveProperty(
            "extraCompetitionTraits",
        );
        // Raw clients cannot change applicability even if the new source is valid.
        for (const targetTraits of [
            [{ type: "Hat", value: "Cap" }],
            [{ type: "Hat" }],
        ]) {
            const rejected = await resolve(
                "PUT",
                path,
                {
                    ...definition,
                    presetId: v1.presetId,
                    expectedRevision: 1,
                    targetTraits,
                },
                csrf,
            );
            expect(rejected.statusCode).toBe(422);
            expect(rejected.payload.message).toBe(
                "Source target cannot change. Create a new preset.",
            );
            expect((await resolve("GET", path)).payload.presets).toEqual([v1]);
        }
        const edited = await resolve(
            "PUT",
            path,
            {
                ...definition,
                presetId: v1.presetId,
                expectedRevision: 1,
                extraCompetitionTraits: [{ type: "Mood" }],
            },
            csrf,
        );
        expect(edited.statusCode).toBe(200);
        expect(edited.payload.presets[0].revision).toBe(2);
        expect(edited.payload.presets[0].targetTraits).toEqual(v1.targetTraits);
        expect(edited.payload.presets[0].versionId).not.toBe(v1.versionId);
        const lookup = await resolve(
            "POST",
            "/api/ethereum/milady/bidding/jobs/target-lookup",
            {
                target: {
                    type: "trait",
                    quantity: 1,
                    targetTraits: definition.targetTraits,
                },
            },
            csrf,
        );
        expect(lookup.statusCode).toBe(200);
        expect(lookup.payload.job.config.competitionPreset.versionId).toBe(
            v1.versionId,
        );
        expect(lookup.payload.job.revision).toBe(created.payload.job.revision);
        expect(
            (
                await resolve(
                    "PUT",
                    path,
                    {
                        ...definition,
                        presetId: v1.presetId,
                        expectedRevision: 1,
                    },
                    csrf,
                )
            ).statusCode,
        ).toBe(422);
        const archived = await resolve(
            "DELETE",
            buildCompetitionPresetsPath("ethereum", "milady", v1.presetId),
            { expectedRevision: 2 },
            csrf,
        );
        expect(archived.statusCode).toBe(200);
        expect(archived.payload.presets).toEqual([]);
        if (!publicApp) throw new Error("Public API test app is unavailable");
        const publicRead = await publicApp.inject({
            method: "GET",
            url: buildCompetitionPresetsPath("ethereum", "terraforms"),
        });
        expect(publicRead.statusCode).toBe(404);
    });

    it("creates clean trait bidding jobs via admin routes", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/traits",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                targetTraits: [
                    { type: "Mood", value: "Calm" },
                    { type: "Hat", value: "Beanie" },
                ],
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);
        expect(created.payload.job.target).toEqual({
            type: "collection",
            quantity: 1,
            targetTraits: [
                { type: "Hat", value: "Beanie" },
                { type: "Mood", value: "Calm" },
            ],
        });

        const updated = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/traits",
            {
                status: TRADING_JOB_STATUS.Paused,
                floorEth: "0.11",
                ceilingEth: "0.22",
                deltaEth: "0.02",
                targetTraits: [
                    { type: "Hat", value: "Beanie" },
                    { type: "Mood", value: "Calm" },
                ],
            },
            csrf,
        );
        expect(updated.statusCode).toBe(200);
        expect(updated.payload.job.jobId).toBe(created.payload.job.jobId);
        expect(updated.payload.job.revision).toBe(2);
        expect(updated.payload.job.status).toBe(TRADING_JOB_STATUS.Paused);

        expect(listTradingCommandKinds()).toEqual([
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            TRADING_JOB_COMMAND_KIND.JobPaused,
        ]);
    });

    it("edits and archives the original native trait job after its last source disappears", async () => {
        db.exec("SAVEPOINT stale_native_target");
        try {
            clearTradingJobFixtures();
            const csrf = await issueAdminCsrf();
            const jobs = "/api/ethereum/milady/bidding/jobs";
            const targetTraits = [{ type: "Mood", value: "Calm" }];
            const declaration = {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                targetTraits,
            };
            const created = await resolve(
                "PUT",
                jobs + "/traits",
                declaration,
                csrf,
            );
            expect(created.statusCode).toBe(200);
            const job = created.payload.job;
            db.prepare(
                "DELETE FROM token_attributes WHERE collection_id=? AND attribute_id IN (SELECT a.id FROM attributes a JOIN attribute_keys k ON k.id=a.attribute_key_id WHERE k.key=? AND a.value=?)",
            ).run(
                getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id,
                targetTraits[0].type,
                targetTraits[0].value,
            );

            const lookup = await resolve(
                "POST",
                jobs + "/target-lookup",
                { target: { type: "trait", quantity: 1, targetTraits } },
                csrf,
            );
            expect(lookup.payload.job.jobId).toBe(job.jobId);
            const edit = await resolve(
                "PUT",
                jobs + "/traits",
                {
                    ...declaration,
                    floorEth: "0.12",
                    status: TRADING_JOB_STATUS.Paused,
                },
                csrf,
            );
            expect(edit.statusCode).toBe(200);
            expect(edit.payload.job).toMatchObject({
                jobId: job.jobId,
                target: job.target,
                status: TRADING_JOB_STATUS.Paused,
                config: { floorEth: "0.12" },
                revision: job.revision + 1,
            });
            const commandsAfterEdit = listTradingCommandKinds();
            // A different quantity creates a separate native declaration.
            expect(
                (
                    await resolve(
                        "PUT",
                        jobs + "/traits",
                        { ...declaration, quantity: 2 },
                        csrf,
                    )
                ).statusCode,
            ).toBe(422);
            expect(listTradingCommandKinds()).toEqual(commandsAfterEdit);
            const archived = await resolve(
                "DELETE",
                jobs + "/" + job.jobId,
                undefined,
                csrf,
            );
            expect(archived.payload.job.status).toBe(
                TRADING_JOB_STATUS.Archived,
            );
            const commandsAfterArchive = listTradingCommandKinds();
            expect(
                (await resolve("PUT", jobs + "/traits", declaration, csrf))
                    .statusCode,
            ).toBe(422);
            expect(listTradingCommandKinds()).toEqual(commandsAfterArchive);
        } finally {
            db.exec("ROLLBACK TO stale_native_target");
            db.exec("RELEASE stale_native_target");
        }
    });

    it("creates collection-wide bidding jobs via admin routes", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/collection",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                quantity: 2,
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);
        expect(created.payload.job.target).toEqual({
            type: "collection",
            quantity: 2,
            targetTraits: [],
        });

        const updated = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/collection",
            {
                status: TRADING_JOB_STATUS.Paused,
                floorEth: "0.11",
                ceilingEth: "0.22",
                deltaEth: "0.02",
                quantity: 2,
            },
            csrf,
        );
        expect(updated.statusCode).toBe(200);
        expect(updated.payload.job.jobId).toBe(created.payload.job.jobId);
        expect(updated.payload.job.revision).toBe(2);
        expect(updated.payload.job.status).toBe(TRADING_JOB_STATUS.Paused);

        expect(listTradingCommandKinds()).toEqual([
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            TRADING_JOB_COMMAND_KIND.JobPaused,
        ]);
    });

    it("looks up and archives non-token bidding jobs through target-agnostic admin routes", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/traits",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                quantity: 2,
                targetTraits: [
                    { type: "Mood", value: "Calm" },
                    { type: "Hat", value: "Beanie" },
                ],
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);

        const lookup = await resolve(
            "POST",
            "/api/ethereum/milady/bidding/jobs/target-lookup",
            {
                target: {
                    type: "trait",
                    quantity: 2,
                    targetTraits: [
                        { type: "Hat", value: "Beanie" },
                        { type: "Mood", value: "Calm" },
                    ],
                },
            },
            csrf,
        );
        expect(lookup.statusCode).toBe(200);
        expect(lookup.payload.job.jobId).toBe(created.payload.job.jobId);

        const archived = await resolve(
            "DELETE",
            `/api/ethereum/milady/bidding/jobs/${created.payload.job.jobId}`,
            undefined,
            csrf,
        );
        expect(archived.statusCode).toBe(200);
        expect(archived.payload.job.status).toBe(TRADING_JOB_STATUS.Archived);

        const missing = await resolve(
            "POST",
            "/api/ethereum/milady/bidding/jobs/target-lookup",
            {
                target: {
                    type: "trait",
                    quantity: 2,
                    targetTraits: [
                        { type: "Hat", value: "Beanie" },
                        { type: "Mood", value: "Calm" },
                    ],
                },
            },
            csrf,
        );
        expect(missing.statusCode).toBe(200);
        expect(missing.payload.job).toBeNull();
        expect(listTradingCommandKinds()).toEqual([
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            TRADING_JOB_COMMAND_KIND.JobArchived,
        ]);
    });

    it("creates batch token bidding jobs from a filtered selection via admin routes", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/bidding/jobs/tokens/batch",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
                selection: {
                    type: "filter",
                    tokenStatus: "all",
                    traits: [{ key: "Hat", value: "Beanie" }],
                    traitRanges: [],
                },
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);
        expect(created.payload.tokenIds).toEqual(["1", "2"]);
        expect(created.payload.jobs).toHaveLength(2);
        expect(created.payload.jobs.map((job: any) => job.target)).toEqual([
            { type: "token", tokenId: "1" },
            { type: "token", tokenId: "2" },
        ]);

        expect(listTradingCommandKinds()).toEqual([
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_KIND.JobCreated,
        ]);
    });

    it("archives token bidding jobs and enqueues active-offer cancellation", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const created = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
            },
            csrf,
        );
        expect(created.statusCode).toBe(200);

        const archived = await resolve(
            "DELETE",
            "/api/ethereum/milady/1/bidding/job",
            undefined,
            csrf,
        );
        expect(archived.statusCode).toBe(200);
        expect(archived.payload.job.status).toBe(TRADING_JOB_STATUS.Archived);
        expect(archived.payload.job.archivedAt).toEqual(expect.any(String));

        const tokenJob = await resolve(
            "GET",
            "/api/ethereum/milady/1/bidding/job",
        );
        expect(tokenJob.statusCode).toBe(200);
        expect(tokenJob.payload.job).toBeNull();
        expect(listTradingCommandKinds()).toEqual([
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            TRADING_JOB_COMMAND_KIND.JobArchived,
        ]);
    });

    it.each([
        ["1/bidding/job", {}],
        [
            "bidding/jobs/tokens/batch",
            {
                selection: {
                    type: "filter",
                    tokenStatus: "all",
                    traits: [],
                    traitRanges: [],
                },
            },
        ],
        ["bidding/jobs/collection", { quantity: 2 }],
        [
            "bidding/jobs/traits",
            { targetTraits: [{ type: "Hat", value: "Beanie" }] },
        ],
    ] as const)(
        "requires live, OpenSea-ready collections before enabling %s",
        async (route, target) => {
            const csrf = await issueAdminCsrf();
            const id =
                getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id;
            const update = db.prepare(
                "UPDATE collections SET status=?, opensea_slug=?, opensea_status=?, opensea_ready_at=? WHERE collection_id=?",
            );
            const save = (status: string) =>
                resolve(
                    "PUT",
                    `/api/ethereum/milady/${route}`,
                    {
                        status,
                        floorEth: "0.1",
                        ceilingEth: "0.2",
                        deltaEth: "0.01",
                        ...target,
                    },
                    csrf,
                );
            db.exec("SAVEPOINT bidding_readiness");
            try {
                clearTradingJobFixtures();
                const readyAt = "2026-01-01T00:00:00Z";
                for (const [status, slug, ready] of [
                    [COLLECTION_STATUS.Bootstrapping, "milady", readyAt],
                    [COLLECTION_STATUS.Live, "milady", null],
                    [COLLECTION_STATUS.Live, null, readyAt],
                ]) {
                    update.run(
                        status,
                        slug,
                        OPENSEA_COLLECTION_STATUS.Pending,
                        ready,
                        id,
                    );
                    expect(
                        (await save(TRADING_JOB_STATUS.Enabled)).statusCode,
                    ).toBe(422);
                    expect(listTradingCommandKinds()).toEqual([]);
                }
                update.run(
                    COLLECTION_STATUS.Live,
                    "milady",
                    OPENSEA_COLLECTION_STATUS.Retrying,
                    readyAt,
                    id,
                );
                expect(
                    (await save(TRADING_JOB_STATUS.Enabled)).statusCode,
                ).toBe(200);
                update.run(
                    COLLECTION_STATUS.Paused,
                    "milady",
                    OPENSEA_COLLECTION_STATUS.Failed,
                    null,
                    id,
                );
                expect((await save(TRADING_JOB_STATUS.Paused)).statusCode).toBe(
                    200,
                );
            } finally {
                db.exec("ROLLBACK TO bidding_readiness");
                db.exec("RELEASE bidding_readiness");
            }
        },
    );

    it.each([
        OPENSEA_MAINNET_SECURITY_POLICY.zeroAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.conduitAddress,
        OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress,
    ])("rejects a reserved bidding contract %s", async (address) => {
        const csrf = await issueAdminCsrf();
        const id = getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id;
        db.exec("SAVEPOINT reserved_bidding_address");
        try {
            clearTradingJobFixtures();
            db.prepare(
                "UPDATE collections SET address=? WHERE collection_id=?",
            ).run(address.toLowerCase(), id);
            const result = await resolve(
                "PUT",
                "/api/ethereum/milady/bidding/jobs/collection",
                {
                    status: TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.1",
                    ceilingEth: "0.2",
                    deltaEth: "0.01",
                },
                csrf,
            );
            expect(result.statusCode).toBe(422);
            expect(listTradingCommandKinds()).toEqual([]);
        } finally {
            db.exec("ROLLBACK TO reserved_bidding_address");
            db.exec("RELEASE reserved_bidding_address");
        }
    });

    it.each([MAX_BIDDING_QUANTITY + 1, Number.MAX_SAFE_INTEGER + 1])(
        "rejects excessive bidding quantity %s at HTTP admission",
        async (quantity) => {
            clearTradingJobFixtures();
            const csrf = await issueAdminCsrf();
            const result = await resolve(
                "PUT",
                "/api/ethereum/milady/bidding/jobs/collection",
                {
                    status: TRADING_JOB_STATUS.Enabled,
                    floorEth: "0.1",
                    ceilingEth: "0.2",
                    deltaEth: "0.01",
                    quantity,
                },
                csrf,
            );
            expect(result.statusCode).toBe(400);
            expect(listTradingCommandKinds()).toEqual([]);
        },
    );

    it("rejects invalid token bidding job payloads", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const invalidStatus = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Archived,
                floorEth: "0.1",
                ceilingEth: "0.2",
                deltaEth: "0.01",
            },
            csrf,
        );
        expect(invalidStatus.statusCode).toBe(400);
        expect(invalidStatus.payload).toEqual({
            error: "bad_request",
            message: "status is invalid",
        });

        const invalidRange = await resolve(
            "PUT",
            "/api/ethereum/milady/1/bidding/job",
            {
                status: TRADING_JOB_STATUS.Enabled,
                floorEth: "0.3",
                ceilingEth: "0.2",
                deltaEth: "0.01",
            },
            csrf,
        );
        expect(invalidRange.statusCode).toBe(422);
        expect(invalidRange.payload).toEqual({
            error: "validation_error",
            message: "floorEth must be <= ceilingEth",
        });
    });

    it("returns 404 when archiving a token without an active bidding job", async () => {
        clearTradingJobFixtures();
        const csrf = await issueAdminCsrf();

        const archived = await resolve(
            "DELETE",
            "/api/ethereum/milady/1/bidding/job",
            undefined,
            csrf,
        );
        expect(archived.statusCode).toBe(404);
        expect(archived.payload).toEqual({
            error: "not_found",
            message: "Unknown bidding job",
        });
    });

    it("reports runtime health with semantic checks", async () => {
        const result = await resolve("GET", "/health/runtime");
        expect(result.statusCode).toBe(200);
        expect(result.payload.ok).toBe(true);
        expect(result.payload.checks).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    key: "backendProcess",
                    status: "pass",
                }),
                expect.objectContaining({ key: "database", status: "pass" }),
                expect.objectContaining({ key: "queue", status: "pass" }),
            ]),
        );
    });

    it("lists collections with cursor pagination", async () => {
        const first = await resolve("GET", "/api/ethereum/collections?limit=1");
        expect(first.statusCode).toBe(200);
        expect(first.payload.page.items).toHaveLength(1);
        expect(first.payload.page.items[0].slug).toBe("milady");
        expect(first.payload.page.items[0].tokenScope).toEqual({
            label: "all contract tokens",
            items: [{ label: "scope", value: "all contract tokens" }],
        });
        expect(first.payload.page.items[0].openseaReadyAt).toBe(
            "2026-01-01T00:00:00Z",
        );
        expect(
            first.payload.page.items[0].openseaSnapshotRefreshedAt,
        ).toBeNull();
        expect(first.payload.page.nextCursor).toEqual(expect.any(String));

        const second = await resolve(
            "GET",
            `/api/ethereum/collections?limit=1&cursor=${encodeURIComponent(first.payload.page.nextCursor)}`,
        );
        expect(second.statusCode).toBe(200);
        expect(second.payload.page.items).toHaveLength(1);
        expect(second.payload.page.items[0].address).toBe(TERRAFORMS_ADDRESS);
    });

    it("filters collections by status", async () => {
        const result = await resolve(
            "GET",
            "/api/1/collections?status=bootstrapping&limit=10",
        );
        expect(result.statusCode).toBe(200);
        expect(result.payload.page.items).toHaveLength(1);
        expect(result.payload.page.items[0].address).toBe(TERRAFORMS_ADDRESS);
    });

    it("omits the retired Admin collection ceiling catalog from both deployments", async () => {
        const retired = "/api/ethereum/bidding/jobs/ceiling-prefills";
        expect((await resolve("GET", retired)).statusCode).toBe(404);
        expect((await resolvePublic("GET", retired)).statusCode).toBe(404);
    });

    it("defaults collection detail to listed tokens sorted by price", async () => {
        const result = await resolve("GET", "/api/ethereum/milady?limit=1");
        expect(result.statusCode).toBe(200);
        expect(result.payload.collection.address).toBe(MILADY_ADDRESS);
        expect(result.payload.tokens.items).toHaveLength(1);
        expect(result.payload.tokens.items[0].tokenId).toBe("1");
        expect(result.payload.tokens.items[0].listingPrice).toBe(
            "500000000000000000",
        );
        expect(result.payload.tokens.items[0].listingCurrency).toBe(
            ZERO_ADDRESS,
        );
        expect(result.payload.tokens.items[0].traitSummary).toBeNull();
        expect(result.payload.tokens.prevCursor).toBeNull();
        expect(result.payload.tokens.nextCursor).toEqual(expect.any(String));
        expect(result.payload.tokens.totalItems).toBe(2);
        expect(result.payload.tokens.rangeStart).toBe(1);
        expect(result.payload.tokens.rangeEnd).toBe(1);
        expect(result.payload.tokens.currentPage).toBe(1);
        expect(result.payload.tokens.totalPages).toBe(2);
    });

    it("marks cached collection detail responses with query cache headers", async () => {
        const warmed = await waitForCachedHit(
            "/api/ethereum/terraforms?limit=250",
        );
        expect(warmed.statusCode).toBe(200);
        expect(
            warmed.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("hit");
        expect(
            warmed.headers[QUERY_CACHE_DEBUG_TTL_HEADER_NAME.toLowerCase()],
        ).toBe("5000");
        expect(
            Number(
                warmed.headers[QUERY_CACHE_DEBUG_AGE_HEADER_NAME.toLowerCase()],
            ),
        ).toBeGreaterThanOrEqual(0);

        const explicitDefaultMode = await resolveCached(
            "GET",
            `/api/ethereum/terraforms?limit=250&${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}`,
        );
        expect(explicitDefaultMode.statusCode).toBe(200);
        expect(
            explicitDefaultMode.headers[
                QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()
            ],
        ).toBe("hit");

        const nonDefaultMode = await resolveCached(
            "GET",
            `/api/ethereum/terraforms?limit=250&${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${TERRAFORMS_MEDIA_MODES.Live}`,
        );
        expect(nonDefaultMode.statusCode).toBe(200);
        expect(
            nonDefaultMode.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("bypass");

        const bypass = await resolveCached(
            "GET",
            "/api/ethereum/terraforms?limit=1",
        );
        expect(bypass.statusCode).toBe(200);
        expect(
            bypass.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("bypass");
        expect(
            bypass.headers[QUERY_CACHE_DEBUG_AGE_HEADER_NAME.toLowerCase()],
        ).toBeUndefined();
        expect(
            bypass.headers[QUERY_CACHE_DEBUG_TTL_HEADER_NAME.toLowerCase()],
        ).toBeUndefined();
    });

    it("returns show-all collection detail with existing token-id ordering", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=all&limit=2",
        );
        expect(result.statusCode).toBe(200);
        expect(result.payload.collection.address).toBe(MILADY_ADDRESS);
        expect(result.payload.tokens.items).toHaveLength(2);
        expect(
            result.payload.tokens.items.map(
                (token: { tokenId: string }) => token.tokenId,
            ),
        ).toEqual(["1", "2"]);
        expect(result.payload.tokens.prevCursor).toBeNull();
        expect(result.payload.tokens.nextCursor).toEqual(expect.any(String));
        expect(result.payload.tokens.totalItems).toBe(3);
        expect(result.payload.tokens.rangeStart).toBe(1);
        expect(result.payload.tokens.rangeEnd).toBe(2);
        expect(result.payload.tokens.currentPage).toBe(1);
        expect(result.payload.tokens.totalPages).toBe(2);
        expect(result.payload.traits.facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ key: "Hat" }),
                expect.objectContaining({ key: "Mood" }),
            ]),
        );
        expect(result.payload.tokens.items[0].listingPrice).toBe(
            "500000000000000000",
        );
        expect(result.payload.tokens.items[1].listingPrice).toBeNull();
    });

    it("returns token detail with snapshot animation media and rarity stats", async () => {
        const result = await resolve("GET", "/api/ethereum/milady/1");
        expect(result.statusCode).toBe(200);
        expect(result.payload.collection.slug).toBe("milady");
        expect(result.payload.token.tokenId).toBe("1");
        expect(result.payload.token.name).toBe("Milady #1");
        expect(result.payload.token.image).toBe("https://example.com/1.png");
        expect(result.payload.token.animationUrl).toBe(
            "https://example.com/1.html",
        );
        expect(result.payload.token.sources).toEqual({
            metadata: DEFAULT_IPFS_GATEWAY_ORIGIN + "/ipfs/1",
            image: "https://example.com/1.png",
            animation: "https://example.com/1.html",
        });
        expect(result.payload.token.listingPrice).toBe("500000000000000000");
        expect(result.payload.token.listingCurrency).toBe(
            "0x0000000000000000000000000000000000000000",
        );
        expect(result.payload.token.attributes).toHaveLength(3);
        expect(result.payload.token.attributes[0]).toMatchObject({
            key: "Hat",
            value: "Beanie",
            tokenCount: 2,
        });
        expect(result.payload.token.attributes[1]).toMatchObject({
            key: "Mood",
            value: "Calm",
            tokenCount: 2,
        });
        expect(result.payload.token.attributes[2]).toMatchObject({
            key: "Power",
            value: "7",
            tokenCount: 1,
        });
        expect(result.payload.token.attributes[0].rarityPercent).toBeCloseTo(
            66.6666,
            3,
        );
        expect(result.payload.token.attributes[1].rarityPercent).toBeCloseTo(
            66.6666,
            3,
        );
        expect(result.payload.token.attributes[2].rarityPercent).toBeCloseTo(
            33.3333,
            3,
        );
        expect(
            result.payload.traitFilterPresentation.effectiveConfig.rangeKeys,
        ).toEqual([]);
    });

    it("returns lightweight token preview media and the token-card trait presentation", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/terraforms/7710/preview",
        );

        expect(result.statusCode).toBe(200);
        expect(Object.keys(result.payload)).toEqual(["media", "token"]);
        expect(result.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.media.defaultMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.media.availableModes).toEqual([
            COLLECTION_MEDIA_MODE_OPTIONS.Snapshot,
            TERRAFORMS_MEDIA_MODE_OPTIONS.Live,
        ]);
        expect(result.payload.media.preference).toEqual({
            label: TERRAFORMS_MEDIA_PREFERENCE_LABEL,
            enabled: TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED,
            defaultEnabled: TERRAFORMS_MEDIA_PREFERENCE_DEFAULT_ENABLED,
        });
        expect(result.payload.media.selectedVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V2Artifact,
        );
        expect(result.payload.media.defaultVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V2Artifact,
        );
        expect(result.payload.media.availableVariants).toEqual([
            TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2Artifact,
            TERRAFORMS_MEDIA_VARIANT_OPTIONS.V2LostTerrain,
            TERRAFORMS_MEDIA_VARIANT_OPTIONS.V0,
        ]);
        const card = await resolve("GET", "/api/ethereum/terraforms/7710/card");
        expect(card.statusCode).toBe(200);
        expect(result.payload.token).toEqual({
            tokenId: "7710",
            image: "data:image/svg+xml;base64,terraforms-v2-image",
            animationUrl: `data:text/html;base64,${Buffer.from("<html><body>terraforms-v2</body></html>", "utf8").toString("base64")}`,
            attributes: card.payload.token.attributes,
            traitSummary: card.payload.token.traitSummary,
        });
    });

    it("returns Terraforms live preview from main-contract tokenHTML", async () => {
        const result = await resolve(
            "GET",
            `/api/ethereum/terraforms/7710/preview?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${TERRAFORMS_MEDIA_MODES.Live}`,
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload.media.selectedMode).toBe(
            TERRAFORMS_MEDIA_MODES.Live,
        );
        expect(result.payload.token.image).toBe(
            "https://example.com/terraforms-default.png",
        );
        expect(result.payload.token.animationUrl).toBe(
            `data:text/html;base64,${Buffer.from("<html><body>terraforms-live</body></html>", "utf8").toString("base64")}`,
        );
    });

    it("returns Terraforms lost-terrain preview only when the token has that variant", async () => {
        const lost = await resolve(
            "GET",
            `/api/ethereum/terraforms/7710/preview?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}&${COLLECTION_MEDIA_QUERY_PARAMS.MediaVariant}=${TERRAFORMS_MEDIA_VARIANTS.V2LostTerrain}`,
        );
        expect(lost.statusCode).toBe(200);
        expect(lost.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(lost.payload.media.selectedVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V2LostTerrain,
        );
        expect(lost.payload.token.image).toBe(
            "data:image/svg+xml;base64,terraforms-lost-image",
        );
        expect(lost.payload.token.animationUrl).toBe(
            `data:text/html;base64,${Buffer.from("<html><body>terraforms-lost</body></html>", "utf8").toString("base64")}`,
        );

        const terrain = await resolve(
            "GET",
            `/api/ethereum/terraforms/7711/preview?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}&${COLLECTION_MEDIA_QUERY_PARAMS.MediaVariant}=${TERRAFORMS_MEDIA_VARIANTS.V2LostTerrain}`,
        );
        expect(terrain.statusCode).toBe(200);
        expect(terrain.payload.media.availableModes).toEqual([
            COLLECTION_MEDIA_MODE_OPTIONS.Snapshot,
            TERRAFORMS_MEDIA_MODE_OPTIONS.Live,
        ]);
        expect(terrain.payload.media.selectedVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V2Artifact,
        );
    });

    it("marks warmed preview responses with query cache headers", async () => {
        await waitForCachedHit("/api/ethereum/terraforms?limit=250");
        const preview = await waitForCachedHit(
            `/api/ethereum/terraforms/7710/preview?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}`,
        );
        expect(preview.statusCode).toBe(200);
        expect(
            preview.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("hit");
        expect(
            preview.headers[QUERY_CACHE_DEBUG_TTL_HEADER_NAME.toLowerCase()],
        ).toBe("1200000");
        expect(
            Number(
                preview.headers[
                    QUERY_CACHE_DEBUG_AGE_HEADER_NAME.toLowerCase()
                ],
            ),
        ).toBeGreaterThanOrEqual(0);
    });

    it("warms preview cache from the default collection page", async () => {
        const page = await waitForCachedHit(
            "/api/ethereum/terraforms?limit=250",
        );
        expect(page.statusCode).toBe(200);
        await waitForAsyncTasks();

        const preview = await resolveCached(
            "GET",
            `/api/ethereum/terraforms/7710/preview?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}`,
        );
        expect(preview.statusCode).toBe(200);
        expect(
            preview.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()],
        ).toBe("hit");
    });

    it("returns collection activity with bidirectional pagination metadata", async () => {
        const first = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=2",
        );

        expect(first.statusCode).toBe(200);
        expect(first.payload.collection.address).toBe(MILADY_ADDRESS);
        expect(first.payload.traits.selected).toEqual([]);
        expect(first.payload.traits.facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ key: "Hat" }),
                expect.objectContaining({ key: "Mood" }),
            ]),
        );
        expect(first.payload.activities.items).toHaveLength(2);
        expect(first.payload.activities.prevCursor).toBeNull();
        expect(first.payload.activities.totalItems).toBe(3);
        expect(first.payload.activities.rangeStart).toBe(1);
        expect(first.payload.activities.rangeEnd).toBe(2);
        expect(first.payload.activities.currentPage).toBe(1);
        expect(first.payload.activities.totalPages).toBe(2);
        expect(first.payload.included.tokensById).toEqual({
            "1": {
                tokenId: "1",
                name: "Milady #1",
                image: "https://example.com/1.png",
                traitSummary: null,
                marketplaceBiddingSupported: true,
                hasMetadata: true,
                metadataUpdatedAt: "2026-01-01T00:00:00Z",
            },
        });
        expect(first.payload.included.hasTraitSummaryTemplate).toBe(false);
        expect(
            first.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([ACTIVITY_KIND.Sale, ACTIVITY_KIND.Transfer]);
        expect(first.payload.activities.items[0]).toMatchObject({
            tokenId: "1",
            sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
            sourceName: "seaport",
            price: "500000000000000000",
            currency: ZERO_ADDRESS,
            txHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        });
        expect(first.payload.activities.items[1]).toMatchObject({
            tokenId: "1",
            sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
            sourceName: "onchain",
            amount: "1",
            from: "0x9999999999999999999999999999999999999999",
            to: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        });
        expect(first.payload.activities.nextCursor).toEqual(expect.any(String));

        const second = await resolve(
            "GET",
            `/api/ethereum/milady/activity?limit=2&cursor=${encodeURIComponent(first.payload.activities.nextCursor)}`,
        );

        expect(second.statusCode).toBe(200);
        expect(
            second.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([ACTIVITY_KIND.ListingCreated]);
        expect(second.payload.activities.prevCursor).toBeNull();
        expect(second.payload.activities.nextCursor).toBeNull();
        expect(second.payload.activities.rangeStart).toBe(3);
        expect(second.payload.activities.rangeEnd).toBe(3);
        expect(second.payload.activities.currentPage).toBe(2);
    });

    it("filters collection activity by grouped kind", async () => {
        const sales = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=10&kind=sales",
        );
        expect(sales.statusCode).toBe(200);
        expect(
            sales.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([ACTIVITY_KIND.Sale]);
        expect(sales.payload.activities.totalItems).toBe(1);

        const listings = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=10&kind=listings",
        );
        expect(listings.statusCode).toBe(200);
        expect(
            listings.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([ACTIVITY_KIND.ListingCreated]);
        expect(listings.payload.activities.totalItems).toBe(1);

        const transfers = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=10&kind=transfers",
        );
        expect(transfers.statusCode).toBe(200);
        expect(
            transfers.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([ACTIVITY_KIND.Transfer]);
        expect(transfers.payload.activities.totalItems).toBe(1);
    });

    it("filters collection activity by token traits while returning collection-wide facets", async () => {
        const matching = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=10&kind=sales&traits=Hat:Beanie,Mood:Calm",
        );
        expect(matching.statusCode).toBe(200);
        expect(matching.payload.traits.selected).toEqual([
            { key: "Hat", value: "Beanie" },
            { key: "Mood", value: "Calm" },
        ]);
        expect(matching.payload.traits.facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ key: "Hat" }),
                expect.objectContaining({ key: "Mood" }),
            ]),
        );
        expect(
            matching.payload.activities.items.map(
                (activity: { tokenId: string | null }) => activity.tokenId,
            ),
        ).toEqual(["1"]);

        const empty = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=10&kind=sales&traits=Hat:Cap",
        );
        expect(empty.statusCode).toBe(200);
        expect(empty.payload.activities.items).toHaveLength(0);
        expect(empty.payload.activities.totalItems).toBe(0);
    });

    it("returns collection-wide trait catalog counts for requested keys", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady/traits/catalog?keys=Hat,Mood",
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload.traitCatalog).toEqual({
            scope: [],
            facets: [
                {
                    key: "Hat",
                    values: [
                        { value: "Cap", tokenCount: 1 },
                        { value: "Beanie", tokenCount: 2 },
                    ],
                },
                {
                    key: "Mood",
                    values: [
                        { value: "Angry", tokenCount: 1 },
                        { value: "Calm", tokenCount: 2 },
                    ],
                },
            ],
        });
    });

    it("returns scoped trait catalog counts for requested keys", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady/traits/catalog?keys=Hat,Mood&scope_traits=Hat:Beanie",
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload.traitCatalog).toEqual({
            scope: [{ key: "Hat", value: "Beanie" }],
            facets: [
                {
                    key: "Hat",
                    values: [{ value: "Beanie", tokenCount: 2 }],
                },
                {
                    key: "Mood",
                    values: [
                        { value: "Angry", tokenCount: 1 },
                        { value: "Calm", tokenCount: 1 },
                    ],
                },
            ],
        });
    });

    it("rejects trait catalog requests without requested keys", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady/traits/catalog",
        );

        expect(result.statusCode).toBe(400);
    });

    it("returns token activity filtered to a single token", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady/1/activity?limit=10",
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload.collection.slug).toBe("milady");
        expect(result.payload.token.tokenId).toBe("1");
        expect(result.payload.included.tokensById).toEqual({
            "1": {
                tokenId: "1",
                name: "Milady #1",
                image: "https://example.com/1.png",
                traitSummary: null,
                marketplaceBiddingSupported: true,
                hasMetadata: true,
                metadataUpdatedAt: "2026-01-01T00:00:00Z",
            },
        });
        expect(result.payload.included.hasTraitSummaryTemplate).toBe(false);
        expect(
            result.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([
            ACTIVITY_KIND.Sale,
            ACTIVITY_KIND.Transfer,
            ACTIVITY_KIND.ListingCreated,
        ]);
        expect(
            result.payload.activities.items.every(
                (activity: { tokenId: string | null }) =>
                    activity.tokenId === "1",
            ),
        ).toBe(true);
        expect(result.payload.activities.items[2]).toMatchObject({
            sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
            sourceName: "opensea",
            side: "sell",
            price: "500000000000000000",
            currency: ZERO_ADDRESS,
            payload: null,
        });

        const listingsOnly = await resolve(
            "GET",
            "/api/ethereum/milady/1/activity?limit=10&kind=listings",
        );
        expect(
            listingsOnly.payload.activities.items.map(
                (activity: { kind: string }) => activity.kind,
            ),
        ).toEqual([ACTIVITY_KIND.ListingCreated]);
    });

    it("serves stored historical prices in collection, token and filtered feeds", async () => {
        const makerA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        const makerB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        // Fixtures are final persisted daily rows, not event history to group at request time.
        for (const [maker, at] of [
            [makerA, 1_726_000_900],
            [makerB, 1_726_001_100],
            [makerA, 1_726_012_860],
        ] as const) {
            insertActivityFixture({
                collectionAddress: MILADY_ADDRESS,
                scopeKind: ACTIVITY_SCOPE_KIND.Token,
                kind: ACTIVITY_KIND.ListingCreated,
                tokenId: "2",
                occurredAt: at,
                sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
                sourceName: "opensea",
                maker,
                side: "sell",
                dedupeKey: `fixture-daily-${maker}-${at}`,
                price: String(at),
                currency: ZERO_ADDRESS,
                orderId: `historical-${at}`,
            });
        }
        const now = Math.floor(Date.now() / 1000);
        for (const [id, price, currency] of [
            ["current-eth", "400000000000000000", ZERO_ADDRESS],
            ["current-weth", "390000000000000000", WETH_ADDRESS],
        ]) {
            insertOrderFixture({
                id,
                price,
                currency,
                maker: makerA,
                side: "sell",
                contract: MILADY_ADDRESS,
                tokenId: "2",
                sourceScopeKind: "token",
                sourceStatus: "active",
                fillabilityStatus: "fillable",
                validFrom: now - 100,
                validUntil: now + 3600,
            });
        }
        const collection = await resolve(
            "GET",
            "/api/ethereum/milady/activity?limit=10&kind=listings",
        );
        expect(collection.statusCode).toBe(200);
        expect(collection.payload.activities.listingHistory).toEqual(
            LISTING_HISTORY_POLICY,
        );
        expect(collection.payload.activities.totalItems).toBe(4);
        const daily = collection.payload.activities.items.filter(
            (row: { tokenId: string }) => row.tokenId === "2",
        );
        expect(daily).toHaveLength(3);
        expect(daily[0]).toMatchObject({
            maker: makerA,
            occurredAt: 1_726_012_860,
            price: "1726012860",
            currency: ZERO_ADDRESS,
            isCollapsed: true,
            collapsedEventCount: null,
        });
        expect(daily[1]).toMatchObject({
            maker: makerB,
            occurredAt: 1_726_001_100,
            price: "1726001100",
            currency: ZERO_ADDRESS,
            orderId: "historical-1726001100",
        });
        expect(daily[2]).toMatchObject({
            maker: makerA,
            occurredAt: 1_726_000_900,
            price: "1726000900",
            orderId: "historical-1726000900",
        });
        expect(
            daily[2].collapsedWindowEndUtc - daily[2].collapsedWindowStartUtc,
        ).toBe(MARKET_DATA_STORAGE_POLICY.utcDaySeconds - 1);

        for (const url of [
            "/api/ethereum/milady/activity?limit=10&kind=listings&traits=Mood:Angry",
            "/api/ethereum/milady/2/activity?limit=10&kind=listings",
        ]) {
            const response = await resolve("GET", url);
            expect(response.statusCode).toBe(200);
            expect(response.payload.activities.totalItems).toBe(3);
            expect(response.payload.activities.items).toEqual(daily);
        }
        // Leave later, unrelated grid tests' shared fixture unchanged.
        db.prepare(
            "DELETE FROM orders WHERE id IN ('current-eth','current-weth')",
        ).run();
    });

    it("returns owner-scoped collection detail with listed tokens first and owner-scoped facets", async () => {
        clearNftBalances(MILADY_ADDRESS);
        insertNftBalance(
            MILADY_ADDRESS,
            "1",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "2",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "10",
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "1",
        );

        const result = await resolve(
            "GET",
            "/api/ethereum/milady?owner=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&token_status=listed_then_unlisted&limit=10",
        );

        expect(result.statusCode).toBe(200);
        expect(
            result.payload.tokens.items.map(
                (token: { tokenId: string }) => token.tokenId,
            ),
        ).toEqual(["1", "2"]);
        expect(result.payload.tokens.items[0].listingPrice).toBe(
            "500000000000000000",
        );
        expect(result.payload.tokens.items[1].listingPrice).toBeNull();
        expect(result.payload.tokens.totalItems).toBe(2);
        expect(result.payload.traits.facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    key: "Hat",
                    displayKind: "set",
                    minValue: null,
                    maxValue: null,
                    values: [
                        {
                            value: "Beanie",
                            tokenCount: 2,
                            marketplaceBiddingSupported: true,
                        },
                    ],
                }),
                expect.objectContaining({
                    key: "Mood",
                    displayKind: "set",
                    minValue: null,
                    maxValue: null,
                    values: [
                        {
                            value: "Angry",
                            tokenCount: 1,
                            marketplaceBiddingSupported: true,
                        },
                        {
                            value: "Calm",
                            tokenCount: 1,
                            marketplaceBiddingSupported: true,
                        },
                    ],
                }),
                expect.objectContaining({
                    key: "Power",
                    displayKind: "set",
                    minValue: null,
                    maxValue: null,
                    values: [
                        {
                            value: "2",
                            tokenCount: 1,
                            marketplaceBiddingSupported: true,
                        },
                        {
                            value: "7",
                            tokenCount: 1,
                            marketplaceBiddingSupported: true,
                        },
                    ],
                }),
            ]),
        );
    });

    it("supports backward paging for owner-scoped listed-then-unlisted mode", async () => {
        clearNftBalances(MILADY_ADDRESS);
        insertNftBalance(
            MILADY_ADDRESS,
            "1",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "2",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "10",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );

        const first = await resolve(
            "GET",
            "/api/ethereum/milady?owner=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&token_status=listed_then_unlisted&limit=1",
        );
        const second = await resolve(
            "GET",
            `/api/ethereum/milady?owner=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&token_status=listed_then_unlisted&limit=1&cursor=${encodeURIComponent(first.payload.tokens.nextCursor)}`,
        );
        const third = await resolve(
            "GET",
            `/api/ethereum/milady?owner=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&token_status=listed_then_unlisted&limit=1&cursor=${encodeURIComponent(second.payload.tokens.nextCursor)}`,
        );

        expect(first.payload.tokens.items[0].tokenId).toBe("1");
        expect(second.payload.tokens.items[0].tokenId).toBe("10");
        expect(third.payload.tokens.items[0].tokenId).toBe("2");
        expect(third.payload.tokens.prevCursor).toEqual(expect.any(String));

        const previousOfThird = await resolve(
            "GET",
            `/api/ethereum/milady?owner=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&token_status=listed_then_unlisted&limit=1&cursor=${encodeURIComponent(third.payload.tokens.prevCursor)}`,
        );
        expect(previousOfThird.payload.tokens.items[0].tokenId).toBe("10");
    });

    it("returns current holder on token detail", async () => {
        clearNftBalances(MILADY_ADDRESS);
        insertNftBalance(
            MILADY_ADDRESS,
            "1",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );

        const result = await resolve("GET", "/api/ethereum/milady/1");

        expect(result.statusCode).toBe(200);
        expect(result.payload.token.currentHolder).toBe(
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        );
        expect(result.payload.token.listingPrice).toBe("500000000000000000");
    });

    it("returns chart context with shared facets, media preferences and public collection scope", async () => {
        const path = buildPriceChartContextPath("ethereum", "terraforms");
        const result = await resolvePublic("GET", path);
        expect(result.statusCode).toBe(200);
        expect(Object.keys(result.payload).sort()).toEqual([
            "chain",
            "collection",
            "media",
            "traits",
        ]);
        expect(result.payload.collection.slug).toBe("terraforms");
        const grid = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms?token_status=all",
        );
        expect(result.payload.traits).toEqual(grid.payload.traits);
        const selected = await resolvePublic(
            "GET",
            path + "?trait=Mode:Terrain&trait_range=Level:3..9",
        );
        expect(selected.statusCode).toBe(200);
        expect(selected.payload.traits).toEqual({
            selected: [{ key: "Mode", value: "Terrain" }],
            selectedRanges: [{ key: "Level", fromValue: "3", toValue: "9" }],
            facets: grid.payload.traits.facets,
        });
        expect(
            (await resolvePublic("GET", path + "?trait_ranges=Level:9..3"))
                .statusCode,
        ).toBe(400);
        expect(result.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        const disabled = await resolvePublic(
            "GET",
            path +
                `?${COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference}=${COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled}`,
        );
        expect(disabled.statusCode).toBe(200);
        expect(disabled.payload.media).not.toEqual(result.payload.media);
        const liveQuery = new URLSearchParams({
            [COLLECTION_MEDIA_QUERY_PARAMS.MediaMode]:
                TERRAFORMS_MEDIA_MODES.Live,
            [COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference]:
                COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled,
        });
        const live = await resolvePublic("GET", path + "?" + liveQuery);
        const liveGrid = await resolvePublic(
            "GET",
            "/api/ethereum/terraforms?" + liveQuery,
        );
        expect(live.statusCode).toBe(200);
        expect(live.payload.media).toEqual(liveGrid.payload.media);
        expect(live.payload.media.selectedMode).toBe(
            TERRAFORMS_MEDIA_MODES.Live,
        );
        expect(
            (
                await resolvePublic(
                    "GET",
                    buildPriceChartContextPath("ethereum", "milady"),
                )
            ).statusCode,
        ).toBe(404);
    });

    it("returns the same single card as the asks grid, with current listing and traits", async () => {
        const grid = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=listed&limit=10",
        );
        const card = await resolve(
            "GET",
            buildTokenCardPath({
                chainRef: "ethereum",
                collectionRef: "milady",
                tokenRef: "1",
            }),
        );
        expect(card.statusCode).toBe(200);
        expect(card.payload.token).toEqual(
            grid.payload.tokens.items.find(
                (token: { tokenId: string }) => token.tokenId === "1",
            ),
        );
        expect(card.payload.token.listingPrice).toBe("500000000000000000");
        expect(card.payload.media).toEqual(grid.payload.media);
    });

    it("keeps single-card reads scoped and returns 404 for absent tokens", async () => {
        const path = (collectionRef: string, tokenRef: string) =>
            buildTokenCardPath({
                chainRef: "ethereum",
                collectionRef,
                tokenRef,
            });
        expect(
            (await resolve("GET", path("milady", "999999"))).statusCode,
        ).toBe(404);
        expect(
            (await resolvePublic("GET", path("milady", "1"))).statusCode,
        ).toBe(404);
        const card = await resolvePublic("GET", path("terraforms", "7710"));
        expect(card.statusCode).toBe(200);
        expect(card.payload.token.image).toBe(
            "data:image/svg+xml;base64,terraforms-v2-image",
        );
        const canonical = await resolvePublic(
            "GET",
            path("terraforms", "7710") +
                `?${COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference}=${COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled}`,
        );
        expect(canonical.statusCode).toBe(200);
        expect(canonical.payload.token.image).toBe(
            "https://example.com/terraforms-default.png",
        );
    });

    it("matches owner-scoped token queries against mixed-case owner refs", async () => {
        clearNftBalances(MILADY_ADDRESS);
        const collection = getCollectionFixtureByAddress(MILADY_ADDRESS);
        db.prepare(
            "INSERT OR REPLACE INTO nft_balances " +
                "(chain_id, collection_id, contract_address, token_id, owner, amount, last_block_number, last_block_hash, last_block_timestamp, last_tx_hash, last_log_index, updated_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
        ).run(
            1,
            collection.collection_id,
            MILADY_ADDRESS,
            "1",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
            1,
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            1_726_000_000,
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            0,
        );

        const result = await resolve(
            "GET",
            "/api/ethereum/milady?owner=0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa&token_status=listed_then_unlisted&limit=10",
        );

        expect(result.statusCode).toBe(200);
        expect(
            result.payload.tokens.items.map(
                (token: { tokenId: string }) => token.tokenId,
            ),
        ).toEqual(["1"]);
    });

    it("returns Terraforms media overrides from extension artifacts", async () => {
        const result = await resolve("GET", "/api/ethereum/terraforms/7710");
        expect(result.statusCode).toBe(200);
        expect(result.payload.collection.address).toBe(TERRAFORMS_ADDRESS);
        expect(result.payload.collection.extensions).toEqual([
            { key: TERRAFORMS_EXTENSION_KEY },
        ]);
        expect(result.payload.collection.activityEventFeeds).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    extensionKey: TERRAFORMS_EXTENSION_KEY,
                    eventKey: TERRAFORMS_EXTENSION_EVENT_KEYS.Terraformed,
                    label: "dreams",
                }),
                expect.objectContaining({
                    extensionKey: TERRAFORMS_EXTENSION_KEY,
                    eventKey: TERRAFORMS_EXTENSION_EVENT_KEYS.Beacon,
                    label: "beacon",
                    filters: expect.objectContaining({
                        eventGroup: {
                            label: "type",
                            options: TERRAFORMS_BEACON_EVENT_GROUP_OPTIONS,
                        },
                    }),
                }),
            ]),
        );
        expect(result.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.media.defaultMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.media.availableModes).toEqual([
            COLLECTION_MEDIA_MODE_OPTIONS.Snapshot,
            TERRAFORMS_MEDIA_MODE_OPTIONS.Live,
        ]);
        expect(result.payload.media.selectedVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V2Artifact,
        );
        expect(result.payload.token.tokenId).toBe("7710");
        expect(result.payload.token.image).toBe(
            "data:image/svg+xml;base64,terraforms-v2-image",
        );
        expect(result.payload.token.animationUrl).toBe(
            `data:text/html;base64,${Buffer.from("<html><body>terraforms-v2</body></html>", "utf8").toString("base64")}`,
        );
    });

    it("returns Terraforms live token detail from main-contract tokenHTML", async () => {
        const result = await resolve(
            "GET",
            `/api/ethereum/terraforms/7710?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${TERRAFORMS_MEDIA_MODES.Live}`,
        );

        expect(result.statusCode).toBe(200);
        expect(result.payload.media.selectedMode).toBe(
            TERRAFORMS_MEDIA_MODES.Live,
        );
        expect(result.payload.token.image).toBe(
            "https://example.com/terraforms-default.png",
        );
        expect(result.payload.token.animationUrl).toBe(
            `data:text/html;base64,${Buffer.from("<html><body>terraforms-live</body></html>", "utf8").toString("base64")}`,
        );
    });

    it("returns Terraforms lost-terrain media only when that variant exists", async () => {
        const lost = await resolve(
            "GET",
            `/api/ethereum/terraforms/7710?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}&${COLLECTION_MEDIA_QUERY_PARAMS.MediaVariant}=${TERRAFORMS_MEDIA_VARIANTS.V2LostTerrain}`,
        );
        expect(lost.statusCode).toBe(200);
        expect(lost.payload.media.selectedVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V2LostTerrain,
        );
        expect(lost.payload.token.image).toBe(
            "data:image/svg+xml;base64,terraforms-lost-image",
        );
        expect(lost.payload.token.animationUrl).toBe(
            `data:text/html;base64,${Buffer.from("<html><body>terraforms-lost</body></html>", "utf8").toString("base64")}`,
        );

        const terrain = await resolve("GET", "/api/ethereum/terraforms/7711");
        expect(terrain.statusCode).toBe(200);
        expect(terrain.payload.media.availableModes).toEqual([
            COLLECTION_MEDIA_MODE_OPTIONS.Snapshot,
            TERRAFORMS_MEDIA_MODE_OPTIONS.Live,
        ]);
    });

    it("returns Terraforms canonical media when snapshot mode is requested", async () => {
        const result = await resolve(
            "GET",
            `/api/ethereum/terraforms/7710?${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}&${COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference}=${COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled}`,
        );
        expect(result.statusCode).toBe(200);
        expect(result.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.media.selectedVariant).toBe(
            TERRAFORMS_MEDIA_VARIANTS.V0,
        );
        expect(result.payload.token.image).toBe(
            "https://example.com/terraforms-default.png",
        );
        expect(result.payload.token.animationUrl).toBe(
            "https://example.com/terraforms-default.html",
        );
    });

    it("returns Terraforms collection tokens with overridden images", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/terraforms?token_status=all&limit=10",
        );
        expect(result.statusCode).toBe(200);
        expect(result.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.tokens.items).toHaveLength(2);
        expect(result.payload.tokens.items[0].tokenId).toBe("7710");
        expect(result.payload.tokens.items[0].image).toBe(
            "data:image/svg+xml;base64,terraforms-v2-image",
        );
        expect(result.payload.tokens.items[0].traitSummary).toBe(
            "Kairo B12 Pulse L7\nTerraform A S0 Y-Seed",
        );
    });

    it("returns Terraforms collection tokens with canonical images in snapshot mode", async () => {
        const result = await resolve(
            "GET",
            `/api/ethereum/terraforms?token_status=all&limit=10&${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}&${COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference}=${COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled}`,
        );
        expect(result.statusCode).toBe(200);
        expect(result.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(result.payload.tokens.items[0].image).toBe(
            "https://example.com/terraforms-default.png",
        );
    });

    it("returns Terraforms activity token includes using the selected media mode", async () => {
        insertActivityFixture({
            collectionAddress: TERRAFORMS_ADDRESS,
            scopeKind: ACTIVITY_SCOPE_KIND.Token,
            kind: ACTIVITY_KIND.Sale,
            tokenId: "7710",
            occurredAt: 1_726_100_000,
            sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
            sourceName: "seaport",
            orderId: "terraforms-sale-7710",
            blockNumber: 22_010_000,
            txHash: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            logIndex: 1,
            from: "0x9999999999999999999999999999999999999999",
            to: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            maker: "0x9999999999999999999999999999999999999999",
            taker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            side: "sell",
            amount: "1",
            price: "1000000000000000000",
            currency: ZERO_ADDRESS,
            dedupeKey:
                "onchain:sale:7710:0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc:1:7710",
        });

        const preferred = await resolve(
            "GET",
            "/api/ethereum/terraforms/activity?limit=10&kind=sales",
        );
        expect(preferred.statusCode).toBe(200);
        expect(preferred.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(preferred.payload.included.hasTraitSummaryTemplate).toBe(true);
        expect(preferred.payload.included.tokensById["7710"].image).toBe(
            "data:image/svg+xml;base64,terraforms-v2-image",
        );
        expect(preferred.payload.included.tokensById["7710"].traitSummary).toBe(
            "Kairo B12 Pulse L7\nTerraform A S0 Y-Seed",
        );

        const snapshot = await resolve(
            "GET",
            `/api/ethereum/terraforms/activity?limit=10&kind=sales&${COLLECTION_MEDIA_QUERY_PARAMS.MediaMode}=${COLLECTION_MEDIA_MODES.Snapshot}&${COLLECTION_MEDIA_QUERY_PARAMS.MediaPreference}=${COLLECTION_MEDIA_PREFERENCE_VALUES.Disabled}`,
        );
        expect(snapshot.statusCode).toBe(200);
        expect(snapshot.payload.media.selectedMode).toBe(
            COLLECTION_MEDIA_MODES.Snapshot,
        );
        expect(snapshot.payload.included.hasTraitSummaryTemplate).toBe(true);
        expect(snapshot.payload.included.tokensById["7710"].image).toBe(
            "https://example.com/terraforms-default.png",
        );
    });

    it("returns extension event media includes for Terraforms activity rows", async () => {
        const txHash =
            "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
        const maker = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const contentHash =
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        insertActivityFixture({
            collectionAddress: TERRAFORMS_ADDRESS,
            scopeKind: ACTIVITY_SCOPE_KIND.Token,
            kind: ACTIVITY_KIND.Custom,
            tokenId: "7710",
            occurredAt: 1_726_100_100,
            sourceKind: ACTIVITY_SOURCE_KIND.Extension,
            sourceName: TERRAFORMS_EXTENSION_KEY,
            blockNumber: 22_010_001,
            txHash,
            logIndex: 8,
            maker,
            payload: {
                eventKey: TERRAFORMS_EXTENSION_EVENT_KEYS.Terraformed,
                contentHash,
            },
            dedupeKey: `${ACTIVITY_SOURCE_KIND.Extension}:${TERRAFORMS_EXTENSION_KEY}:${TERRAFORMS_EXTENSION_EVENT_KEYS.Terraformed}:7710:${txHash}:8`,
        });
        const collection = getCollectionFixtureByAddress(TERRAFORMS_ADDRESS);
        db.prepare(
            "INSERT INTO collection_extension_event_media " +
                "(chain_id, collection_id, extension_key, event_key, contract_address, token_id, media_ref, block_number, block_hash, block_timestamp, tx_hash, log_index, image, render_modes_json) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
            1,
            collection.collection_id,
            TERRAFORMS_EXTENSION_KEY,
            TERRAFORMS_EXTENSION_EVENT_KEYS.Terraformed,
            TERRAFORMS_ADDRESS,
            "7710",
            TERRAFORMS_EXTENSION_EVENT_MEDIA_REFS.TerraformedPreview,
            22_010_001,
            `0x${"44".repeat(32)}`,
            1_726_100_100,
            txHash,
            8,
            "data:image/svg+xml;base64,event-canvas",
            JSON.stringify(TERRAFORMS_EVENT_RENDER_MODE_OPTIONS),
        );

        const query = new URLSearchParams({
            limit: "10",
            [ACTIVITY_FEED_QUERY_PARAMS.ExtensionEvent]: `${TERRAFORMS_EXTENSION_KEY}:${TERRAFORMS_EXTENSION_EVENT_KEYS.Terraformed}`,
        });
        const result = await resolve(
            "GET",
            `/api/ethereum/terraforms/activity?${query.toString()}`,
        );

        expect(result.statusCode).toBe(200);
        const activity = result.payload.activities.items.find(
            (item: { txHash: string }) => item.txHash === txHash,
        );
        expect(activity).toBeDefined();
        expect(
            result.payload.included.eventMediaByActivityId[String(activity.id)],
        ).toMatchObject({
            image: "data:image/svg+xml;base64,event-canvas",
            mediaRef: TERRAFORMS_EXTENSION_EVENT_MEDIA_REFS.TerraformedPreview,
            renderModes: TERRAFORMS_EVENT_RENDER_MODE_OPTIONS,
        });

        for (const [key, value] of [
            [ACTIVITY_FEED_QUERY_PARAMS.TokenId, "7710"],
            [ACTIVITY_FEED_QUERY_PARAMS.Maker, maker],
            [ACTIVITY_FEED_QUERY_PARAMS.ContentHash, contentHash],
        ] as const) {
            const filteredQuery = new URLSearchParams(query);
            filteredQuery.set(key, value);
            const filtered = await resolve(
                "GET",
                `/api/ethereum/terraforms/activity?${filteredQuery.toString()}`,
            );
            expect(filtered.statusCode).toBe(200);
            expect(
                filtered.payload.activities.items.some(
                    (item: { txHash: string }) => item.txHash === txHash,
                ),
            ).toBe(true);
        }
    });

    it("filters Terraforms beacon extension activity rows by event group", async () => {
        const txHash =
            "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
        const maker = "0xcccccccccccccccccccccccccccccccccccccccc";
        insertActivityFixture({
            collectionAddress: TERRAFORMS_ADDRESS,
            scopeKind: ACTIVITY_SCOPE_KIND.Collection,
            kind: ACTIVITY_KIND.Custom,
            tokenId: null,
            occurredAt: 1_726_100_200,
            sourceKind: ACTIVITY_SOURCE_KIND.Extension,
            sourceName: TERRAFORMS_EXTENSION_KEY,
            blockNumber: 22_010_002,
            txHash,
            logIndex: 9,
            maker,
            payload: {
                eventKey: TERRAFORMS_EXTENSION_EVENT_KEYS.Beacon,
                eventGroup: TERRAFORMS_BEACON_EVENT_GROUPS.Mathcastles,
                eventType: TERRAFORMS_BEACON_EVENT_TYPES.BroadcastAdded,
            },
            dedupeKey: `${ACTIVITY_SOURCE_KIND.Extension}:${TERRAFORMS_EXTENSION_KEY}:${TERRAFORMS_EXTENSION_EVENT_KEYS.Beacon}:7:${txHash}:9:`,
        });

        const query = new URLSearchParams({
            limit: "10",
            [ACTIVITY_FEED_QUERY_PARAMS.ExtensionEvent]: `${TERRAFORMS_EXTENSION_KEY}:${TERRAFORMS_EXTENSION_EVENT_KEYS.Beacon}`,
            [ACTIVITY_FEED_QUERY_PARAMS.EventGroup]:
                TERRAFORMS_BEACON_EVENT_GROUPS.Mathcastles,
        });
        const result = await resolve(
            "GET",
            `/api/ethereum/terraforms/activity?${query.toString()}`,
        );

        expect(result.statusCode).toBe(200);
        const activity = result.payload.activities.items.find(
            (item: { txHash: string }) => item.txHash === txHash,
        );
        expect(activity).toMatchObject({
            scopeKind: ACTIVITY_SCOPE_KIND.Collection,
            tokenId: null,
            maker,
            payload: expect.objectContaining({
                eventGroup: TERRAFORMS_BEACON_EVENT_GROUPS.Mathcastles,
            }),
        });
    });

    it("returns collection holders as a forward cursor page", async () => {
        clearNftBalances(MILADY_ADDRESS);
        insertNftBalance(
            MILADY_ADDRESS,
            "1",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "2",
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "10",
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "1",
        );
        insertNftBalance(
            MILADY_ADDRESS,
            "999",
            "0xcccccccccccccccccccccccccccccccccccccccc",
            "1",
        );

        const first = await resolve(
            "GET",
            "/api/ethereum/milady/holders?limit=2",
        );
        expect(first.statusCode).toBe(200);
        expect(first.payload.collection.address).toBe(MILADY_ADDRESS);
        expect(first.payload.holders.items).toEqual([
            {
                owner: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                tokenCount: "2",
                heldPercent: 50,
            },
            {
                owner: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                tokenCount: "1",
                heldPercent: 25,
            },
        ]);
        expect(first.payload.holders.totalItems).toBe(3);
        expect(first.payload.holders.limit).toBe(2);
        expect(first.payload.holders.rangeStart).toBe(1);
        expect(first.payload.holders.rangeEnd).toBe(2);
        expect(first.payload.holders.currentPage).toBe(1);
        expect(first.payload.holders.totalPages).toBe(2);
        expect(first.payload.holders.nextCursor).toEqual(expect.any(String));

        const second = await resolve(
            "GET",
            `/api/ethereum/milady/holders?limit=2&cursor=${encodeURIComponent(first.payload.holders.nextCursor)}`,
        );
        expect(second.statusCode).toBe(200);
        expect(second.payload.holders.items).toEqual([
            {
                owner: "0xcccccccccccccccccccccccccccccccccccccccc",
                tokenCount: "1",
                heldPercent: 25,
            },
        ]);
        expect(second.payload.holders.nextCursor).toBeNull();
        expect(second.payload.holders.rangeStart).toBe(3);
        expect(second.payload.holders.rangeEnd).toBe(3);
        expect(second.payload.holders.currentPage).toBe(2);
        expect(second.payload.holders.totalPages).toBe(2);
    });

    it("normalizes holder owner casing in holder list", async () => {
        clearNftBalances(TERRAFORMS_ADDRESS);
        insertNftBalance(
            TERRAFORMS_ADDRESS,
            "7710",
            "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
            "1",
        );
        insertNftBalance(
            TERRAFORMS_ADDRESS,
            "7711",
            "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
            "1",
        );
        insertNftBalance(
            TERRAFORMS_ADDRESS,
            "7712",
            "0xCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCcCc",
            "1",
        );

        const first = await resolve("GET", "/api/ethereum/terraforms/holders");

        expect(first.statusCode).toBe(200);
        expect(first.payload.holders.items).toHaveLength(3);
        expect(first.payload.holders.items[2].owner).toBe(
            "0xcccccccccccccccccccccccccccccccccccccccc",
        );
        expect(first.payload.holders.nextCursor).toBeNull();
    });

    it("rejects invalid holders cursor values", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady/holders?limit=2&cursor=not-a-valid-cursor",
        );
        expect(result.statusCode).toBe(400);
    });

    it("returns 404 for unknown token detail", async () => {
        const result = await resolve("GET", "/api/ethereum/milady/999999");
        expect(result.statusCode).toBe(404);
    });

    it("supports backward paging with prevCursor", async () => {
        const first = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=all&limit=1",
        );
        const second = await resolve(
            "GET",
            `/api/ethereum/milady?token_status=all&limit=1&cursor=${encodeURIComponent(first.payload.tokens.nextCursor)}`,
        );
        const third = await resolve(
            "GET",
            `/api/ethereum/milady?token_status=all&limit=1&cursor=${encodeURIComponent(second.payload.tokens.nextCursor)}`,
        );

        expect(second.payload.tokens.prevCursor).toBeNull();
        expect(third.payload.tokens.prevCursor).toEqual(expect.any(String));

        const previousOfThird = await resolve(
            "GET",
            `/api/ethereum/milady?token_status=all&limit=1&cursor=${encodeURIComponent(third.payload.tokens.prevCursor)}`,
        );
        expect(previousOfThird.payload.tokens.items[0].tokenId).toBe("2");
    });

    it("applies AND semantics across different trait keys", async () => {
        const result = await resolve(
            "GET",
            "/api/1/milady?token_status=all&traits=Hat:Beanie,Mood:Calm&limit=10",
        );
        expect(result.statusCode).toBe(200);
        expect(
            result.payload.tokens.items.map(
                (token: { tokenId: string }) => token.tokenId,
            ),
        ).toEqual(["1"]);
    });

    it("applies OR semantics for values within the same trait key", async () => {
        const result = await resolve(
            "GET",
            "/api/1/milady?token_status=all&traits=Hat:Beanie,Hat:Cap&limit=10",
        );
        expect(result.statusCode).toBe(200);
        expect(
            result.payload.tokens.items.map(
                (token: { tokenId: string }) => token.tokenId,
            ),
        ).toEqual(["1", "2", "10"]);
    });

    it("reads collection customization defaults and extension overrides", async () => {
        const milady = await resolve(
            "GET",
            "/api/ethereum/milady/customization",
        );
        expect(milady.statusCode).toBe(200);
        expect(
            milady.payload.customization.traitFilterPresentation,
        ).toMatchObject({
            selectedSource: "user",
            userConfig: { rangeKeys: [] },
            extensionConfig: null,
        });
        expect(
            milady.payload.customization.traitFilterPresentation
                .availableTraitKeys,
        ).toEqual(expect.arrayContaining(["Hat", "Mood", "Power"]));
        expect(
            milady.payload.customization.tokenCardTraitSummaryTemplate,
        ).toMatchObject({
            selectedSource: "user",
            userConfig: { template: "" },
            extensionConfig: null,
            effectiveConfig: { template: "" },
        });
        expect(
            milady.payload.customization.activityRowTraitSummaryTemplate,
        ).toMatchObject({
            selectedSource: "user",
            userConfig: { template: "" },
            extensionConfig: null,
            effectiveConfig: { template: "" },
        });
        expect(milady.payload.customization.imageCachePolicy).toMatchObject({
            selectedSource: "user",
            userConfig: {
                imageCacheMode: IMAGE_CACHE_MODE.RefreshOnMetadata,
                maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
            },
            extensionConfig: null,
        });
        expect(milady.payload.customization.mediaPurposePolicy).toMatchObject({
            selectedSource: "user",
            userConfig: {
                tokenCard: COLLECTION_MEDIA_SOURCE.Image,
                fullscreenPreview: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                tokenDetail: COLLECTION_MEDIA_SOURCE.AnimationUrl,
            },
            extensionConfig: null,
        });

        const terraforms = await resolve(
            "GET",
            "/api/ethereum/terraforms/customization",
        );
        expect(terraforms.statusCode).toBe(200);
        expect(
            terraforms.payload.customization.traitFilterPresentation,
        ).toMatchObject({
            selectedSource: "extension",
            extensionConfig: {
                rangeKeys: ["???", TERRAFORMS_RENDERER_SEED_ATTRIBUTE_KEY],
            },
            effectiveConfig: {
                rangeKeys: ["???", TERRAFORMS_RENDERER_SEED_ATTRIBUTE_KEY],
            },
        });
        expect(
            terraforms.payload.customization.traitFilterPresentation
                .availableTraitKeys,
        ).toEqual(expect.arrayContaining(["???"]));
        expect(
            terraforms.payload.customization.tokenCardTraitSummaryTemplate,
        ).toMatchObject({
            selectedSource: "extension",
            extensionConfig: {
                template: TERRAFORMS_TRAIT_SUMMARY_TEMPLATE,
            },
            effectiveConfig: {
                template: TERRAFORMS_TRAIT_SUMMARY_TEMPLATE,
            },
        });
        expect(
            terraforms.payload.customization.activityRowTraitSummaryTemplate,
        ).toMatchObject({
            selectedSource: "extension",
            extensionConfig: {
                template: TERRAFORMS_TRAIT_SUMMARY_TEMPLATE,
            },
            effectiveConfig: {
                template: TERRAFORMS_TRAIT_SUMMARY_TEMPLATE,
            },
        });
        expect(terraforms.payload.customization.imageCachePolicy).toMatchObject(
            {
                selectedSource: "extension",
                extensionConfig: {
                    imageCacheMode: IMAGE_CACHE_MODE.Off,
                    maxDimension: null,
                },
                effectiveConfig: {
                    imageCacheMode: IMAGE_CACHE_MODE.Off,
                    maxDimension: null,
                },
            },
        );
        expect(
            terraforms.payload.customization.mediaPurposePolicy,
        ).toMatchObject({
            selectedSource: "extension",
            extensionConfig: {
                tokenCard: COLLECTION_MEDIA_SOURCE.Image,
                fullscreenPreview: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                tokenDetail: COLLECTION_MEDIA_SOURCE.AnimationUrl,
            },
            effectiveConfig: {
                tokenCard: COLLECTION_MEDIA_SOURCE.Image,
                fullscreenPreview: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                tokenDetail: COLLECTION_MEDIA_SOURCE.AnimationUrl,
            },
        });
    });

    it("updates collection trait filter presentation for tokens, activities and chart context", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        const update = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: ["Power"],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: defaultMediaPurposePolicyUpdateBody(),
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(update.statusCode).toBe(200);
        expect(
            update.payload.customization.traitFilterPresentation,
        ).toMatchObject({
            selectedSource: "user",
            userConfig: { rangeKeys: ["Power"] },
            effectiveConfig: { rangeKeys: ["Power"] },
        });

        const detail = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=all&trait_ranges=Power:3..9&limit=10",
        );
        expect(detail.statusCode).toBe(200);
        expect(detail.payload.traits.selectedRanges).toEqual([
            { key: "Power", fromValue: "3", toValue: "9" },
        ]);
        expect(detail.payload.traits.facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    key: "Power",
                    displayKind: "range",
                    minValue: "2",
                    maxValue: "7",
                }),
            ]),
        );
        expect(
            detail.payload.tokens.items.map(
                (item: { tokenId: string }) => item.tokenId,
            ),
        ).toEqual(["1"]);

        const chart = await resolve(
            "GET",
            buildPriceChartContextPath("ethereum", "milady") +
                "?trait_ranges=Power:3..9",
        );
        expect(chart.statusCode).toBe(200);
        expect(chart.payload.traits).toEqual(detail.payload.traits);

        const activity = await resolve(
            "GET",
            "/api/ethereum/milady/activity?kind=sales&trait_ranges=Power:3..9&limit=10",
        );
        expect(activity.statusCode).toBe(200);
        expect(activity.payload.traits.selectedRanges).toEqual([
            { key: "Power", fromValue: "3", toValue: "9" },
        ]);
        expect(activity.payload.traits.facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    key: "Power",
                    displayKind: "range",
                    minValue: "2",
                    maxValue: "7",
                }),
            ]),
        );
        expect(
            activity.payload.activities.items.map(
                (item: { tokenId: string | null }) => item.tokenId,
            ),
        ).toEqual(["1"]);

        const revert = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: [],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: defaultMediaPurposePolicyUpdateBody(),
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(revert.statusCode).toBe(200);
    });

    it("updates trait summary templates and applies them to token cards and activity includes", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        const update = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: [],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "P{Power}",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "P{Power}",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: defaultMediaPurposePolicyUpdateBody(),
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(update.statusCode).toBe(200);
        expect(
            update.payload.customization.tokenCardTraitSummaryTemplate,
        ).toMatchObject({
            selectedSource: "user",
            effectiveConfig: { template: "P{Power}" },
        });
        expect(
            update.payload.customization.activityRowTraitSummaryTemplate,
        ).toMatchObject({
            selectedSource: "user",
            effectiveConfig: { template: "P{Power}" },
        });

        const detail = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=all&limit=10",
        );
        expect(detail.statusCode).toBe(200);
        expect(detail.payload.tokens.items[0].traitSummary).toBe("P7");
        expect(detail.payload.tokens.items[1].traitSummary).toBe("P2");

        const card = await resolve(
            "GET",
            buildTokenCardPath({
                chainRef: "ethereum",
                collectionRef: "milady",
                tokenRef: "1",
            }),
        );
        expect(card.statusCode).toBe(200);
        expect(card.payload.token.traitSummary).toBe("P7");
        const preview = await resolve("GET", "/api/ethereum/milady/1/preview");
        expect(preview.statusCode).toBe(200);
        expect(preview.payload.token.traitSummary).toBe("P7");
        expect(preview.payload.token.attributes).toEqual(
            card.payload.token.attributes,
        );

        const activity = await resolve(
            "GET",
            "/api/ethereum/milady/activity?kind=sales&limit=10",
        );
        expect(activity.statusCode).toBe(200);
        expect(activity.payload.included.hasTraitSummaryTemplate).toBe(true);
        expect(activity.payload.included.tokensById["1"].traitSummary).toBe(
            "P7",
        );

        const revert = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: [],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: defaultMediaPurposePolicyUpdateBody(),
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(revert.statusCode).toBe(200);
    });

    it("updates media purpose policy and applies it to preview and detail media", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        const unsafeTokenCardUpdate = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: [],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: {
                    selectedSource: "user",
                    userConfig: {
                        tokenCard: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                        fullscreenPreview: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                        tokenDetail: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                    },
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(unsafeTokenCardUpdate.statusCode).toBe(400);

        const update = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: [],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: {
                    selectedSource: "user",
                    userConfig: {
                        tokenCard: COLLECTION_MEDIA_SOURCE.Image,
                        fullscreenPreview: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                        tokenDetail: COLLECTION_MEDIA_SOURCE.AnimationUrl,
                    },
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(update.statusCode).toBe(200);

        const detail = await resolve("GET", "/api/ethereum/milady/1");
        expect(detail.statusCode).toBe(200);
        expect(detail.payload.token.animationUrl).toBe(
            "https://example.com/1.html",
        );

        const collection = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=all&limit=1",
        );
        expect(collection.statusCode).toBe(200);
        expect(collection.payload.tokens.items[0].image).toBe(
            "https://example.com/1.png",
        );

        const preview = await resolve("GET", "/api/ethereum/milady/1/preview");
        expect(preview.statusCode).toBe(200);
        expect(preview.payload.token.animationUrl).toBe(
            "https://example.com/1.html",
        );

        const revert = await resolve(
            "PUT",
            "/api/ethereum/milady/customization",
            {
                traitFilterPresentation: {
                    selectedSource: "user",
                    userConfig: {
                        rangeKeys: [],
                    },
                },
                tokenCardTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                activityRowTraitSummaryTemplate: {
                    selectedSource: "user",
                    userConfig: {
                        template: "",
                    },
                },
                imageCachePolicy: defaultImageCachePolicyUpdateBody(),
                mediaPurposePolicy: defaultMediaPurposePolicyUpdateBody(),
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
            },
        );
        expect(revert.statusCode).toBe(200);
    });

    it("rejects collection address refs", async () => {
        const result = await resolve(
            "GET",
            `/api/ethereum/${MILADY_ADDRESS}?token_status=all&limit=10`,
        );
        expect(result.statusCode).toBe(404);
    });

    it("rejects invalid token browser status values", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady?token_status=bad&limit=10",
        );
        expect(result.statusCode).toBe(400);
    });

    it("rejects invalid owner values on collection detail", async () => {
        const result = await resolve(
            "GET",
            "/api/ethereum/milady?owner=not-an-address&token_status=listed_then_unlisted&limit=10",
        );
        expect(result.statusCode).toBe(400);
    });

    it("persists a setup shared-contract finding for the deployment lookup", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const headers = {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
            cookie: csrf.headers["set-cookie"] as string,
            "x-artgod-csrf": csrf.payload.token as string,
            "content-type": "application/json",
        };
        const body = {
            slug: "deployment-shared-contract",
            address: "0x00000000000000000000000000000000000abcde",
            imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
            standard: COLLECTION_STANDARD.Erc721,
            metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
            scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
            sharedContract: true,
        };
        const invalid = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            { ...body, sharedContract: "true" },
            headers,
        );
        expect(invalid.statusCode).toBe(400);
        const created = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            body,
            headers,
        );
        expect(created.statusCode).toBe(200);
        const step = db
            .prepare(
                "SELECT config_json FROM bootstrap_run_steps WHERE run_id = ? AND step_key = ?",
            )
            .get(created.payload.runId, BOOTSTRAP_STEP_KEY.DeploymentBlock) as {
            config_json: string;
        };
        expect(JSON.parse(step.config_json)).toEqual({ sharedContract: true });
    });

    it("creates and reads bootstrap run via secured endpoints", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        expect(csrf.statusCode).toBe(200);
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;
        expect(token).toHaveLength(32);
        expect(cookie).toContain("artgod_csrf=");

        const create = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "terraforms",
                address: TERRAFORMS_ADDRESS,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                animationSourceField: null,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
                imageCache: {
                    selectedSource: COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
                    imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
                    maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(create.statusCode).toBe(200);
        expect(create.payload.runId).toEqual(expect.any(Number));
        const plannedSteps = db
            .prepare<
                [number]
            >("SELECT step_key, status, blocking, depends_on_json FROM bootstrap_run_steps WHERE run_id = ? ORDER BY rowid ASC")
            .all(create.payload.runId) as Array<{
            step_key: string;
            status: string;
            blocking: number;
            depends_on_json: string;
        }>;
        expect(plannedSteps).toEqual([
            {
                step_key: BOOTSTRAP_STEP_KEY.Anchor,
                status: BOOTSTRAP_STEP_STATUS.Ready,
                blocking: 1,
                depends_on_json: serializeBootstrapStepDependencies([]),
            },
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.Enumeration,
                blocking: 1,
                depends_on_json: serializeBootstrapStepDependencies([
                    BOOTSTRAP_STEP_KEY.Anchor,
                ]),
            }),
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.Metadata,
                blocking: 1,
                depends_on_json: serializeBootstrapStepDependencies([
                    BOOTSTRAP_STEP_KEY.Enumeration,
                ]),
            }),
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.Ownership,
                blocking: 1,
                depends_on_json: serializeBootstrapStepDependencies([
                    BOOTSTRAP_STEP_KEY.Metadata,
                ]),
            }),
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.Backfill,
                blocking: 1,
                depends_on_json: serializeBootstrapStepDependencies([
                    BOOTSTRAP_STEP_KEY.Ownership,
                ]),
            }),
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.CollectionLive,
                blocking: 1,
                depends_on_json: serializeBootstrapStepDependencies([
                    BOOTSTRAP_STEP_KEY.Backfill,
                ]),
            }),
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.DeploymentBlock,
                status: BOOTSTRAP_STEP_STATUS.Ready,
                blocking: 0,
                depends_on_json: serializeBootstrapStepDependencies([]),
            }),
            expect.objectContaining({
                step_key: BOOTSTRAP_STEP_KEY.ImageCache,
                blocking: 0,
                depends_on_json: serializeBootstrapStepDependencies([
                    BOOTSTRAP_STEP_KEY.Metadata,
                ]),
            }),
        ]);
        const createdDetail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}`,
        );
        expect(createdDetail.statusCode).toBe(200);
        expect(
            createdDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.DeploymentBlock,
            ),
        ).toMatchObject({
            blocking: false,
            availableActions: [BOOTSTRAP_STEP_ACTION.Pause],
        });
        const startsBeforeDeploymentActions = bootstrapStartInputs.length;
        for (const action of [
            BOOTSTRAP_STEP_ACTION.Pause,
            BOOTSTRAP_STEP_ACTION.Resume,
        ]) {
            const response = await resolve(
                "POST",
                `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.DeploymentBlock}/${action}`,
                {},
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );
            expect(response.statusCode).toBe(200);
            expect(response.payload.status).toBe(
                action === BOOTSTRAP_STEP_ACTION.Pause
                    ? BOOTSTRAP_STEP_STATUS.Paused
                    : BOOTSTRAP_STEP_STATUS.Ready,
            );
        }
        expect(bootstrapStartInputs.length).toBe(startsBeforeDeploymentActions);
        expect(
            createdDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.Anchor,
            ),
        ).toEqual(
            expect.objectContaining({
                state: "active",
                blocking: true,
                pausable: false,
                paused: false,
                availableActions: [],
            }),
        );
        expect(
            createdDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.ImageCache,
            ),
        ).toEqual(
            expect.objectContaining({
                blocking: false,
                pausable: true,
            }),
        );
        expect(
            createdDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.Ownership,
            ),
        ).toEqual(
            expect.objectContaining({
                blocking: true,
                pausable: true,
            }),
        );
        bootstrapImageCacheProcessInputs = [];
        db.prepare<[number, string, number, number]>(
            "UPDATE bootstrap_runs SET anchor_block = ?, anchor_block_hash = ?, anchor_block_timestamp = ? WHERE run_id = ?",
        ).run(
            24500000,
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            1726000000,
            create.payload.runId,
        );
        db.prepare<[string, number, string]>(
            "UPDATE bootstrap_run_steps SET status = ? WHERE run_id = ? AND step_key = ?",
        ).run(
            BOOTSTRAP_STEP_STATUS.Running,
            create.payload.runId,
            BOOTSTRAP_STEP_KEY.ImageCache,
        );
        const { SqliteBootstrapRunsRepository } =
            await import("./infra/bootstrap/sqlite-bootstrap-runs.js");
        const raceRepository = new SqliteBootstrapRunsRepository();
        expect(
            raceRepository.pauseRunStep({
                runId: create.payload.runId,
                stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
                expectedStatus: BOOTSTRAP_STEP_STATUS.Ready,
            }),
        ).toBe(false);
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status FROM bootstrap_run_steps WHERE run_id = ? AND step_key = ?")
                .get(create.payload.runId, BOOTSTRAP_STEP_KEY.ImageCache),
        ).toEqual({ status: BOOTSTRAP_STEP_STATUS.Running });
        const pauseImageCache = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.ImageCache}/${BOOTSTRAP_STEP_ACTION.Pause}`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(pauseImageCache.statusCode).toBe(200);
        expect(pauseImageCache.payload).toEqual({
            runId: create.payload.runId,
            stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
            status: BOOTSTRAP_STEP_STATUS.Paused,
        });
        const pausedDetail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}`,
        );
        expect(
            pausedDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.ImageCache,
            ),
        ).toEqual(
            expect.objectContaining({
                paused: true,
                availableActions: [BOOTSTRAP_STEP_ACTION.Resume],
            }),
        );
        expect(
            raceRepository.resumeRunStep({
                runId: create.payload.runId,
                stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
                expectedStatus: BOOTSTRAP_STEP_STATUS.Running,
            }),
        ).toBe(false);
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status FROM bootstrap_run_steps WHERE run_id = ? AND step_key = ?")
                .get(create.payload.runId, BOOTSTRAP_STEP_KEY.ImageCache),
        ).toEqual({ status: BOOTSTRAP_STEP_STATUS.Paused });
        const resumeImageCache = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.ImageCache}/${BOOTSTRAP_STEP_ACTION.Resume}`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(resumeImageCache.statusCode).toBe(200);
        expect(resumeImageCache.payload).toEqual({
            runId: create.payload.runId,
            stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
            status: BOOTSTRAP_STEP_STATUS.Ready,
        });
        expect(bootstrapImageCacheProcessInputs).toEqual([
            expect.objectContaining({
                runId: create.payload.runId,
                collectionId: create.payload.collectionId,
                address: TERRAFORMS_ADDRESS.toLowerCase(),
                anchorBlock: 24500000,
            }),
        ]);

        bootstrapStartInputs = [];
        bootstrapImageCacheProcessInputs = [];
        db.prepare<[string, number, string]>(
            "UPDATE bootstrap_run_steps SET status = ? WHERE run_id = ? AND step_key = ?",
        ).run(
            BOOTSTRAP_STEP_STATUS.Running,
            create.payload.runId,
            BOOTSTRAP_STEP_KEY.Ownership,
        );
        const pauseOwnership = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.Ownership}/${BOOTSTRAP_STEP_ACTION.Pause}`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(pauseOwnership.statusCode).toBe(200);
        expect(pauseOwnership.payload).toEqual({
            runId: create.payload.runId,
            stepKey: BOOTSTRAP_STEP_KEY.Ownership,
            status: BOOTSTRAP_STEP_STATUS.Paused,
        });
        const pausedOwnershipDetail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}`,
        );
        expect(
            pausedOwnershipDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.Ownership,
            ),
        ).toEqual(
            expect.objectContaining({
                paused: true,
                availableActions: [BOOTSTRAP_STEP_ACTION.Resume],
            }),
        );
        const resumeOwnership = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.Ownership}/${BOOTSTRAP_STEP_ACTION.Resume}`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(resumeOwnership.statusCode).toBe(200);
        expect(resumeOwnership.payload).toEqual({
            runId: create.payload.runId,
            stepKey: BOOTSTRAP_STEP_KEY.Ownership,
            status: BOOTSTRAP_STEP_STATUS.Ready,
        });
        expect(bootstrapStartInputs).toEqual([
            expect.objectContaining({
                runId: create.payload.runId,
                collectionId: create.payload.collectionId,
            }),
        ]);
        expect(bootstrapImageCacheProcessInputs).toEqual([]);

        db.prepare<[string, number]>(
            "UPDATE bootstrap_runs SET status = ? WHERE run_id = ?",
        ).run(BOOTSTRAP_RUN_STATUS.Completed, create.payload.runId);
        const sideLaneDetail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}`,
        );
        expect(sideLaneDetail.payload.flow.shouldPoll).toBe(true);
        expect(sideLaneDetail.payload.flow.isTerminal).toBe(false);

        bootstrapImageCacheProcessInputs = [];
        db.prepare<[string, string, number, string]>(
            "UPDATE bootstrap_run_steps SET status = ?, last_error = ? WHERE run_id = ? AND step_key = ?",
        ).run(
            BOOTSTRAP_STEP_STATUS.FailedTerminal,
            "database is locked",
            create.payload.runId,
            BOOTSTRAP_STEP_KEY.ImageCache,
        );
        insertBootstrapImageCacheTask(
            create.payload.runId,
            "1",
            BOOTSTRAP_TASK_STATUS.FailedTerminal,
        );
        const imageCacheFailedDetail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}`,
        );
        expect(
            imageCacheFailedDetail.payload.flow.steps.find(
                (step: { key: string }) =>
                    step.key === BOOTSTRAP_STEP_KEY.ImageCache,
            ),
        ).toEqual(
            expect.objectContaining({
                availableActions: [BOOTSTRAP_STEP_ACTION.Retry],
            }),
        );
        const retryImageCache = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.ImageCache}/${BOOTSTRAP_STEP_ACTION.Retry}`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(retryImageCache.statusCode).toBe(200);
        expect(retryImageCache.payload).toEqual({
            runId: create.payload.runId,
            stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
            status: BOOTSTRAP_STEP_STATUS.Ready,
        });
        expect(bootstrapImageCacheProcessInputs).toEqual([
            expect.objectContaining({
                runId: create.payload.runId,
                collectionId: create.payload.collectionId,
            }),
        ]);
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status FROM bootstrap_image_cache_tasks WHERE run_id = ? AND token_id = ?")
                .get(create.payload.runId, "1"),
        ).toEqual({ status: BOOTSTRAP_TASK_STATUS.Retry });

        bootstrapStartInputs = [];
        db.prepare<[string, string, string, number]>(
            "UPDATE bootstrap_runs SET status = ?, error_code = ?, error_message = ? WHERE run_id = ?",
        ).run(
            BOOTSTRAP_RUN_STATUS.Failed,
            "ownership_failed",
            "ownership failed",
            create.payload.runId,
        );
        db.prepare<[string, string, number, string]>(
            "UPDATE bootstrap_run_steps SET status = ?, last_error = ? WHERE run_id = ? AND step_key = ?",
        ).run(
            BOOTSTRAP_STEP_STATUS.FailedTerminal,
            "ownership failed",
            create.payload.runId,
            BOOTSTRAP_STEP_KEY.Ownership,
        );
        insertBootstrapOwnershipTask(
            create.payload.runId,
            "2",
            BOOTSTRAP_TASK_STATUS.FailedTerminal,
        );
        const retryOwnership = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${create.payload.runId}/steps/${BOOTSTRAP_STEP_KEY.Ownership}/${BOOTSTRAP_STEP_ACTION.Retry}`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(retryOwnership.statusCode).toBe(200);
        expect(retryOwnership.payload).toEqual({
            runId: create.payload.runId,
            stepKey: BOOTSTRAP_STEP_KEY.Ownership,
            status: BOOTSTRAP_STEP_STATUS.Ready,
        });
        expect(bootstrapStartInputs).toEqual([
            expect.objectContaining({
                runId: create.payload.runId,
                collectionId: create.payload.collectionId,
            }),
        ]);
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status FROM bootstrap_ownership_snapshot_tasks WHERE run_id = ? AND token_id = ?")
                .get(create.payload.runId, "2"),
        ).toEqual({ status: BOOTSTRAP_TASK_STATUS.Retry });
        expect(
            db
                .prepare<
                    [number]
                >("SELECT status, error_code, error_message FROM bootstrap_runs WHERE run_id = ?")
                .get(create.payload.runId),
        ).toEqual({
            status: BOOTSTRAP_RUN_STATUS.Ownership,
            error_code: null,
            error_message: null,
        });

        const probe = await resolve(
            "GET",
            `/api/ethereum/collections/bootstrap/probe?address=${TERRAFORMS_ADDRESS}&${BOOTSTRAP_API_QUERY_PARAM.SampleTokenId}=42`,
        );
        expect(probe.statusCode).toBe(200);
        expect(probe.payload.enumerable.supported).toBe(true);
        expect(probe.payload.discovery.sampleTokenId).toBe("0");
        expect(probe.payload).not.toHaveProperty("firstToken");
        expect(probe.payload).not.toHaveProperty("suggestedInput");
        const invalidStandard = await resolve(
            "GET",
            `/api/ethereum/collections/bootstrap/probe?address=${TERRAFORMS_ADDRESS}&standard=erc721&standard=erc1155`,
        );
        expect(invalidStandard.statusCode).toBe(400);
        const inspection = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap/sample",
            {
                address: TERRAFORMS_ADDRESS,
                requestedTokenId: "00042",
                observation: probe.payload.observation,
                scope: {
                    mode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
                    startTokenId: "1",
                    tokenCount: 100,
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(inspection.statusCode).toBe(200);
        expect(inspection.payload.requestedTokenId).toBe("42");
        expect(inspection.payload.sample.tokenId).toBe("42");
        expect(inspection.payload.sample.ownership.exists).toBe(true);
        const imageCacheEstimate = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap/image-cache-estimate",
            {
                sampleTokenId: inspection.payload.sample.tokenId,
                sourceImageUrl: "https://example.com/image.png",
                sourceImageBytes: 1024,
                imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
                maxDimension: 1080,
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(imageCacheEstimate.statusCode).toBe(200);
        expect(imageCacheEstimate.payload).toEqual({
            chain: expect.objectContaining({
                slug: "ethereum",
            }),
            sampleTokenId: "42",
            imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
            maxDimension: 1080,
            sampleSourceBytes: 1024,
            sampleCachedBytes: 512,
            contentType: "image/webp",
            sampleCachedImageDataUrl: "data:image/webp;base64,Y2FjaGVk",
            sourceWidth: 2160,
            sourceHeight: 2160,
            width: 1080,
            height: 1080,
        });

        openSeaSlugProbeInputs = [];
        const openSeaSlugProbe = await resolve(
            "GET",
            `/api/ethereum/collections/bootstrap/opensea-slug-probe?address=${TERRAFORMS_ADDRESS}&sample_token_id=42`,
        );
        expect(openSeaSlugProbe.statusCode).toBe(200);
        expect(openSeaSlugProbe.payload).toEqual({
            chain: expect.objectContaining({
                slug: "ethereum",
            }),
            address: TERRAFORMS_ADDRESS,
            requestedSlug: null,
            status: OPENSEA_COLLECTION_SLUG_PROBE_STATUS.Found,
            slug: "terraforms",
            reason: null,
        });
        expect(openSeaSlugProbeInputs).toEqual([
            {
                address: TERRAFORMS_ADDRESS,
                requestedSlug: null,
                sampleTokenId: "42",
            },
        ]);

        openSeaSlugProbeInputs = [];
        const openSeaSlugVerification = await resolve(
            "GET",
            `/api/ethereum/collections/bootstrap/opensea-slug-probe?address=${TERRAFORMS_ADDRESS}&sample_token_id=42&slug=terraforms`,
        );
        expect(openSeaSlugVerification.statusCode).toBe(200);
        expect(openSeaSlugVerification.payload).toEqual({
            chain: expect.objectContaining({
                slug: "ethereum",
            }),
            address: TERRAFORMS_ADDRESS,
            requestedSlug: "terraforms",
            status: OPENSEA_COLLECTION_SLUG_PROBE_STATUS.Found,
            slug: "terraforms",
            reason: null,
        });
        expect(openSeaSlugProbeInputs).toEqual([
            {
                address: TERRAFORMS_ADDRESS,
                requestedSlug: "terraforms",
                sampleTokenId: "42",
            },
        ]);

        const status = await resolve(
            "GET",
            "/api/ethereum/terraforms/bootstrap",
            undefined,
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42710",
            },
        );
        expect(status.statusCode).toBe(200);
        expect(status.payload.collection.address).toBe(TERRAFORMS_ADDRESS);
        expect(status.payload.latestRun.runId).toBe(create.payload.runId);
    });

    it.each([BOOTSTRAP_RUN_STATUS.Completed, BOOTSTRAP_RUN_STATUS.Failed])(
        "allows deployment controls on a completed run and rejects them on a failed run: %s",
        async (runStatus) => {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const headers = {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie: csrf.headers["set-cookie"] as string,
                "x-artgod-csrf": csrf.payload.token as string,
                "content-type": "application/json",
            };
            const create = await resolve(
                "POST",
                "/api/ethereum/collections/bootstrap",
                {
                    slug: `deployment-controls-${runStatus}`,
                    address:
                        runStatus === BOOTSTRAP_RUN_STATUS.Completed
                            ? "0x5555555555555555555555555555555555555555"
                            : "0x5555555555555555555555555555555555555556",
                    standard: "erc721",
                    imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                    metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
                    scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
                    imageCache: {
                        selectedSource:
                            COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
                        imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
                        maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
                    },
                },
                headers,
            );
            expect(create.statusCode, JSON.stringify(create.payload)).toBe(200);
            const runId = create.payload.runId as number;
            db.prepare(
                "UPDATE bootstrap_runs SET status = ? WHERE run_id = ?",
            ).run(runStatus, runId);
            db.prepare(
                "UPDATE bootstrap_run_steps SET status = ? WHERE run_id = ? AND blocking = 1",
            ).run(
                runStatus === BOOTSTRAP_RUN_STATUS.Completed
                    ? BOOTSTRAP_STEP_STATUS.Succeeded
                    : BOOTSTRAP_STEP_STATUS.FailedTerminal,
                runId,
            );
            const publishedBefore = bootstrapStartInputs.length;
            for (const action of [
                BOOTSTRAP_STEP_ACTION.Pause,
                BOOTSTRAP_STEP_ACTION.Resume,
                BOOTSTRAP_STEP_ACTION.Retry,
            ]) {
                if (action === BOOTSTRAP_STEP_ACTION.Retry) {
                    db.prepare(
                        "UPDATE bootstrap_run_steps SET status = ? WHERE run_id = ? AND step_key = ?",
                    ).run(
                        BOOTSTRAP_STEP_STATUS.FailedTerminal,
                        runId,
                        BOOTSTRAP_STEP_KEY.DeploymentBlock,
                    );
                    const failedDetail = await resolve(
                        "GET",
                        `/api/ethereum/bootstrap-runs/${runId}`,
                    );
                    expect(
                        failedDetail.payload.flow.steps.find(
                            (step: { key: string }) =>
                                step.key === BOOTSTRAP_STEP_KEY.DeploymentBlock,
                        ),
                    ).toEqual(
                        expect.objectContaining({
                            state: BOOTSTRAP_FLOW_STEP_STATE.Failed,
                            detailText: null,
                            blocking: false,
                        }),
                    );
                }
                const response = await resolve(
                    "POST",
                    `/api/ethereum/bootstrap-runs/${runId}/steps/${BOOTSTRAP_STEP_KEY.DeploymentBlock}/${action}`,
                    {},
                    headers,
                );
                expect(response.statusCode).toBe(
                    runStatus === BOOTSTRAP_RUN_STATUS.Failed ? 409 : 200,
                );
                if (runStatus === BOOTSTRAP_RUN_STATUS.Completed) {
                    expect(response.payload.status).toBe(
                        action === BOOTSTRAP_STEP_ACTION.Pause
                            ? BOOTSTRAP_STEP_STATUS.Paused
                            : BOOTSTRAP_STEP_STATUS.Ready,
                    );
                }
                const detail = await resolve(
                    "GET",
                    `/api/ethereum/bootstrap-runs/${runId}`,
                );
                expect(detail.payload.run.status).toBe(runStatus);
                if (runStatus === BOOTSTRAP_RUN_STATUS.Failed) {
                    expect(detail.payload.flow.shouldPoll).toBe(false);
                    expect(detail.payload.flow.isTerminal).toBe(true);
                    expect(
                        detail.payload.flow.steps.find(
                            (step: { key: string }) =>
                                step.key === BOOTSTRAP_STEP_KEY.ImageCache,
                        ).availableActions,
                    ).toEqual([]);
                }
                if (runStatus === BOOTSTRAP_RUN_STATUS.Failed) {
                    expect(
                        detail.payload.flow.steps.find(
                            (step: { key: string }) =>
                                step.key === BOOTSTRAP_STEP_KEY.DeploymentBlock,
                        ).availableActions,
                    ).toEqual([]);
                }
                expect(
                    detail.payload.flow.steps.some(
                        (step: { key: string }) =>
                            step.key === BOOTSTRAP_RUN_STATUS.Queued,
                    ),
                ).toBe(false);
            }
            expect(bootstrapStartInputs.length).toBe(publishedBefore);
        },
    );

    it("validates the metadata override before submission and keeps it fixed across failed runs", async () => {
        const origin = {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        };
        const csrf = await resolve(
            "GET",
            "/api/security/csrf",
            undefined,
            origin,
        );
        const headers = {
            ...origin,
            cookie: csrf.headers["set-cookie"] as string,
            "x-artgod-csrf": csrf.payload.token as string,
            "content-type": "application/json",
        };
        const input = {
            slug: "metadata-mirror",
            address: "0x" + "079a".repeat(10),
            standard: COLLECTION_STANDARD.Erc721,
            imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
            metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
            scope: {
                mode: BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds,
                tokenIds: ["176"],
            },
        };
        const create = (metadataUrlOverride: string) =>
            resolve(
                "POST",
                "/api/ethereum/collections/bootstrap",
                { ...input, metadataUrlOverride },
                headers,
            );
        const invalid = "https://example.org/{unknown}.json";
        expect((await create(invalid)).statusCode).toBe(422);
        const inspect = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap/sample",
            { address: input.address, metadataUrlOverride: invalid },
            headers,
        );
        expect(inspect.statusCode).toBe(422);
        const created = await create("https://mirror.example/static/");
        expect(created.statusCode).toBe(200);
        expect(
            db
                .prepare(
                    "SELECT metadata_url_override FROM collections WHERE collection_id=?",
                )
                .get(created.payload.collectionId),
        ).toEqual({ metadata_url_override: "https://mirror.example/static" });
        const repo = new SqliteBootstrapRunsRepository();
        repo.updateRunStatus(
            created.payload.runId,
            BOOTSTRAP_RUN_STATUS.Failed,
        );
        expect((await create("https://mirror.example/other/")).statusCode).toBe(
            409,
        );
        expect((await create("https://mirror.example/static")).statusCode).toBe(
            200,
        );
    });

    it.each(BOOTSTRAP_RUN_STATUSES)(
        "allows a replacement bootstrap only after the previous run failed: %s",
        async (runStatus) => {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const headers = {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie: csrf.headers["set-cookie"] as string,
                "x-artgod-csrf": csrf.payload.token as string,
                "content-type": "application/json",
            };
            const input = {
                slug: `run-admission-${runStatus.replaceAll("_", "-")}`,
                address: `0x${(700 + BOOTSTRAP_RUN_STATUSES.indexOf(runStatus)).toString(16).padStart(40, "0")}`,
                standard: COLLECTION_STANDARD.Erc721,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
                scope: {
                    mode: BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds,
                    tokenIds: ["200", "201"],
                },
                imageCache: {
                    selectedSource: COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
                    imageCacheMode: IMAGE_CACHE_MODE.Off,
                    maxDimension: null,
                },
            };
            const created = await resolve(
                "POST",
                "/api/ethereum/collections/bootstrap",
                input,
                headers,
            );
            expect(created.statusCode, JSON.stringify(created.payload)).toBe(
                200,
            );
            const runId = created.payload.runId as number;
            db.prepare(
                "UPDATE bootstrap_runs SET status = ? WHERE run_id = ?",
            ).run(runStatus, runId);
            const repository = new SqliteBootstrapRunsRepository();
            const run = repository.getRunById(1, runId)!;
            const before = repository.getCollectionById(1, run.collectionId);
            const publishedBefore = bootstrapStartInputs.length;
            const replacement = await resolve(
                "POST",
                "/api/ethereum/collections/bootstrap",
                {
                    ...input,
                    scope: {
                        mode: BOOTSTRAP_ENUMERATION_MODE.ManualTokenIds,
                        tokenIds: ["1"],
                    },
                    deploymentBlock: 99,
                },
                headers,
            );
            if (runStatus === BOOTSTRAP_RUN_STATUS.Failed) {
                expect(
                    replacement.statusCode,
                    JSON.stringify(replacement.payload),
                ).toBe(200);
                expect(replacement.payload.runId).not.toBe(runId);
                expect(bootstrapStartInputs.length).toBe(publishedBefore + 1);
                expect(
                    repository.listCollectionScopeTokenIds(1, run.collectionId),
                ).toEqual(["1"]);
            } else {
                expect(replacement.statusCode).toBe(409);
                expect(
                    repository.getCollectionById(1, run.collectionId),
                ).toEqual(before);
                expect(
                    repository.listCollectionScopeTokenIds(1, run.collectionId),
                ).toEqual(["200", "201"]);
                expect(
                    repository.getLatestRun(1, run.collectionId)?.runId,
                ).toBe(runId);
                expect(bootstrapStartInputs.length).toBe(publishedBefore);

                // Check admission inside the adapter transaction as well as the HTTP use case.
                expect(() =>
                    repository.createRun({
                        ...run,
                        imageSourceField: input.imageSourceField,
                        steps: [],
                    }),
                ).toThrow(BOOTSTRAP_NON_FAILED_RUN_CONFLICT_MESSAGE);
            }
        },
    );

    it("rolls back a prepared collection transition when a non-failed run already exists", async () => {
        const collectionId = insertPreparedBootstrapCollectionFixture();
        try {
            const repository = new SqliteBootstrapRunsRepository();
            const collection = repository.getCollectionById(
                DEFAULT_CHAIN_ID,
                collectionId,
            )!;
            const input = {
                chainId: DEFAULT_CHAIN_ID,
                collectionId,
                requestSlug: collection.slug,
                requestOpenseaSlug: collection.openseaSlug,
                requestAddress: collection.address,
                requestStandard: collection.standard,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                animationSourceField: null,
                requestExtensionKey: null,
                metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
                enumerationMode: BOOTSTRAP_ENUMERATION_MODE.Enumerable,
                manualTokenIdsJson: null,
                manualRangeStartTokenId: null,
                manualRangeTotalSupply: null,
                imageCacheMode: IMAGE_CACHE_MODE.Off,
                imageCacheMaxDimension: null,
                deploymentBlock: collection.deploymentBlock,
                steps: [],
            };
            const run = repository.createRun(input);
            repository.updateRunStatus(
                run.runId,
                BOOTSTRAP_RUN_STATUS.Completed,
            );
            // Even a newer failed run cannot make an older completed run admissible.
            db.prepare(
                "INSERT INTO bootstrap_runs (chain_id, collection_id, request_slug, request_address, request_standard, metadata_mode, enumeration_mode, request_image_cache_mode, status) " +
                    "SELECT chain_id, collection_id, request_slug, request_address, request_standard, metadata_mode, enumeration_mode, request_image_cache_mode, ? FROM bootstrap_runs WHERE run_id = ?",
            ).run(BOOTSTRAP_RUN_STATUS.Failed, run.runId);
            const latestBefore = repository.getLatestRun(
                1,
                collection.collectionId,
            );
            expect(latestBefore?.status).toBe(BOOTSTRAP_RUN_STATUS.Failed);
            const before = repository.getCollectionById(
                1,
                collection.collectionId,
            );
            const eventsBefore = repository.listRunEvents(run.runId);
            expect(() =>
                repository.createPreparedCollectionRun({
                    ...input,
                    requestedEvent: {
                        eventCode: BOOTSTRAP_RUN_EVENT_CODE.RunRequested,
                        eventLevel: "info",
                        message: "fixture",
                        payloadJson: null,
                    },
                }),
            ).toThrow(BootstrapConflictError);
            expect(
                repository.getCollectionById(1, collection.collectionId),
            ).toEqual(before);
            expect(repository.listRunEvents(run.runId)).toEqual(eventsBefore);
            expect(repository.getLatestRun(1, collection.collectionId)).toEqual(
                latestBefore,
            );
            expect(() =>
                repository.upsertCollectionForBootstrap({
                    chainId: 1,
                    slug: collection.slug,
                    address: collection.address,
                    standard: collection.standard,
                    openseaSlug: collection.openseaSlug,
                    tokenScopeKind: collection.tokenScopeKind,
                    scopeStartTokenId: collection.scopeStartTokenId,
                    scopeTotalSupply: collection.scopeTotalSupply,
                    explicitTokenIds: ["1"],
                    deploymentBlock: 99,
                }),
            ).toThrow(BootstrapConflictError);
            expect(
                repository.getCollectionById(1, collection.collectionId),
            ).toEqual(before);
            expect(
                repository.listCollectionScopeTokenIds(
                    1,
                    collection.collectionId,
                ),
            ).toEqual([]);
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const publishedBefore = bootstrapStartInputs.length;
            const start = await resolve(
                "POST",
                buildStartCollectionBootstrapPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: collection.slug,
                }),
                {},
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie: csrf.headers["set-cookie"] as string,
                    "x-artgod-csrf": csrf.payload.token as string,
                    "content-type": "application/json",
                },
            );
            expect(start.statusCode).toBe(409);
            expect(bootstrapStartInputs.length).toBe(publishedBefore);
            expect(
                repository.getCollectionById(1, collection.collectionId),
            ).toEqual(before);
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("starts bootstrap from a prepared collection row", async () => {
        const collectionId = insertPreparedBootstrapCollectionFixture();
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            bootstrapStartInputs = [];
            openSeaBootstrapInputs = [];
            const start = await resolve(
                "POST",
                buildStartCollectionBootstrapPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: PREPARED_BOOTSTRAP_COLLECTION_SLUG,
                }),
                {},
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(start.statusCode).toBe(200);
            expect(start.payload).toEqual(
                expect.objectContaining({
                    collectionId,
                    status: BOOTSTRAP_RUN_STATUS.Queued,
                }),
            );
            expect(bootstrapStartInputs).toEqual([
                expect.objectContaining({
                    chainId: DEFAULT_CHAIN_ID,
                    collectionId,
                    runId: start.payload.runId,
                }),
            ]);
            expect(openSeaBootstrapInputs).toEqual([]);

            const collection = db
                .prepare<
                    [number]
                >("SELECT status, bootstrap_started_at, opensea_slug FROM collections WHERE collection_id = ?")
                .get(collectionId) as
                | {
                      status: string;
                      bootstrap_started_at: string | null;
                      opensea_slug: string | null;
                  }
                | undefined;
            expect(collection).toEqual(
                expect.objectContaining({
                    status: COLLECTION_STATUS.Bootstrapping,
                    opensea_slug: PREPARED_BOOTSTRAP_COLLECTION_SLUG,
                }),
            );
            expect(collection?.bootstrap_started_at).toEqual(
                expect.any(String),
            );

            const run = db
                .prepare<
                    [number]
                >("SELECT request_slug, request_opensea_slug, request_address, request_standard, request_image_source_field, request_animation_source_field, metadata_mode, enumeration_mode FROM bootstrap_runs WHERE run_id = ?")
                .get(start.payload.runId) as
                | {
                      request_slug: string;
                      request_opensea_slug: string | null;
                      request_address: string;
                      request_standard: string;
                      request_image_source_field: string;
                      request_animation_source_field: string | null;
                      metadata_mode: string;
                      enumeration_mode: string;
                  }
                | undefined;
            expect(run).toEqual({
                request_slug: PREPARED_BOOTSTRAP_COLLECTION_SLUG,
                request_opensea_slug: PREPARED_BOOTSTRAP_COLLECTION_SLUG,
                request_address: PREPARED_BOOTSTRAP_ADDRESS,
                request_standard: COLLECTION_STANDARD.Erc721,
                request_image_source_field:
                    TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                request_animation_source_field:
                    TOKEN_METADATA_ANIMATION_SOURCE_FIELD.AnimationUrl,
                metadata_mode: BOOTSTRAP_METADATA_MODE.BestEffort,
                enumeration_mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable,
            });

            const stepKeys = db
                .prepare<[number]>(
                    "SELECT step_key FROM bootstrap_run_steps WHERE run_id = ? ORDER BY rowid ASC",
                )
                .all(start.payload.runId)
                .map((row) => (row as { step_key: string }).step_key);
            expect(stepKeys).toEqual(
                expect.arrayContaining([
                    BOOTSTRAP_STEP_KEY.OpenSeaIdentity,
                    BOOTSTRAP_STEP_KEY.OpenSeaSnapshot,
                    BOOTSTRAP_STEP_KEY.OpenSeaReady,
                ]),
            );
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("rolls back prepared bootstrap state when durable queue persistence fails", async () => {
        const collectionId = insertPreparedBootstrapCollectionFixture();
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            bootstrapStartInputs = [];
            bootstrapStartFailure = new Error("bootstrap publish failed");
            const start = await resolve(
                "POST",
                buildStartCollectionBootstrapPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: PREPARED_BOOTSTRAP_COLLECTION_SLUG,
                }),
                {},
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(start.statusCode).toBe(500);
            expect(bootstrapStartInputs).toEqual([
                expect.objectContaining({
                    chainId: DEFAULT_CHAIN_ID,
                    collectionId,
                }),
            ]);
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT status, bootstrap_started_at FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                status: COLLECTION_STATUS.Prepared,
                bootstrap_started_at: null,
            });
            const run = db
                .prepare<
                    [number]
                >("SELECT run_id, status FROM bootstrap_runs WHERE collection_id = ? ORDER BY run_id DESC LIMIT 1")
                .get(collectionId) as
                | {
                      run_id: number;
                      status: string;
                  }
                | undefined;
            expect(run).toBeUndefined();
            expect(
                db
                    .prepare<
                        [number, string]
                    >("SELECT COUNT(1) AS count FROM bootstrap_run_events WHERE run_id = ? AND event_code = ?")
                    .get(run?.run_id ?? 0, BOOTSTRAP_RUN_EVENT_CODE.RunFailed),
            ).toEqual({ count: 0 });
        } finally {
            bootstrapStartFailure = null;
            deleteCollectionFixture(collectionId);
        }
    });

    it("resolves a live collection slug from its persisted token-range boundaries", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture({
            openseaSlug: null,
        });
        try {
            openSeaSlugProbeInputs = [];
            const discovered = await resolve(
                "GET",
                buildProbeCollectionOpenSeaSlugPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
            );

            expect(discovered.statusCode).toBe(200);
            expect(discovered.payload).toEqual({
                chain: expect.objectContaining({ slug: DEFAULT_CHAIN_REF }),
                address: OPENSEA_SYNC_ADDRESS,
                requestedSlug: null,
                status: OPENSEA_COLLECTION_SLUG_PROBE_STATUS.Found,
                slug: OPENSEA_SYNC_COLLECTION_SLUG,
                reason: null,
            });
            expect(openSeaSlugProbeInputs).toEqual([
                {
                    address: OPENSEA_SYNC_ADDRESS,
                    requestedSlug: null,
                    sampleTokenId: OPENSEA_SYNC_SAMPLE_TOKEN_ID,
                },
            ]);

            openSeaSlugProbeInputs = [];
            const verified = await resolve(
                "GET",
                buildProbeCollectionOpenSeaSlugPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                    slug: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
            );
            expect(verified.statusCode).toBe(200);
            expect(verified.payload.status).toBe(
                OPENSEA_COLLECTION_SLUG_PROBE_STATUS.Found,
            );
            expect(verified.payload.requestedSlug).toBe(
                OPENSEA_SYNC_COLLECTION_SLUG,
            );
            expect(openSeaSlugProbeInputs).toEqual([
                {
                    address: OPENSEA_SYNC_ADDRESS,
                    requestedSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                    sampleTokenId: OPENSEA_SYNC_SAMPLE_TOKEN_ID,
                },
            ]);
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("rejects OpenSea sync start without a submitted slug", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture();
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            openSeaSlugProbeInputs = [];
            openSeaBootstrapInputs = [];
            const sync = await resolve(
                "POST",
                buildStartCollectionOpenSeaSyncPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
                {},
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(sync.statusCode).toBe(400);
            expect(sync.payload.message).toContain("openseaSlug is required");
            expect(openSeaSlugProbeInputs).toEqual([]);
            expect(openSeaBootstrapInputs).toEqual([]);
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT opensea_slug, opensea_status, opensea_last_error FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                opensea_slug: OPENSEA_SYNC_COLLECTION_SLUG,
                opensea_status: OPENSEA_COLLECTION_STATUS.Failed,
                opensea_last_error: OPENSEA_SYNC_PREVIOUS_ERROR,
            });
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("verifies and stores a submitted OpenSea slug before starting sync", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture({
            openseaSlug: null,
        });
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            openSeaSlugProbeInputs = [];
            openSeaBootstrapInputs = [];
            const sync = await resolve(
                "POST",
                buildStartCollectionOpenSeaSyncPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
                {
                    openseaSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                },
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(sync.statusCode).toBe(200);
            expect(sync.payload.collection).toEqual(
                expect.objectContaining({
                    collectionId,
                    slug: OPENSEA_SYNC_COLLECTION_SLUG,
                    openseaSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                    openseaStatus: OPENSEA_COLLECTION_STATUS.Pending,
                }),
            );
            expect(openSeaSlugProbeInputs).toEqual([
                {
                    address: OPENSEA_SYNC_ADDRESS,
                    requestedSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                    sampleTokenId: OPENSEA_SYNC_SAMPLE_TOKEN_ID,
                },
            ]);
            expect(openSeaBootstrapInputs).toEqual([
                {
                    chainId: DEFAULT_CHAIN_ID,
                    collectionId,
                },
            ]);
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT opensea_slug, opensea_status, opensea_last_error FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                opensea_slug: OPENSEA_SYNC_COLLECTION_SLUG,
                opensea_status: OPENSEA_COLLECTION_STATUS.Pending,
                opensea_last_error: null,
            });
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("verifies a submitted existing OpenSea slug before starting sync", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture();
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            openSeaSlugProbeInputs = [];
            openSeaBootstrapInputs = [];
            const sync = await resolve(
                "POST",
                buildStartCollectionOpenSeaSyncPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
                {
                    openseaSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                },
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(sync.statusCode).toBe(200);
            expect(sync.payload.collection).toEqual(
                expect.objectContaining({
                    collectionId,
                    slug: OPENSEA_SYNC_COLLECTION_SLUG,
                    openseaSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                    openseaStatus: OPENSEA_COLLECTION_STATUS.Pending,
                }),
            );
            expect(openSeaSlugProbeInputs).toEqual([
                {
                    address: OPENSEA_SYNC_ADDRESS,
                    requestedSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                    sampleTokenId: OPENSEA_SYNC_SAMPLE_TOKEN_ID,
                },
            ]);
            expect(openSeaBootstrapInputs).toEqual([
                {
                    chainId: DEFAULT_CHAIN_ID,
                    collectionId,
                },
            ]);
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT opensea_slug, opensea_status, opensea_last_error FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                opensea_slug: OPENSEA_SYNC_COLLECTION_SLUG,
                opensea_status: OPENSEA_COLLECTION_STATUS.Pending,
                opensea_last_error: null,
            });
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("rejects a submitted OpenSea slug that does not match the collection contract", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture({
            openseaSlug: null,
        });
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            openSeaBootstrapInputs = [];
            const sync = await resolve(
                "POST",
                buildStartCollectionOpenSeaSyncPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
                {
                    openseaSlug: "wrong-opensea-slug",
                },
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(sync.statusCode).toBe(422);
            expect(sync.payload.message).toContain(
                "OpenSea could not verify this collection slug",
            );
            expect(openSeaBootstrapInputs).toEqual([]);
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT opensea_slug, opensea_status, opensea_last_error FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                opensea_slug: null,
                opensea_status: OPENSEA_COLLECTION_STATUS.Failed,
                opensea_last_error: OPENSEA_SYNC_PREVIOUS_ERROR,
            });
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("updates OpenSea stream ingestion gate for a collection", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture();
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            const path = buildUpdateCollectionOpenSeaStreamIngestionPath({
                chainRef: DEFAULT_CHAIN_REF,
                collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
            });
            const pause = await resolve(
                "PUT",
                path,
                {
                    status: OPENSEA_STREAM_INGESTION_STATUS.Paused,
                },
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(pause.statusCode).toBe(200);
            expect(pause.payload).toEqual(
                expect.objectContaining({
                    openseaStreamIngestionStatus:
                        OPENSEA_STREAM_INGESTION_STATUS.Paused,
                }),
            );
            expect(pause.payload.collection).toEqual(
                expect.objectContaining({
                    collectionId,
                    slug: OPENSEA_SYNC_COLLECTION_SLUG,
                    openseaStreamIngestionStatus:
                        OPENSEA_STREAM_INGESTION_STATUS.Paused,
                }),
            );

            const resume = await resolve(
                "PUT",
                path,
                {
                    status: OPENSEA_STREAM_INGESTION_STATUS.Enabled,
                },
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(resume.statusCode).toBe(200);
            expect(resume.payload.openseaStreamIngestionStatus).toBe(
                OPENSEA_STREAM_INGESTION_STATUS.Enabled,
            );
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT opensea_stream_ingestion_status FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                opensea_stream_ingestion_status:
                    OPENSEA_STREAM_INGESTION_STATUS.Enabled,
            });
        } finally {
            deleteCollectionFixture(collectionId);
        }
    });

    it("rolls back OpenSea status when durable queue persistence fails", async () => {
        const collectionId = insertOpenSeaSyncCollectionFixture();
        try {
            const csrf = await resolve("GET", "/api/security/csrf", undefined, {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            });
            const token = csrf.payload.token as string;
            const cookie = csrf.headers["set-cookie"] as string;

            openSeaSlugProbeInputs = [];
            openSeaBootstrapInputs = [];
            openSeaBootstrapFailure = new Error("opensea publish failed");
            const sync = await resolve(
                "POST",
                buildStartCollectionOpenSeaSyncPath({
                    chainRef: DEFAULT_CHAIN_REF,
                    collectionRef: OPENSEA_SYNC_COLLECTION_SLUG,
                }),
                {
                    openseaSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                },
                {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                    cookie,
                    "x-artgod-csrf": token,
                    "content-type": "application/json",
                },
            );

            expect(sync.statusCode).toBe(500);
            expect(openSeaSlugProbeInputs).toEqual([
                {
                    address: OPENSEA_SYNC_ADDRESS,
                    requestedSlug: OPENSEA_SYNC_COLLECTION_SLUG,
                    sampleTokenId: OPENSEA_SYNC_SAMPLE_TOKEN_ID,
                },
            ]);
            expect(openSeaBootstrapInputs).toEqual([
                {
                    chainId: DEFAULT_CHAIN_ID,
                    collectionId,
                },
            ]);
            expect(
                db
                    .prepare<
                        [number]
                    >("SELECT opensea_slug, opensea_status, opensea_last_error FROM collections WHERE collection_id = ?")
                    .get(collectionId),
            ).toEqual({
                opensea_slug: OPENSEA_SYNC_COLLECTION_SLUG,
                opensea_status: OPENSEA_COLLECTION_STATUS.Failed,
                opensea_last_error: OPENSEA_SYNC_PREVIOUS_ERROR,
            });
        } finally {
            openSeaBootstrapFailure = null;
            deleteCollectionFixture(collectionId);
        }
    });

    it("keeps an existing CSRF token stable across browser tabs", async () => {
        const firstCsrf = await resolve(
            "GET",
            "/api/security/csrf",
            undefined,
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
            },
        );
        expect(firstCsrf.statusCode).toBe(200);
        const firstToken = firstCsrf.payload.token as string;
        const firstCookie = firstCsrf.headers["set-cookie"] as string;

        const secondCsrf = await resolve(
            "GET",
            "/api/security/csrf",
            undefined,
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie: firstCookie,
            },
        );
        expect(secondCsrf.statusCode).toBe(200);
        expect(secondCsrf.payload.token).toBe(firstToken);
        expect(secondCsrf.headers["set-cookie"]).toContain(
            `artgod_csrf=${firstToken}`,
        );

        const create = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "csrf-multi-tab-bootstrap",
                address: "0x7777777777777777777777777777777777777777",
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
                imageCache: {
                    selectedSource: COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
                    imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
                    maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie: secondCsrf.headers["set-cookie"] as string,
                "x-artgod-csrf": firstToken,
                "content-type": "application/json",
            },
        );
        expect(create.statusCode).toBe(200);
    });

    it("accepts configured public origin and host for secured endpoints", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "artgod.network",
            origin: "https://artgod.network",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        const create = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "public-origin-bootstrap",
                address: "0x4444444444444444444444444444444444444444",
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
            },
            {
                host: "artgod.network",
                origin: "https://artgod.network",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );

        expect(create.statusCode).toBe(200);
    });

    it("returns CORS headers for local desktop WebView origins", async () => {
        const response = await resolve(
            "GET",
            "/api/chains/default",
            undefined,
            {
                host: "127.0.0.1:42710",
                origin: "tauri://localhost",
            },
        );

        expect(response.statusCode).toBe(200);
        expect(response.headers["access-control-allow-origin"]).toBe(
            "tauri://localhost",
        );
        expect(response.headers["access-control-allow-credentials"]).toBe(
            "true",
        );
        expect(
            response.headers["access-control-expose-headers"],
        ).toBeUndefined();
    });

    it("exposes the 111K preset in JSON and streamed probes and persists only authoritative scope matches", async () => {
        const url = `/api/ethereum/collections/bootstrap/probe?address=${NFT111K_MAINNET_CONTRACT_ADDRESS}`;
        const probe = await resolve("GET", url);
        expect(probe.statusCode).toBe(200);
        const preset = {
            extensionKey: NFT111K_EXTENSION_KEY,
            scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
        };
        expect(probe.payload.embeddedCollectionPreset).toEqual(preset);
        expect(probe.payload.enumerable.supported).toBe(false);
        const stream = await app!.inject({
            method: "GET",
            url,
            headers: { accept: BOOTSTRAP_STREAM_CONTENT_TYPE },
        });
        const result = stream.body
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
            .find((record) => record.type === BOOTSTRAP_STREAM_RECORD.Result);
        expect(result.result.embeddedCollectionPreset).toEqual(preset);
        const headers = await issueAdminCsrf();
        // No preview is sent. CLI and UI admission use the exact same server-side registry.
        const created = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "111k-full",
                address: NFT111K_MAINNET_CONTRACT_ADDRESS,
                standard: "erc721",
                metadataMode: "best_effort",
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                scope: preset.scope,
            },
            headers,
        );
        expect(created.statusCode).toBe(200);
        expect(
            db
                .prepare(
                    "SELECT chain_id, request_extension_key, enumeration_mode, manual_token_ids_json, manual_range_start_token_id, manual_range_total_supply FROM bootstrap_runs WHERE run_id = ?",
                )
                .get(created.payload.runId),
        ).toEqual({
            chain_id: NFT111K_MAINNET_CHAIN_ID,
            request_extension_key: NFT111K_EXTENSION_KEY,
            enumeration_mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable,
            manual_token_ids_json: null,
            manual_range_start_token_id: null,
            manual_range_total_supply: null,
        });
        expect(
            db
                .prepare(
                    "SELECT token_scope_kind, scope_start_token_id, scope_total_supply FROM collections WHERE collection_id = ?",
                )
                .get(created.payload.collectionId),
        ).toEqual({
            token_scope_kind:
                EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens,
            scope_start_token_id: null,
            scope_total_supply: null,
        });
        expect(
            db
                .prepare(
                    "SELECT * FROM collection_extension_installs WHERE collection_id = ?",
                )
                .get(created.payload.collectionId),
        ).toBeUndefined();
        // A client-supplied key/preset cannot select the hook for a manual scope.
        deleteCollectionFixture(created.payload.collectionId);
        const manual = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "111k-manual",
                address: NFT111K_MAINNET_CONTRACT_ADDRESS,
                standard: "erc721",
                metadataMode: "best_effort",
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                scope: {
                    mode: BOOTSTRAP_ENUMERATION_MODE.ManualRange,
                    startTokenId: "1",
                    tokenCount: 100,
                },
                requestExtensionKey: NFT111K_EXTENSION_KEY,
                embeddedCollectionPreset: preset,
            },
            headers,
        );
        expect(manual.statusCode).toBe(200);
        expect(
            db
                .prepare(
                    "SELECT request_extension_key FROM bootstrap_runs WHERE run_id = ?",
                )
                .get(manual.payload.runId),
        ).toEqual({ request_extension_key: null });
        deleteCollectionFixture(manual.payload.collectionId);
    });

    it("persists embedded extension key when bootstrap scope matches", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        const create = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "terraforms-embedded-extension",
                address: EMBEDDED_TERRAFORMS_MAIN_ADDRESS,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
                imageCache: {
                    selectedSource:
                        COLLECTION_CUSTOMIZATION_SOURCE_KIND.Extension,
                    imageCacheMode: IMAGE_CACHE_MODE.Off,
                    maxDimension: null,
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(create.statusCode).toBe(200);

        const row = db
            .prepare<
                [number]
            >("SELECT request_extension_key, request_image_cache_mode, request_image_cache_max_dimension FROM bootstrap_runs WHERE run_id = ? LIMIT 1")
            .get(create.payload.runId) as
            | {
                  request_extension_key: string | null;
                  request_image_cache_mode: string | null;
                  request_image_cache_max_dimension: number | null;
              }
            | undefined;
        expect(row?.request_extension_key).toBe(TERRAFORMS_EXTENSION_KEY);
        expect(row?.request_image_cache_mode).toBe(IMAGE_CACHE_MODE.Off);
        expect(row?.request_image_cache_max_dimension).toBeNull();

        const customizationRow = db
            .prepare<
                [number, number, string]
            >("SELECT selected_source FROM collection_customization_features WHERE chain_id = ? AND collection_id = ? AND feature_key = ? LIMIT 1")
            .get(
                1,
                create.payload.collectionId,
                COLLECTION_CUSTOMIZATION_FEATURE_KEY.ImageCachePolicy,
            ) as { selected_source: string | null } | undefined;
        expect(customizationRow).toBeUndefined();

        db.prepare(
            "UPDATE bootstrap_runs SET status = ?, finished_at = CURRENT_TIMESTAMP WHERE run_id = ?",
        ).run(BOOTSTRAP_RUN_STATUS.Failed, create.payload.runId);

        const userOverride = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "terraforms-embedded-extension",
                address: EMBEDDED_TERRAFORMS_MAIN_ADDRESS,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
                imageCache: {
                    selectedSource: COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
                    imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
                    maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
                },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(userOverride.statusCode).toBe(200);

        const userCustomizationRow = db
            .prepare<
                [number, number, string]
            >("SELECT selected_source, user_config_json FROM collection_customization_features WHERE chain_id = ? AND collection_id = ? AND feature_key = ? LIMIT 1")
            .get(
                1,
                userOverride.payload.collectionId,
                COLLECTION_CUSTOMIZATION_FEATURE_KEY.ImageCachePolicy,
            ) as
            | { selected_source: string | null; user_config_json: string }
            | undefined;
        expect(userCustomizationRow?.selected_source).toBe(
            COLLECTION_CUSTOMIZATION_SOURCE_KIND.User,
        );
        expect(
            JSON.parse(userCustomizationRow?.user_config_json ?? "{}"),
        ).toEqual({
            imageCacheMode: IMAGE_CACHE_MODE.CacheOnce,
            maxDimension: BOOTSTRAP_IMAGE_CACHE_DEFAULT_DIMENSION,
        });
    });

    it("lists bootstrap runs and returns run detail", async () => {
        const runId = insertBootstrapRun({
            chainId: 1,
            collectionAddress: MILADY_ADDRESS,
            status: "completed",
            metadataMode: "best_effort",
            anchorBlock: 24_500_000,
            anchorBlockHash:
                "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            anchorBlockTimestamp: 1_726_000_000,
        });
        db.prepare(
            "UPDATE bootstrap_runs SET request_image_cache_mode = ?, request_image_cache_max_dimension = ? WHERE run_id = ?",
        ).run(IMAGE_CACHE_MODE.CacheOnce, 512, runId);
        insertBootstrapRunEvent(runId, BOOTSTRAP_RUN_EVENT_CODE.RunRequested);
        insertBootstrapRunEvent(runId, BOOTSTRAP_RUN_EVENT_CODE.RunQueued);
        insertBootstrapRunEvent(
            runId,
            BOOTSTRAP_RUN_EVENT_CODE.RunAnchorSelected,
        );
        insertBootstrapRunEvent(
            runId,
            BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationStarted,
        );
        insertBootstrapRunEvent(
            runId,
            BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationProgress,
            "info",
            serializeBootstrapEnumerationProgressEventPayload({
                resolved: 1,
                total: 2,
            }),
        );
        insertBootstrapRunEvent(
            runId,
            BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationCompleted,
            "info",
            JSON.stringify({ tokenCount: 2 }),
        );
        insertBootstrapRunEvent(
            runId,
            BOOTSTRAP_RUN_EVENT_CODE.MetadataTasksSeeded,
        );
        insertBootstrapRunEvent(runId, BOOTSTRAP_RUN_EVENT_CODE.MetadataQueued);
        insertBootstrapMetadataTask(runId, "1", "failed_terminal");
        insertBootstrapMetadataTask(runId, "2", "succeeded");
        insertBootstrapImageCacheTask(runId, "1", "failed_terminal");
        insertBootstrapImageCacheTask(runId, "2", "succeeded");
        insertBootstrapOwnershipSnapshot(runId, "1");
        insertBootstrapOwnershipSnapshot(runId, "2");
        updateCollectionLifecycle(MILADY_ADDRESS, {
            status: COLLECTION_STATUS.Live,
            bootstrapFinishedAt: "2026-02-01T00:01:00Z",
            bootstrapLastSyncedBlock: 24_500_100,
            openseaSlug: "milady-maker",
            openseaStatus: OPENSEA_COLLECTION_STATUS.Ready,
            openseaReadyAt: "2026-02-01T00:02:00Z",
            openseaSnapshotStartedAt: "2026-02-01T00:01:10Z",
            openseaSnapshotCompletedAt: "2026-02-01T00:01:50Z",
            openseaLastError: null,
        });

        const list = await resolve(
            "GET",
            "/api/ethereum/bootstrap-runs?limit=10",
        );
        expect(list.statusCode).toBe(200);
        expect(list.payload.page.items.length).toBeGreaterThan(0);
        expect(
            list.payload.page.items.some(
                (item: { run: { runId: number } }) => item.run.runId === runId,
            ),
        ).toBe(true);

        const detail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${runId}`,
        );
        expect(detail.statusCode).toBe(200);
        expect(detail.payload.run.runId).toBe(runId);
        expect(detail.payload.collection.address).toBe(MILADY_ADDRESS);
        expect(detail.payload.metadataTasks.total).toBe(2);
        expect(detail.payload.flow.shouldPoll).toBe(false);
        expect(
            detail.payload.flow.steps.map((step: { key: string }) => step.key),
        ).toEqual([
            "anchor",
            "enumeration",
            "metadata",
            "image_cache",
            "ownership",
            "backfill",
            "collection_live",
            "opensea_identity",
            "opensea_snapshot",
            "opensea_ready",
        ]);
        expect(
            detail.payload.flow.steps.find(
                (step: { key: string }) => step.key === "metadata",
            ),
        ).toEqual(
            expect.objectContaining({
                state: "completed",
                progress: {
                    completed: 2,
                    total: 2,
                },
            }),
        );
        expect(
            detail.payload.flow.steps.find(
                (step: { key: string }) => step.key === "enumeration",
            ),
        ).toEqual(
            expect.objectContaining({
                progress: {
                    completed: 2,
                    total: 2,
                },
            }),
        );
        expect(
            detail.payload.flow.steps.find(
                (step: { key: string }) => step.key === "image_cache",
            ),
        ).toEqual(
            expect.objectContaining({
                progress: {
                    completed: 2,
                    total: 2,
                },
            }),
        );
        expect(
            detail.payload.flow.steps.find(
                (step: { key: string }) => step.key === "ownership",
            ),
        ).toEqual(
            expect.objectContaining({
                progress: {
                    completed: 2,
                    total: 2,
                },
            }),
        );
        expect(
            detail.payload.flow.steps.find(
                (step: { key: string }) => step.key === "opensea_ready",
            ),
        ).toEqual(expect.objectContaining({ state: "completed" }));
        expect(detail.payload.failedMetadataTasksPreview).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ status: "failed_terminal" }),
            ]),
        );
    });

    it("suppresses opensea flow steps for non-latest runs", async () => {
        const olderRunId = insertBootstrapRun({
            chainId: 1,
            collectionAddress: MILADY_ADDRESS,
            status: "completed",
            metadataMode: "best_effort",
            anchorBlock: 24_500_200,
            anchorBlockHash:
                "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            anchorBlockTimestamp: 1_726_000_200,
        });
        insertBootstrapRunEvent(
            olderRunId,
            BOOTSTRAP_RUN_EVENT_CODE.RunRequested,
        );
        insertBootstrapRunEvent(olderRunId, BOOTSTRAP_RUN_EVENT_CODE.RunQueued);
        insertBootstrapRunEvent(
            olderRunId,
            BOOTSTRAP_RUN_EVENT_CODE.RunAnchorSelected,
        );
        insertBootstrapRunEvent(
            olderRunId,
            BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationCompleted,
        );
        insertBootstrapRunEvent(
            olderRunId,
            BOOTSTRAP_RUN_EVENT_CODE.MetadataQueued,
        );

        insertBootstrapRun({
            chainId: 1,
            collectionAddress: MILADY_ADDRESS,
            status: "completed",
            metadataMode: "best_effort",
            anchorBlock: 24_500_210,
            anchorBlockHash:
                "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            anchorBlockTimestamp: 1_726_000_210,
        });
        updateCollectionLifecycle(MILADY_ADDRESS, {
            status: COLLECTION_STATUS.Live,
            openseaSlug: "milady-maker",
            openseaStatus: OPENSEA_COLLECTION_STATUS.Ready,
            openseaReadyAt: "2026-02-02T00:02:00Z",
            openseaSnapshotStartedAt: "2026-02-02T00:01:00Z",
            openseaSnapshotCompletedAt: "2026-02-02T00:01:40Z",
            openseaLastError: null,
        });

        const detail = await resolve(
            "GET",
            `/api/ethereum/bootstrap-runs/${olderRunId}`,
        );
        expect(detail.statusCode).toBe(200);
        expect(detail.payload.isLatestForCollection).toBe(false);
        expect(
            detail.payload.flow.steps.some((step: { key: string }) =>
                step.key.startsWith("opensea_"),
            ),
        ).toBe(false);
    });

    it.each([BOOTSTRAP_STEP_STATUS.Running, BOOTSTRAP_STEP_STATUS.Paused])(
        "skips only unfinished metadata on the latest best-effort run (%s)",
        async (status) => {
            const collectionId = insertPreparedBootstrapCollectionFixture();
            try {
                const runId = insertBootstrapRun({
                    chainId: 1,
                    collectionAddress: PREPARED_BOOTSTRAP_ADDRESS,
                    status: BOOTSTRAP_RUN_STATUS.Metadata,
                    metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
                    anchorBlock: 24500123,
                    anchorBlockHash: "0x" + "bb".repeat(32),
                    anchorBlockTimestamp: 1726000123,
                });
                insertBootstrapRunStep({
                    runId,
                    stepKey: BOOTSTRAP_STEP_KEY.Metadata,
                    status,
                    blocking: true,
                    dependsOn: [BOOTSTRAP_STEP_KEY.Enumeration],
                    progressTotal: 4,
                });
                insertBootstrapRunStep({
                    runId,
                    stepKey: BOOTSTRAP_STEP_KEY.Ownership,
                    status: BOOTSTRAP_STEP_STATUS.Pending,
                    blocking: true,
                    dependsOn: [BOOTSTRAP_STEP_KEY.Metadata],
                });
                insertBootstrapMetadataTask(
                    runId,
                    "1",
                    BOOTSTRAP_TASK_STATUS.Succeeded,
                );
                insertBootstrapMetadataTask(
                    runId,
                    "2",
                    BOOTSTRAP_TASK_STATUS.Retry,
                );
                insertBootstrapMetadataTask(
                    runId,
                    "3",
                    BOOTSTRAP_TASK_STATUS.Pending,
                );
                insertBootstrapMetadataTask(
                    runId,
                    "4",
                    BOOTSTRAP_TASK_STATUS.FailedTerminal,
                );
                const origin = {
                    host: "127.0.0.1:42710",
                    origin: "http://127.0.0.1:42701",
                };
                const csrf = await resolve(
                    "GET",
                    "/api/security/csrf",
                    undefined,
                    origin,
                );
                const headers = {
                    ...origin,
                    cookie: csrf.headers["set-cookie"] as string,
                    "x-artgod-csrf": csrf.payload.token as string,
                    "content-type": "application/json",
                };
                const path = "/api/ethereum/bootstrap-runs/" + runId;
                const skip = (key: BootstrapStepKey) =>
                    resolve(
                        "POST",
                        path +
                            "/steps/" +
                            key +
                            "/" +
                            BOOTSTRAP_STEP_ACTION.Skip,
                        {},
                        headers,
                    );
                const metadataStep = async () =>
                    (await resolve("GET", path)).payload.flow.steps.find(
                        (s: { key: string }) =>
                            s.key === BOOTSTRAP_STEP_KEY.Metadata,
                    );
                expect((await metadataStep()).availableActions).toContain(
                    BOOTSTRAP_STEP_ACTION.Skip,
                );
                expect(
                    (await skip(BOOTSTRAP_STEP_KEY.Ownership)).statusCode,
                ).toBe(422);
                db.prepare(
                    "UPDATE bootstrap_runs SET metadata_mode=? WHERE run_id=?",
                ).run(BOOTSTRAP_METADATA_MODE.Strict, runId);
                expect((await metadataStep()).availableActions).not.toContain(
                    BOOTSTRAP_STEP_ACTION.Skip,
                );
                expect(
                    (await skip(BOOTSTRAP_STEP_KEY.Metadata)).statusCode,
                ).toBe(409);
                db.prepare(
                    "UPDATE bootstrap_runs SET metadata_mode=? WHERE run_id=?",
                ).run(BOOTSTRAP_METADATA_MODE.BestEffort, runId);
                const before = bootstrapStartInputs.length;
                expect(
                    (await skip(BOOTSTRAP_STEP_KEY.Metadata)).statusCode,
                ).toBe(200);
                expect(
                    (await skip(BOOTSTRAP_STEP_KEY.Metadata)).statusCode,
                ).toBe(409);
                expect(bootstrapStartInputs.length).toBe(before + 1);
                const detail = await resolve("GET", path);
                expect(detail.payload.metadataTasks).toEqual({
                    pending: 0,
                    retry: 0,
                    succeeded: 1,
                    skipped: 2,
                    failedTerminal: 1,
                    total: 4,
                });
                expect(
                    detail.payload.failedMetadataTasksPreview.map(
                        (t: { tokenId: string }) => t.tokenId,
                    ),
                ).toEqual(["4"]);
                expect((await metadataStep()).detailText).toContain(
                    "skipped 2",
                );
                db.prepare(
                    "UPDATE bootstrap_run_steps SET status=? WHERE run_id=? AND step_key=?",
                ).run(
                    BOOTSTRAP_STEP_STATUS.Skipped,
                    runId,
                    BOOTSTRAP_STEP_KEY.Metadata,
                );
                const retried = await resolve(
                    "POST",
                    path + "/retry-failed",
                    {},
                    headers,
                );
                expect(retried.payload.updatedCount).toBe(3);
                expect(
                    (await resolve("GET", path)).payload.metadataTasks,
                ).toMatchObject({ succeeded: 1, retry: 3, failedTerminal: 0 });
            } finally {
                deleteCollectionFixture(collectionId);
            }
        },
    );

    it("retries settled failed metadata tasks for a specific run", async () => {
        const runId = insertBootstrapRun({
            chainId: 1,
            collectionAddress: MILADY_ADDRESS,
            status: "completed",
            metadataMode: "best_effort",
            anchorBlock: 24_500_123,
            anchorBlockHash:
                "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            anchorBlockTimestamp: 1_726_000_123,
        });
        db.prepare(
            "UPDATE bootstrap_runs SET request_image_cache_mode = ?, request_image_cache_max_dimension = ? WHERE run_id = ?",
        ).run(IMAGE_CACHE_MODE.CacheOnce, 512, runId);
        insertBootstrapRunStep({
            runId,
            stepKey: BOOTSTRAP_STEP_KEY.Metadata,
            status: BOOTSTRAP_STEP_STATUS.Succeeded,
            blocking: true,
            dependsOn: [BOOTSTRAP_STEP_KEY.Enumeration],
            progressCompleted: 940,
            progressTotal: 940,
        });
        insertBootstrapRunStep({
            runId,
            stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
            status: BOOTSTRAP_STEP_STATUS.Succeeded,
            blocking: false,
            dependsOn: [BOOTSTRAP_STEP_KEY.Metadata],
            progressCompleted: 837,
            progressTotal: 837,
        });
        insertBootstrapMetadataTask(runId, "100", "failed_terminal");
        insertBootstrapMetadataTask(runId, "101", "failed_terminal");
        insertBootstrapImageCacheTask(runId, "100", "succeeded");

        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        bootstrapStartInputs = [];
        const retried = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${runId}/retry-failed`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(retried.statusCode).toBe(200);
        expect(retried.payload.runId).toBe(runId);
        expect(retried.payload.updatedCount).toBe(2);
        expect(retried.payload.status).toBe("metadata");
        expect(bootstrapStartInputs).toEqual([
            expect.objectContaining({
                runId,
                collectionId: expect.any(Number),
            }),
        ]);

        const statuses = db
            .prepare<
                [number]
            >("SELECT status FROM bootstrap_metadata_snapshot_tasks WHERE run_id = ? ORDER BY token_id ASC")
            .all(runId) as Array<{ status: string }>;
        expect(statuses.map((item) => item.status)).toEqual(["retry", "retry"]);
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status, progress_completed, progress_total FROM bootstrap_run_steps WHERE run_id = ? AND step_key = ?")
                .get(runId, BOOTSTRAP_STEP_KEY.Metadata),
        ).toEqual({
            status: BOOTSTRAP_STEP_STATUS.Ready,
            progress_completed: 0,
            progress_total: 2,
        });
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status, progress_completed, progress_total FROM bootstrap_run_steps WHERE run_id = ? AND step_key = ?")
                .get(runId, BOOTSTRAP_STEP_KEY.ImageCache),
        ).toEqual({
            status: BOOTSTRAP_STEP_STATUS.Pending,
            progress_completed: 0,
            progress_total: null,
        });
        expect(
            db
                .prepare<
                    [number]
                >("SELECT COUNT(*) AS count FROM bootstrap_image_cache_tasks WHERE run_id = ?")
                .get(runId),
        ).toEqual({ count: 0 });
    });

    it("waits for active image cache before retrying failed metadata tasks", async () => {
        const runId = insertBootstrapRun({
            chainId: 1,
            collectionAddress: MILADY_ADDRESS,
            status: BOOTSTRAP_RUN_STATUS.ImageCache,
            metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
            anchorBlock: 24_500_123,
            anchorBlockHash:
                "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            anchorBlockTimestamp: 1_726_000_123,
        });
        db.prepare(
            "UPDATE bootstrap_runs SET request_image_cache_mode = ?, request_image_cache_max_dimension = ? WHERE run_id = ?",
        ).run(IMAGE_CACHE_MODE.CacheOnce, 512, runId);
        insertBootstrapRunStep({
            runId,
            stepKey: BOOTSTRAP_STEP_KEY.Metadata,
            status: BOOTSTRAP_STEP_STATUS.Succeeded,
            blocking: true,
            dependsOn: [BOOTSTRAP_STEP_KEY.Enumeration],
            progressCompleted: 940,
            progressTotal: 940,
        });
        insertBootstrapRunStep({
            runId,
            stepKey: BOOTSTRAP_STEP_KEY.ImageCache,
            status: BOOTSTRAP_STEP_STATUS.Running,
            blocking: false,
            dependsOn: [BOOTSTRAP_STEP_KEY.Metadata],
            progressCompleted: 512,
            progressTotal: 837,
        });
        insertBootstrapMetadataTask(
            runId,
            "100",
            BOOTSTRAP_TASK_STATUS.FailedTerminal,
        );
        insertBootstrapImageCacheTask(
            runId,
            "1",
            BOOTSTRAP_TASK_STATUS.Succeeded,
        );

        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        bootstrapStartInputs = [];
        const retried = await resolve(
            "POST",
            `/api/ethereum/bootstrap-runs/${runId}/retry-failed`,
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );

        expect(retried.statusCode).toBe(409);
        expect(retried.payload.message).toBe(
            "Failed metadata tasks can only be retried after image cache settles",
        );
        expect(bootstrapStartInputs).toEqual([]);
        expect(
            db
                .prepare<
                    [number]
                >("SELECT status FROM bootstrap_metadata_snapshot_tasks WHERE run_id = ?")
                .get(runId),
        ).toEqual({ status: BOOTSTRAP_TASK_STATUS.FailedTerminal });
        expect(
            db
                .prepare<
                    [number, string]
                >("SELECT status, progress_completed, progress_total FROM bootstrap_run_steps WHERE run_id = ? AND step_key = ?")
                .get(runId, BOOTSTRAP_STEP_KEY.ImageCache),
        ).toEqual({
            status: BOOTSTRAP_STEP_STATUS.Running,
            progress_completed: 512,
            progress_total: 837,
        });
    });

    it("removes legacy collection-scoped bootstrap mutation endpoints", async () => {
        const csrf = await resolve("GET", "/api/security/csrf", undefined, {
            host: "127.0.0.1:42710",
            origin: "http://127.0.0.1:42701",
        });
        const token = csrf.payload.token as string;
        const cookie = csrf.headers["set-cookie"] as string;

        const retryOld = await resolve(
            "POST",
            "/api/ethereum/terraforms/bootstrap/retry-failed",
            {},
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(retryOld.statusCode).toBe(404);

        const restartOld = await resolve(
            "POST",
            "/api/ethereum/terraforms/bootstrap/restart",
            {
                slug: "terraforms",
                address: TERRAFORMS_ADDRESS,
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                cookie,
                "x-artgod-csrf": token,
                "content-type": "application/json",
            },
        );
        expect(restartOld.statusCode).toBe(404);
    });

    it("rejects bootstrap write requests without csrf token", async () => {
        const inspection = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap/sample",
            { address: TERRAFORMS_ADDRESS, requestedTokenId: "42" },
        );
        expect(inspection.statusCode).toBe(403);
        const response = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "terraforms-2",
                address: "0x3333333333333333333333333333333333333333",
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
            },
            {
                host: "127.0.0.1:42710",
                origin: "http://127.0.0.1:42701",
                "content-type": "application/json",
            },
        );
        expect(response.statusCode).toBe(403);
        expect(response.payload.error).toBe("forbidden");
    });

    it("rejects bootstrap write requests for hosts outside the allowlist", async () => {
        const response = await resolve(
            "POST",
            "/api/ethereum/collections/bootstrap",
            {
                slug: "forbidden-host",
                address: "0x5555555555555555555555555555555555555555",
                imageSourceField: TOKEN_METADATA_IMAGE_SOURCE_FIELD.Image,
                standard: "erc721",
                metadataMode: "best_effort",
                scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
            },
            {
                host: "evil.example",
                origin: "https://artgod.network",
                "content-type": "application/json",
            },
        );

        expect(response.statusCode).toBe(403);
        expect(response.payload).toEqual({
            error: "forbidden",
            message: "Invalid host",
        });
    });

    it("adds Secure to the CSRF cookie when configured", async () => {
        const { createIssueCsrfTokenHandler } =
            await import("./http/common/security.js");
        const { default: Fastify } = await import("fastify");

        const secureApp = Fastify({ logger: false });
        secureApp.get(
            "/api/security/csrf",
            createIssueCsrfTokenHandler({
                allowedHosts: [...API_SECURITY_CONFIG.allowedHosts],
                allowedOrigins: [...API_SECURITY_CONFIG.allowedOrigins],
                csrfCookieSecure: true,
            }),
        );
        await secureApp.ready();

        try {
            const response = await secureApp.inject({
                method: "GET",
                url: "/api/security/csrf",
                headers: {
                    host: "artgod.network",
                    origin: "https://artgod.network",
                },
            });
            expect(response.statusCode).toBe(200);
            expect(response.headers["set-cookie"]).toContain("Secure");
        } finally {
            await secureApp.close();
        }
    });

    it("purges a collection through the secured admin endpoint", async () => {
        const targetId = insertApiPurgeCollectionFixture();
        const csrf = await issueAdminCsrf();

        const rejected = await resolve(
            "DELETE",
            "/api/ethereum/purge-api-target",
            { confirmation: "delete" },
            {
                ...csrf,
                "content-type": "application/json",
            },
        );

        expect(rejected.statusCode).toBe(422);
        expect(countCollectionById(targetId)).toBe(1);

        const purged = await resolve(
            "DELETE",
            "/api/ethereum/purge-api-target",
            { confirmation: "purge" },
            {
                ...csrf,
                "content-type": "application/json",
            },
        );

        expect(purged.statusCode).toBe(200);
        expect(purged.payload.collection.slug).toBe("purge-api-target");
        expect(purged.payload.collection.tokenScope).toEqual({
            label: "token range",
            items: [
                { label: "scope", value: "token range" },
                { label: "start token", value: "10" },
                { label: "total supply", value: "2" },
            ],
        });
        expect(purged.payload.deletedRows).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    table: "collections",
                    rowCount: 1,
                }),
                expect.objectContaining({
                    table: "tokens",
                    rowCount: 1,
                }),
            ]),
        );
        expect(countCollectionById(targetId)).toBe(0);
        expect(countRowsByCollection("tokens", targetId)).toBe(0);
    });
});

async function resolve(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS",
    pathWithQuery: string,
    payload?: unknown,
    headers?: Record<string, string>,
): Promise<{
    statusCode: number;
    payload: any;
    headers: Record<string, string | string[] | undefined>;
}> {
    if (!app) {
        throw new Error("Fastify app is not initialized");
    }
    return resolveWith(app, method, pathWithQuery, payload, headers);
}

async function resolvePublic(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS",
    pathWithQuery: string,
    payload?: unknown,
    headers?: Record<string, string>,
): Promise<{
    statusCode: number;
    payload: any;
    headers: Record<string, string | string[] | undefined>;
}> {
    if (!publicApp) {
        throw new Error("Public Fastify app is not initialized");
    }
    return resolveWith(publicApp, method, pathWithQuery, payload, headers);
}

async function resolveCached(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS",
    pathWithQuery: string,
    payload?: unknown,
    headers?: Record<string, string>,
): Promise<{
    statusCode: number;
    payload: any;
    headers: Record<string, string | string[] | undefined>;
}> {
    if (!cachedApp) {
        throw new Error("Cached Fastify app is not initialized");
    }
    return resolveWith(cachedApp, method, pathWithQuery, payload, headers);
}

async function resolveWith(
    targetApp: FastifyInstance,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS",
    pathWithQuery: string,
    payload?: unknown,
    headers?: Record<string, string>,
): Promise<{
    statusCode: number;
    payload: any;
    headers: Record<string, string | string[] | undefined>;
}> {
    const response = await targetApp.inject({
        method,
        url: pathWithQuery,
        ...(payload === undefined ? {} : { payload: payload as any }),
        ...(headers ? { headers } : {}),
    } as any);
    return {
        statusCode: response.statusCode,
        payload: response.body ? response.json() : null,
        headers: response.headers as Record<
            string,
            string | string[] | undefined
        >,
    };
}

async function issueAdminCsrf(): Promise<Record<string, string>> {
    const csrf = await resolve("GET", "/api/security/csrf", undefined, {
        host: "127.0.0.1:42710",
        origin: "http://127.0.0.1:42701",
    });
    if (csrf.statusCode !== 200) {
        throw new Error(
            `Expected CSRF token request to succeed: ${csrf.statusCode}`,
        );
    }

    return {
        host: "127.0.0.1:42710",
        origin: "http://127.0.0.1:42701",
        cookie: csrf.headers["set-cookie"] as string,
        "x-artgod-csrf": csrf.payload.token as string,
    };
}

async function waitForAsyncTasks(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForCachedHit(pathWithQuery: string): Promise<{
    statusCode: number;
    payload: any;
    headers: Record<string, string | string[] | undefined>;
}> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await resolveCached("GET", pathWithQuery);
        if (
            response.headers[QUERY_CACHE_DEBUG_HEADER_NAME.toLowerCase()] ===
            "hit"
        ) {
            return response;
        }
        await waitForAsyncTasks();
    }
    throw new Error(`Timed out waiting for cached hit: ${pathWithQuery}`);
}

function seedData(): void {
    db.exec(
        [
            "DELETE FROM activity_sources;",
            "DELETE FROM activities;",
            "DELETE FROM orders;",
            "DELETE FROM token_extension_artifacts;",
            "DELETE FROM collection_extension_installs;",
            "DELETE FROM collection_scope_tokens;",
            "DELETE FROM collection_trait_stats;",
            "DELETE FROM token_attributes;",
            "DELETE FROM attributes;",
            "DELETE FROM attribute_keys;",
            "DELETE FROM token_metadata;",
            "DELETE FROM tokens;",
            "DELETE FROM nft_balances;",
            "DELETE FROM collections;",
        ].join("\n"),
    );

    const insertCollection = db.prepare(
        "INSERT INTO collections " +
            "(chain_id, slug, address, standard, status, token_scope_kind, scope_start_token_id, scope_total_supply, deployment_block, bootstrap_anchor_block, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, 'contract_all_tokens', NULL, NULL, ?, ?, ?, ?)",
    );

    const miladyCollectionId = Number(
        insertCollection.run(
            1,
            "milady",
            MILADY_ADDRESS,
            "erc721",
            COLLECTION_STATUS.Live,
            1,
            null,
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00Z",
        ).lastInsertRowid,
    );

    db.prepare(
        "UPDATE collections SET opensea_slug=slug, opensea_status=?, opensea_ready_at=? WHERE collection_id=?",
    ).run(
        OPENSEA_COLLECTION_STATUS.Ready,
        "2026-01-01T00:00:00Z",
        miladyCollectionId,
    );

    const terraformsCollectionId = Number(
        insertCollection.run(
            1,
            "terraforms",
            TERRAFORMS_ADDRESS,
            "erc721",
            COLLECTION_STATUS.Bootstrapping,
            1,
            1,
            "2025-12-01T00:00:00Z",
            "2025-12-01T00:00:00Z",
        ).lastInsertRowid,
    );

    const insertToken = db.prepare(
        "INSERT INTO tokens (chain_id, collection_id, contract_address, token_id, created_at, updated_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    );
    insertToken.run(1, miladyCollectionId, MILADY_ADDRESS, "1");
    insertToken.run(1, miladyCollectionId, MILADY_ADDRESS, "2");
    insertToken.run(1, miladyCollectionId, MILADY_ADDRESS, "10");
    insertToken.run(1, terraformsCollectionId, TERRAFORMS_ADDRESS, "7710");
    insertToken.run(1, terraformsCollectionId, TERRAFORMS_ADDRESS, "7711");

    const insertMetadata = db.prepare(
        "INSERT INTO token_metadata " +
            "(chain_id, collection_id, contract_address, token_id, uri, name, image, animation_url, attributes_json, raw_json, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );

    insertMetadata.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "1",
        "ipfs://1",
        "Milady #1",
        "https://example.com/1.png",
        "https://example.com/1.html",
        JSON.stringify([
            { traitType: "Hat", value: "Beanie" },
            { traitType: "Mood", value: "Calm" },
            { traitType: "Power", value: "7" },
        ]),
        "{}",
        "2026-01-01T00:00:00Z",
    );
    insertMetadata.run(
        1,
        terraformsCollectionId,
        TERRAFORMS_ADDRESS,
        "7710",
        "ipfs://terraforms/7710",
        "Terraform #7710",
        "https://example.com/terraforms-default.png",
        "https://example.com/terraforms-default.html",
        JSON.stringify([{ traitType: "Mode", value: "Terraform" }]),
        "{}",
        "2026-01-01T00:00:00Z",
    );
    insertMetadata.run(
        1,
        terraformsCollectionId,
        TERRAFORMS_ADDRESS,
        "7711",
        "ipfs://terraforms/7711",
        "Terrain #7711",
        "https://example.com/terraforms-terrain-default.png",
        "https://example.com/terraforms-terrain-default.html",
        JSON.stringify([{ traitType: "Mode", value: "Terrain" }]),
        "{}",
        "2026-01-01T00:00:00Z",
    );

    db.prepare(
        "INSERT INTO collection_extension_installs " +
            "(chain_id, collection_id, extension_key, enabled, config_json) " +
            "VALUES (?, ?, ?, ?, ?)",
    ).run(
        1,
        terraformsCollectionId,
        TERRAFORMS_EXTENSION_KEY,
        1,
        JSON.stringify({
            mainContractAddress: TERRAFORMS_ADDRESS.toLowerCase(),
            rendererV2ContractAddress:
                "0x8af860c8f157f4e3b6a54913bfa6bb96ab2605c2",
            tokenUriV2ContractAddress:
                "0xfca647387e28e73e291dd90e7b09fa32bcbb2604",
            beaconV2ContractAddress:
                "0x331512a28a4cf80221af949b5d43041ff0fc7f01",
        }),
    );
    db.prepare(
        "INSERT INTO token_extension_artifacts " +
            "(chain_id, collection_id, contract_address, token_id, extension_key, artifact_ref, image, animation_url, html_content) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
        1,
        terraformsCollectionId,
        TERRAFORMS_ADDRESS.toLowerCase(),
        "7710",
        TERRAFORMS_EXTENSION_KEY,
        TERRAFORMS_EXTENSION_ARTIFACT_REFS.V2Media,
        "data:image/svg+xml;base64,terraforms-v2-image",
        "https://example.com/terraforms-v2-animation.json",
        "<html><body>terraforms-v2</body></html>",
    );
    db.prepare(
        "INSERT INTO token_extension_artifacts " +
            "(chain_id, collection_id, contract_address, token_id, extension_key, artifact_ref, image, animation_url, html_content) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
        1,
        terraformsCollectionId,
        TERRAFORMS_ADDRESS.toLowerCase(),
        "7710",
        TERRAFORMS_EXTENSION_KEY,
        TERRAFORMS_EXTENSION_ARTIFACT_REFS.LostTerrain,
        "data:image/svg+xml;base64,terraforms-lost-image",
        "https://example.com/terraforms-lost-animation.json",
        "<html><body>terraforms-lost</body></html>",
    );
    db.prepare(
        "INSERT INTO token_extension_artifacts " +
            "(chain_id, collection_id, contract_address, token_id, extension_key, artifact_ref, image, animation_url, html_content) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
        1,
        terraformsCollectionId,
        TERRAFORMS_ADDRESS.toLowerCase(),
        "7711",
        TERRAFORMS_EXTENSION_KEY,
        TERRAFORMS_EXTENSION_ARTIFACT_REFS.V2Media,
        "data:image/svg+xml;base64,terraforms-terrain-v2-image",
        "https://example.com/terraforms-terrain-v2-animation.json",
        "<html><body>terraforms-terrain-v2</body></html>",
    );
    insertMetadata.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "2",
        "ipfs://2",
        "Milady #2",
        "https://example.com/2.png",
        "https://example.com/2.mp4",
        JSON.stringify([
            { traitType: "Hat", value: "Beanie" },
            { traitType: "Mood", value: "Angry" },
            { traitType: "Power", value: "2" },
        ]),
        "{}",
        "2026-01-01T00:00:00Z",
    );
    insertMetadata.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "10",
        "ipfs://10",
        "Milady #10",
        "https://example.com/10.png",
        null,
        JSON.stringify([
            { traitType: "Hat", value: "Cap" },
            { traitType: "Mood", value: "Calm" },
            { traitType: "Power", value: "??" },
        ]),
        "{}",
        "2026-01-01T00:00:00Z",
    );

    const hatKeyId = insertAttributeKey("Hat");
    const moodKeyId = insertAttributeKey("Mood");
    const powerKeyId = insertAttributeKey("Power");

    const beanieId = insertAttribute(hatKeyId, "Beanie");
    const capId = insertAttribute(hatKeyId, "Cap");
    const calmId = insertAttribute(moodKeyId, "Calm");
    const angryId = insertAttribute(moodKeyId, "Angry");
    const powerSevenId = insertAttribute(powerKeyId, "7");
    const powerTwoId = insertAttribute(powerKeyId, "2");
    const powerUnknownId = insertAttribute(powerKeyId, "??");

    const insertTokenAttribute = db.prepare(
        "INSERT INTO token_attributes " +
            "(chain_id, collection_id, contract_address, token_id, attribute_id, source_kind, source_key) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
    );

    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "1",
        beanieId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "1",
        calmId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "1",
        powerSevenId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "2",
        beanieId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "2",
        angryId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "2",
        powerTwoId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "10",
        capId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "10",
        calmId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );
    insertTokenAttribute.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        "10",
        powerUnknownId,
        TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    );

    const terraformsMetadataAttributeIds = [
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_ZONE_ATTRIBUTE_KEY,
            "Kairo",
        ),
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_BIOME_ATTRIBUTE_KEY,
            "12",
        ),
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_CHROMA_ATTRIBUTE_KEY,
            "Pulse",
        ),
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_LEVEL_ATTRIBUTE_KEY,
            "7",
        ),
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_MODE_ATTRIBUTE_KEY,
            TERRAFORMS_MODE_ATTRIBUTE_VALUES.Terraform,
        ),
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_ANTENNA_ATTRIBUTE_KEY,
            TERRAFORMS_ANTENNA_ATTRIBUTE_VALUES.On,
        ),
    ];
    const terraformsExtensionAttributeIds = [
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_SEASONS_ATTRIBUTE_KEY,
            TERRAFORMS_SEASON_ATTRIBUTE_VALUES.Season0,
        ),
        insertCollectionAttribute(
            TERRAFORMS_ADDRESS,
            TERRAFORMS_SEED_CLASS_ATTRIBUTE_KEY,
            TERRAFORMS_SEED_CLASS_ATTRIBUTE_VALUES.YSeed,
        ),
    ];

    for (const attributeId of terraformsMetadataAttributeIds) {
        insertTokenAttribute.run(
            1,
            terraformsCollectionId,
            TERRAFORMS_ADDRESS,
            "7710",
            attributeId,
            TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
            TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
        );
    }

    for (const attributeId of terraformsExtensionAttributeIds) {
        insertTokenAttribute.run(
            1,
            terraformsCollectionId,
            TERRAFORMS_ADDRESS,
            "7710",
            attributeId,
            TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            TERRAFORMS_EXTENSION_KEY,
        );
    }

    const insertTraitStats = db.prepare(
        "INSERT INTO collection_trait_stats (chain_id, collection_id, contract_address, attribute_key_id, attribute_id, token_count) VALUES (?, ?, ?, ?, ?, ?)",
    );

    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        hatKeyId,
        beanieId,
        2,
    );
    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        hatKeyId,
        capId,
        1,
    );
    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        moodKeyId,
        calmId,
        2,
    );
    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        moodKeyId,
        angryId,
        1,
    );
    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        powerKeyId,
        powerSevenId,
        1,
    );
    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        powerKeyId,
        powerTwoId,
        1,
    );
    insertTraitStats.run(
        1,
        miladyCollectionId,
        MILADY_ADDRESS,
        powerKeyId,
        powerUnknownId,
        1,
    );

    insertOrderFixture({
        id: "listed-milady-1-cheapest",
        side: "sell",
        contract: MILADY_ADDRESS,
        tokenId: "1",
        sourceScopeKind: "token",
        price: "500000000000000000",
        currency: ZERO_ADDRESS,
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
    });
    insertOrderFixture({
        id: "listed-milady-1-higher",
        side: "sell",
        contract: MILADY_ADDRESS,
        tokenId: "1",
        sourceScopeKind: "token",
        price: "750000000000000000",
        currency: WETH_ADDRESS,
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
    });
    insertOrderFixture({
        id: "listed-milady-10",
        side: "sell",
        contract: MILADY_ADDRESS,
        tokenId: "10",
        sourceScopeKind: "token",
        price: "1200000000000000000",
        currency: WETH_ADDRESS,
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
    });
    insertOrderFixture({
        id: "unsupported-currency-token-2",
        side: "sell",
        contract: MILADY_ADDRESS,
        tokenId: "2",
        sourceScopeKind: "token",
        price: "1000000",
        currency: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
    });
    insertOrderFixture({
        id: "inactive-token-2",
        side: "sell",
        contract: MILADY_ADDRESS,
        tokenId: "2",
        sourceScopeKind: "token",
        price: "200000000000000000",
        currency: ZERO_ADDRESS,
        sourceStatus: "inactive",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
    });
    insertOrderFixture({
        id: "buy-order-token-2",
        side: "buy",
        contract: MILADY_ADDRESS,
        tokenId: "2",
        sourceScopeKind: "token",
        price: "300000000000000000",
        currency: WETH_ADDRESS,
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
        rawRestData: makeOpenSeaBuyOrderPayload({
            orderId: "buy-order-token-2",
            contract: MILADY_ADDRESS,
            tokenId: "2",
            priceWei: "300000000000000000",
            validFrom: 1_700_000_000,
            validUntil: 1_900_000_000,
        }),
    });
    insertOrderFixture({
        id: "collection-offer",
        side: "buy",
        contract: MILADY_ADDRESS,
        tokenId: null,
        sourceScopeKind: "collection",
        price: "900000000000000000",
        currency: WETH_ADDRESS,
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_700_000_000,
        validUntil: 1_900_000_000,
        rawRestData: makeOpenSeaBuyOrderPayload({
            orderId: "collection-offer",
            contract: MILADY_ADDRESS,
            priceWei: "900000000000000000",
            validFrom: 1_700_000_000,
            validUntil: 1_900_000_000,
        }),
    });
    insertOrderFixture({
        id: "expired-listing-token-2",
        side: "sell",
        contract: MILADY_ADDRESS,
        tokenId: "2",
        sourceScopeKind: "token",
        price: "100000000000000000",
        currency: ZERO_ADDRESS,
        sourceStatus: "active",
        fillabilityStatus: "fillable",
        validFrom: 1_600_000_000,
        validUntil: 1_600_000_100,
    });

    insertActivityFixture({
        collectionAddress: MILADY_ADDRESS,
        scopeKind: ACTIVITY_SCOPE_KIND.Token,
        kind: ACTIVITY_KIND.Sale,
        tokenId: "1",
        occurredAt: 1_726_000_400,
        sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
        sourceName: "seaport",
        orderId: "listed-milady-1-cheapest",
        blockNumber: 22_000_100,
        txHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        logIndex: 3,
        from: "0x9999999999999999999999999999999999999999",
        to: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        maker: "0x9999999999999999999999999999999999999999",
        taker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        side: "sell",
        amount: "1",
        price: "500000000000000000",
        currency: ZERO_ADDRESS,
        dedupeKey:
            "onchain:sale:1:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:3:1",
    });
    insertActivityFixture({
        collectionAddress: MILADY_ADDRESS,
        scopeKind: ACTIVITY_SCOPE_KIND.Token,
        kind: ACTIVITY_KIND.Transfer,
        tokenId: "1",
        occurredAt: 1_726_000_300,
        sourceKind: ACTIVITY_SOURCE_KIND.Onchain,
        sourceName: "onchain",
        blockNumber: 22_000_100,
        txHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        logIndex: 2,
        from: "0x9999999999999999999999999999999999999999",
        to: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        amount: "1",
        dedupeKey:
            "onchain:transfer:1:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:2:1",
    });
    insertActivityFixture({
        collectionAddress: MILADY_ADDRESS,
        scopeKind: ACTIVITY_SCOPE_KIND.Token,
        kind: ACTIVITY_KIND.ListingCancelled,
        tokenId: "1",
        occurredAt: 1_726_000_250,
        sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
        sourceName: "opensea",
        orderId: "listed-milady-1-cheapest",
        maker: "0x9999999999999999999999999999999999999999",
        side: "sell",
        price: "500000000000000000",
        currency: ZERO_ADDRESS,
        payload: {
            eventType: "item_cancelled",
        },
        dedupeKey: "offchain:opensea:item_cancelled:listed-milady-1-cheapest:1",
    });
    insertActivityFixture({
        collectionAddress: MILADY_ADDRESS,
        scopeKind: ACTIVITY_SCOPE_KIND.Token,
        kind: ACTIVITY_KIND.ListingCreated,
        tokenId: "1",
        occurredAt: 1_726_000_200,
        sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
        sourceName: "opensea",
        orderId: "listed-milady-1-cheapest",
        maker: "0x9999999999999999999999999999999999999999",
        side: "sell",
        price: "500000000000000000",
        currency: ZERO_ADDRESS,
        payload: {
            eventType: "item_listed",
        },
        dedupeKey: "offchain:opensea:item_listed:listed-milady-1-cheapest:1",
        isOpen: true,
    });
    insertActivityFixture({
        collectionAddress: MILADY_ADDRESS,
        scopeKind: ACTIVITY_SCOPE_KIND.Token,
        kind: ACTIVITY_KIND.BidCreated,
        tokenId: "2",
        occurredAt: 1_726_000_100,
        sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
        sourceName: "opensea",
        orderId: "buy-order-token-2",
        maker: "0x9999999999999999999999999999999999999999",
        side: "buy",
        price: "300000000000000000",
        currency: WETH_ADDRESS,
        payload: {
            eventType: "item_received_bid",
        },
        dedupeKey: "offchain:opensea:item_received_bid:buy-order-token-2:2",
        isOpen: true,
    });
}

async function withUnavailableBiddingCollection(check: () => Promise<void>) {
    const id = getCollectionFixtureByAddress(MILADY_ADDRESS).collection_id;
    db.exec("SAVEPOINT unavailable_bidding_collection");
    try {
        db.prepare("UPDATE collections SET status=? WHERE collection_id=?").run(
            COLLECTION_STATUS.Paused,
            id,
        );
        await check();
    } finally {
        db.exec("ROLLBACK TO unavailable_bidding_collection");
        db.exec("RELEASE unavailable_bidding_collection");
    }
}

function clearTradingJobFixtures(): void {
    db.exec(
        [
            "DELETE FROM trading_bidding_bid_book_rows;",
            "DELETE FROM trading_bidding_collection_bid_book_state;",
            "DELETE FROM trading_bot_runtime_state;",
            "DELETE FROM trading_job_commands;",
            "DELETE FROM trading_bidding_job_runtime_state;",
            "DELETE FROM trading_bidding_job_specs;",
            "DELETE FROM trading_jobs;",
            "DELETE FROM trading_bidding_competition_preset_versions;",
            "DELETE FROM trading_bidding_competition_presets;",
            "DELETE FROM trading_bidding_price_tiers;",
        ].join("\n"),
    );
}

function insertApiPurgeCollectionFixture(): number {
    const result = db
        .prepare(
            "INSERT INTO collections " +
                "(chain_id, slug, address, standard, status, token_scope_kind, scope_start_token_id, scope_total_supply, deployment_block, bootstrap_anchor_block, created_at, updated_at) " +
                "VALUES (1, 'purge-api-target', '0x6666666666666666666666666666666666666666', 'erc721', 'live', 'token_range', '10', 2, NULL, 100, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        )
        .run();
    const collectionId = Number(result.lastInsertRowid);
    db.prepare(
        "INSERT INTO tokens (chain_id, collection_id, contract_address, token_id) " +
            "VALUES (1, ?, '0x6666666666666666666666666666666666666666', '10')",
    ).run(collectionId);
    return collectionId;
}

function insertPreparedBootstrapCollectionFixture(): number {
    const result = db
        .prepare(
            "INSERT INTO collections " +
                "(chain_id, slug, address, standard, status, token_scope_kind, scope_start_token_id, scope_total_supply, deployment_block, bootstrap_anchor_block, opensea_slug, created_at, updated_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        )
        .run(
            DEFAULT_CHAIN_ID,
            PREPARED_BOOTSTRAP_COLLECTION_SLUG,
            PREPARED_BOOTSTRAP_ADDRESS,
            COLLECTION_STANDARD.Erc721,
            COLLECTION_STATUS.Prepared,
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.AllContractTokens,
            100,
            PREPARED_BOOTSTRAP_COLLECTION_SLUG,
        );
    return Number(result.lastInsertRowid);
}

function insertOpenSeaSyncCollectionFixture(
    input: {
        openseaSlug?: string | null;
    } = {},
): number {
    const result = db
        .prepare(
            "INSERT INTO collections " +
                "(chain_id, slug, address, standard, status, token_scope_kind, scope_start_token_id, scope_total_supply, deployment_block, bootstrap_anchor_block, opensea_slug, opensea_status, opensea_last_error, created_at, updated_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
        )
        .run(
            DEFAULT_CHAIN_ID,
            OPENSEA_SYNC_COLLECTION_SLUG,
            OPENSEA_SYNC_ADDRESS,
            COLLECTION_STANDARD.Erc721,
            COLLECTION_STATUS.Live,
            EMBEDDED_COLLECTION_EXTENSION_SCOPE_KIND.TokenRange,
            OPENSEA_SYNC_SCOPE_START_TOKEN_ID,
            OPENSEA_SYNC_SCOPE_TOTAL_SUPPLY,
            100,
            200,
            input.openseaSlug === undefined
                ? OPENSEA_SYNC_COLLECTION_SLUG
                : input.openseaSlug,
            OPENSEA_COLLECTION_STATUS.Failed,
            OPENSEA_SYNC_PREVIOUS_ERROR,
        );
    const collectionId = Number(result.lastInsertRowid);
    db.prepare(
        "INSERT INTO nft_balances " +
            "(chain_id, collection_id, contract_address, token_id, owner, amount, last_block_number, last_block_hash, last_block_timestamp, last_tx_hash, last_log_index) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
        DEFAULT_CHAIN_ID,
        collectionId,
        OPENSEA_SYNC_ADDRESS,
        OPENSEA_SYNC_SAMPLE_TOKEN_ID,
        MILADY_ADDRESS,
        "1",
        200,
        "0xanchor",
        1,
        "0xtx",
        0,
    );
    return collectionId;
}

function deleteCollectionFixture(collectionId: number): void {
    db.prepare<[number]>(
        "DELETE FROM nft_balances WHERE collection_id = ?",
    ).run(collectionId);
    const runRows = db
        .prepare<
            [number]
        >("SELECT run_id FROM bootstrap_runs WHERE collection_id = ?")
        .all(collectionId) as Array<{ run_id: number }>;
    for (const row of runRows) {
        db.prepare<[number]>(
            "DELETE FROM bootstrap_run_events WHERE run_id = ?",
        ).run(row.run_id);
        db.prepare<[number]>(
            "DELETE FROM bootstrap_run_steps WHERE run_id = ?",
        ).run(row.run_id);
        db.prepare<[number]>(
            "DELETE FROM bootstrap_metadata_snapshot_tasks WHERE run_id = ?",
        ).run(row.run_id);
        db.prepare<[number]>(
            "DELETE FROM bootstrap_image_cache_tasks WHERE run_id = ?",
        ).run(row.run_id);
        db.prepare<[number]>(
            "DELETE FROM bootstrap_ownership_snapshot_tasks WHERE run_id = ?",
        ).run(row.run_id);
        db.prepare<[number]>(
            "DELETE FROM bootstrap_collection_extension_artifact_tasks WHERE run_id = ?",
        ).run(row.run_id);
    }
    db.prepare<[number]>(
        "DELETE FROM bootstrap_runs WHERE collection_id = ?",
    ).run(collectionId);
    db.prepare<[number]>(
        "DELETE FROM collection_customization_features WHERE collection_id = ?",
    ).run(collectionId);
    db.prepare<[number]>(
        "DELETE FROM collection_extension_installs WHERE collection_id = ?",
    ).run(collectionId);
    db.prepare<[number]>(
        "DELETE FROM collection_scope_tokens WHERE collection_id = ?",
    ).run(collectionId);
    db.prepare<[number]>("DELETE FROM collections WHERE collection_id = ?").run(
        collectionId,
    );
}

function countCollectionById(collectionId: number): number {
    const row = db
        .prepare<
            [number]
        >("SELECT COUNT(1) AS count FROM collections WHERE collection_id = ?")
        .get(collectionId) as { count: number } | undefined;
    return row?.count ?? 0;
}

function countRowsByCollection(table: string, collectionId: number): number {
    const row = db
        .prepare<
            [number]
        >(`SELECT COUNT(1) AS count FROM "${table}" WHERE collection_id = ?`)
        .get(collectionId) as { count: number } | undefined;
    return row?.count ?? 0;
}

function listTradingCommandKinds(): string[] {
    const rows = db
        .prepare(
            "SELECT command_kind FROM trading_job_commands ORDER BY command_id ASC",
        )
        .all() as { command_kind: string }[];
    return rows.map((row) => row.command_kind);
}

function insertActivityFixture(input: {
    collectionAddress: string;
    scopeKind: "token" | "collection" | "attribute";
    kind: string;
    tokenId: string | null;
    occurredAt: number;
    sourceKind: "onchain" | "offchain" | "extension";
    sourceName: string;
    orderId?: string | null;
    blockNumber?: number | null;
    txHash?: string | null;
    logIndex?: number | null;
    from?: string | null;
    to?: string | null;
    maker?: string | null;
    taker?: string | null;
    side?: "buy" | "sell" | null;
    amount?: string | null;
    price?: string | null;
    currency?: string | null;
    payload?: Record<string, unknown> | null;
    dedupeKey: string;
    isOpen?: boolean;
}): void {
    const collection = getCollectionFixtureByAddress(input.collectionAddress);
    const daily = input.kind === ACTIVITY_KIND.ListingCreated;
    db.prepare(
        "INSERT INTO activities " +
            "(chain_id, collection_id, scope_kind, kind, contract_address, token_id, occurred_at, source_kind, source_name, order_id, block_number, tx_hash, log_index, from_address, to_address, maker, taker, side, amount, price, currency, payload_json, dedupe_key, is_open, listing_day, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    ).run(
        1,
        collection.collection_id,
        input.scopeKind,
        input.kind,
        input.collectionAddress.toLowerCase(),
        input.tokenId,
        input.occurredAt,
        input.sourceKind,
        input.sourceName,
        input.orderId ?? null,
        input.blockNumber ?? null,
        input.txHash ?? null,
        input.logIndex ?? null,
        input.from?.toLowerCase() ?? null,
        input.to?.toLowerCase() ?? null,
        input.maker?.toLowerCase() ?? null,
        input.taker?.toLowerCase() ?? null,
        input.side ?? null,
        input.amount ?? null,
        input.price ?? null,
        input.currency?.toLowerCase() ?? null,
        !daily && input.payload ? JSON.stringify(input.payload) : null,
        daily
            ? listingDayIdentity(
                  collection.collection_id,
                  input.tokenId!,
                  input.maker!,
                  input.occurredAt,
              )
            : input.dedupeKey,
        input.isOpen ? 1 : 0,
        daily
            ? Math.floor(
                  input.occurredAt / MARKET_DATA_STORAGE_POLICY.utcDaySeconds,
              )
            : null,
    );
}

function seedIndexedTokenOffers(collectionId: number, count: number): void {
    const firstTokenId = 110001;
    const lastTokenId = firstTokenId + count - 1;
    db.prepare(
        "UPDATE orders SET source_status='inactive' WHERE collection_id=? AND side='buy'",
    ).run(collectionId);
    db.prepare(
        `
        WITH RECURSIVE ids(id) AS (VALUES(CAST(? AS INTEGER)) UNION ALL SELECT id+1 FROM ids WHERE id < ?)
        INSERT INTO tokens(chain_id,collection_id,contract_address,token_id)
        SELECT 1,?,?,CAST(id AS TEXT) FROM ids
    `,
    ).run(firstTokenId, lastTokenId, collectionId, MILADY_ADDRESS);
    db.prepare(
        `
        INSERT INTO orders(id,chain_id,collection_id,kind,side,source,maker,contract_address,token_id,source_scope_kind,
            quantity,price,currency,valid_from,valid_until,fillability_status,source_status,created_at,updated_at)
        SELECT 'page-offer-' || token_id,chain_id,collection_id,'seaport','buy','opensea',?,contract_address,token_id,'token',
            '1','500000000000000000',?,1,4000000000,'fillable','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
        FROM tokens WHERE chain_id=1 AND collection_id=? AND length(token_id)=6 AND token_id BETWEEN ? AND ?
    `,
    ).run(
        "0x9999999999999999999999999999999999999999",
        WETH_ADDRESS.toLowerCase(),
        collectionId,
        String(firstTokenId),
        String(lastTokenId),
    );
    seedAppliedMarketOrders(collectionId, Date.now());
}

function useBotSnapshotForTokenOffers(collectionId: number): void {
    const source = TRADING_BIDDING_BID_BOOK_SOURCE.BotSnapshot;
    const now = new Date();
    const projection = db
        .prepare(
            `
        INSERT INTO trading_bidding_bid_book_rows
            (chain_id, collection_id, order_id, source, scope_kind, scope_label, token_id, maker, price_wei, currency_address, snapshot_refreshed_at_ms)
        SELECT chain_id, collection_id, id, ?, source_scope_kind, '#' || token_id, token_id, maker, price, currency, ?
        FROM orders WHERE collection_id=? AND side='buy' AND source_status='active' AND source_scope_kind=?
    `,
        )
        .run(
            source,
            now.getTime(),
            collectionId,
            TRADING_BIDDING_BID_SCOPE_KIND.Token,
        );
    db.prepare(
        `
        INSERT INTO trading_bidding_collection_bid_book_state
            (chain_id, collection_id, source, snapshot_refreshed_at_ms, projected_at, row_count)
        VALUES (1, ?, ?, ?, ?, ?)
    `,
    ).run(
        collectionId,
        source,
        now.getTime(),
        now.toISOString(),
        projection.changes,
    );
    const jobId = "token-offers-snapshot-job";
    db.prepare(
        `
        INSERT INTO trading_jobs (job_id, bot_kind, chain_id, collection_id, status, target_kind, revision)
        VALUES (?, ?, 1, ?, ?, ?, 1)
    `,
    ).run(
        jobId,
        TRADING_BOT_KIND.Bidding,
        collectionId,
        TRADING_JOB_STATUS.Enabled,
        TRADING_JOB_TARGET_KIND.Collection,
    );
    db.prepare(
        "INSERT INTO trading_bidding_job_specs (job_id, floor_wei, ceiling_wei, delta_wei) VALUES (?, '1', '2', '1')",
    ).run(jobId);
    db.prepare(
        `
        INSERT INTO trading_bot_runtime_state (bot_kind, chain_id, wallet_id, address, state, heartbeat_at, started_at, updated_at)
        VALUES (?, 1, 'fixture-wallet', '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ?, ?, ?, ?)
    `,
    ).run(
        TRADING_BOT_KIND.Bidding,
        TRADING_BOT_RUNTIME_STATE.Running,
        now.toISOString(),
        now.toISOString(),
        now.toISOString(),
    );
}

function insertOrderFixture(input: {
    id: string;
    side: "buy" | "sell";
    contract: string;
    tokenId: string | null;
    maker?: string;
    sourceScopeKind: "token" | "collection" | "attribute" | "token_set";
    sourceEncodedTokenIds?: string | null;
    price: string;
    quantity?: string;
    currency: string;
    sourceStatus:
        | "active"
        | "inactive"
        | "cancelled"
        | "filled"
        | "invalidated"
        | "expired"
        | "unknown";
    fillabilityStatus:
        | "fillable"
        | "filled"
        | "cancelled"
        | "expired"
        | "no-balance"
        | "no-approval"
        | "invalid";
    validFrom: number;
    validUntil: number;
    sourceSchemaJson?: unknown;
    rawRestData?: unknown;
    rawStreamData?: unknown;
}): void {
    const collection = getCollectionFixtureByAddress(input.contract);
    db.prepare(
        "INSERT INTO orders " +
            "(id, chain_id, collection_id, kind, side, source, maker, taker, contract_address, token_id, source_scope_kind, source_encoded_token_ids, source_schema_json, quantity, price, currency, valid_from, valid_until, fillability_status, source_status, raw_rest_data, raw_stream_data, created_at, updated_at) " +
            "VALUES (?, 1, ?, 'seaport', ?, 'opensea', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    ).run(
        input.id,
        collection.collection_id,
        input.side,
        input.maker ?? "0x9999999999999999999999999999999999999999",
        input.contract.toLowerCase(),
        input.tokenId,
        input.sourceScopeKind,
        input.sourceEncodedTokenIds ?? null,
        input.sourceSchemaJson ? JSON.stringify(input.sourceSchemaJson) : null,
        input.quantity ?? "1",
        input.price,
        input.currency.toLowerCase(),
        input.validFrom,
        input.validUntil,
        input.fillabilityStatus,
        input.sourceStatus,
        input.rawRestData ? JSON.stringify(input.rawRestData) : null,
        input.rawStreamData ? JSON.stringify(input.rawStreamData) : null,
    );
    seedAppliedMarketOrder(input.id, Date.now());
}

function makeOpenSeaBuyOrderPayload(input: {
    orderId: string;
    contract: string;
    priceWei: string;
    maker?: string;
    tokenId?: string;
    traits?: Array<{ type: string; value: string }>;
    quantity?: number;
    validFrom: number;
    validUntil: number;
}): unknown {
    const maker = input.maker ?? "0x9999999999999999999999999999999999999999";
    const quantity = input.quantity ?? 1;
    const itemType = input.tokenId ? 2 : 4;
    const identifierOrCriteria = input.tokenId ?? "0";

    return {
        order_hash: input.orderId,
        protocol_address: "0x0000000000000068f116a894984e2db1123eb395",
        maker: { address: maker },
        created_at: new Date(input.validFrom * 1000).toISOString(),
        expiration_time: input.validUntil,
        remaining_quantity: quantity,
        protocol_data: {
            parameters: {
                offerer: maker,
                offer: [
                    {
                        itemType: 1,
                        token: WETH_ADDRESS,
                        identifierOrCriteria: "0",
                        startAmount: (
                            BigInt(input.priceWei) * BigInt(quantity)
                        ).toString(),
                        endAmount: (
                            BigInt(input.priceWei) * BigInt(quantity)
                        ).toString(),
                    },
                ],
                consideration: [
                    {
                        itemType,
                        token: input.contract,
                        identifierOrCriteria,
                        startAmount: String(quantity),
                        endAmount: String(quantity),
                        recipient: maker,
                    },
                ],
                orderType: 3,
                startTime: String(input.validFrom),
                endTime: String(input.validUntil),
            },
        },
        criteria: input.tokenId
            ? null
            : {
                  collection: { slug: "milady" },
                  contract: { address: input.contract },
                  trait: null,
                  traits: input.traits ?? null,
                  numeric_traits: null,
                  encoded_token_ids: "*",
              },
    };
}

function insertBootstrapRun(input: {
    chainId: number;
    collectionAddress: string;
    status:
        | "requested"
        | "queued"
        | "metadata"
        | "image_cache"
        | "ownership"
        | "backfill"
        | "completed"
        | "failed";
    metadataMode: "strict" | "best_effort";
    anchorBlock: number | null;
    anchorBlockHash: string | null;
    anchorBlockTimestamp: number | null;
}): number {
    const collection = getCollectionFixtureByAddress(
        input.collectionAddress,
        input.chainId,
    );

    db.prepare(
        "INSERT INTO bootstrap_runs " +
            "(chain_id, collection_id, request_slug, request_address, request_standard, metadata_mode, enumeration_mode, manual_token_ids_json, manual_range_start_token_id, manual_range_total_supply, deployment_block, status, anchor_block, anchor_block_hash, anchor_block_timestamp, error_code, error_message, created_at, updated_at, finished_at) " +
            "VALUES (?, ?, ?, ?, 'erc721', ?, 'enumerable', NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)",
    ).run(
        input.chainId,
        collection.collection_id,
        collection.slug,
        collection.address.toLowerCase(),
        input.metadataMode,
        input.status,
        input.anchorBlock,
        input.anchorBlockHash,
        input.anchorBlockTimestamp,
        "2026-02-01T00:00:00Z",
        "2026-02-01T00:00:00Z",
        input.status === "completed" || input.status === "failed"
            ? "2026-02-01T00:01:00Z"
            : null,
    );

    const row = db
        .prepare<
            [number, number]
        >("SELECT run_id FROM bootstrap_runs WHERE chain_id = ? AND collection_id = ? ORDER BY run_id DESC LIMIT 1")
        .get(input.chainId, collection.collection_id) as
        | { run_id: number }
        | undefined;
    if (!row) {
        throw new Error("Failed to resolve inserted bootstrap run");
    }
    return row.run_id;
}

function insertBootstrapRunStep(input: {
    runId: number;
    stepKey: BootstrapStepKey;
    status: BootstrapStepStatus;
    blocking: boolean;
    dependsOn: BootstrapStepKey[];
    progressCompleted?: number;
    progressTotal?: number | null;
}): void {
    db.prepare(
        "INSERT INTO bootstrap_run_steps " +
            "(run_id, step_key, status, blocking, depends_on_json, progress_completed, progress_total) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
        input.runId,
        input.stepKey,
        input.status,
        input.blocking ? 1 : 0,
        serializeBootstrapStepDependencies(input.dependsOn),
        input.progressCompleted ?? 0,
        input.progressTotal ?? null,
    );
}

function insertNftBalance(
    contractAddress: string,
    tokenId: string,
    owner: string,
    amount: string,
): void {
    const collection = getCollectionFixtureByAddress(contractAddress);
    db.prepare(
        "INSERT OR REPLACE INTO nft_balances " +
            "(chain_id, collection_id, contract_address, token_id, owner, amount, last_block_number, last_block_hash, last_block_timestamp, last_tx_hash, last_log_index, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
    ).run(
        1,
        collection.collection_id,
        contractAddress.toLowerCase(),
        tokenId,
        owner.toLowerCase(),
        amount,
        1,
        "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        1_726_000_000,
        "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        0,
    );
}

function clearNftBalances(contractAddress: string): void {
    db.prepare(
        "DELETE FROM nft_balances WHERE chain_id = ? AND collection_id = ?",
    ).run(1, getCollectionFixtureByAddress(contractAddress).collection_id);
}

function insertBootstrapMetadataTask(
    runId: number,
    tokenId: string,
    status: "pending" | "retry" | "succeeded" | "failed_terminal",
): void {
    const run = resolveBootstrapRunFixture(runId);
    if (
        run.anchor_block === null ||
        !run.anchor_block_hash ||
        run.anchor_block_timestamp === null
    ) {
        throw new Error(
            "Missing run anchor data for metadata task fixture insertion",
        );
    }

    db.prepare(
        "INSERT INTO bootstrap_metadata_snapshot_tasks " +
            "(run_id, chain_id, collection_id, contract_address, token_id, standard, anchor_block, anchor_block_hash, anchor_block_timestamp, status, attempts, next_attempt_at, last_error, last_error_at, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    ).run(
        runId,
        run.chain_id,
        run.collection_id,
        run.address.toLowerCase(),
        tokenId,
        run.request_standard,
        run.anchor_block,
        run.anchor_block_hash,
        run.anchor_block_timestamp,
        status,
    );
}

function insertBootstrapImageCacheTask(
    runId: number,
    tokenId: string,
    status: "pending" | "retry" | "succeeded" | "failed_terminal",
): void {
    const run = resolveBootstrapRunFixture(runId);
    db.prepare(
        "INSERT INTO bootstrap_image_cache_tasks " +
            "(run_id, chain_id, collection_id, contract_address, token_id, source_image_url, requested_max_dimension, status, attempts, next_attempt_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0)",
    ).run(
        runId,
        run.chain_id,
        run.collection_id,
        run.address.toLowerCase(),
        tokenId,
        `https://images.example/${tokenId}.png`,
        512,
        status,
    );
}

function insertBootstrapOwnershipTask(
    runId: number,
    tokenId: string,
    status: "pending" | "retry" | "succeeded" | "failed_terminal",
): void {
    const run = resolveBootstrapRunFixture(runId);
    if (
        run.anchor_block === null ||
        !run.anchor_block_hash ||
        run.anchor_block_timestamp === null
    ) {
        throw new Error(
            "Missing run anchor data for ownership task fixture insertion",
        );
    }

    db.prepare(
        "INSERT INTO bootstrap_ownership_snapshot_tasks " +
            "(run_id, chain_id, collection_id, contract_address, token_id, standard, anchor_block, anchor_block_hash, anchor_block_timestamp, status, attempts, next_attempt_at, last_error, last_error_at, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
    ).run(
        runId,
        run.chain_id,
        run.collection_id,
        run.address.toLowerCase(),
        tokenId,
        run.request_standard,
        run.anchor_block,
        run.anchor_block_hash,
        run.anchor_block_timestamp,
        status,
    );
}

function insertBootstrapOwnershipSnapshot(
    runId: number,
    tokenId: string,
): void {
    const run = resolveBootstrapRunFixture(runId);
    if (run.anchor_block === null) {
        throw new Error(
            "Missing run anchor data for ownership snapshot fixture insertion",
        );
    }
    db.prepare(
        "INSERT INTO nft_balance_snapshots " +
            "(run_id, chain_id, collection_id, contract_address, token_id, owner, anchor_block) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
        runId,
        run.chain_id,
        run.collection_id,
        run.address.toLowerCase(),
        tokenId,
        ZERO_ADDRESS,
        run.anchor_block,
    );
}

function resolveBootstrapRunFixture(runId: number): {
    chain_id: number;
    collection_id: number;
    address: string;
    request_standard: string;
    anchor_block: number | null;
    anchor_block_hash: string | null;
    anchor_block_timestamp: number | null;
} {
    const run = db
        .prepare<
            [number]
        >("SELECT r.chain_id, r.collection_id, c.address, r.request_standard, r.anchor_block, r.anchor_block_hash, r.anchor_block_timestamp " + "FROM bootstrap_runs r " + "JOIN collections c ON c.chain_id = r.chain_id AND c.collection_id = r.collection_id " + "WHERE r.run_id = ? LIMIT 1")
        .get(runId) as
        | {
              chain_id: number;
              collection_id: number;
              address: string;
              request_standard: string;
              anchor_block: number | null;
              anchor_block_hash: string | null;
              anchor_block_timestamp: number | null;
          }
        | undefined;
    if (!run) {
        throw new Error("Missing bootstrap run fixture");
    }
    return run;
}

function insertBootstrapRunEvent(
    runId: number,
    eventCode: string,
    eventLevel: "info" | "warn" | "error" = "info",
    payloadJson: string | null = null,
): void {
    const run = db
        .prepare<
            [number]
        >("SELECT chain_id, collection_id FROM bootstrap_runs WHERE run_id = ? LIMIT 1")
        .get(runId) as
        | {
              chain_id: number;
              collection_id: number;
          }
        | undefined;
    if (!run) {
        throw new Error("Missing bootstrap run for event fixture insertion");
    }

    db.prepare(
        "INSERT INTO bootstrap_run_events " +
            "(run_id, chain_id, collection_id, event_code, event_level, message, payload_json, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
    ).run(
        runId,
        run.chain_id,
        run.collection_id,
        eventCode,
        eventLevel,
        eventCode,
        payloadJson,
    );
}

function updateCollectionLifecycle(
    collectionAddress: string,
    input: {
        status?: CollectionStatus;
        bootstrapFinishedAt?: string | null;
        bootstrapLastSyncedBlock?: number | null;
        openseaSlug?: string | null;
        openseaStatus?: OpenSeaCollectionStatus | null;
        openseaReadyAt?: string | null;
        openseaSnapshotStartedAt?: string | null;
        openseaSnapshotCompletedAt?: string | null;
        openseaLastError?: string | null;
    },
): void {
    db.prepare(
        "UPDATE collections SET " +
            "status = COALESCE(?, status), " +
            "bootstrap_finished_at = COALESCE(?, bootstrap_finished_at), " +
            "bootstrap_last_synced_block = COALESCE(?, bootstrap_last_synced_block), " +
            "opensea_slug = COALESCE(?, opensea_slug), " +
            "opensea_status = COALESCE(?, opensea_status), " +
            "opensea_ready_at = COALESCE(?, opensea_ready_at), " +
            "opensea_snapshot_started_at = COALESCE(?, opensea_snapshot_started_at), " +
            "opensea_snapshot_completed_at = COALESCE(?, opensea_snapshot_completed_at), " +
            "opensea_last_error = ?, " +
            "updated_at = CURRENT_TIMESTAMP " +
            "WHERE chain_id = 1 AND lower(address) = ?",
    ).run(
        input.status ?? null,
        input.bootstrapFinishedAt ?? null,
        input.bootstrapLastSyncedBlock ?? null,
        input.openseaSlug ?? null,
        input.openseaStatus ?? null,
        input.openseaReadyAt ?? null,
        input.openseaSnapshotStartedAt ?? null,
        input.openseaSnapshotCompletedAt ?? null,
        input.openseaLastError ?? null,
        collectionAddress.toLowerCase(),
    );
}

function insertAttributeKey(
    key: string,
    collectionAddress: string = MILADY_ADDRESS,
): number {
    const collection = getCollectionFixtureByAddress(collectionAddress);
    db.prepare(
        "INSERT INTO attribute_keys (chain_id, collection_id, contract_address, key) VALUES (?, ?, ?, ?)",
    ).run(1, collection.collection_id, collectionAddress, key);

    const row = db
        .prepare<
            [number, number, string]
        >("SELECT id FROM attribute_keys WHERE chain_id = ? AND collection_id = ? AND key = ?")
        .get(1, collection.collection_id, key) as { id: number } | undefined;
    if (!row) throw new Error(`Missing attribute key: ${key}`);
    return row.id;
}

function insertAttribute(
    attributeKeyId: number,
    value: string,
    collectionAddress: string = MILADY_ADDRESS,
): number {
    const collection = getCollectionFixtureByAddress(collectionAddress);
    db.prepare(
        "INSERT INTO attributes (chain_id, collection_id, contract_address, attribute_key_id, value) VALUES (?, ?, ?, ?, ?)",
    ).run(
        1,
        collection.collection_id,
        collectionAddress,
        attributeKeyId,
        value,
    );

    const row = db
        .prepare<
            [number, number, number, string]
        >("SELECT id FROM attributes WHERE chain_id = ? AND collection_id = ? AND attribute_key_id = ? AND value = ?")
        .get(1, collection.collection_id, attributeKeyId, value) as
        | { id: number }
        | undefined;
    if (!row) throw new Error(`Missing attribute: ${value}`);
    return row.id;
}

function insertCollectionAttribute(
    collectionAddress: string,
    key: string,
    value: string,
): number {
    return insertAttribute(
        insertAttributeKey(key, collectionAddress),
        value,
        collectionAddress,
    );
}

function getCollectionFixtureByAddress(
    address: string,
    chainId: number = 1,
): { collection_id: number; slug: string; address: string } {
    const row = db
        .prepare<
            [number, string]
        >("SELECT collection_id, slug, address FROM collections WHERE chain_id = ? AND lower(address) = ? LIMIT 1")
        .get(chainId, address.toLowerCase()) as
        | { collection_id: number; slug: string; address: string }
        | undefined;
    if (!row) {
        throw new Error(`Missing collection fixture for ${address}`);
    }
    return row;
}
