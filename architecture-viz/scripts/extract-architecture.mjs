#!/usr/bin/env node
/**
 * Extracts live structural metrics, modules, queues, migrations, runtimes,
 * trust boundaries, and data flows directly from the ArtGod repository.
 * Outputs architecture-viz/data/architecture.json.
 */

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(VIZ_ROOT, "..");
const DATA_DIR = path.join(VIZ_ROOT, "data");

fs.mkdirSync(DATA_DIR, { recursive: true });

const SOURCE_EXTENSIONS = new Set([
    ".ts",
    ".tsx",
    ".js",
    ".mjs",
    ".cjs",
    ".svelte",
    ".rs",
    ".sql",
    ".css",
    ".toml",
    ".yaml",
    ".yml",
    ".json",
    ".sh",
]);

const IGNORED_DIRS = new Set([
    "node_modules",
    ".git",
    "dist",
    "dist-desktop",
    "dist-desktop-local",
    "build",
    "build-web",
    "dist-userland",
    ".svelte-kit",
    "target",
    "target-local",
    "tmp",
    "architecture-viz",
    "orderbook-browser",
    ".cache",
]);

function walkFiles(dir, predicate = null) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    const stack = [dir];
    while (stack.length > 0) {
        const current = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(full);
            } else if (entry.isFile()) {
                if (!predicate || predicate(full, entry.name)) {
                    out.push(full);
                }
            }
        }
    }
    return out.sort();
}

function countLines(filePath) {
    try {
        const buf = fs.readFileSync(filePath, "utf8");
        if (buf.length === 0) return 0;
        let lines = 1;
        for (let i = 0; i < buf.length; i++) {
            if (buf.charCodeAt(i) === 10) lines++;
        }
        return lines;
    } catch {
        return 0;
    }
}

function isTestFile(filePath) {
    const base = path.basename(filePath);
    return (
        base.includes(".test.") ||
        base.includes(".spec.") ||
        filePath.includes("/tests/") ||
        filePath.includes("/e2e/") ||
        filePath.includes("/testing/") ||
        base.endsWith("_test.rs") ||
        base === "tests.rs"
    );
}

function measureDir(relDir, allowedExts = SOURCE_EXTENSIONS) {
    const abs = path.join(REPO_ROOT, relDir);
    const files = walkFiles(abs, (full) =>
        allowedExts.has(path.extname(full).toLowerCase()),
    );
    let prodFiles = 0;
    let testFiles = 0;
    let prodLines = 0;
    let testLines = 0;
    for (const f of files) {
        const lines = countLines(f);
        if (isTestFile(f)) {
            testFiles++;
            testLines += lines;
        } else {
            prodFiles++;
            prodLines += lines;
        }
    }
    return {
        path: relDir,
        totalFiles: files.length,
        prodFiles,
        testFiles,
        totalLines: prodLines + testLines,
        prodLines,
        testLines,
    };
}

function safeGit(cmd, fallback = "") {
    try {
        return execSync(cmd, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
    } catch {
        return fallback;
    }
}

function extractMigrations() {
    const migDir = path.join(REPO_ROOT, "database/migrations");
    const files = walkFiles(migDir, (f) => f.endsWith(".sql"));
    const tableSet = new Set();
    const indexSet = new Set();
    for (const f of files) {
        const sql = fs.readFileSync(f, "utf8");
        for (const m of sql.matchAll(
            /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z0-9_]+)[`"']?/gi,
        )) {
            tableSet.add(m[1].toLowerCase());
        }
        for (const m of sql.matchAll(
            /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z0-9_]+)[`"']?/gi,
        )) {
            indexSet.add(m[1].toLowerCase());
        }
    }
    return {
        count: files.length,
        tables: [...tableSet].sort(),
        tableCount: tableSet.size,
        indexCount: indexSet.size,
        latestMigration: files.length > 0 ? path.basename(files[files.length - 1]) : "",
    };
}

