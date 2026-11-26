import dotenv from "dotenv";
import { resolveRuntimeEnvPath } from "@artgod/shared/utils";
import {
    assertOpenSeaIntegrationModeSatisfied,
    resolveOpenSeaIntegrationStatus,
    type OpenSeaIntegrationStatus,
} from "@artgod/shared/config/opensea-integration";
import {
    SETTINGS_KEY,
    getSettingDefault,
    getSettingDefaultBoolean,
    getSettingDefaultNumber,
} from "@artgod/shared/config/generated-settings-defaults";
import { resolveNatsRuntimeConfig } from "@artgod/shared/config/nats";
import { COMMON_MEDIA_ENV_KEY } from "@artgod/shared/config/common-media";
import {
    parseRpcEndpointConfigList,
    parseRpcWebSocketEndpointConfigList,
    RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY,
    RPC_ENDPOINT_LIST_ENV_KEY,
    RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY,
    type RpcEndpointConfig,
    type RpcWebSocketEndpointConfig,
} from "@artgod/shared/config/rpc-endpoints";
import {
    parseRpcEndpointResilienceConfig,
    parseRpcRetryPolicy,
} from "@artgod/shared/config/rpc-resilience";
import { parseHttpFetchResilienceConfig } from "@artgod/shared/config/http-fetch-resilience";
import {
    parseDebugPayloadPersistenceConfig,
    type DebugPayloadPersistenceConfig,
} from "@artgod/shared/config/debug-payload-persistence";
import {
    parseAddress,
    parseBoolean,
    parseNumber,
    parsePositiveInteger,
    parsePositiveNumber,
    parseEnum,
    parseRequiredString,
} from "@artgod/shared/utils/env";
import type {
    RpcEndpointResilienceConfig,
    RpcRetryPolicy,
} from "@artgod/shared/evm/rpc-resilience";
import type { HttpFetchResilienceConfig } from "@artgod/shared/network/http-fetch-resilience";
import {
    assertRpcGapAllocation,
    GAP_FILL_MODE,
    type RpcGapAllocation,
} from "@artgod/shared/evm/rpc-budget";
import { normalizeIpfsGatewayOrigin } from "@artgod/shared/media/token-resource-uri";
import { resolveTokenImageCacheDir } from "@artgod/shared/media/token-image-cache-storage";
import {
    parseIndexerApmConfig,
    parseIndexerMetricsConfig,
    type IndexerApmConfig,
    type IndexerMetricsConfig,
} from "./observability-env.js";

dotenv.config({ path: resolveRuntimeEnvPath(process.env, ".env") });

const DEFAULT_CHAIN_ID = getSettingDefaultNumber("CHAIN_ID");
export const GAP_RPC_ENV_KEY = {
    Mode: "GAP_FILL_MODE",
    RequestsPerSecond: "GAP_FILL_RPC_REQUESTS_PER_SECOND",
    MaxInFlight: "GAP_FILL_RPC_MAX_IN_FLIGHT",
} as const;

