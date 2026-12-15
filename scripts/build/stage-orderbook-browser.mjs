import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, readFile, access } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { resolveDesktopRuntimePackageSource } from "./desktop-runtime-dependency-staging.mjs";
import {
    DESKTOP_NODE_DIST_TARGET,
    DESKTOP_RUNTIME_DEPENDENCY_ROOTS,
    DESKTOP_RUNTIME_NODE_MODULES_DIRECTORY_NAME,
    MACOS_UNIVERSAL_NATIVE_ARCHITECTURES,
    NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES,
    getDesktopRuntimePackageSourceIssuer,
} from "./native-runtime-dependencies.mjs";

const shellName = "chromium-headless-shell";

function browserCacheDirectory(resourcesRoot, platform) {
    return path.join(
        resourcesRoot,
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer.directoryName,
        "orderbook-browser",
        platform,
    );
}

async function lockedShellDirectory(driver) {
    const manifest = JSON.parse(
        await readFile(path.join(driver, "browsers.json"), "utf8"),
    );
    const revision = manifest.browsers.find(
        (browser) => browser.name === shellName,
    )?.revision;
    if (typeof revision !== "string" || !/^\d+$/.test(revision))
        throw new Error("Missing locked Chromium headless shell revision");
    return `chromium_headless_shell-${revision}`;
}

/** The mounted app's Playwright driver selects the revision; each CPU has its own vendor tree. */
export async function readPackagedMacOrderbookBrowsers(resourcesRoot) {
    const driver = path.join(
        resourcesRoot,
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer.directoryName,
        DESKTOP_RUNTIME_NODE_MODULES_DIRECTORY_NAME,
        NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.PlaywrightCore,
    );
    const shell = await lockedShellDirectory(driver);
    return MACOS_UNIVERSAL_NATIVE_ARCHITECTURES.map(
        ({ nodeTarget, nodeArchitecture, machOArchitecture }) => {
            const cacheDirectory = browserCacheDirectory(
                resourcesRoot,
                nodeTarget,
            );
            const directory = path.join(
                cacheDirectory,
                shell,
                `chrome-headless-shell-mac-${nodeArchitecture}`,
            );
            return {
                directory,
                cacheDirectory,
                nodeArchitecture,
                machOArchitecture,
                executable: path.join(directory, "chrome-headless-shell"),
            };
        },
    );
}

// Only the headless shell selected by the locked driver enters runtime resources.
// Each target uses the matching Playwright distribution and its own build cache.
export async function stageOrderbookBrowser(root, destination, target, pnpApi) {
    // Stage the exact driver selected for the indexer in the packaged closure.
    const packageName = NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.PlaywrightCore;
    const issuer = getDesktopRuntimePackageSourceIssuer(
        packageName,
        DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer,
    );
    const driver = await resolveDesktopRuntimePackageSource({
        packageName,
        issuerPath: path.join(root, issuer.workspaceRelativePath),
        pnpApi,
    });
    const dir = await lockedShellDirectory(driver);
    const hostCache =
        process.env.PLAYWRIGHT_BROWSERS_PATH ||
        (process.platform === "darwin"
            ? path.join(os.homedir(), "Library/Caches/ms-playwright")
            : process.platform === "win32"
              ? path.join(process.env.LOCALAPPDATA, "ms-playwright")
              : path.join(
                    process.env.XDG_CACHE_HOME ||
                        path.join(os.homedir(), ".cache"),
                    "ms-playwright",
                ));
    const targets =
        target === DESKTOP_NODE_DIST_TARGET.DarwinUniversal
            ? MACOS_UNIVERSAL_NATIVE_ARCHITECTURES.map(
                  ({ nodeTarget }) => nodeTarget,
              )
            : [target.replace(/^win-/, "win32-")];
    for (const platform of targets) {
        const cache =
            process.platform + "-" + process.arch === platform
                ? hostCache
                : path.join(root, ".cache", "orderbook-browser", platform);
        const source = path.join(cache, dir);
        try {
            await access(path.join(source, "INSTALLATION_COMPLETE"));
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
            // Packaging provisions the locked product runtime into a build cache.
            // Never install host libraries or fall back to a system browser.
            const platforms = {
                "darwin-arm64": "mac15-arm64",
                "darwin-x64": "mac15",
                "linux-x64": "ubuntu24.04-x64",
                "linux-arm64": "ubuntu24.04-arm64",
                "win32-x64": "win64",
                "win32-arm64": "win64",
            };
            const cross = platform !== process.platform + "-" + process.arch;
            if (cross && !platforms[platform])
                throw Error(`Unsupported Chromium package target ${platform}`);
            await promisify(execFile)(
                process.execPath,
                [path.join(driver, "cli.js"), "install", shellName],
                {
                    cwd: root,
                    env: {
                        ...process.env,
                        PLAYWRIGHT_BROWSERS_PATH: cache,
                        ...(cross
                            ? {
                                  PLAYWRIGHT_HOST_PLATFORM_OVERRIDE:
                                      platforms[platform],
                              }
                            : {}),
                    },
                },
            );
            await access(path.join(source, "INSTALLATION_COMPLETE"));
        }
        const parent = browserCacheDirectory(destination, platform);
        await mkdir(parent, { recursive: true });
        await cp(source, path.join(parent, dir), {
            recursive: true,
            verbatimSymlinks: true,
        });
    }
}
