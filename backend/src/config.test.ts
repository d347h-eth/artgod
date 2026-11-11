import { RPC_RATE_LIMIT_MODE } from "@artgod/shared/evm/rpc-resilience";
import { describe, expect, it } from "vitest";
import {
    getSettingDefault,
    getSettingDefaultBoolean,
    getSettingDefaultNumber,
} from "@artgod/shared/config/generated-settings-defaults";
import {
    getDefaultRpcEndpointResilienceConfig,
    getDefaultRpcRetryPolicy,
    RPC_RESILIENCE_ENV_KEY,
} from "@artgod/shared/config/rpc-resilience";
import {
    getDefaultHttpFetchResilienceConfig,
    HTTP_FETCH_RESILIENCE_ENV_KEY,
} from "@artgod/shared/config/http-fetch-resilience";
import {
    BIDDING_CONFIG_ENV_KEY,
    DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
    DEFAULT_BIDDING_BID_BOOK_SNAPSHOT_STALE_MS,
    DEFAULT_BIDDING_RUNTIME_HEARTBEAT_INTERVAL_MS,
    DEFAULT_BIDDING_RUNTIME_HEARTBEAT_STALE_MS,
    DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
} from "@artgod/shared/config/bidding";
import { COMMON_MEDIA_ENV_KEY } from "@artgod/shared/config/common-media";
import { OPENSEA_API_KEY_ENV } from "@artgod/shared/config/opensea-integration";
import { RPC_ENDPOINT_LIST_ENV_KEY } from "@artgod/shared/config/rpc-endpoints";
import {
    BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY,
    BLOCK_EXPLORER_ADDRESS_PLACEHOLDER,
    BLOCK_EXPLORER_BASE_URL_ENV_KEY,
    BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER,
    BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY,
    BLOCK_EXPLORER_TX_HASH_PLACEHOLDER,
    BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY,
    getDefaultBlockExplorerConfig,
} from "@artgod/shared/config/block-explorer";
import { createBaseEnv } from "./config.test-fixture.js";
import { loadBackendConfig } from "./config.js";
import { QUERY_CACHE_PROVIDERS } from "./ports/query-cache.js";

import {
    APP_DEPLOYMENT_MODE,
    PUBLIC_APP_DEPLOYMENT_ENV_KEY,
} from "@artgod/shared/config/deployment";

const TEST_RPC_REQUEST_TIMEOUT_MS = 2_500;

