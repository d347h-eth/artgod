#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "../..");

const BUILD_SCRIPT_PATH = path.join(
    rootDir,
    "scripts",
    "build",
    "build-runtime-artifacts.mjs",
);
const DESKTOP_RESOURCE_SCRIPT_PATH = path.join(
    rootDir,
    "scripts",
    "build",
    "prepare-desktop-runtime-resources.mjs",
);
const PROCESS_REGISTRY_PATH = path.join(
    rootDir,
    "src-tauri",
    "src",
    "runtime",
    "process_registry.rs",
);
const BOT_RUNTIME_PATH = path.join(
    rootDir,
    "src-tauri",
    "src",
    "runtime",
    "bot_runtime.rs",
);
const TAURI_CONFIG_PATH = path.join(rootDir, "src-tauri", "tauri.conf.json");
const INDEXER_PACKAGE_JSON_PATH = path.join(rootDir, "indexer", "package.json");
const INDEXER_DEV_SCRIPT_PATH = path.join(rootDir, "scripts", "indexer-dev.sh");
const PROMETHEUS_TARGETS_PATH = path.join(
    rootDir,
    "observability",
    "prometheus",
    "targets.json",
);
const INDEXER_OBSERVABILITY_CONFIG_PATH = path.join(
    rootDir,
    "indexer",
    "src",
    "config",
    "observability-env.ts",
);
const ENV_EXAMPLE_PATH = path.join(rootDir, ".env.example");
const RUNTIME_CONTRACT_PATH = path.join(rootDir, "shared/security/runtime-contract.json");
const NON_RUNTIME_PROMETHEUS_RUNTIMES = new Set(["backend-api"]);

function stableSorted(values) {
    return [...values].sort((a, b) => a.localeCompare(b));
}

function formatSet(values) {
    return stableSorted(values).join(", ");
}

function withoutSet(values, excluded) {
    return new Set([...values].filter((value) => !excluded.has(value)));
}

function toMetricsRuntime(workerArtifactName) {
    return workerArtifactName;
}

function toMetricsConfigKey(workerArtifactName) {
    return workerArtifactName
        .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
        .replace(/-/g, "");
}

function toMetricsEnvVar(workerArtifactName) {
    return `INDEXER_METRICS_PORT_${workerArtifactName
        .replace(/-/g, "_")
        .toUpperCase()}`;
}

function toTradingMetricsRuntime(botArtifactName) {
    return botArtifactName.replace(/-runtime$/, "");
}

function toTradingMetricsRuntimeFromEnvVar(envVar) {
    return envVar
        .replace(/^TRADING_METRICS_PORT_/, "")
        .toLowerCase()
        .replace(/_/g, "-");
}

function assertNoUnknownEntries({ source, expected, actual, errors }) {
    for (const value of actual) {
        if (!expected.has(value)) {
            errors.push(
                `${source}: unknown entry \"${value}\" (expected only: ${formatSet(expected)})`,
            );
        }
    }
}

function assertNoMissingEntries({ source, expected, actual, errors }) {
    for (const value of expected) {
        if (!actual.has(value)) {
            errors.push(`${source}: missing required entry \"${value}\"`);
        }
    }
}

async function parseBuildArtifacts() {
    const source = await readFile(BUILD_SCRIPT_PATH, "utf8");
    const workers = new Set();
    const pattern =
        /"([a-z0-9-]+)"\s*:\s*path\.join\([\s\S]*?"indexer"[\s\S]*?"src"[\s\S]*?"runtime"[\s\S]*?"([a-z0-9-]+)\.ts"[\s\S]*?\)/g;

    for (const match of source.matchAll(pattern)) {
        const workerName = match[1];
        if (workerName.endsWith("-worker")) {
            workers.add(workerName);
        }
    }

    if (workers.size === 0) {
        throw new Error(
            "Failed to parse indexer worker entryPoints from build-runtime-artifacts.mjs",
        );
    }

    return workers;
}

