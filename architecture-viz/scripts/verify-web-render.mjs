#!/usr/bin/env node
/**
 * Maintained Playwright visual & runtime verification harness for the
 * Three.js WebGL2 ArtGod Architecture Studio (`architecture-viz/web/dist/`).
 *
 * Serves the static build over loopback, launches Playwright headless Chromium
 * with WebGL2 SwiftShader, verifies zero runtime errors and interactive
 * timeline/inspector state transitions, and captures PNGs for visual inspection.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(VIZ_ROOT, "..");
const DIST_DIR = path.join(VIZ_ROOT, "web", "dist");
const OUT_DIR = path.join(VIZ_ROOT, "renders", "web-verify");

fs.mkdirSync(OUT_DIR, { recursive: true });

import { execFileSync } from "node:child_process";

// Load playwright-core from ArtGod's existing repository PnP / workspace closure
// (supporting both main checkout and git worktrees without hardcoding machine paths)
const require = createRequire(import.meta.url);
let playwright;
try {
    playwright = require("playwright-core");
} catch {
    const candidates = [REPO_ROOT];
    try {
        const commonGit = execFileSync(
            "git",
            ["rev-parse", "--git-common-dir"],
            { cwd: REPO_ROOT, encoding: "utf8" },
        ).trim();
        candidates.push(path.resolve(REPO_ROOT, commonGit, ".."));
    } catch {
        // ignore
    }
    for (const base of candidates) {
        const pnpPath = path.join(base, ".pnp.cjs");
        if (fs.existsSync(pnpPath)) {
            const pnp = require(pnpPath);
            pnp.setup();
            const feReq = createRequire(
                path.join(base, "frontend", "package.json"),
            );
            playwright = feReq("playwright");
            break;
        }
    }
    if (!playwright) {
        throw new Error(
            "playwright-core not found; run from the ArtGod repository with installed workspace deps",
        );
    }
}

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
};

function startStaticServer(rootDir) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const urlPath = (req.url || "/").split("?")[0];
            const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
            const abs = path.resolve(rootDir, rel);
            if (!abs.startsWith(rootDir) || !fs.existsSync(abs)) {
                res.writeHead(404);
                res.end("Not found");
                return;
            }
            const ext = path.extname(abs).toLowerCase();
            res.writeHead(200, {
                "Content-Type": MIME[ext] || "application/octet-stream",
            });
            fs.createReadStream(abs).pipe(res);
        });
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
        });
    });
}

async function waitFrames(page, frames = 4) {
    await page.evaluate(
        (n) =>
            new Promise((resolve) => {
                let count = 0;
                const tick = () => {
                    if (++count >= n) resolve();
                    else requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
            }),
        frames,
    );
}

const { server, url } = await startStaticServer(DIST_DIR);
const consoleErrors = [];
const pageErrors = [];

let browser;
try {
    browser = await playwright.chromium.launch({
        headless: true,
        args: [
            "--no-sandbox",
            "--enable-unsafe-swiftshader",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--ignore-gpu-blocklist",
        ],
    });
    const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
    });
    page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__ARTGOD_STUDIO__), {
        timeout: 15000,
    });
    await waitFrames(page, 5);

    // 1. Capture default NOW state (clean, zero clutter labels, zero fake startup boxes!)
    const timelineData = JSON.parse(
        fs.readFileSync(path.join(VIZ_ROOT, "data", "timeline.json"), "utf8"),
    );
    const totalCatalogCount = Object.keys(timelineData.catalog.components).length;
    const nowState = await page.evaluate(() => window.__ARTGOD_STUDIO__.getState());
    assert.equal(nowState.frameIndex, nowState.frameCount - 1);
    assert.equal(nowState.labelMode, "hover");
    assert.equal(nowState.activeComponentCount, totalCatalogCount);
    await page.screenshot({ path: path.join(OUT_DIR, "01-now-clean.png") });

    // 1b. Verify FLOW toggle switches active state and re-renders cleanly
    await page.click("#btn-flow");
    await waitFrames(page, 3);
    const flowActiveAfterOff = await page.evaluate(() =>
        document.getElementById("btn-flow").classList.contains("is-active"),
    );
    assert.equal(flowActiveAfterOff, false);
    await page.screenshot({ path: path.join(OUT_DIR, "01b-now-flow-off.png") });
    await page.click("#btn-flow");
    await waitFrames(page, 3);
    const flowActiveAfterOn = await page.evaluate(() =>
        document.getElementById("btn-flow").classList.contains("is-active"),
    );
    assert.equal(flowActiveAfterOn, true);

    // 2. Capture Inspector Drawer open on Bidding Bot + Vault camera preset
    await page.evaluate(() => {
        window.__ARTGOD_STUDIO__.selectComponent("bot-engine");
        window.__ARTGOD_STUDIO__.flyToPreset("vault", true);
    });
    await waitFrames(page, 4);
    const vaultState = await page.evaluate(() => window.__ARTGOD_STUDIO__.getState());
    assert.equal(vaultState.selectedId, "bot-engine");
    await page.screenshot({ path: path.join(OUT_DIR, "02-vault-inspector.png") });

    // 3. Close inspector, fly directly to the contract-accurate 20-level Terraforms Hypercastle!
    await page.evaluate(() => {
        window.__ARTGOD_STUDIO__.selectComponent(null);
        window.__ARTGOD_STUDIO__.flyToPreset("hypercastle", true);
    });
    await waitFrames(page, 4);
    await page.screenshot({ path: path.join(OUT_DIR, "03-hypercastle-closeup.png") });

    // 4. Scrub timeline back to Genesis (Frame 0, 2025-12-31) on MAP preset
    await page.evaluate(() => {
        window.__ARTGOD_STUDIO__.flyToPreset("overview", true);
        window.__ARTGOD_STUDIO__.setFrame(0, true);
    });
    await waitFrames(page, 4);
    const genState = await page.evaluate(() => window.__ARTGOD_STUDIO__.getState());
    assert.equal(genState.frameIndex, 0);
    assert.ok(genState.activeComponentCount <= 6);
    await page.screenshot({ path: path.join(OUT_DIR, "04-genesis-dec2025.png") });

    // 5. Mid-history snapshot: Rust Wallet Vault & Bidding Bot landing (Apr 2026)
    await page.evaluate(() => {
        window.__ARTGOD_STUDIO__.setFrame(28, true);
    });
    await waitFrames(page, 4);
    await page.screenshot({ path: path.join(OUT_DIR, "05-mid-apr2026.png") });

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);

    console.log("Playwright WebGL2 verification passed with 0 errors.");
    console.log("Captured 6 screenshots in architecture-viz/renders/web-verify/");
} finally {
    if (browser) await browser.close();
    server.close();
}
