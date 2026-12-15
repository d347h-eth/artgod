import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DESKTOP_NODE_DIST_TARGET as TARGET } from "./native-runtime-dependencies.mjs";
import { stageOrderbookBrowser } from "./stage-orderbook-browser.mjs";

test("stages the locked browser under each runtime's platform name", async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "artgod-browser-stage-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const driver = path.join(root, "indexer/node_modules/playwright-core");
    const pnpApi = {
        resolveToUnqualified(packageName, issuer) {
            assert.equal(packageName, "playwright-core");
            assert.equal(issuer, path.join(root, "indexer/package.json"));
            return driver;
        },
    };
    const revision = "123";
    const shell = `chromium_headless_shell-${revision}`;
    await mkdir(driver, { recursive: true });
    await writeFile(
        path.join(driver, "package.json"),
        JSON.stringify({ name: "playwright-core" }),
    );
    await writeFile(
        path.join(driver, "browsers.json"),
        JSON.stringify({
            browsers: [{ name: "chromium-headless-shell", revision }],
        }),
    );
    const installer = path.join(driver, "cli.js");
    // Stand in for the locked driver. Record the install target without acquiring a browser.
    await writeFile(
        installer,
        `
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
assert.deepEqual(process.argv.slice(2), ["install", "chromium-headless-shell"]);
const dir = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH, ${JSON.stringify(shell)});
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "INSTALLATION_COMPLETE"), process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE || "native");
`,
    );

    const hostCache = path.join(root, "host-cache");
    const previousCache = process.env.PLAYWRIGHT_BROWSERS_PATH;
    process.env.PLAYWRIGHT_BROWSERS_PATH = hostCache;
    t.after(() => {
        if (previousCache === undefined)
            delete process.env.PLAYWRIGHT_BROWSERS_PATH;
        else process.env.PLAYWRIGHT_BROWSERS_PATH = previousCache;
    });
    const targets = [
        [TARGET.DarwinArm64, "darwin-arm64", "mac15-arm64"],
        [TARGET.DarwinX64, "darwin-x64", "mac15"],
        [TARGET.WindowsX64, "win32-x64", "win64"],
        [TARGET.WindowsArm64, "win32-arm64", "win64"],
        [TARGET.LinuxX64, "linux-x64", "ubuntu24.04-x64"],
        [TARGET.LinuxArm64, "linux-arm64", "ubuntu24.04-arm64"],
    ];
    const marker = (destination, platform) =>
        readFile(
            path.join(
                destination,
                "indexer/orderbook-browser",
                platform,
                shell,
                "INSTALLATION_COMPLETE",
            ),
            "utf8",
        );
    for (const [target, platform, override] of targets) {
        const destination = path.join(root, "staged", target);
        await stageOrderbookBrowser(root, destination, target, pnpApi);
        const native = platform === `${process.platform}-${process.arch}`;
        assert.equal(
            await marker(destination, platform),
            native
                ? process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE || "native"
                : override,
        );
    }

    const universal = path.join(root, "universal");
    await writeFile(installer, 'throw Error("expected cached browser slices")');
    await stageOrderbookBrowser(
        root,
        universal,
        TARGET.DarwinUniversal,
        pnpApi,
    );
    for (const target of [TARGET.DarwinArm64, TARGET.DarwinX64]) {
        assert.equal(
            await marker(universal, target),
            await marker(path.join(root, "staged", target), target),
        );
    }
});