function extractQueues() {
    const queueFile = path.join(REPO_ROOT, "indexer/src/domain/queues.ts");
    const bootstrapJobs = fs.readFileSync(
        path.join(REPO_ROOT, "shared/bootstrap/jobs.ts"),
        "utf8",
    );
    const openseaJobs = fs.readFileSync(
        path.join(REPO_ROOT, "shared/offchain/opensea-jobs.ts"),
        "utf8",
    );
    const imageJobs = fs.readFileSync(
        path.join(REPO_ROOT, "shared/media/token-image-cache-jobs.ts"),
        "utf8",
    );
    const resolvedConstants = {};
    for (const src of [bootstrapJobs, openseaJobs, imageJobs]) {
        for (const m of src.matchAll(/(\w+)\s*:\s*["']([^"']+)["']/g)) {
            resolvedConstants[m[1]] = m[2];
        }
        for (const m of src.matchAll(
            /export\s+const\s+(\w+)\s*=\s*["']([^"']+)["']/g,
        )) {
            resolvedConstants[m[1]] = m[2];
        }
    }
    const content = fs.readFileSync(queueFile, "utf8");
    const queues = [];
    for (const m of content.matchAll(/^\s+(\w+):\s+([^,\n]+),/gm)) {
        const key = m[1];
        let val = m[2].trim();
        if (val.startsWith('"') || val.startsWith("'")) {
            val = val.slice(1, -1);
        } else {
            const prop = val.includes(".") ? val.split(".").pop() : val;
            val = resolvedConstants[prop] ?? val;
        }
        queues.push({ key, name: val });
    }
    return queues;
}

function extractUseCases() {
    const ucRoot = path.join(REPO_ROOT, "backend/src/application/use-cases");
    const groups = {};
    if (fs.existsSync(ucRoot)) {
        for (const entry of fs.readdirSync(ucRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const files = walkFiles(
                path.join(ucRoot, entry.name),
                (f) => f.endsWith(".ts") && !isTestFile(f),
            );
            groups[entry.name] = files.map((f) => path.basename(f, ".ts"));
        }
    }
    const totalFiles = Object.values(groups).reduce((a, b) => a + b.length, 0);
    return { groups, totalFiles };
}

function extractSharedSubsystems() {
    const sharedRoot = path.join(REPO_ROOT, "shared");
    const out = {};
    for (const entry of fs.readdirSync(sharedRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name)) continue;
        const m = measureDir(path.join("shared", entry.name), new Set([".ts", ".json"]));
        if (m.totalFiles > 0) {
            out[entry.name] = m;
        }
    }
    return out;
}

function extractHttpRoutesCount() {
    const routesPath = path.join(REPO_ROOT, "backend/src/http-routes.ts");
    const content = fs.readFileSync(routesPath, "utf8");
    const observed =
        content.match(/\bregisterObserved(?:Get|Post|Put|Patch|Delete)\s*</g) ??
        [];
    const direct =
        content.match(/\bapp\.(?:get|post|put|patch|delete)\s*(?:<|\()/g) ?? [];
    return observed.length + direct.length;
}

const rootPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
);

const codeExts = new Set([".ts", ".svelte", ".rs", ".sql", ".mjs", ".css"]);

const packages = {
    "src-tauri": measureDir("src-tauri", new Set([".rs", ".toml", ".json"])),
    indexer: measureDir("indexer", codeExts),
    backend: measureDir("backend", codeExts),
    trading: measureDir("trading", codeExts),
    shared: measureDir("shared", codeExts),
    frontend: measureDir("frontend", codeExts),
    database: measureDir("database", new Set([".sql", ".ts"])),
    observability: measureDir("observability", new Set([".yaml", ".yml", ".json", ".alloy"])),
    scripts: measureDir("scripts", new Set([".mjs", ".ts", ".sh"])),
    docs: measureDir("docs", new Set([".md", ".yaml"])),
};

const migrations = extractMigrations();
const queues = extractQueues();
const useCases = extractUseCases();
const sharedSubsystems = extractSharedSubsystems();
const httpRouteCount = extractHttpRoutesCount();

const commitCount = Number(safeGit("git rev-list --count HEAD", "0"));
const firstCommitDate = safeGit("git log --reverse --format=%cs | head -n 1", "2025-06-26");
const latestCommitDate = safeGit("git log -n 1 --format=%cs", "2026-12-11");
const headShort = safeGit("git rev-parse --short HEAD", "unknown");

