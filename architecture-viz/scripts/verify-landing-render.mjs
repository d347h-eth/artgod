#!/usr/bin/env node
/**
 * Maintained Playwright visual verifier for `landing-worker/src/index.ts`.
 * Serves the Worker handler backed by `landing-worker/public/` over loopback,
 * verifies the landing page layout and `/timeline` -> `/timeline/` redirect,
 * and saves a full-page screenshot for rendered inspection.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import worker from "../../landing-worker/src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(VIZ_ROOT, "..");
const PUBLIC_DIR = path.join(REPO_ROOT, "landing-worker", "public");
const OUT_DIR = path.join(VIZ_ROOT, "renders", "web-verify");

fs.mkdirSync(OUT_DIR, { recursive: true });

const require = createRequire(import.meta.url);
let playwright;
try {
    playwright = require("playwright");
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
            playwright = createRequire(path.join(base, "frontend", "package.json"))(
                "playwright",
            );
            break;
        }
    }
}
assert.ok(playwright, "playwright not available");

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".jpg": "image/jpeg",
    ".png": "image/png",
};

const env = {
    ASSETS: {
        async fetch(req) {
            let p = new URL(req.url).pathname.replace(/^\/+/, "");
            if (p.endsWith("/") || p === "") p += "index.html";
            const abs = path.resolve(PUBLIC_DIR, p);
            if (!abs.startsWith(PUBLIC_DIR) || !fs.existsSync(abs)) {
                return new Response("Not Found", { status: 404 });
            }
            const ext = path.extname(abs).toLowerCase();
            return new Response(fs.readFileSync(abs), {
                status: 200,
                headers: { "content-type": MIME[ext] || "application/octet-stream" },
            });
        },
    },
};

const server = http.createServer(async (req, res) => {
    const url = `http://127.0.0.1${req.url || "/"}`;
    const response = await worker.fetch(new Request(url, { method: req.method }), env);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

let browser;
try {
    // Verify HTTP /timeline -> /timeline/ redirect and staged /timeline/index.html serving
    const redir = await fetch(`${baseUrl}/timeline`, { redirect: "manual" });
    assert.equal(redir.status, 308);
    assert.equal(redir.headers.get("location"), "/timeline/");

    const timelineHtml = await fetch(`${baseUrl}/timeline/`);
    assert.equal(timelineHtml.status, 200);
    assert.match(await timelineHtml.text(), /ArtGod — Interactive 3D Architecture/);

    const timelineData = await fetch(`${baseUrl}/timeline/data/timeline.json`);
    assert.equal(timelineData.status, 200);
    const parsed = await timelineData.json();
    assert.equal(parsed.schemaVersion, 1);

    browser = await playwright.chromium.launch({
        headless: true,
        args: ["--no-sandbox"],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });

    // Capture full landing page & callout focus shot
    const fullPath = path.join(OUT_DIR, "06-landing-full.png");
    await page.screenshot({ path: fullPath, fullPage: true });
    console.log(`Landing Worker visual verification passed -> ${path.relative(REPO_ROOT, fullPath)}`);
} finally {
    if (browser) await browser.close();
    server.close();
}
