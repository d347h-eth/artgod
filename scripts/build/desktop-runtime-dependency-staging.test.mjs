import assert from "node:assert/strict";
import {
    lstat,
    mkdir,
    mkdtemp,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
    assertDesktopRuntimeBuildProfileMarkers,
    assertNoForbiddenDesktopRuntimePaths,
    copyReviewedPackageFiles,
    resolveDesktopRuntimePackageSource,
    stageDesktopRuntimeDependencies,
    stageSimulationRuntimeDependencies,
    validateExactRegularFileTree,
} from "./desktop-runtime-dependency-staging.mjs";
import {
    BETTER_SQLITE3_NATIVE_BINDING_RELATIVE_PATH,
    DESKTOP_NODE_DIST_TARGET,
    DESKTOP_RUNTIME_DEPENDENCY_ROOTS,
    FORBIDDEN_DESKTOP_RUNTIME_PNP_PATHS,
    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES,
    getDesktopRuntimeDependencyPackageNames,
    getDesktopRuntimePackageFileSelection,
} from "./native-runtime-dependencies.mjs";
import {
    RUNTIME_BUILD_PROFILE,
    RUNTIME_BUILD_PROFILE_MARKER_FILE_NAME,
    runtimeBuildProfileMarkerSource,
} from "./runtime-build-profile.mjs";

const REVIEWED_DIRECTORY_PATHS = new Set([
    "lib",
    "classes",
    "functions",
    "internal",
    "ranges",
]);

test("locked package resolution rejects missing and invalid installation paths", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    const packageName = NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3;
    const issuerPath = path.join(temporaryRoot, "package.json");
    const resolve = (sourceRoot) =>
        resolveDesktopRuntimePackageSource({
            packageName,
            issuerPath,
            pnpApi: { resolveToUnqualified: () => sourceRoot },
        });
    for (const sourceRoot of [null, "relative-package-path"]) {
        await assert.rejects(resolve(sourceRoot), /Yarn PnP did not resolve/);
    }
    await assert.rejects(
        resolve(path.join(temporaryRoot, "missing")),
        /is unavailable/,
    );
    const filePath = path.join(temporaryRoot, "file");
    await writeFile(filePath, "not a directory");
    await assert.rejects(resolve(filePath), /not a directory/);
    await assert.rejects(
        resolveDesktopRuntimePackageSource({
            packageName,
            issuerPath,
            pnpApi: {
                resolveToUnqualified() {
                    throw new Error("Missing PnP dependency");
                },
            },
        }),
        /Missing PnP dependency/,
    );
});

test("locked package resolution validates package identity and rejects links", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    const packageName = NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3;
    const sourceRoot = path.join(temporaryRoot, "installed");
    await writeFixtureFile(
        path.join(sourceRoot, "package.json"),
        JSON.stringify({ name: "another-package" }),
    );
    const resolve = (root) =>
        resolveDesktopRuntimePackageSource({
            packageName,
            issuerPath: path.join(temporaryRoot, "package.json"),
            pnpApi: { resolveToUnqualified: () => root },
        });
    await assert.rejects(
        resolve(sourceRoot),
        /Locked package identity mismatch/,
    );
    await writeFile(
        path.join(sourceRoot, "package.json"),
        JSON.stringify({ name: packageName }),
    );
    assert.equal(await resolve(sourceRoot), sourceRoot);
    const linkPath = path.join(temporaryRoot, "linked-package");
    await symlink(
        sourceRoot,
        linkPath,
        process.platform === "win32" ? "junction" : "dir",
    );
    await assert.rejects(resolve(linkPath), /must not be a symlink/);
    await rm(path.join(sourceRoot, "package.json"));
    await writeFile(
        path.join(temporaryRoot, "manifest.json"),
        JSON.stringify({ name: packageName }),
    );
    await symlink(
        path.join(temporaryRoot, "manifest.json"),
        path.join(sourceRoot, "package.json"),
    );
    await assert.rejects(resolve(sourceRoot), /must not be a symlink/);
});