describe("loadBackendConfig", () => {
    it("normalizes canonical address config to lowercase", () => {
        const config = loadBackendConfig(createBaseEnv());

        expect(config.rpc).toEqual({
            endpoints: [{ url: "https://rpc-a.example", weight: 1 }],
            ...expectedDefaultRpcPolicy(),
        });
        expect(config.httpFetch).toEqual(getDefaultHttpFetchResilienceConfig());
        expect(config.wethAddress).toBe(
            "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        );
    });

    it("parses weighted RPC endpoint pools", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [RPC_ENDPOINT_LIST_ENV_KEY]:
                '[{"url":"https://rpc-a.example","weight":2},{"url":"https://rpc-b.example","weight":1}]',
        });

        expect(config.rpc).toEqual({
            endpoints: [
                { url: "https://rpc-a.example", weight: 2 },
                { url: "https://rpc-b.example", weight: 1 },
            ],
            ...expectedDefaultRpcPolicy(),
        });
    });

    it("parses backend RPC resilience overrides", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [RPC_RESILIENCE_ENV_KEY.HttpRequestTimeoutMs]: String(
                TEST_RPC_REQUEST_TIMEOUT_MS,
            ),
            [RPC_RESILIENCE_ENV_KEY.HttpMaxResponseBodySizeBytes]: "20971520",
            [RPC_RESILIENCE_ENV_KEY.RetryMaxAttempts]: "3",
            [RPC_RESILIENCE_ENV_KEY.RetryBaseDelayMs]: "50",
            [RPC_RESILIENCE_ENV_KEY.RetryMaxDelayMs]: "500",
            [RPC_RESILIENCE_ENV_KEY.RateLimitMode]:
                RPC_RATE_LIMIT_MODE.Unlimited,
            [RPC_RESILIENCE_ENV_KEY.RateLimitBurst]: "25",
            [RPC_RESILIENCE_ENV_KEY.CircuitBreakerFailureThreshold]: "2",
            [RPC_RESILIENCE_ENV_KEY.CircuitBreakerOpenMs]: "1000",
            [RPC_RESILIENCE_ENV_KEY.CircuitBreakerHalfOpenMaxRequests]: "1",
        });

        expect(config.rpc).toEqual({
            endpoints: [{ url: "https://rpc-a.example", weight: 1 }],
            retryPolicy: {
                maxAttempts: 3,
                baseDelayMs: 50,
                maxDelayMs: 500,
            },
            resilience: {
                requestTimeoutMs: TEST_RPC_REQUEST_TIMEOUT_MS,
                maxResponseBodySizeBytes: 20_971_520,
                rateLimiter: {
                    mode: RPC_RATE_LIMIT_MODE.Unlimited,
                },
                circuitBreaker: {
                    failureThreshold: 2,
                    openMs: 1000,
                    halfOpenMaxRequests: 1,
                },
            },
        });
    });

    it("parses shared HTTP fetch resilience overrides", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [HTTP_FETCH_RESILIENCE_ENV_KEY.RequestTimeoutMs]: "1500",
            [HTTP_FETCH_RESILIENCE_ENV_KEY.RetryMaxAttempts]: "4",
            [HTTP_FETCH_RESILIENCE_ENV_KEY.RetryBaseDelayMs]: "125",
            [HTTP_FETCH_RESILIENCE_ENV_KEY.RetryMaxDelayMs]: "900",
        });

        expect(config.httpFetch).toEqual({
            requestTimeoutMs: 1500,
            retryPolicy: {
                maxAttempts: 4,
                baseDelayMs: 125,
                maxDelayMs: 900,
            },
        });
    });

    it("defaults backend query cache to disabled", () => {
        const config = loadBackendConfig(createBaseEnv());

        expect(config.queryCache).toEqual({
            provider: QUERY_CACHE_PROVIDERS.Disabled,
            publicCollection: {
                detailRefreshMs: getSettingDefaultNumber(
                    "BACKEND_PUBLIC_COLLECTION_CACHE_REFRESH_MS",
                ),
                previewWarmRefreshMs: getSettingDefaultNumber(
                    "BACKEND_PUBLIC_COLLECTION_PREVIEW_WARM_REFRESH_MS",
                ),
            },
            publicBlockspace: {
                refreshMs: getSettingDefaultNumber(
                    "BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS",
                ),
            },
            tokenPreview: {
                maxEntries: getSettingDefaultNumber(
                    "BACKEND_QUERY_CACHE_TOKEN_PREVIEW_MAX_ENTRIES",
                ),
                freshMs: getSettingDefaultNumber(
                    "BACKEND_QUERY_CACHE_TOKEN_PREVIEW_FRESH_MS",
                ),
                staleMs: getSettingDefaultNumber(
                    "BACKEND_QUERY_CACHE_TOKEN_PREVIEW_STALE_MS",
                ),
                warmupConcurrency: getSettingDefaultNumber(
                    "BACKEND_QUERY_CACHE_TOKEN_PREVIEW_WARMUP_CONCURRENCY",
                ),
            },
        });
    });

    it("uses the shared backfill batch size for backend-triggered sync jobs", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            BACKFILL_BATCH_SIZE: "25",
            BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES: "1024",
        });

        expect(config.sync).toEqual({
            backfillBatchSize: 25,
        });
        expect(config.bootstrap).toEqual({
            imageCacheMaxSourceBytes: 1024,
        });
    });

    it("parses bidding read-model and frontend cadence tuning", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [BIDDING_CONFIG_ENV_KEY.BidBookSnapshotStaleMs]: "45000",
            [BIDDING_CONFIG_ENV_KEY.BidBookNormalLivePollMs]: "12000",
            [BIDDING_CONFIG_ENV_KEY.BidBookCompetitiveLivePollMs]: "4000",
            [BIDDING_CONFIG_ENV_KEY.RuntimeHeartbeatIntervalMs]: "8000",
            [BIDDING_CONFIG_ENV_KEY.RuntimeHeartbeatStaleMs]: "24000",
            [BIDDING_CONFIG_ENV_KEY.TrustOpenSeaSignedZoneTraitOffers]: "true",
        });

        expect(config.bidding).toEqual({
            trustOpenSeaSignedZoneTraitOffers: true,
            bidBookLiveRefresh: {
                normalPollMs: 12000,
                competitivePollMs: 4000,
            },
            bidBookSnapshotStaleMs: 45000,
            runtimeHeartbeat: {
                intervalMs: 8000,
                staleMs: 24000,
            },
        });
    });

    it("defaults bidding tuning from the settings manifest", () => {
        const config = loadBackendConfig(createBaseEnv());

        expect(config.bidding).toEqual({
            trustOpenSeaSignedZoneTraitOffers:
                DEFAULT_BIDDING_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
            bidBookLiveRefresh: DEFAULT_BIDDING_BID_BOOK_LIVE_REFRESH_CONFIG,
            bidBookSnapshotStaleMs: DEFAULT_BIDDING_BID_BOOK_SNAPSHOT_STALE_MS,
            runtimeHeartbeat: {
                intervalMs: DEFAULT_BIDDING_RUNTIME_HEARTBEAT_INTERVAL_MS,
                staleMs: DEFAULT_BIDDING_RUNTIME_HEARTBEAT_STALE_MS,
            },
        });
    });

    it("defaults the block explorer config from the settings manifest", () => {
        const config = loadBackendConfig(createBaseEnv());

        expect(config.blockExplorer).toEqual(getDefaultBlockExplorerConfig());
    });

    it("parses custom block explorer URL and lookup path templates", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [BLOCK_EXPLORER_BASE_URL_ENV_KEY]: "https://explorer.example",
            [BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: `/transaction/${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}`,
            [BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE_ENV_KEY]: `/account/${BLOCK_EXPLORER_ADDRESS_PLACEHOLDER}`,
            [BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE_ENV_KEY]: `/height/${BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER}`,
        });

        expect(config.blockExplorer).toEqual({
            baseUrl: "https://explorer.example",
            transactionPathTemplate: `/transaction/${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}`,
            addressPathTemplate: `/account/${BLOCK_EXPLORER_ADDRESS_PLACEHOLDER}`,
            blockPathTemplate: `/height/${BLOCK_EXPLORER_BLOCK_NUMBER_PLACEHOLDER}`,
        });
    });

    it("fails fast when the block explorer base URL includes a lookup path", () => {
        expect(() =>
            loadBackendConfig({
                ...createBaseEnv(),
                [BLOCK_EXPLORER_BASE_URL_ENV_KEY]:
                    "https://explorer.example/transaction",
            }),
        ).toThrow(
            `${BLOCK_EXPLORER_BASE_URL_ENV_KEY} must be an HTTP(S) origin URL.`,
        );
    });

    it("fails fast when a block explorer lookup path is missing its placeholder", () => {
        expect(() =>
            loadBackendConfig({
                ...createBaseEnv(),
                [BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY]: "/transaction/",
            }),
        ).toThrow(
            `${BLOCK_EXPLORER_TX_PATH_TEMPLATE_ENV_KEY} must include ${BLOCK_EXPLORER_TX_HASH_PLACEHOLDER}.`,
        );
    });

    it("defaults backend observability to disabled runtime endpoints", () => {
        const config = loadBackendConfig(createBaseEnv());

        expect(config.metrics).toEqual({
            enabled: getSettingDefaultBoolean("BACKEND_METRICS_ENABLED"),
            host: getSettingDefault("BACKEND_METRICS_HOST"),
            port: getSettingDefaultNumber("BACKEND_METRICS_PORT"),
        });
        expect(config.apm).toEqual({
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
        });
    });

    it("parses shared IPFS gateway and media cache config", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [COMMON_MEDIA_ENV_KEY.IpfsGatewayOrigin]:
                "https://gateway.example/ipfs",
            [COMMON_MEDIA_ENV_KEY.MediaCacheDir]: "/tmp/artgod-token-media",
        });

        expect(config.ipfs.gatewayOrigin).toBe("https://gateway.example");
        expect(config.mediaCache.tokenImagesDir).toBe(
            "/tmp/artgod-token-media",
        );
    });

    it("parses backend observability overrides", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            BACKEND_METRICS_ENABLED: "true",
            BACKEND_METRICS_HOST: "127.0.0.1",
            BACKEND_METRICS_PORT: "9481",
            BACKEND_APM_ENABLED: "true",
            BACKEND_APM_SERVICE_NAMESPACE: "artgod.backend-public",
            BACKEND_APM_SPAN_PROFILES_ENABLED: "false",
            BACKEND_APM_TRACES_ENABLED: "false",
            BACKEND_APM_OTLP_HTTP_URL: "http://tempo:42732/v1/traces",
            BACKEND_APM_PROFILES_ENABLED: "false",
            BACKEND_APM_PYROSCOPE_URL: "http://pyroscope:42733",
        });

        expect(config.metrics).toEqual({
            enabled: true,
            host: "127.0.0.1",
            port: 9481,
        });
        expect(config.apm).toEqual({
            enabled: true,
            serviceNamespace: "artgod.backend-public",
            spanProfiles: {
                enabled: false,
            },
            traces: {
                enabled: false,
                otlpHttpUrl: "http://tempo:42732/v1/traces",
            },
            profiles: {
                enabled: false,
                pyroscopeUrl: "http://pyroscope:42733",
            },
        });
    });

    it("uses composition-level observability endpoints when backend-specific endpoints are omitted", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            OBSERVABILITY_OTLP_HTTP_URL: "http://tempo:42732/v1/traces",
            OBSERVABILITY_PYROSCOPE_URL: "http://pyroscope:42733",
        });

        expect(config.apm.traces.otlpHttpUrl).toBe(
            "http://tempo:42732/v1/traces",
        );
        expect(config.apm.profiles.pyroscopeUrl).toBe("http://pyroscope:42733");
    });

    it("defaults OpenSea integration to disabled when no API key is configured", () => {
        const config = loadBackendConfig(createBaseEnv());

        expect(config.integrations.opensea).toEqual({
            enabled: false,
            mode: "auto",
            reason: `OpenSea integration disabled because ${OPENSEA_API_KEY_ENV} is not configured`,
            missingKeys: [OPENSEA_API_KEY_ENV],
            requiredKeys: [OPENSEA_API_KEY_ENV],
        });
        expect(config.openseaApi).toBeNull();
    });

    it("enables OpenSea integration when auto mode has an API key", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [OPENSEA_API_KEY_ENV]: "test-opensea-key",
        });

        expect(config.integrations.opensea).toEqual({
            enabled: true,
            mode: "auto",
            reason: null,
            missingKeys: [],
            requiredKeys: [OPENSEA_API_KEY_ENV],
        });
        expect(config.openseaApi).toEqual(
            expect.objectContaining({
                apiKey: "test-opensea-key",
            }),
        );
    });

    it("keeps the collection lookup available when the OpenSea polling interval is invalid", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [OPENSEA_API_KEY_ENV]: "fixture",
            OPENSEA_RECONCILE_INTERVAL_MS: "invalid",
        });
        expect(config.integrations.opensea.enabled).toBe(true);
        expect(config.openseaApi?.apiKey).toBe("fixture");
    });

    it("isolates malformed authenticated marketplace settings from core startup", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            OPENSEA_API_KEY: "fixture",
            OPENSEA_RATE_LIMIT_GET_MAX: "invalid",
        });
        expect(config.integrations.opensea.enabled).toBe(false);
        expect(config.integrations.opensea.reason).toContain(
            "OPENSEA_RATE_LIMIT_GET_MAX",
        );
    });

    it.each(["enabled", "invalid"])(
        "keeps the app available when OpenSea cannot start in %s mode",
        (mode) => {
            const config = loadBackendConfig({
                ...createBaseEnv(),
                OPENSEA_INTEGRATION_MODE: mode,
            });
            expect(config.integrations.opensea.enabled).toBe(false);
            expect(config.integrations.opensea.reason).toBeTruthy();
        },
    );

    it("parses memory backend query cache config", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            BACKEND_QUERY_CACHE_PROVIDER: QUERY_CACHE_PROVIDERS.Memory,
            BACKEND_PUBLIC_COLLECTION_CACHE_REFRESH_MS: "4321",
            BACKEND_PUBLIC_COLLECTION_PREVIEW_WARM_REFRESH_MS: "6543",
            BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS: "7654",
            BACKEND_QUERY_CACHE_TOKEN_PREVIEW_MAX_ENTRIES: "250",
            BACKEND_QUERY_CACHE_TOKEN_PREVIEW_FRESH_MS: "600000",
            BACKEND_QUERY_CACHE_TOKEN_PREVIEW_STALE_MS: "1200000",
            BACKEND_QUERY_CACHE_TOKEN_PREVIEW_WARMUP_CONCURRENCY: "4",
        });

        expect(config.queryCache).toEqual({
            provider: QUERY_CACHE_PROVIDERS.Memory,
            publicCollection: {
                detailRefreshMs: 4321,
                previewWarmRefreshMs: 6543,
            },
            publicBlockspace: {
                refreshMs: 7654,
            },
            tokenPreview: {
                maxEntries: 250,
                freshMs: 600000,
                staleMs: 1200000,
                warmupConcurrency: 4,
            },
        });
    });

    it("fails fast on invalid backend query cache provider", () => {
        expect(() =>
            loadBackendConfig({
                ...createBaseEnv(),
                BACKEND_QUERY_CACHE_PROVIDER: "redis",
            }),
        ).toThrow("Invalid BACKEND_QUERY_CACHE_PROVIDER");
    });

    it("fails fast when preview stale ttl is shorter than fresh ttl", () => {
        expect(() =>
            loadBackendConfig({
                ...createBaseEnv(),
                BACKEND_QUERY_CACHE_TOKEN_PREVIEW_FRESH_MS: "2000",
                BACKEND_QUERY_CACHE_TOKEN_PREVIEW_STALE_MS: "1000",
            }),
        ).toThrow(
            "BACKEND_QUERY_CACHE_TOKEN_PREVIEW_STALE_MS must be greater than or equal to BACKEND_QUERY_CACHE_TOKEN_PREVIEW_FRESH_MS",
        );
    });

    it("accepts local desktop WebView origins in backend origin config", () => {
        const config = loadBackendConfig({
            ...createBaseEnv(),
            BACKEND_ALLOWED_ORIGINS:
                "http://127.0.0.1:42710,tauri://localhost,http://tauri.localhost",
        });

        expect(config.security.allowedOrigins).toEqual([
            "http://127.0.0.1:42710",
            "tauri://localhost",
            "http://tauri.localhost",
        ]);
    });

    it("rejects placeholder custom protocol origins", () => {
        expect(() =>
            loadBackendConfig({
                ...createBaseEnv(),
                BACKEND_ALLOWED_ORIGINS: "customprotocol://localhost",
            }),
        ).toThrow("Invalid BACKEND_ALLOWED_ORIGINS entry");
    });
});

function expectedDefaultRpcPolicy() {
    return {
        retryPolicy: getDefaultRpcRetryPolicy(),
        resilience: getDefaultRpcEndpointResilienceConfig(),
    };
}

describe("public deployment configuration", () => {
    it("uses the shared runtime publication parser", () => {
        const sites = [
            {
                hostname: "One.Example",
                chainRef: "Ethereum",
                collectionRef: "alpha",
            },
        ];
        const config = loadBackendConfig({
            ...createBaseEnv(),
            [PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode]:
                APP_DEPLOYMENT_MODE.PublicReadOnly,
            [PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites]: JSON.stringify(sites),
        });
        expect(config.deployment.publicSites).toEqual([
            {
                hostname: "one.example",
                chainRef: "ethereum",
                collectionRef: "alpha",
            },
        ]);
        expect(() =>
            loadBackendConfig({
                ...createBaseEnv(),
                [PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode]:
                    APP_DEPLOYMENT_MODE.PublicReadOnly,
            }),
        ).toThrow(PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites);
    });
});
