import dotenv from "dotenv";
import { expect, it, vi } from "vitest";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    getSettingDefault,
    SETTINGS_KEY,
} from "@artgod/shared/config/generated-settings-defaults";
import {
    OPENSEA_API_KEY_ENV,
    OPENSEA_INTEGRATION_MODE_ENV,
    OPENSEA_INTEGRATION_MODE,
} from "@artgod/shared/config/opensea-integration";
import { RPC_ENDPOINT_LIST_ENV_KEY } from "@artgod/shared/config/rpc-endpoints";

it("installed workers and maintenance never hydrate omitted credentials from an env file", async () => {
    vi.stubEnv("ARTGOD_ENV_FILE", "untrusted.env");
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
    const load = vi.spyOn(dotenv, "config").mockReturnValue({ parsed: {} });
    try {
        await import("../src/config/index.js");
        await import("../src/config/opensea.js");
        await import("../src/config/sqlite-market-data-maintenance.js");
        await import("../src/config/nats-job-stream-maintenance.js");
        expect(load).not.toHaveBeenCalled();
    } finally {
        load.mockRestore();
        vi.unstubAllEnvs();
    }
});

it("ingest and dead-letter workers can load their settings without RPC credentials", async () => {
    const { loadQueueWorkerConfig, loadIngestConfig, loadConfig } =
        await import("../src/config/index.js");
    const env = {
        ARTGOD_DB_PATH: "fixture.sqlite",
        WETH_ADDRESS: getSettingDefault("WETH_ADDRESS"),
    };
    expect(loadQueueWorkerConfig(env).queue.natsUrl).toBe(
        getSettingDefault("NATS_URL"),
    );
    expect(loadIngestConfig(env).tokens.wethAddress).toBe(
        env.WETH_ADDRESS.toLowerCase(),
    );
    expect(() => loadConfig(env)).toThrow(RPC_ENDPOINT_LIST_ENV_KEY);
});

it("OpenSea scheduling uses the installed presence bit but readers still need a key", async () => {
    const { loadConfig } = await import("../src/config/index.js");
    const {
        loadOpenSeaConfig,
        loadOrderbookConfig,
        loadOrderbookSchedulerConfig,
    } = await import("../src/config/opensea.js");
    const { env: keys, modes } = RUNTIME_SECURITY;
    const env = {
        ARTGOD_DB_PATH: "fixture.sqlite",
        WETH_ADDRESS: getSettingDefault("WETH_ADDRESS"),
        SEAPORT_CONDUIT_CONTROLLER: getSettingDefault(
            "SEAPORT_CONDUIT_CONTROLLER",
        ),
        [RPC_ENDPOINT_LIST_ENV_KEY]:
            '[{"url":"https://rpc.example","weight":1}]',
        [keys.runtimeMode]: modes.installed,
        [keys.openSeaApiKeyConfigured]: "true",
    };
    expect(loadConfig(env).integrations.opensea.enabled).toBe(true);
    expect(loadOrderbookSchedulerConfig(env).openSea).toBeDefined();
    expect(loadOrderbookSchedulerConfig(env).openSea).not.toHaveProperty(
        "apiKey",
    );
    expect(loadOrderbookConfig(env).openSea).toBeUndefined();
    expect(() => loadOpenSeaConfig(env)).toThrow(OPENSEA_API_KEY_ENV);
    for (const override of [
        { [keys.runtimeMode]: modes.development },
        { [keys.openSeaApiKeyConfigured]: "false" },
        { [OPENSEA_INTEGRATION_MODE_ENV]: OPENSEA_INTEGRATION_MODE.Disabled },
        { [SETTINGS_KEY.OPENSEA_SNAPSHOT_PAGE_SIZE]: "bad" },
    ]) {
        expect(
            loadConfig({ ...env, ...override }).integrations.opensea.enabled,
        ).toBe(false);
        expect(
            loadOrderbookSchedulerConfig({ ...env, ...override }).openSea,
        ).toBeUndefined();
    }
});

it.each([
    SETTINGS_KEY.WETH_ADDRESS,
    SETTINGS_KEY.INDEXER_METRICS_PORT_OPENSEA_STREAM_WORKER,
])(
    "the keyless scheduler and reader both disable OpenSea on invalid %s",
    async (key) => {
        const { loadOrderbookConfig, loadOrderbookSchedulerConfig } =
            await import("../src/config/opensea.js");
        const env = {
            ARTGOD_DB_PATH: "fixture.sqlite",
            WETH_ADDRESS: getSettingDefault("WETH_ADDRESS"),
            [RUNTIME_SECURITY.env.runtimeMode]:
                RUNTIME_SECURITY.modes.installed,
            [key]: "invalid",
        };
        const reader = loadOrderbookConfig({
            ...env,
            [OPENSEA_API_KEY_ENV]: "fixture",
        });
        const scheduler = loadOrderbookSchedulerConfig({
            ...env,
            [RUNTIME_SECURITY.env.openSeaApiKeyConfigured]: "true",
        });
        expect(reader.openSea).toBeUndefined();
        expect(reader.openSeaError).toContain(key);
        expect(scheduler.openSea).toBeUndefined();
        expect(scheduler.openSeaError).toBe(reader.openSeaError);
    },
);

it.each([RUNTIME_SECURITY.modes.development, RUNTIME_SECURITY.modes.public])(
    "%s indexer startup still loads the configured environment once",
    async (mode) => {
        vi.resetModules();
        vi.stubEnv("ARTGOD_ENV_FILE", "fixture.env");
        vi.stubEnv(RUNTIME_SECURITY.env.runtimeMode, mode);
        const load = vi.spyOn(dotenv, "config").mockReturnValue({ parsed: {} });
        try {
            const { loadConfig } = await import("../src/config/index.js");
            expect(loadConfig).toBeTypeOf("function");
            expect(load.mock.calls).toEqual([[{ path: "fixture.env" }]]);
        } finally {
            load.mockRestore();
            vi.unstubAllEnvs();
        }
    },
);
