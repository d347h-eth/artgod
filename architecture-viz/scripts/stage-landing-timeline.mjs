#!/usr/bin/env node
/**
 * Extracts the latest `main` architectural timeline, builds the isolated
 * Three.js web app (`architecture-viz/web/dist/`), and stages the production
 * static files (excluding .map sourcemaps) into gitignored
 * `landing-worker/public/timeline/` for Cloudflare Worker preview/deploy.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(VIZ_ROOT, "..");
const WEB_DIR = path.join(VIZ_ROOT, "web");
const DIST_DIR = path.join(WEB_DIR, "dist");
const TARGET_DIR = path.join(REPO_ROOT, "landing-worker", "public", "timeline");

if (!fs.existsSync(path.join(WEB_DIR, "node_modules"))) {
    console.error(
        "Missing visualization web dependencies. Run:\n  npm --prefix architecture-viz/web install",
    );
    process.exit(1);
}

console.log("[1/3] Extracting architectural timeline from git main...");
execFileSync(process.execPath, [path.join(__dirname, "extract-timeline.mjs")], {
    cwd: REPO_ROOT,
    stdio: "inherit",
});

console.log("[2/3] Building Three.js web studio...");
execFileSync("npm", ["--prefix", WEB_DIR, "run", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
});

console.log("[3/3] Staging static assets into landing-worker/public/timeline/...");
fs.rmSync(TARGET_DIR, { recursive: true, force: true });
fs.mkdirSync(TARGET_DIR, { recursive: true });

let fileCount = 0;
let totalBytes = 0;

function copyWithoutSourceMaps(srcDir, dstDir) {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        const src = path.join(srcDir, entry.name);
        const dst = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
            copyWithoutSourceMaps(src, dst);
        } else if (entry.isFile()) {
            if (entry.name.endsWith(".map")) continue;
            fs.copyFileSync(src, dst);
            const st = fs.statSync(dst);
            fileCount++;
            totalBytes += st.size;
        }
    }
}

copyWithoutSourceMaps(DIST_DIR, TARGET_DIR);

for (const required of ["index.html", path.join("data", "timeline.json")]) {
    const abs = path.join(TARGET_DIR, required);
    if (!fs.existsSync(abs)) {
        throw new Error(`Expected staged asset missing: ${required}`);
    }
}

console.log(
    `Staged ${fileCount} files (${(totalBytes / 1024).toFixed(1)} KB uncompressed, sourcemaps excluded) -> ${path.relative(REPO_ROOT, TARGET_DIR)}/`,
);
