import { describe, expect, it } from "vitest";
import {
    getSettingDefault,
    getSettingDefaultNumber,
} from "@artgod/shared/config/generated-settings-defaults";
import {
    loadOpenSeaConfig,
    loadOrderbookConfig,
    VVV_POLL_INTERVAL_KEY,
} from "../src/config/opensea.js";

const REQUIRED_ENV = {
    ARTGOD_DB_PATH: "database/sqlite/test/db",
    OPENSEA_API_KEY: "test-opensea-api-key",
    WETH_ADDRESS: getSettingDefault("WETH_ADDRESS"),
};

describe("OpenSea config", () => {
    it("keeps the production VVV cadence independent of OpenSea", () => {
        expect(
            loadOrderbookConfig({
                ...REQUIRED_ENV,
                OPENSEA_RECONCILE_INTERVAL_MS: "1000",
            }).vvvReconcileIntervalMs,
        ).toBe(900000);
        expect(
            loadOrderbookConfig({
                ...REQUIRED_ENV,
                [VVV_POLL_INTERVAL_KEY]: "5000",
            }).vvvReconcileIntervalMs,
        ).toBe(5000);
        expect(() =>
            loadOrderbookConfig({
                ...REQUIRED_ENV,
                [VVV_POLL_INTERVAL_KEY]: "0",
            }),
        ).toThrow(VVV_POLL_INTERVAL_KEY);
    });
    it.each([undefined, "", "not-an-address"])(
        "rejects invalid required WETH configuration: %s",
        (wethAddress) => {
            expect(() =>
                loadOpenSeaConfig({
                    ...REQUIRED_ENV,
                    WETH_ADDRESS: wethAddress,
                }),
            ).toThrow("WETH_ADDRESS");
        },
    );

    it("loads without fixture env vars", () => {
        const config = loadOpenSeaConfig(REQUIRED_ENV);

        expect(config.opensea.apiKey).toBe("test-opensea-api-key");
        expect(config.tokens.wethAddress).toBe(
            REQUIRED_ENV.WETH_ADDRESS.toLowerCase(),
        );
        expect(config.queue).toEqual({
            natsUrl: getSettingDefault("NATS_URL"),
            streamPrefix: getSettingDefault("NATS_STREAM_PREFIX"),
        });
        expect(config.opensea).toMatchObject({
            snapshotPageSize: getSettingDefaultNumber(
                "OPENSEA_SNAPSHOT_PAGE_SIZE",
            ),
            staleStartThresholdMs: getSettingDefaultNumber(
                "OPENSEA_STALE_START_THRESHOLD_MS",
            ),
            subscriptionPollMs: getSettingDefaultNumber(
                "OPENSEA_STREAM_SUBSCRIPTION_POLL_MS",
            ),
            retryPolicy: {
                maxAttempts: getSettingDefaultNumber(
                    "OPENSEA_HTTP_RETRY_MAX_ATTEMPTS",
                ),
                baseDelayMs: getSettingDefaultNumber(
                    "OPENSEA_HTTP_RETRY_BASE_DELAY_MS",
                ),
                maxDelayMs: getSettingDefaultNumber(
                    "OPENSEA_HTTP_RETRY_MAX_DELAY_MS",
                ),
                jitterRatio: getSettingDefaultNumber(
                    "OPENSEA_HTTP_RETRY_JITTER_RATIO",
                ),
            },
            rateLimiter: {
                getMax: getSettingDefaultNumber("OPENSEA_RATE_LIMIT_GET_MAX"),
                getRefillPerSecond: getSettingDefaultNumber(
                    "OPENSEA_RATE_LIMIT_GET_REFILL_PER_SECOND",
                ),
                postMax: getSettingDefaultNumber("OPENSEA_RATE_LIMIT_POST_MAX"),
                postRefillPerSecond: getSettingDefaultNumber(
                    "OPENSEA_RATE_LIMIT_POST_REFILL_PER_SECOND",
                ),
            },
        });
        expect("streamMode" in config.opensea).toBe(false);
    });

    it("uses the configured refresh interval for OpenSea polling", () => {
        expect(
            loadOrderbookConfig(REQUIRED_ENV).openSea?.opensea
                .reconcileIntervalMs,
        ).toBe(getSettingDefaultNumber("OPENSEA_RECONCILE_INTERVAL_MS"));
        expect(
            loadOrderbookConfig({
                ...REQUIRED_ENV,
                OPENSEA_RECONCILE_INTERVAL_MS: "120000",
            }).openSea?.opensea.reconcileIntervalMs,
        ).toBe(120000);
    });

    it("rejects a bad interval only for the polling reader", () => {
        const env = {
            ...REQUIRED_ENV,
            OPENSEA_RECONCILE_INTERVAL_MS: "invalid",
        };
        expect(loadOpenSeaConfig(env).opensea.apiKey).toBe(
            REQUIRED_ENV.OPENSEA_API_KEY,
        );
        const config = loadOrderbookConfig(env);
        expect(config.openSea).toBeUndefined();
        expect(config.openSeaError).toContain("OPENSEA_RECONCILE_INTERVAL_MS");
    });

    it("parses canonical indexer observability names", () => {
        const config = loadOpenSeaConfig({
            ...REQUIRED_ENV,
            INDEXER_APM_ENABLED: "true",
            OBSERVABILITY_OTLP_HTTP_URL: "http://tempo:42732/v1/traces",
            OBSERVABILITY_PYROSCOPE_URL: "http://pyroscope:42733",
            INDEXER_METRICS_ENABLED: "true",
            INDEXER_METRICS_PORT_OPENSEA_RECONCILE_WORKER: "42791",
        });

        expect(config.apm.enabled).toBe(true);
        expect(config.apm.traces.otlpHttpUrl).toBe(
            "http://tempo:42732/v1/traces",
        );
        expect(config.apm.profiles.pyroscopeUrl).toBe("http://pyroscope:42733");
        expect(config.metrics.enabled).toBe(true);
        expect(config.metrics.ports.reconcileWorker).toBe(42791);
    });

    it("fails when an OpenSea worker starts without enabled integration", () => {
        expect(() =>
            loadOpenSeaConfig({
                ...REQUIRED_ENV,
                OPENSEA_API_KEY: undefined,
            }),
        ).toThrow(
            "OpenSea integration disabled because OPENSEA_API_KEY is not configured",
        );
    });
});
