import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
    DESKTOP_RUNTIME_DEPENDENCY_ROOTS,
    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES,
} from "./native-runtime-dependencies.mjs";
import { verifyStagedDesktopRuntimeDependencies } from "./verify-staged-desktop-runtime-dependencies.mjs";
import { MINIMUM_SQLITE_SECURITY_VERSION } from "./sqlite-runtime-security.mjs";

const fakeSqliteSource = `
class FakeDatabase {
    prepare() {
        return { get: () => ({ value: 1, version: ${JSON.stringify(MINIMUM_SQLITE_SECURITY_VERSION)} }) };
    }

    close() {}
}

module.exports = FakeDatabase;
`;

const fakeSharpSource = `
module.exports = () => ({
    png() {
        return this;
    },
    async toBuffer() {
        return Buffer.from([1]);
    },
});

`;

test("staged dependency smoke uses isolated node_modules without inherited PnP", async (t) => {
    const resourcesRootDir = await mkdtemp(
        path.join(os.tmpdir(), "artgod-native-smoke-"),
    );
    t.after(() => rm(resourcesRootDir, { recursive: true, force: true }));

    for (const runtime of Object.values(DESKTOP_RUNTIME_DEPENDENCY_ROOTS)) {
        await writeRuntimeFixture(resourcesRootDir, runtime, fakeSqliteSource);
    }

    await verifyStagedDesktopRuntimeDependencies({
        resourcesRootDir,
        nodeBinaryPath: process.execPath,
        environment: {
            ...process.env,
            NODE_OPTIONS:
                "--require=/definitely-not-present/artgod-pnp-hook.cjs",
            NODE_PATH: "/definitely-not-present/artgod-node-path",
        },
    });
});

async function writeCommonJsPackage(runtimeRoot, packageName, source) {
    const packageRoot = path.join(runtimeRoot, "node_modules", packageName);
    await writeFixtureFile(
        path.join(packageRoot, "package.json"),
        `${JSON.stringify({ name: packageName, main: "index.js" })}\n`,
    );
    await writeFixtureFile(path.join(packageRoot, "index.js"), source);
}

async function writeFixtureFile(filePath, source) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, source);
}

test("staged dependency smoke rejects a cached pre-fix SQLite library", async (t) => {
    const resourcesRootDir = await mkdtemp(
        path.join(os.tmpdir(), "artgod-native-sqlite-security-"),
    );
    t.after(() => rm(resourcesRootDir, { recursive: true, force: true }));
    for (const runtime of Object.values(DESKTOP_RUNTIME_DEPENDENCY_ROOTS)) {
        const source =
            runtime === DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Backend
                ? fakeSqliteSource.replace(
                      JSON.stringify(MINIMUM_SQLITE_SECURITY_VERSION),
                      JSON.stringify("3.53.1"),
                  )
                : fakeSqliteSource;
        await writeRuntimeFixture(resourcesRootDir, runtime, source);
    }
    await assert.rejects(
        verifyStagedDesktopRuntimeDependencies({
            resourcesRootDir,
            nodeBinaryPath: process.execPath,
        }),
        /backend staged native dependency smoke failed/,
    );
});

for (const stalledCall of ["newPage", "close"]) {
    test(`staged Chromium verification times out during ${stalledCall}`, async (t) => {
        const resourcesRootDir = await mkdtemp(
            path.join(os.tmpdir(), "artgod-chromium-smoke-"),
        );
        t.after(() => rm(resourcesRootDir, { recursive: true, force: true }));
        const indexer = DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer;
        const runtimeRoot = path.join(resourcesRootDir, indexer.directoryName);
        for (const runtime of Object.values(DESKTOP_RUNTIME_DEPENDENCY_ROOTS))
            await writeRuntimeFixture(
                resourcesRootDir,
                runtime,
                fakeSqliteSource,
            );
        await writeCommonJsPackage(
            runtimeRoot,
            NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.PlaywrightCore,
            `
            async function enter(name) {
                if (name !== ${JSON.stringify(stalledCall)}) return;
                console.log("Stalled in " + name);
                await new Promise(resolve => setTimeout(resolve, 10_000));
            }
            exports.chromium = { async launch() {
                return {
                    async newPage() {
                        await enter("newPage");
                        return { async evaluate() { return 42; } };
                    },
                    async close() { await enter("close"); },
                };
            } };
        `,
        );
        await assert.rejects(
            verifyStagedDesktopRuntimeDependencies({
                resourcesRootDir,
                nodeBinaryPath: process.execPath,
                orderbookBrowserCache: runtimeRoot,
                timeoutMs: 1_500,
            }),
            (error) => {
                assert.match(
                    error.message,
                    /indexer staged native dependency smoke failed: .*timed out/,
                );
                assert.ok(
                    error.cause
                        .readRawResult()
                        .stdout.includes(`Stalled in ${stalledCall}`),
                );
                return true;
            },
        );
    });
}

async function writeRuntimeFixture(resourcesRootDir, runtime, sqliteSource) {
    const runtimeRoot = path.join(resourcesRootDir, runtime.directoryName);
    await writeFixtureFile(
        path.join(runtimeRoot, runtime.issuerRelativePath),
        "export {};\n",
    );
    await writeCommonJsPackage(
        runtimeRoot,
        NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3,
        sqliteSource,
    );
    if (runtime.includeSharp) {
        await writeCommonJsPackage(
            runtimeRoot,
            NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp,
            fakeSharpSource,
        );
    }
}