async function parseBuildTradingArtifacts() {
    const source = await readFile(BUILD_SCRIPT_PATH, "utf8");
    const artifacts = new Set();
    const pattern =
        /"([a-z0-9-]+-bot-runtime)"\s*:\s*path\.join\([\s\S]*?"trading"[\s\S]*?"src"[\s\S]*?"runtime"[\s\S]*?"([a-z0-9-]+-bot-runtime)\.ts"[\s\S]*?\)/g;

    for (const match of source.matchAll(pattern)) {
        const artifactName = match[1];
        const sourceName = match[2];
        if (artifactName !== sourceName) {
            throw new Error(
                `Trading build artifact "${artifactName}" points at mismatched source "${sourceName}.ts"`,
            );
        }
        artifacts.add(artifactName);
    }

    if (artifacts.size === 0) {
        throw new Error(
            "Failed to parse trading bot entryPoints from build-runtime-artifacts.mjs",
        );
    }

    return artifacts;
}

async function parseRoleConstants() {
    const { roles } = JSON.parse(await readFile(RUNTIME_CONTRACT_PATH, "utf8"));
    if (!roles || typeof roles !== "object") throw new Error("Missing shared runtime roles");
    return new Map(Object.entries(roles).map(([key, value]) => {
        if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(key) || typeof value !== "string") throw new Error("Invalid shared runtime role");
        // Matches the generated Rust identifier, while values remain JSON-owned.
        return [key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase(), value];
    }));
}

async function parseSupervisorWorkers(roleConstants) {
    const source = await readFile(PROCESS_REGISTRY_PATH, "utf8");
    const registry = source.match(/const INDEXER_WORKERS[^=]*=\s*&\[([\s\S]*?)\];/)?.[1];
    if (!registry) throw new Error("Missing INDEXER_WORKERS definition");
    const processNames = new Set();
    const artifactNames = new Set();
    const pattern =
        /\(\s*runtime_roles::([A-Z0-9_]+)\s*,\s*"indexer\/dist-desktop\/([a-z0-9-]+)\.mjs"\s*,?\s*\)/g;

    for (const match of registry.matchAll(pattern)) {
        const role = roleConstants.get(match[1]);
        if (role !== `indexer-${match[2]}`) throw new Error(`Worker role ${match[1]} does not match artifact ${match[2]}`);
        if (processNames.has(role) || artifactNames.has(match[2])) throw new Error("Duplicate desktop worker entry");
        processNames.add(role);
        artifactNames.add(match[2]);
    }

    if (registry.replace(pattern, "").replace(/[\s,]/g, "")) throw new Error("Unrecognized INDEXER_WORKERS entry");

    if (artifactNames.size === 0) {
        throw new Error(
            "Failed to parse INDEXER_WORKERS from process_registry.rs",
        );
    }

    return { processNames, artifactNames };
}

async function parseBotRuntimeArtifacts(roleConstants) {
    const source = await readFile(BOT_RUNTIME_PATH, "utf8");
    const artifacts = new Set();
    const pattern =
        /pub const [A-Z0-9_]+: BotRuntimeSpec = BotRuntimeSpec \{[^}]*process_name:\s*super::runtime_roles::([A-Z0-9_]+),[^}]*artifact_relative_path:\s*"trading\/dist-desktop\/([a-z0-9-]+-bot-runtime)\.mjs"[^}]*\};/g;

    for (const match of source.matchAll(pattern)) {
        if (roleConstants.get(match[1]) !== `trading-${match[2].replace(/-runtime$/, "")}`) throw new Error(`Bot role ${match[1]} does not match artifact ${match[2]}`);
        if (artifacts.has(match[2])) throw new Error("Duplicate desktop bot artifact");
        artifacts.add(match[2]);
    }

    if (artifacts.size === 0) {
        throw new Error(
            "Failed to parse bot runtime artifacts from bot_runtime.rs",
        );
    }

    return artifacts;
}

async function parseDesktopRuntimeResourceChecks() {
    const source = await readFile(DESKTOP_RESOURCE_SCRIPT_PATH, "utf8");

    return {
        copiesTradingDist:
            /source:\s*path\.join\(\s*rootDir,\s*"trading",\s*"dist-desktop"\s*\)/.test(
                source,
            ) &&
            /target:\s*path\.join\(\s*resourcesRootDir,\s*"trading",\s*"dist-desktop"\s*\)/.test(
                source,
            ),
    };
}

async function parseTauriBundledResources() {
    const source = await readFile(TAURI_CONFIG_PATH, "utf8");
    const config = JSON.parse(source);
    return new Set(config.bundle?.resources ?? []);
}

