import { schedulingOpenSeaStatus } from "./opensea-availability.js";
import { ORDERBOOK_POLICY } from "../domain/orderbook.js";
import dotenv from "dotenv";
import { hydrateRuntimeEnv } from "@artgod/shared/utils/runtime-env";
import {
    parseAddress,
    parseNumber,
    parsePositiveInteger,
    parseRequiredString,
} from "@artgod/shared/utils/env";
import {
    OPENSEA_API_KEY_ENV,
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

hydrateRuntimeEnv(dotenv.config);

const DEFAULT_CHAIN_ID = getSettingDefaultNumber("CHAIN_ID");
export function loadOpenSeaConfig(
    env: Record<string, string | undefined> = process.env,
): OpenSeaRuntimeConfig {
    const dbPath = parseRequiredString(env.ARTGOD_DB_PATH, "ARTGOD_DB_PATH");
    const chainId = parseNumber(env.CHAIN_ID, "CHAIN_ID", DEFAULT_CHAIN_ID);
    requireOpenSeaIntegrationEnabled(env);
    const apiKey = parseRequiredString(
        env[OPENSEA_API_KEY_ENV],
        OPENSEA_API_KEY_ENV,
    );
    const reader = openSeaReaderSettings(env);

    return {
        dbPath,
        chainId,
        tokens: reader.tokens,
        queue: resolveNatsRuntimeConfig(env),
        opensea: { apiKey, ...reader.orderbook },
        apm: parseIndexerApmConfig(env),
        metrics: reader.metrics,
    };
}

// Only schedule a venue if the reader can load its configuration. The
// scheduling process can validate these settings without the reader's key.
function openSeaReaderSettings(env: NodeJS.ProcessEnv) {
    return {
        tokens: {
            wethAddress: parseAddress(env.WETH_ADDRESS, "WETH_ADDRESS"),
        },
        orderbook: parseOpenSeaOrderbookSettings(env),
        metrics: parseOpenSeaRuntimeMetricsConfig(env),
    };
}

function pollingInterval(env: NodeJS.ProcessEnv) {
    const key = "OPENSEA_RECONCILE_INTERVAL_MS";
    return parseNumber(env[key], key, getSettingDefaultNumber(key));
}

/** Scheduler and reconciler can start with just shared process settings. A bad
 * venue configuration disables that venue independently of all other readers. */
export const VVV_POLL_INTERVAL_KEY = "VVV_RECONCILE_INTERVAL_MS";
export function loadOrderbookConfig(
    env: Record<string, string | undefined> = process.env,
) {
    return loadOrderbook(env, resolveOpenSeaIntegrationStatus(env), () => {
        const config = loadOpenSeaConfig(env);
        return {
            ...config,
            opensea: {
                ...config.opensea,
                reconcileIntervalMs: pollingInterval(env),
            },
        };
    });
}

export function loadOrderbookSchedulerConfig(
    env: NodeJS.ProcessEnv = process.env,
) {
    return loadOrderbook(env, schedulingOpenSeaStatus(env), () => ({
        ...openSeaReaderSettings(env).orderbook,
        reconcileIntervalMs: pollingInterval(env),
    }));
}

function loadOrderbook<T>(
    env: NodeJS.ProcessEnv,
    availability: ReturnType<typeof resolveOpenSeaIntegrationStatus>,
    openSeaSettings: () => T,
) {
    let openSea: T | undefined;
    let openSeaError: string | undefined;
    try {
        if (availability.enabled) openSea = openSeaSettings();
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
