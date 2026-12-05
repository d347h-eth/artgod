import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, readFile, access } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

// Only the headless shell selected by the locked driver enters runtime resources.
// Each target uses the matching Playwright distribution and its own build cache.
export async function stageOrderbookBrowser(root, destination, target) {
    const require = createRequire(path.join(root, "indexer/package.json"));
    const driver = path.dirname(
        require.resolve("playwright-core/package.json"),
    );
    const manifest = path.join(driver, "browsers.json");
    const { browsers } = JSON.parse(await readFile(manifest, "utf8"));
    const shell = browsers.find((b) => b.name === "chromium-headless-shell");
    if (!shell)
        throw new Error("Missing locked Chromium headless shell revision");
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
    const dir = "chromium_headless_shell-" + shell.revision;
    const targets =
        target === "darwin-universal"
            ? ["darwin-x64", "darwin-arm64"]
            : [target.replace("win-", "win32-")];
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
                [
                    path.join(driver, "cli.js"),
                    "install",
                    "chromium-headless-shell",
                ],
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
        const parent = path.join(
            destination,
            "indexer",
            "orderbook-browser",
            platform,
        );
        await mkdir(parent, { recursive: true });
        await cp(source, path.join(parent, dir), {
            recursive: true,
            verbatimSymlinks: true,
        });
    }
}