test("staging materializes isolated reviewed dependency trees", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    const projectRoot = path.join(temporaryRoot, "project");
    const destinationRoot = path.join(temporaryRoot, "resources");
    const packageSources = new Map();
    const directResolutionIssuers = [];
    await createRuntimeArtifacts(
        destinationRoot,
        RUNTIME_BUILD_PROFILE.DESKTOP,
    );

    const packageNames = getDesktopRuntimeDependencyPackageNames(
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer,
        DESKTOP_NODE_DIST_TARGET.LinuxX64,
    );
    for (const [index, packageName] of packageNames.entries()) {
        const sourceRoot = path.join(
            temporaryRoot,
            "packages",
            `${String(index)}-${packageName.replaceAll("/", "-")}`,
        );
        await createReviewedPackageFixture(sourceRoot, packageName);
        packageSources.set(packageName, sourceRoot);
    }

    const pnpApi = {
        resolveToUnqualified(packageName, issuerPath) {
            if (
                packageName ===
                    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3 ||
                packageName === NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp ||
                packageName ===
                    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.PlaywrightCore
            ) {
                directResolutionIssuers.push({
                    packageName,
                    issuerPath: path.relative(projectRoot, issuerPath),
                });
            }
            const sourceRoot = packageSources.get(packageName);
            if (!sourceRoot) {
                throw new Error(
                    `Unexpected package resolution: ${packageName}`,
                );
            }
            return sourceRoot;
        },
    };

    await stageDesktopRuntimeDependencies({
        rootDir: projectRoot,
        destinationRootDir: destinationRoot,
        nodeTarget: DESKTOP_NODE_DIST_TARGET.LinuxX64,
        pnpApi,
    });

    assert.deepEqual(
        directResolutionIssuers
            .map(
                ({ packageName, issuerPath }) => `${packageName}:${issuerPath}`,
            )
            .sort(),
        [
            "better-sqlite3:backend/package.json",
            "better-sqlite3:indexer/package.json",
            "better-sqlite3:trading/package.json",
            "playwright-core:indexer/package.json",
            "sharp:backend/package.json",
            "sharp:indexer/package.json",
        ],
    );

    assert.equal(
        (
            await lstat(
                path.join(
                    destinationRoot,
                    "backend",
                    "node_modules",
                    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3,
                    BETTER_SQLITE3_NATIVE_BINDING_RELATIVE_PATH,
                ),
            )
        ).isFile(),
        true,
    );
    assert.equal(
        (
            await lstat(
                path.join(
                    destinationRoot,
                    "backend",
                    "node_modules",
                    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp,
                    "dist",
                    "index.cjs",
                ),
            )
        ).isFile(),
        true,
    );
    for (const runtime of [
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Backend,
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer,
    ]) {
        const runtimeRoot = path.join(destinationRoot, runtime.directoryName);
        // Staged production runtimes do not use PnP. Keep that boundary even
        // when the caller's TMPDIR is correctly inside its Yarn worktree.
        const env = { ...process.env };
        delete env.NODE_OPTIONS;
        delete env.NODE_PATH;
        const esmPath = pathToFileURL(
            path.join(
                runtimeRoot,
                "node_modules",
                NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp,
                "dist",
                "index.mjs",
            ),
        ).href;
        const probe = spawnSync(
            process.execPath,
            [
                "--input-type=module",
                "--eval",
                `import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
             const require=createRequire(${JSON.stringify(path.join(runtimeRoot, runtime.issuerRelativePath))});
             assert.equal(require(${JSON.stringify(NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp)}),'sharp-runtime');
             assert.equal((await import(${JSON.stringify(esmPath)})).default,'sharp-runtime');`,
            ],
            { env, encoding: "utf8" },
        );
        assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
    }
    await assert.rejects(
        lstat(
            path.join(
                destinationRoot,
                "trading",
                "node_modules",
                NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp,
            ),
        ),
        { code: "ENOENT" },
    );
});