const totalProdFiles = Object.entries(packages)
    .filter(([k]) => k !== "docs")
    .reduce((acc, [, v]) => acc + v.prodFiles, 0);
const totalProdLines = Object.entries(packages)
    .filter(([k]) => k !== "docs")
    .reduce((acc, [, v]) => acc + v.prodLines, 0);
const totalTestFiles = Object.entries(packages)
    .filter(([k]) => k !== "docs")
    .reduce((acc, [, v]) => acc + v.testFiles, 0);
const totalTestLines = Object.entries(packages)
    .filter(([k]) => k !== "docs")
    .reduce((acc, [, v]) => acc + v.testLines, 0);

// Complete canonical architectural graph for 3D sculptural rendering.
const architecture = {
    meta: {
        project: "ArtGod",
        version: rootPkg.version,
        license: rootPkg.license,
        headCommit: headShort,
        commitCount,
        firstCommitDate,
        latestCommitDate,
        totalProdFiles,
        totalProdLines,
        totalTestFiles,
        totalTestLines,
        httpRouteCount,
        migrationCount: migrations.count,
        tableCount: migrations.tableCount,
        queueCount: queues.length,
        workerRuntimeCount: 12,
        portRange: "427xx",
        ethos: "Local-first sovereign NFT indexing, market data, and competitive bidding platform rebuilt from scratch with zero centralized servers.",
    },
    palette: {
        bg: "#292726",
        cyan: "#93d1de",
        blue: "#718dbc",
        pink: "#f9a4cb",
        sand: "#dad7cc",
        ice: "#f8fefe",
        yellow: "#f6e518",
        orange: "#ec7e15",
    },
    packages,
    migrations,
    queues,
    useCases,
    sharedSubsystems,
    zones: [
        {
            id: "external",
            name: "Public External World",
            role: "Public chain & marketplace inputs (zero ArtGod central servers)",
            color: "sand",
            nodes: [
                { id: "ext-rpc", label: "Ethereum JSON-RPC & WS", detail: "Weighted multi-endpoint pool + resilience harness", port: "8545/8546" },
                { id: "ext-opensea", label: "OpenSea REST & Stream", detail: "Optional capability-gated orderbook & live stream", port: "HTTPS/WSS" },
                { id: "ext-vvv", label: "VVV 111K Listings API", detail: "Direct ETH listings endpoint into shared orderbook", port: "HTTPS" },
                { id: "ext-metadata", label: "Metadata HTTP & IPFS", detail: "Token URI & image media sources", port: "HTTP/IPFS" },
            ],
        },
        {
            id: "bedrock",
            name: "Canonical Local Storage",
            role: "Durable SQLite truth, local image cache, and shared contract lattice",
            color: "blue",
            nodes: [
                { id: "db-sqlite", label: "SQLite Canonical Core", detail: `${migrations.count} append-only migrations, ${migrations.tableCount} tables, WAL + BEGIN IMMEDIATE`, metrics: packages.database },
                { id: "db-media", label: "Local Token Image Cache", detail: "Sharp/libvips resized canonical token media", port: "FS" },
                { id: "shared-core", label: "@artgod/shared Substrate", detail: `${packages.shared.prodFiles} prod modules: read models, RPC resilience, config manifest, trading math`, metrics: packages.shared },
            ],
        },
        {
            id: "bus",
            name: "NATS JetStream Circulatory Bus",
            role: "File-backed Workqueue stream (max_age=0) carrying wake-ups and bounded work",
            color: "cyan",
            nodes: [
                { id: "nats-broker", label: "NATS JetStream (:42720)", detail: `${queues.length} contract queues + main/gap_repair dual lanes`, port: "42720" },
            ],
        },
        {
            id: "indexer",
            name: "Multi-Runtime Indexer Engine",
            role: "12 independent local Node.js workers with idempotent at-least-once processing",
            color: "cyan",
            nodes: [
                { id: "idx-scheduler", label: "scheduler-worker", group: "onchain", port: "42741", detail: "Chain head watcher (WS+HTTP), sole realtime publisher" },
                { id: "idx-sync", label: "sync-worker", group: "onchain", port: "42742", detail: "Transfer/fill/cancel decoder, perpetual bounded gap repair, atomic outbox" },
                { id: "idx-reorg", label: "reorg-worker", group: "onchain", port: "42743", detail: "Delayed hash checks, ancestor proof, atomic orphan rollback" },
                { id: "idx-bootstrap", label: "bootstrap-worker", group: "bootstrap", port: "42747", detail: "Durable step DAG (anchor->enum->meta->owner->backfill->live + side lanes)" },
                { id: "idx-domain", label: "domain-worker", group: "domain", port: "42744", detail: "Canonical orders + Seaport validation, metadata backlog, activities, outbox" },
                { id: "idx-offchain", label: "offchain-ingest-worker", group: "offchain", port: "42745", detail: "Normalizes OpenSea/VVV raw observations to canonical order jobs" },
                { id: "idx-os-stream", label: "opensea-stream-worker", group: "offchain", port: "42746", detail: "Per-collection live OpenSea stream subscriptions" },
                { id: "idx-os-boot", label: "opensea-bootstrap-worker", group: "offchain", port: "42749", detail: "Initial full orderbook snapshot readiness" },
                { id: "idx-os-reconcile", label: "opensea-reconcile-worker", group: "offchain", port: "42750", detail: "Periodic OpenSea & VVV venue orderbook reconciliation" },
                { id: "idx-os-sched", label: "opensea-reconcile-scheduler", group: "offchain", port: "42751", detail: "Schedules stale-market & periodic venue fetches" },
                { id: "idx-ext", label: "collection-extension-worker", group: "extension", port: "42752", detail: "Non-blocking extension artifact & derived trait enrichment" },
                { id: "idx-dlq", label: "dead-letter-worker", group: "recovery", port: "42748", detail: "Terminal failure sink & diagnostic logging" },
            ],
        },
        {
            id: "extensions",
            name: "Bundled Collection Extensions",
            role: "Build-bundled, DB-activated side paths (never mutate canonical core)",
            color: "pink",
            nodes: [
                { id: "ext-terraforms", label: "Terraforms Extension", detail: "V2 renderer artifacts, Beacon events, 20-level Isometric Hypercastle (11,104 parcels)" },
                { id: "ext-111k", label: "111K Extension", detail: "Anchored mint-log inventory, derived trait catalogs, VVV ETH listings" },
            ],
        },
        {
            id: "backend",
            name: "Hexagonal Fastify Backend",
            role: "Ports & Adapters API gateway over local read models and caches",
            color: "ice",
            nodes: [
                { id: "be-routes", label: "HTTP Routes & Guards (:42710)", detail: `${httpRouteCount} registered routes, Host/Origin/CSRF & deployment scope guards`, port: "42710" },
                { id: "be-usecases", label: "Application Use Cases", detail: `${useCases.totalFiles} use-case modules across ${Object.keys(useCases.groups).length} domains`, metrics: packages.backend },
                { id: "be-caches", label: "Query & Blockspace Caches", detail: "Bounded in-memory query cache, collection detail & public blockspace caches" },
            ],
        },
        {
            id: "vault",
            name: "Rust Tauri Shell & Armored Wallet Vault",
            role: "Fail-fast desktop supervisor, Foundry/Geth keystore custody, native secret prompt",
            color: "orange",
            nodes: [
                { id: "rust-supervisor", label: "Rust Runtime Supervisor", detail: "Orchestrates NATS, backend, indexer, NATS store-preservation & binary integrity manifest", metrics: packages["src-tauri"] },
                { id: "rust-keystore", label: "Encrypted Keystore Vault", detail: "Source-pinned eth-keystore (scrypt N=2^18), k256 + Alloy, Zeroizing buffers" },
                { id: "rust-prompt", label: "Native Secret-Prompt Sidecar", detail: "Serialized dump-hardened native dialog; raw keys never touch WebView or SQLite" },
                { id: "rust-containment", label: "Parent-Containment & Envelope v3", detail: "Single-frame stdin handoff + live parent-liveness lease (fail-closed on EOF)" },
            ],
        },
        {
            id: "trading",
            name: "Competitive Bidding Bot Runtime",
            role: "Wallet-bound local bot with immutable native mandate & restricted EIP-712 signer",
            color: "yellow",
            nodes: [
                { id: "bot-engine", label: "Bidding Bot Engine (:42753)", detail: `${packages.trading.prodFiles} prod modules: token/trait/collection jobs, hot refresh, command reconciliation`, port: "42753", metrics: packages.trading },
                { id: "bot-signer", label: "Mandate-Restricted Signer", detail: "Pins Seaport 1.6, OpenSea Conduit, SignedZone, per-NFT WETH ceiling & quantity cap" },
                { id: "bot-sniping", label: "Sniping Dock (Staged)", detail: "Retained containment recipient stub, hidden from Admin UI" },
            ],
        },
        {
            id: "surfaces",
            name: "User Surfaces & Telemetry Halo",
            role: "Admin control plane, Userland explorer, Hosted Read-Only SSR, optional Observability",
            color: "yellow",
            nodes: [
                { id: "ui-admin", label: "Desktop Admin (Tauri WebView)", detail: "Privileged Tauri IPC: Config, System, Wallets, Bots, Runtime Console, System Tray" },
                { id: "ui-userland", label: "Desktop Userland (SvelteKit)", detail: "Collections, Tokens, Traits, Bid Books, Price Tiers, Sandboxed Previews, Isometric Blockspace", metrics: packages.frontend },
                { id: "ui-hosted", label: "Hosted Read-Only SSR + Caddy", detail: "Optional narrow public single/multi-collection browse surface" },
                { id: "obs-stack", label: "Local Observability Halo", detail: "Grafana (:42735), Prometheus (:42734), Loki (:42730), Tempo (:42731), Pyroscope (:42733), Alloy (:42736)", port: "42730-42753" },
            ],
        },
    ],
    edges: [
        // External ingress
        { from: "ext-rpc", to: "idx-scheduler", kind: "rpc", label: "WS/HTTP chain heads" },
        { from: "ext-rpc", to: "idx-sync", kind: "rpc", label: "Blocks, logs, receipts" },
        { from: "ext-rpc", to: "idx-bootstrap", kind: "rpc", label: "Anchored enum & owners" },
        { from: "ext-rpc", to: "idx-reorg", kind: "rpc", label: "Ancestor hash proof" },
        { from: "ext-rpc", to: "be-usecases", kind: "rpc", label: "ENS & live tokenURI" },
        { from: "ext-rpc", to: "bot-engine", kind: "rpc", label: "WETH balance & allowance" },
        { from: "ext-metadata", to: "idx-bootstrap", kind: "media", label: "Token metadata & images" },
        { from: "ext-metadata", to: "idx-domain", kind: "media", label: "Metadata refresh" },
        { from: "ext-opensea", to: "idx-os-stream", kind: "market", label: "Live order events" },
        { from: "ext-opensea", to: "idx-os-boot", kind: "market", label: "Orderbook snapshot" },
        { from: "ext-opensea", to: "idx-os-reconcile", kind: "market", label: "Venue reconciliation" },
        { from: "ext-vvv", to: "idx-os-reconcile", kind: "market", label: "111K ETH listings" },
        { from: "ext-opensea", to: "bot-engine", kind: "bidding", label: "Authoritative snapshots & stream hints" },
        { from: "bot-signer", to: "ext-opensea", kind: "bidding", label: "Signed Seaport 1.6 offers & cancels" },

        // NATS Circulatory Bus
        { from: "idx-scheduler", to: "nats-broker", kind: "queue", label: "events-sync-realtime" },
        { from: "nats-broker", to: "idx-sync", kind: "queue", label: "sync & backfill jobs" },
        { from: "nats-broker", to: "idx-bootstrap", kind: "queue", label: "bootstrap wake-ups" },
        { from: "nats-broker", to: "idx-domain", kind: "queue", label: "orders/metadata/activity" },
        { from: "nats-broker", to: "idx-offchain", kind: "queue", label: "offchain-orders-raw" },
        { from: "idx-os-stream", to: "nats-broker", kind: "queue", label: "raw stream events" },
        { from: "idx-os-boot", to: "nats-broker", kind: "queue", label: "raw snapshot records" },
        { from: "idx-offchain", to: "nats-broker", kind: "queue", label: "canonical order jobs" },
        { from: "nats-broker", to: "idx-ext", kind: "extension", label: "collection-extension-artifacts" },
        { from: "nats-broker", to: "idx-dlq", kind: "recovery", label: "dead-letter" },
        { from: "be-usecases", to: "nats-broker", kind: "queue", label: "bootstrap & trading wakes" },
        { from: "nats-broker", to: "bot-engine", kind: "bidding", label: "command wake signal" },

        // SQLite Durable Truth
        { from: "idx-sync", to: "db-sqlite", kind: "storage", label: "blocks, transfers, fills, outbox" },
        { from: "idx-reorg", to: "db-sqlite", kind: "storage", label: "hash checks & rollback" },
        { from: "idx-bootstrap", to: "db-sqlite", kind: "storage", label: "durable DAG runs & steps" },
        { from: "idx-domain", to: "db-sqlite", kind: "storage", label: "canonical orders, metadata, activities" },
        { from: "idx-ext", to: "db-sqlite", kind: "extension", label: "extension artifacts & traits" },
        { from: "bot-engine", to: "db-sqlite", kind: "storage", label: "jobs, commands, bid-book projection" },
        { from: "be-usecases", to: "db-sqlite", kind: "storage", label: "read models & mutations" },
        { from: "idx-bootstrap", to: "db-media", kind: "media", label: "resized image cache" },
        { from: "be-usecases", to: "db-media", kind: "media", label: "cached media serve" },

        // Extensions side paths
        { from: "ext-terraforms", to: "idx-ext", kind: "extension", label: "V2 artifacts & Beacon hooks" },
        { from: "ext-111k", to: "idx-bootstrap", kind: "extension", label: "anchored mint inventory" },
        { from: "ext-terraforms", to: "be-usecases", kind: "extension", label: "read-time media overrides" },

        // Armored Rust Vault & Secret Boundary
        { from: "ui-admin", to: "rust-supervisor", kind: "ipc", label: "Tauri IPC commands (zero secrets)" },
        { from: "rust-supervisor", to: "rust-prompt", kind: "secret", label: "serialized native prompt" },
        { from: "rust-supervisor", to: "rust-keystore", kind: "secret", label: "scrypt decrypt -> Zeroizing" },
        { from: "rust-containment", to: "bot-signer", kind: "secret", label: "single-frame secret-envelope v3 + stdin liveness lease" },
        { from: "rust-supervisor", to: "nats-broker", kind: "supervision", label: "store preservation + launch" },
        { from: "rust-supervisor", to: "be-routes", kind: "supervision", label: "fail-fast supervision" },

        // Userland & Frontend
        { from: "ui-userland", to: "be-routes", kind: "http", label: "same-origin localhost HTTP + CSRF" },
        { from: "ui-hosted", to: "be-routes", kind: "http", label: "read-only backend contract" },
        { from: "be-usecases", to: "be-caches", kind: "cache", label: "query & blockspace caches" },
    ],
};

const outPath = path.join(DATA_DIR, "architecture.json");
fs.writeFileSync(outPath, JSON.stringify(architecture, null, 2) + "\n", "utf8");

console.log(`Wrote ${path.relative(REPO_ROOT, outPath)}`);
console.log(
    `ArtGod v${architecture.meta.version} | ${commitCount} commits (${firstCommitDate} -> ${latestCommitDate}) | ` +
        `${totalProdFiles} prod files (${totalProdLines.toLocaleString()} LOC) + ${totalTestFiles} test files (${totalTestLines.toLocaleString()} LOC)`,
);
console.log(
    `SQLite: ${migrations.count} migrations, ${migrations.tableCount} tables | ` +
        `NATS: ${queues.length} queues | Backend: ${httpRouteCount} routes, ${useCases.totalFiles} use-case files`,
);
