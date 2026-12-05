import dotenv from "dotenv";
import { resolveRuntimeEnvPath } from "@artgod/shared/utils/runtime-env";
import {
    parseAddress,
    parseNumber,
    parseRequiredString,
} from "@artgod/shared/utils/env";
import {
    resolveOpenSeaIntegrationStatus,
    requireOpenSeaIntegrationEnabled,
} from "@artgod/shared/config/opensea-integration";
import { getSettingDefaultNumber } from "@artgod/shared/config/generated-settings-defaults";
import { resolveNatsRuntimeConfig } from "@artgod/shared/config/nats";
import {
    parseOpenSeaHttpConfig,
    type OpenSeaHttpRateLimiterConfig,
    type OpenSeaHttpRetryPolicy,
} from "@artgod/shared/config/opensea-http";
import {
    parseIndexerApmConfig,
    parseOpenSeaMetricsConfig,
    parseMarketWorkerMetrics,
    type IndexerApmConfig,
    type OpenSeaMetricsConfig,
} from "./observability-env.js";

export type OpenSeaRuntimeConfig = {
    dbPath: string;
    chainId: number;
    tokens: {
        wethAddress: string;
    };
    queue: {
        natsUrl: string;
        streamPrefix: string;
    };
    opensea: {
        apiKey: string;
        snapshotPageSize: number;
        reconcileIntervalMs: number;
        staleStartThresholdMs: number;
        subscriptionPollMs: number;
        retryPolicy: OpenSeaHttpRetryPolicy;
        rateLimiter: OpenSeaHttpRateLimiterConfig;
    };
    apm: IndexerApmConfig;
    metrics: OpenSeaRuntimeMetricsConfig;
};

type OpenSeaRuntimeMetricsConfig = Omit<OpenSeaMetricsConfig, "ports"> & {
    ports: {
        streamWorker: number;
        bootstrapWorker: number;
        reconcileWorker: number;
        reconcileSchedulerWorker: number;
    };
};

dotenv.config({ path: resolveRuntimeEnvPath(process.env, ".env") });

const DEFAULT_CHAIN_ID = getSettingDefaultNumber("CHAIN_ID");
const DEFAULT_OPENSEA_RECONCILE_INTERVAL_MS = getSettingDefaultNumber(
    "OPENSEA_RECONCILE_INTERVAL_MS",
);
const DEFAULT_OPENSEA_STALE_START_THRESHOLD_MS = getSettingDefaultNumber(
    "OPENSEA_STALE_START_THRESHOLD_MS",
);
const DEFAULT_OPENSEA_STREAM_SUBSCRIPTION_POLL_MS = getSettingDefaultNumber(
    "OPENSEA_STREAM_SUBSCRIPTION_POLL_MS",
);
export function loadOpenSeaConfig(
    env: Record<string, string | undefined> = process.env,
): OpenSeaRuntimeConfig {
    const dbPath = parseRequiredString(env.ARTGOD_DB_PATH, "ARTGOD_DB_PATH");
    const chainId = parseNumber(env.CHAIN_ID, "CHAIN_ID", DEFAULT_CHAIN_ID);
    requireOpenSeaIntegrationEnabled(env);
    const apiKey = parseRequiredString(env.OPENSEA_API_KEY, "OPENSEA_API_KEY");
    const httpConfig = parseOpenSeaHttpConfig(env);
    const queue = resolveNatsRuntimeConfig(env);

    return {
        dbPath,
        chainId,
        tokens: {
            wethAddress: parseAddress(env.WETH_ADDRESS, "WETH_ADDRESS"),
        },
        queue,
        opensea: {
            apiKey,
            snapshotPageSize: parseNumber(
                env.OPENSEA_SNAPSHOT_PAGE_SIZE,
                "OPENSEA_SNAPSHOT_PAGE_SIZE",
                getSettingDefaultNumber("OPENSEA_SNAPSHOT_PAGE_SIZE"),
            ),
            reconcileIntervalMs: parseNumber(
                env.OPENSEA_RECONCILE_INTERVAL_MS,
                "OPENSEA_RECONCILE_INTERVAL_MS",
                DEFAULT_OPENSEA_RECONCILE_INTERVAL_MS,
            ),
            staleStartThresholdMs: parseNumber(
                env.OPENSEA_STALE_START_THRESHOLD_MS,
                "OPENSEA_STALE_START_THRESHOLD_MS",
                DEFAULT_OPENSEA_STALE_START_THRESHOLD_MS,
            ),
            subscriptionPollMs: parseNumber(
                env.OPENSEA_STREAM_SUBSCRIPTION_POLL_MS,
                "OPENSEA_STREAM_SUBSCRIPTION_POLL_MS",
                DEFAULT_OPENSEA_STREAM_SUBSCRIPTION_POLL_MS,
            ),
            retryPolicy: httpConfig.retryPolicy,
            rateLimiter: httpConfig.rateLimiter,
        },
        apm: parseIndexerApmConfig(env),
        metrics: parseOpenSeaRuntimeMetricsConfig(env),
    };
}

/** Scheduler and reconciler can start with just shared process settings. A bad
 * venue configuration disables that venue independently of all other readers. */
export function loadOrderbookConfig(
    env: Record<string, string | undefined> = process.env,
) {
    let openSea: OpenSeaRuntimeConfig | undefined;
    let openSeaError: string | undefined;
    try {
        const availability = resolveOpenSeaIntegrationStatus(env);
        if (availability.enabled) openSea = loadOpenSeaConfig(env);
        else if (
            availability.mode === "enabled" ||
            availability.reason?.startsWith("Invalid ")
        )
            openSeaError = availability.reason ?? undefined;
    } catch (error) {
        openSeaError = String(error);
    }
    return {
        dbPath: parseRequiredString(env.ARTGOD_DB_PATH, "ARTGOD_DB_PATH"),
        chainId: parseNumber(env.CHAIN_ID, "CHAIN_ID", DEFAULT_CHAIN_ID),
        queue: resolveNatsRuntimeConfig(env),
        metrics: parseMarketWorkerMetrics(env),
        apm: parseIndexerApmConfig(env),
        openSea,
        openSeaError,
    };
}

function parseOpenSeaRuntimeMetricsConfig(
    env: Record<string, string | undefined>,
): OpenSeaRuntimeMetricsConfig {
    const metrics = parseOpenSeaMetricsConfig(env);
    return {
        enabled: metrics.enabled,
        host: metrics.host,
        ports: {
            streamWorker: metrics.ports.openseaStreamWorker,
            bootstrapWorker: metrics.ports.openseaBootstrapWorker,
            reconcileWorker: metrics.ports.openseaReconcileWorker,
            reconcileSchedulerWorker:
                metrics.ports.openseaReconcileSchedulerWorker,
        },
    };
}