test("desktop and simulation reject mixed profile markers before staging", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    await createRuntimeArtifacts(temporaryRoot, RUNTIME_BUILD_PROFILE.DESKTOP);
    await assertDesktopRuntimeBuildProfileMarkers(temporaryRoot);
    const options = { destinationRootDir: temporaryRoot, pnpApi: {} };
    await assert.rejects(
        stageSimulationRuntimeDependencies(options),
        /desktop profile; expected simulation/,
    );

    const tradingMarkerPath = path.join(
        temporaryRoot,
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Trading.directoryName,
        "dist-desktop",
        RUNTIME_BUILD_PROFILE_MARKER_FILE_NAME,
    );
    await writeFile(
        tradingMarkerPath,
        runtimeBuildProfileMarkerSource(RUNTIME_BUILD_PROFILE.FULL),
    );
    await assert.rejects(
        assertDesktopRuntimeBuildProfileMarkers(temporaryRoot),
        /Refusing to stage trading runtime artifacts built with the full profile/,
    );
    await writeFile(
        tradingMarkerPath,
        runtimeBuildProfileMarkerSource(RUNTIME_BUILD_PROFILE.SIMULATION),
    );
    await assert.rejects(
        stageDesktopRuntimeDependencies(options),
        /simulation profile; expected desktop/,
    );
});

test("reviewed source selections reject symlinks", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    const sourceRoot = path.join(temporaryRoot, "source");
    const externalRoot = path.join(temporaryRoot, "external");
    await writeFixtureFile(path.join(externalRoot, "outside.js"));
    await mkdir(path.join(sourceRoot, "lib"), { recursive: true });
    await symlink(
        externalRoot,
        path.join(sourceRoot, "lib", "linked"),
        process.platform === "win32" ? "junction" : "dir",
    );

    await assert.rejects(
        copyReviewedPackageFiles({
            sourceRoot,
            destinationRoot: path.join(temporaryRoot, "destination"),
            selection: { required: ["lib"], optional: [] },
            packageName: "fixture-package",
        }),
        /Symlink is forbidden/,
    );
});

test("exact-tree validation rejects unexpected files and links", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    const stagedRoot = path.join(temporaryRoot, "staged");
    await writeFixtureFile(path.join(stagedRoot, "expected.js"));
    await writeFixtureFile(path.join(stagedRoot, "unexpected.js"));
    await assert.rejects(
        validateExactRegularFileTree({
            rootDir: stagedRoot,
            expectedRelativePaths: new Set(["expected.js"]),
            label: "fixture tree",
        }),
        /unexpected \(1\): unexpected\.js/,
    );

    await rm(path.join(stagedRoot, "unexpected.js"));
    const externalRoot = path.join(temporaryRoot, "external");
    await writeFixtureFile(path.join(externalRoot, "outside.js"));
    await symlink(
        externalRoot,
        path.join(stagedRoot, "linked"),
        process.platform === "win32" ? "junction" : "dir",
    );
    await assert.rejects(
        validateExactRegularFileTree({
            rootDir: stagedRoot,
            expectedRelativePaths: new Set(["expected.js"]),
            label: "fixture tree",
        }),
        /Symlink is forbidden/,
    );
});

test("reviewed selections cannot escape their package root", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    const sourceRoot = path.join(temporaryRoot, "source");
    await mkdir(sourceRoot, { recursive: true });
    await assert.rejects(
        copyReviewedPackageFiles({
            sourceRoot,
            destinationRoot: path.join(temporaryRoot, "destination"),
            selection: { required: ["../outside.js"], optional: [] },
            packageName: "fixture-package",
        }),
        /escapes its package/,
    );
});