export function parseGapRpcAllocation(
    env: Record<string, string | undefined>,
): RpcGapAllocation {
    const mode = parseEnum(
        env[GAP_RPC_ENV_KEY.Mode],
        GAP_RPC_ENV_KEY.Mode,
        Object.values(GAP_FILL_MODE),
        getSettingDefault(GAP_RPC_ENV_KEY.Mode),
    );
    const requestsPerSecond = parsePositiveNumber(
        env[GAP_RPC_ENV_KEY.RequestsPerSecond],
        GAP_RPC_ENV_KEY.RequestsPerSecond,
        getSettingDefaultNumber(GAP_RPC_ENV_KEY.RequestsPerSecond),
    );
    const maxInFlight = parsePositiveInteger(
        env[GAP_RPC_ENV_KEY.MaxInFlight],
        GAP_RPC_ENV_KEY.MaxInFlight,
        getSettingDefaultNumber(GAP_RPC_ENV_KEY.MaxInFlight),
    );
    return mode === GAP_FILL_MODE.Limited
        ? { mode, requestsPerSecond, maxInFlight }
        : { mode };
}
const DEFAULT_REORG_DEPTH = getSettingDefaultNumber("REORG_DEPTH");
const DEFAULT_BACKFILL_BATCH_SIZE = getSettingDefaultNumber(
    "BACKFILL_BATCH_SIZE",
);
const DEFAULT_BACKFILL_WORKER_COUNT = getSettingDefaultNumber(
    "BACKFILL_WORKER_COUNT",
);
const DEFAULT_LOG_CHUNK_SIZE = getSettingDefaultNumber("LOG_CHUNK_SIZE");
const DEFAULT_CACHE_MAX_ENTRIES = getSettingDefaultNumber("CACHE_MAX_ENTRIES");
const DEFAULT_CACHE_TTL_MS = getSettingDefaultNumber("CACHE_TTL_MS");
const DEFAULT_BOOTSTRAP_SNAPSHOT_BATCH_SIZE = getSettingDefaultNumber(
    "BOOTSTRAP_SNAPSHOT_BATCH_SIZE",
);
const DEFAULT_BOOTSTRAP_METADATA_BATCH_SIZE = getSettingDefaultNumber(
    "BOOTSTRAP_METADATA_BATCH_SIZE",
);
const DEFAULT_BOOTSTRAP_METADATA_CONCURRENCY = getSettingDefaultNumber(
    "BOOTSTRAP_METADATA_CONCURRENCY",
);
const DEFAULT_BOOTSTRAP_METADATA_PROCESS_POLL_MS = getSettingDefaultNumber(
    "BOOTSTRAP_METADATA_PROCESS_POLL_MS",
);
const DEFAULT_BOOTSTRAP_SCHEDULER_POLL_MIN_MS = getSettingDefaultNumber(
    "BOOTSTRAP_SCHEDULER_POLL_MIN_MS",
);
const DEFAULT_BOOTSTRAP_SCHEDULER_POLL_MAX_MS = getSettingDefaultNumber(
    "BOOTSTRAP_SCHEDULER_POLL_MAX_MS",
);
const DEFAULT_BOOTSTRAP_STEP_LEASE_MS = getSettingDefaultNumber(
    "BOOTSTRAP_STEP_LEASE_MS",
);
const DEFAULT_BOOTSTRAP_STEP_PROGRESS_STALE_MS = getSettingDefaultNumber(
    "BOOTSTRAP_STEP_PROGRESS_STALE_MS",
);
// Env keys for the delegated collection-extension artifact worker lane.
export const BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY = {
    Concurrency: "BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY",
    TaskLeaseMs: "BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_TASK_LEASE_MS",
} as const;
const DEFAULT_BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY =
    getSettingDefaultNumber(
        BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY.Concurrency,
    );
const DEFAULT_BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_TASK_LEASE_MS =
    getSettingDefaultNumber(
        BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY.TaskLeaseMs,
    );
const DEFAULT_BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS = getSettingDefaultNumber(
    "BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS",
);
const DEFAULT_BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS = getSettingDefaultNumber(
    "BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS",
);
const DEFAULT_BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS = getSettingDefaultNumber(
    "BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS",
);
const DEFAULT_COMMON_IPFS_GATEWAY_ORIGIN = getSettingDefault(
    COMMON_MEDIA_ENV_KEY.IpfsGatewayOrigin,
);
const DEFAULT_COMMON_MEDIA_CACHE_DIR = getSettingDefault(
    COMMON_MEDIA_ENV_KEY.MediaCacheDir,
);
const DEFAULT_BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE = getSettingDefaultNumber(
    "BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE",
);
const DEFAULT_BOOTSTRAP_IMAGE_CACHE_CONCURRENCY = getSettingDefaultNumber(
    "BOOTSTRAP_IMAGE_CACHE_CONCURRENCY",
);
const DEFAULT_BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES = getSettingDefaultNumber(
    "BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES",
);
const DEFAULT_METADATA_REFRESH_RANGE_CHUNK_SIZE = getSettingDefaultNumber(
    "METADATA_REFRESH_RANGE_CHUNK_SIZE",
);
const DEFAULT_OFFCHAIN_PERSIST_RAW_OBSERVATIONS = getSettingDefaultBoolean(
    "OFFCHAIN_PERSIST_RAW_OBSERVATIONS",
);

