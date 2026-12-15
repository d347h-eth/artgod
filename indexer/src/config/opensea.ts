import { ORDERBOOK_POLICY } from "../domain/orderbook.js";
import dotenv from "dotenv";
import { resolveRuntimeEnvPath } from "@artgod/shared/utils/runtime-env";
import {
    parseAddress,
    parseNumber,
    parsePositiveInteger,
    parseRequiredString,
} from "@artgod/shared/utils/env";
import {
    parseOpenSeaOrderbookSettings,
    resolveOpenSeaIntegrationStatus,
    requireOpenSeaIntegrationEnabled,
} from "@artgod/shared/config/opensea-integration";
import { getSettingDefaultNumber } from "@artgod/shared/config/generated-settings-defaults";
import { resolveNatsRuntimeConfig } from "@artgod/shared/config/nats";
import {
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
export function loadOpenSeaConfig(
    env: Record<string, string | undefined> = process.env,
): OpenSeaRuntimeConfig {
    const dbPath = parseRequiredString(env.ARTGOD_DB_PATH, "ARTGOD_DB_PATH");
    const chainId = parseNumber(env.CHAIN_ID, "CHAIN_ID", DEFAULT_CHAIN_ID);
    requireOpenSeaIntegrationEnabled(env);
    const apiKey = parseRequiredString(env.OPENSEA_API_KEY, "OPENSEA_API_KEY");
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
            ...parseOpenSeaOrderbookSettings(env),
        },
        apm: parseIndexerApmConfig(env),
        metrics: parseOpenSeaRuntimeMetricsConfig(env),
    };
}

// Only the periodic OpenSea scheduler and reader need a refresh interval.
function loadOpenSeaPollingConfig(env: Record<string, string | undefined>) {
    const config = loadOpenSeaConfig(env);
    const intervalKey = "OPENSEA_RECONCILE_INTERVAL_MS";
    return {
        ...config,
        opensea: {
            ...config.opensea,
            reconcileIntervalMs: parseNumber(
                env[intervalKey],
                intervalKey,
                getSettingDefaultNumber(intervalKey),
            ),
        },
    };
}

/** Scheduler and reconciler can start with just shared process settings. A bad
 * venue configuration disables that venue independently of all other readers. */
export const VVV_POLL_INTERVAL_KEY = "VVV_RECONCILE_INTERVAL_MS";
export function loadOrderbookConfig(
    env: Record<string, string | undefined> = process.env,
) {
    let openSea: ReturnType<typeof loadOpenSeaPollingConfig> | undefined;
    let openSeaError: string | undefined;
    try {
        const availability = resolveOpenSeaIntegrationStatus(env);
        if (availability.enabled) openSea = loadOpenSeaPollingConfig(env);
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
        vvvReconcileIntervalMs: parsePositiveInteger(
            env[VVV_POLL_INTERVAL_KEY],
            VVV_POLL_INTERVAL_KEY,
            ORDERBOOK_POLICY.refreshMs,
        ),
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
