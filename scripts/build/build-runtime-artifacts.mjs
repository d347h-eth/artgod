#!/usr/bin/env node
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { generateRuntimeContract } from "../security/generate-runtime-contract.mjs";
import { NATIVE_RUNTIME_EXTERNAL_PACKAGES } from "./native-runtime-dependencies.mjs";
import {
    RUNTIME_ARTIFACT,
    RUNTIME_BUILD_PROFILE,
    RUNTIME_BUILD_PROFILE_MARKER_FILE_NAME,
    resolveRuntimeBuildProfile,
    runtimeBuildConditions,
    runtimeBuildProfileMarkerSource,
    simulationRuntimeRoot,
    validateRuntimeBuildMetafile,
} from "./runtime-build-profile.mjs";

const __filename = fileURLToPath(import.meta.url);
await generateRuntimeContract({ check: true });
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "../..");
const runtimeBuildProfile = resolveRuntimeBuildProfile(process.argv.slice(2));
const buildConditions = runtimeBuildConditions(runtimeBuildProfile);
const simulation = runtimeBuildProfile === RUNTIME_BUILD_PROFILE.SIMULATION;
const outputRoot = simulation
    ? simulationRuntimeRoot(process.env.TMPDIR)
    : rootDir;
const backendOutDir = path.join(outputRoot, "backend", "dist-desktop");
const indexerOutDir = path.join(outputRoot, "indexer", "dist-desktop");
const tradingOutDir = path.join(outputRoot, "trading", "dist-desktop");

if (simulation) {
    // Require fresh scratch. Never clean or overwrite a caller-supplied tree.
    await mkdir(outputRoot);
} else {
    const legacyOutDir = path.join(rootDir, "dist-desktop", "runtime");
    for (const directory of [
        legacyOutDir,
        backendOutDir,
        indexerOutDir,
        tradingOutDir,
    ]) {
        await rm(directory, { recursive: true, force: true });
    }
}
await mkdir(backendOutDir, { recursive: true });
await mkdir(indexerOutDir, { recursive: true });
await mkdir(tradingOutDir, { recursive: true });

const baseBuildConfig = {
    absWorkingDir: rootDir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    // Preserve lazy chunks for the full local and deploy runtime graph.
    splitting: true,
    platform: "node",
    target: "node24",
    chunkNames: "chunks/[name]-[hash]",
    sourcemap: false,
    minify: false,
    metafile: true,
    external: NATIVE_RUNTIME_EXTERNAL_PACKAGES,
    ...(buildConditions ? { conditions: buildConditions } : {}),
    banner: {
        js: 'import { createRequire as __createRequire } from "node:module"; import { dirname as __dirnameOf } from "node:path"; import { fileURLToPath as __fileURLToPath } from "node:url"; const require = __createRequire(import.meta.url); const __filename = __fileURLToPath(import.meta.url); const __dirname = __dirnameOf(__filename);',
    },
    legalComments: "none",
    logLevel: "info",
    // Keep runtime builds isolated from the repository-level project references
    // (especially frontend/.svelte-kit) so clean builds stay warning-free.
    tsconfigRaw: {
        compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            resolveJsonModule: true,
            esModuleInterop: true,
            allowSyntheticDefaultImports: true,
            isolatedModules: true,
        },
    },
};

const backendBuildResult = await build({
    ...baseBuildConfig,
    entryPoints: {
        server: path.join(rootDir, "backend", "src", "index.ts"),
    },
    outdir: backendOutDir,
});
validateRuntimeBuildMetafile(
    runtimeBuildProfile,
    RUNTIME_ARTIFACT.Backend,
    backendBuildResult.metafile,
);

const indexerBuildResult = await build({
    ...baseBuildConfig,
    entryPoints: {
        "nats-job-stream-maintenance": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "nats-job-stream-maintenance.ts",
        ),
        "sqlite-market-data-maintenance": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "sqlite-market-data-maintenance.ts",
        ),
        "scheduler-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "scheduler-worker.ts",
        ),
        "sync-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "sync-worker.ts",
        ),
        "reorg-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "reorg-worker.ts",
        ),
        "domain-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "domain-worker.ts",
        ),
        "offchain-ingest-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "offchain-ingest-worker.ts",
        ),
        "opensea-stream-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "opensea-stream-worker.ts",
        ),
        "opensea-bootstrap-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "opensea-bootstrap-worker.ts",
        ),
        "opensea-reconcile-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "opensea-reconcile-worker.ts",
        ),
        "opensea-reconcile-scheduler-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "opensea-reconcile-scheduler-worker.ts",
        ),
        "bootstrap-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "bootstrap-worker.ts",
        ),
        "collection-extension-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "collection-extension-worker.ts",
        ),
        "dead-letter-worker": path.join(
            rootDir,
            "indexer",
            "src",
            "runtime",
            "dead-letter-worker.ts",
        ),
    },
    outdir: indexerOutDir,
});
validateRuntimeBuildMetafile(
    runtimeBuildProfile,
    RUNTIME_ARTIFACT.Indexer,
    indexerBuildResult.metafile,
);

const tradingBuildResult = await build({
    ...baseBuildConfig,
    entryPoints: {
        "bidding-bot-runtime": path.join(
            rootDir,
            "trading",
            "src",
            "runtime",
            "bidding-bot-runtime.ts",
        ),
        "sniping-bot-runtime": path.join(
            rootDir,
            "trading",
            "src",
            "runtime",
            "sniping-bot-runtime.ts",
        ),
    },
    outdir: tradingOutDir,
});
validateRuntimeBuildMetafile(
    runtimeBuildProfile,
    RUNTIME_ARTIFACT.Trading,
    tradingBuildResult.metafile,
);

const profileMarkerSource =
    runtimeBuildProfileMarkerSource(runtimeBuildProfile);
await Promise.all(
    [backendOutDir, indexerOutDir, tradingOutDir].map((outputDirectory) =>
        writeFile(
            path.join(outputDirectory, RUNTIME_BUILD_PROFILE_MARKER_FILE_NAME),
            profileMarkerSource,
            "utf8",
        ),
    ),
);