export type IndexerConfig = {
    dbPath: string;
    chainId: number;
    rpc: {
        endpoints: RpcEndpointConfig[];
        backfillEndpoints?: RpcEndpointConfig[];
        wsEndpoints?: RpcWebSocketEndpointConfig[];
        retryPolicy: RpcRetryPolicy;
        resilience: RpcEndpointResilienceConfig;
        gapAllocation: RpcGapAllocation;
    };
    tokens: {
        wethAddress: string;
    };
    queue: {
        natsUrl: string;
        streamPrefix: string;
    };
    sync: {
        reorgDepth: number;
        rollbackOwnershipConcurrency: number;
        backfillBatchSize: number;
        backfillWorkerCount: number;
        logChunkSize: number;
    };
    cache: {
        maxEntries: number;
        ttlMs: number;
    };
    bootstrap: {
        snapshotBatchSize: number;
        ownershipConcurrency: number;
        metadataBatchSize: number;
        metadataConcurrency: number;
        metadataProcessPollMs: number;
        schedulerPollMinMs: number;
        schedulerPollMaxMs: number;
        stepLeaseMs: number;
        stepProgressStaleMs: number;
        collectionExtensionArtifactConcurrency: number;
        collectionExtensionArtifactTaskLeaseMs: number;
        metadataRetryPolicy: {
            maxAttempts: number;
            baseDelayMs: number;
            maxDelayMs: number;
        };
        imageCacheBatchSize: number;
        imageCacheConcurrency: number;
        imageCacheMaxSourceBytes: number;
    };
    ipfs: {
        gatewayOrigin: string;
    };
    mediaCache: {
        tokenImagesDir: string;
    };
    httpFetch: HttpFetchResilienceConfig;
    metadata: {
        refreshRangeChunkSize: number;
    };
    offchain: {
        persistRawObservations: boolean;
    };
    debugPayloads: DebugPayloadPersistenceConfig;
    integrations: {
        opensea: OpenSeaIntegrationStatus;
    };
    seaport: {
        conduitController: string;
    };
    apm: IndexerApmConfig;
    metrics: IndexerMetricsConfig;
};