async function parseIndexerDevScripts() {
    const source = await readFile(INDEXER_PACKAGE_JSON_PATH, "utf8");
    const packageJson = JSON.parse(source);
    const scripts = packageJson.scripts ?? {};
    const workers = new Set();

    for (const key of Object.keys(scripts)) {
        const match = key.match(/^dev:([a-z0-9-]+-worker)$/);
        if (match) {
            workers.add(match[1]);
        }
    }

    return workers;
}

async function parseDevLauncherWorkers() {
    const source = await readFile(INDEXER_DEV_SCRIPT_PATH, "utf8");
    const processNames = new Set();
    const scriptWorkers = new Set();
    const pattern =
        /start_worker\s+"(indexer-[a-z0-9-]+)"\s+"dev:([a-z0-9-]+-worker)"/g;

    for (const match of source.matchAll(pattern)) {
        processNames.add(match[1]);
        scriptWorkers.add(match[2]);
    }

    return { processNames, scriptWorkers };
}

async function parsePrometheusRuntimes() {
    const source = await readFile(PROMETHEUS_TARGETS_PATH, "utf8");
    return new Set(JSON.parse(source).map((group) => group.labels.runtime));
}

async function parseMetricsConfigKeys() {
    const source = await readFile(INDEXER_OBSERVABILITY_CONFIG_PATH, "utf8");
    const keys = new Set();
    const pattern = /\b([a-zA-Z][a-zA-Z0-9]*)\s*:\s*parseNumber\(/g;

    for (const match of source.matchAll(pattern)) {
        keys.add(match[1]);
    }

    return keys;
}

async function parseMetricsEnvVars() {
    const source = await readFile(ENV_EXAMPLE_PATH, "utf8");
    const vars = new Set();
    const pattern = /^(INDEXER_METRICS_PORT_[A-Z0-9_]+)=/gm;

    for (const match of source.matchAll(pattern)) {
        vars.add(match[1]);
    }

    return vars;
}

async function parseTradingMetricsEnvVars() {
    const source = await readFile(ENV_EXAMPLE_PATH, "utf8");
    const vars = new Set();
    const pattern = /^(TRADING_METRICS_PORT_[A-Z0-9_]+)=/gm;

    for (const match of source.matchAll(pattern)) {
        vars.add(match[1]);
    }

    return vars;
}

async function main() {
    const errors = [];

    const runtimeWorkers = await parseBuildArtifacts();
    const roleConstants = await parseRoleConstants();
    const runtimeTradingArtifacts = await parseBuildTradingArtifacts();
    const {
        processNames: supervisorProcessNames,
        artifactNames: supervisorWorkers,
    } = await parseSupervisorWorkers(roleConstants);
    const botRuntimeArtifacts = await parseBotRuntimeArtifacts(roleConstants);
    const desktopRuntimeResourceChecks =
        await parseDesktopRuntimeResourceChecks();
    const tauriBundledResources = await parseTauriBundledResources();
    const devScriptWorkers = await parseIndexerDevScripts();
    const {
        processNames: devLauncherProcessNames,
        scriptWorkers: devLauncherWorkers,
    } = await parseDevLauncherWorkers();
    const prometheusRuntimes = await parsePrometheusRuntimes();
    const metricsConfigKeys = await parseMetricsConfigKeys();
    const metricsEnvVars = await parseMetricsEnvVars();
    const tradingMetricsEnvVars = await parseTradingMetricsEnvVars();

    assertNoMissingEntries({
        source: "desktop process registry INDEXER_WORKERS artifacts",
        expected: runtimeWorkers,
        actual: supervisorWorkers,
        errors,
    });
    assertNoUnknownEntries({
        source: "desktop process registry INDEXER_WORKERS artifacts",
        expected: runtimeWorkers,
        actual: supervisorWorkers,
        errors,
    });

    assertNoMissingEntries({
        source: "bot runtime artifacts",
        expected: runtimeTradingArtifacts,
        actual: botRuntimeArtifacts,
        errors,
    });
    assertNoUnknownEntries({
        source: "bot runtime artifacts",
        expected: runtimeTradingArtifacts,
        actual: botRuntimeArtifacts,
        errors,
    });

    if (!desktopRuntimeResourceChecks.copiesTradingDist) {
        errors.push(
            "prepare-desktop-runtime-resources.mjs: missing trading/dist-desktop copy into resources/runtime/trading/dist-desktop",
        );
    }
    if (!tauriBundledResources.has("resources/runtime")) {
        errors.push(
            'src-tauri/tauri.conf.json: bundle.resources must include "resources/runtime"',
        );
    }

    assertNoMissingEntries({
        source: "indexer/package.json dev:* scripts",
        expected: runtimeWorkers,
        actual: devScriptWorkers,
        errors,
    });
    assertNoUnknownEntries({
        source: "indexer/package.json dev:* scripts",
        expected: runtimeWorkers,
        actual: devScriptWorkers,
        errors,
    });

    assertNoMissingEntries({
        source: "scripts/indexer-dev.sh worker scripts",
        expected: runtimeWorkers,
        actual: devLauncherWorkers,
        errors,
    });
    assertNoUnknownEntries({
        source: "scripts/indexer-dev.sh worker scripts",
        expected: runtimeWorkers,
        actual: devLauncherWorkers,
        errors,
    });

    const expectedProcessNames = new Set(
        [...runtimeWorkers].map((name) => `indexer-${name}`),
    );
    assertNoMissingEntries({
        source: "desktop process registry INDEXER_WORKERS process names",
        expected: expectedProcessNames,
        actual: supervisorProcessNames,
        errors,
    });
    assertNoUnknownEntries({
        source: "desktop process registry INDEXER_WORKERS process names",
        expected: expectedProcessNames,
        actual: supervisorProcessNames,
        errors,
    });
    assertNoMissingEntries({
        source: "scripts/indexer-dev.sh process names",
        expected: expectedProcessNames,
        actual: devLauncherProcessNames,
        errors,
    });
    assertNoUnknownEntries({
        source: "scripts/indexer-dev.sh process names",
        expected: expectedProcessNames,
        actual: devLauncherProcessNames,
        errors,
    });

    const expectedPrometheusRuntimes = new Set([
        ...[...runtimeWorkers].map((name) => toMetricsRuntime(name)),
        ...[...tradingMetricsEnvVars].map((name) =>
            toTradingMetricsRuntimeFromEnvVar(name),
        ),
    ]);
    const prometheusRuntimeLabels = withoutSet(
        prometheusRuntimes,
        NON_RUNTIME_PROMETHEUS_RUNTIMES,
    );
    assertNoMissingEntries({
        source: "observability/prometheus runtime labels",
        expected: expectedPrometheusRuntimes,
        actual: prometheusRuntimeLabels,
        errors,
    });
    assertNoUnknownEntries({
        source: "observability/prometheus runtime labels",
        expected: expectedPrometheusRuntimes,
        actual: prometheusRuntimeLabels,
        errors,
    });

    const expectedMetricsKeys = new Set(
        [...runtimeWorkers].map((name) => toMetricsConfigKey(name)),
    );
    assertNoMissingEntries({
        source: "indexer config metrics.ports keys",
        expected: expectedMetricsKeys,
        actual: metricsConfigKeys,
        errors,
    });
    assertNoMissingEntries({
        source: ".env.example metrics env vars",
        expected: new Set(
            [...runtimeWorkers].map((name) => toMetricsEnvVar(name)),
        ),
        actual: metricsEnvVars,
        errors,
    });
    assertNoUnknownEntries({
        source: ".env.example trading metrics env vars",
        expected: new Set(
            [...runtimeTradingArtifacts].map((name) =>
                toTradingMetricsRuntime(name),
            ),
        ),
        actual: new Set(
            [...tradingMetricsEnvVars].map((name) =>
                toTradingMetricsRuntimeFromEnvVar(name),
            ),
        ),
        errors,
    });

    if (errors.length > 0) {
        console.error("Runtime registry consistency check failed:\n");
        for (const error of errors) {
            console.error(`- ${error}`);
        }
        process.exit(1);
    }

    console.log("Runtime registry consistency check passed.");
    console.log(`Workers: ${formatSet(runtimeWorkers)}`);
    console.log(`Trading bots: ${formatSet(runtimeTradingArtifacts)}`);
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
});