test("desktop resources reject Yarn PnP runtime state", async (t) => {
    const temporaryRoot = await createTemporaryRoot(t);
    await assertNoForbiddenDesktopRuntimePaths(temporaryRoot);

    for (const [
        index,
        relativePath,
    ] of FORBIDDEN_DESKTOP_RUNTIME_PNP_PATHS.entries()) {
        const fixtureRoot = path.join(temporaryRoot, String(index));
        const forbiddenPath =
            relativePath === ".yarn"
                ? path.join(fixtureRoot, relativePath, "cache", "package.zip")
                : path.join(fixtureRoot, relativePath);
        await writeFixtureFile(forbiddenPath);
        await assert.rejects(
            assertNoForbiddenDesktopRuntimePaths(fixtureRoot),
            /Forbidden Yarn project runtime path was staged/,
        );
    }
});

async function createTemporaryRoot(t) {
    const temporaryRoot = await mkdtemp(
        path.join(os.tmpdir(), "artgod-runtime-staging-"),
    );
    t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
    return temporaryRoot;
}

async function createRuntimeArtifacts(rootDir, profile) {
    for (const runtime of Object.values(DESKTOP_RUNTIME_DEPENDENCY_ROOTS)) {
        const runtimeDirectory = path.join(rootDir, runtime.directoryName);
        await writeFixtureFile(
            path.join(runtimeDirectory, runtime.issuerRelativePath),
        );
        await writeFixtureFile(
            path.join(
                runtimeDirectory,
                "dist-desktop",
                RUNTIME_BUILD_PROFILE_MARKER_FILE_NAME,
            ),
            runtimeBuildProfileMarkerSource(profile),
        );
    }
}

async function createReviewedPackageFixture(sourceRoot, packageName) {
    if (packageName === NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp) {
        // Model the published Sharp 0.35 package boundary independently of the
        // staging selection so an outdated lib-only selection fails this test.
        await writeFixtureFile(
            path.join(sourceRoot, "package.json"),
            JSON.stringify({
                name: packageName,
                exports: {
                    ".": {
                        require: "./dist/index.cjs",
                        import: "./dist/index.mjs",
                    },
                },
            }),
        );
        await writeFixtureFile(path.join(sourceRoot, "LICENSE"));
        await writeFixtureFile(path.join(sourceRoot, "lib", "index.d.ts"));
        await writeFixtureFile(
            path.join(sourceRoot, "dist", "index.cjs"),
            "module.exports = require('./loader.cjs');\n",
        );
        await writeFixtureFile(
            path.join(sourceRoot, "dist", "loader.cjs"),
            "module.exports = require('@img/sharp-linux-x64/sharp.node');\n",
        );
        await writeFixtureFile(
            path.join(sourceRoot, "dist", "index.mjs"),
            "export { default } from './loader.mjs';\n",
        );
        await writeFixtureFile(
            path.join(sourceRoot, "dist", "loader.mjs"),
            "import { createRequire } from 'node:module';\nexport default createRequire(import.meta.url)('@img/sharp-linux-x64/sharp.node');\n",
        );
        return;
    }
    if (packageName === "@img/sharp-linux-x64") {
        await writeFixtureFile(
            path.join(sourceRoot, "package.json"),
            JSON.stringify({
                name: packageName,
                exports: { "./sharp.node": "./index.cjs" },
            }),
        );
        await writeFixtureFile(
            path.join(sourceRoot, "index.cjs"),
            "module.exports = require('./lib/addon.cjs');\n",
        );
        await writeFixtureFile(
            path.join(sourceRoot, "lib", "addon.cjs"),
            "module.exports = 'sharp-runtime';\n",
        );
        return;
    }
    const selection = getDesktopRuntimePackageFileSelection(packageName);
    for (const relativePath of selection.required) {
        if (REVIEWED_DIRECTORY_PATHS.has(relativePath)) {
            await writeFixtureFile(
                path.join(sourceRoot, relativePath, "fixture.js"),
            );
            continue;
        }
        await writeFixtureFile(
            path.join(sourceRoot, relativePath),
            relativePath === "package.json"
                ? JSON.stringify({ name: packageName })
                : undefined,
        );
    }
}

async function writeFixtureFile(filePath, content = "fixture\n") {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
}