export function loadConfig(
    env: Record<string, string | undefined> = process.env,
): IndexerConfig {
    const dbPath = parseRequiredString(env.ARTGOD_DB_PATH, "ARTGOD_DB_PATH");
    const chainId = parseNumber(env.CHAIN_ID, "CHAIN_ID", DEFAULT_CHAIN_ID);
    const rpcEndpoints = parseRpcEndpointConfigList(
        env[RPC_ENDPOINT_LIST_ENV_KEY],
        RPC_ENDPOINT_LIST_ENV_KEY,
    );
    const backfillEndpoints = env[RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY]?.trim()
        ? parseRpcEndpointConfigList(
              env[RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY],
              RPC_BACKFILL_ENDPOINT_LIST_ENV_KEY,
          )
        : undefined;
    const wsEndpoints = env[RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY]?.trim()
        ? parseRpcWebSocketEndpointConfigList(
              env[RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY],
              RPC_WEBSOCKET_ENDPOINT_LIST_ENV_KEY,
          )
        : undefined;
    const openseaIntegration = resolveOpenSeaIntegrationStatus(env);
    assertOpenSeaIntegrationModeSatisfied(openseaIntegration);
    const ipfsGatewayOrigin = normalizeIpfsGatewayOrigin(
        env[COMMON_MEDIA_ENV_KEY.IpfsGatewayOrigin] ??
            DEFAULT_COMMON_IPFS_GATEWAY_ORIGIN,
    );
    const tokenImagesDir = resolveTokenImageCacheDir({
        dbPath,
        overrideDir:
            env[COMMON_MEDIA_ENV_KEY.MediaCacheDir] ??
            DEFAULT_COMMON_MEDIA_CACHE_DIR,
    });
    const queue = resolveNatsRuntimeConfig(env);
    const resilience = parseRpcEndpointResilienceConfig(env);
    const gapAllocation = parseGapRpcAllocation(env);
    assertRpcGapAllocation(gapAllocation, [resilience.rateLimiter]);

    return {
        dbPath,
        chainId,
        rpc: {
            endpoints: rpcEndpoints,
            backfillEndpoints,
            wsEndpoints,
            retryPolicy: parseRpcRetryPolicy(env),
            resilience,
            gapAllocation,
        },
        tokens: {
            wethAddress: parseAddress(env.WETH_ADDRESS, "WETH_ADDRESS"),
        },
        queue,
        sync: {
            rollbackOwnershipConcurrency: parsePositiveInteger(
                env[SETTINGS_KEY.REORG_OWNERSHIP_CONCURRENCY],
                SETTINGS_KEY.REORG_OWNERSHIP_CONCURRENCY,
                getSettingDefaultNumber(
                    SETTINGS_KEY.REORG_OWNERSHIP_CONCURRENCY,
                ),
            ),
            reorgDepth: parseNumber(
                env.REORG_DEPTH,
                "REORG_DEPTH",
                DEFAULT_REORG_DEPTH,
            ),
            backfillBatchSize: parseNumber(
                env.BACKFILL_BATCH_SIZE,
                "BACKFILL_BATCH_SIZE",
                DEFAULT_BACKFILL_BATCH_SIZE,
            ),
            backfillWorkerCount: parsePositiveInteger(
                env.BACKFILL_WORKER_COUNT,
                "BACKFILL_WORKER_COUNT",
                DEFAULT_BACKFILL_WORKER_COUNT,
            ),
            logChunkSize: parseNumber(
                env.LOG_CHUNK_SIZE,
                "LOG_CHUNK_SIZE",
                DEFAULT_LOG_CHUNK_SIZE,
            ),
        },
        cache: {
            maxEntries: parseNumber(
                env.CACHE_MAX_ENTRIES,
                "CACHE_MAX_ENTRIES",
                DEFAULT_CACHE_MAX_ENTRIES,
            ),
            ttlMs: parseNumber(
                env.CACHE_TTL_MS,
                "CACHE_TTL_MS",
                DEFAULT_CACHE_TTL_MS,
            ),
        },
        bootstrap: {
            ownershipConcurrency: parsePositiveInteger(
                env[SETTINGS_KEY.BOOTSTRAP_OWNERSHIP_CONCURRENCY],
                SETTINGS_KEY.BOOTSTRAP_OWNERSHIP_CONCURRENCY,
                getSettingDefaultNumber(
                    SETTINGS_KEY.BOOTSTRAP_OWNERSHIP_CONCURRENCY,
                ),
            ),
            snapshotBatchSize: parsePositiveInteger(
                env.BOOTSTRAP_SNAPSHOT_BATCH_SIZE,
                "BOOTSTRAP_SNAPSHOT_BATCH_SIZE",
                DEFAULT_BOOTSTRAP_SNAPSHOT_BATCH_SIZE,
            ),
            metadataBatchSize: parsePositiveInteger(
                env.BOOTSTRAP_METADATA_BATCH_SIZE,
                "BOOTSTRAP_METADATA_BATCH_SIZE",
                DEFAULT_BOOTSTRAP_METADATA_BATCH_SIZE,
            ),
            metadataConcurrency: parseNumber(
                env.BOOTSTRAP_METADATA_CONCURRENCY,
                "BOOTSTRAP_METADATA_CONCURRENCY",
                DEFAULT_BOOTSTRAP_METADATA_CONCURRENCY,
            ),
            metadataProcessPollMs: parseNumber(
                env.BOOTSTRAP_METADATA_PROCESS_POLL_MS,
                "BOOTSTRAP_METADATA_PROCESS_POLL_MS",
                DEFAULT_BOOTSTRAP_METADATA_PROCESS_POLL_MS,
            ),
            schedulerPollMinMs: parsePositiveInteger(
                env.BOOTSTRAP_SCHEDULER_POLL_MIN_MS,
                "BOOTSTRAP_SCHEDULER_POLL_MIN_MS",
                DEFAULT_BOOTSTRAP_SCHEDULER_POLL_MIN_MS,
            ),
            schedulerPollMaxMs: parsePositiveInteger(
                env.BOOTSTRAP_SCHEDULER_POLL_MAX_MS,
                "BOOTSTRAP_SCHEDULER_POLL_MAX_MS",
                DEFAULT_BOOTSTRAP_SCHEDULER_POLL_MAX_MS,
            ),
            stepLeaseMs: parsePositiveInteger(
                env.BOOTSTRAP_STEP_LEASE_MS,
                "BOOTSTRAP_STEP_LEASE_MS",
                DEFAULT_BOOTSTRAP_STEP_LEASE_MS,
            ),
            stepProgressStaleMs: parsePositiveInteger(
                env.BOOTSTRAP_STEP_PROGRESS_STALE_MS,
                "BOOTSTRAP_STEP_PROGRESS_STALE_MS",
                DEFAULT_BOOTSTRAP_STEP_PROGRESS_STALE_MS,
            ),
            collectionExtensionArtifactConcurrency: parsePositiveInteger(
                env[
                    BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY.Concurrency
                ],
                BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY.Concurrency,
                DEFAULT_BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY,
            ),
            collectionExtensionArtifactTaskLeaseMs: parsePositiveInteger(
                env[
                    BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY.TaskLeaseMs
                ],
                BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_ENV_KEY.TaskLeaseMs,
                DEFAULT_BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_TASK_LEASE_MS,
            ),
            metadataRetryPolicy: {
                maxAttempts: parseNumber(
                    env.BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS,
                    "BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS",
                    DEFAULT_BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS,
                ),
                baseDelayMs: parseNumber(
                    env.BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS,
                    "BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS",
                    DEFAULT_BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS,
                ),
                maxDelayMs: parseNumber(
                    env.BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS,
                    "BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS",
                    DEFAULT_BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS,
                ),
            },
            imageCacheBatchSize: parsePositiveInteger(
                env.BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE,
                "BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE",
                DEFAULT_BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE,
            ),
            imageCacheConcurrency: parsePositiveInteger(
                env.BOOTSTRAP_IMAGE_CACHE_CONCURRENCY,
                "BOOTSTRAP_IMAGE_CACHE_CONCURRENCY",
                DEFAULT_BOOTSTRAP_IMAGE_CACHE_CONCURRENCY,
            ),
            imageCacheMaxSourceBytes: parsePositiveInteger(
                env.BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES,
                "BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES",
                DEFAULT_BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES,
            ),
        },
        ipfs: {
            gatewayOrigin: ipfsGatewayOrigin,
        },
        mediaCache: {
            tokenImagesDir,
        },
        httpFetch: parseHttpFetchResilienceConfig(env),
        metadata: {
            refreshRangeChunkSize: parseNumber(
                env.METADATA_REFRESH_RANGE_CHUNK_SIZE,
                "METADATA_REFRESH_RANGE_CHUNK_SIZE",
                DEFAULT_METADATA_REFRESH_RANGE_CHUNK_SIZE,
            ),
        },
        offchain: {
            persistRawObservations: parseBoolean(
                env.OFFCHAIN_PERSIST_RAW_OBSERVATIONS,
                "OFFCHAIN_PERSIST_RAW_OBSERVATIONS",
                DEFAULT_OFFCHAIN_PERSIST_RAW_OBSERVATIONS,
            ),
        },
        debugPayloads: parseDebugPayloadPersistenceConfig(env),
        integrations: {
            opensea: openseaIntegration,
        },
        seaport: {
            conduitController: parseAddress(
                env.SEAPORT_CONDUIT_CONTROLLER,
                "SEAPORT_CONDUIT_CONTROLLER",
            ),
        },
        apm: parseIndexerApmConfig(env),
        metrics: parseIndexerMetricsConfig(env),
    };
}
