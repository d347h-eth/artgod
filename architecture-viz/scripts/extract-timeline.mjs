#!/usr/bin/env node
/**
 * Extracts a structured, zero-dead-air architectural timeline from real git
 * history on `main` starting at 2025-12-30 (skipping earlier scaffolding/PGlite)
 * through HEAD.
 *
 * Output protocol (schemaVersion: 1):
 *   - hypercastleDimensions read directly from shared/extensions/terraforms-structure.ts
 *   - static `catalog` (permanent motherboard bay layout, roles, ports, invariants, edges)
 *   - `milestones` pointing to exact frame indexes
 *   - ordered full-state `frames` for O(1) timeline scrubbing and stateful 3D diffing
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(VIZ_ROOT, "..");
const DATA_DIR = path.join(VIZ_ROOT, "data");
const WEB_PUBLIC_DATA_DIR = path.join(VIZ_ROOT, "web", "public", "data");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(WEB_PUBLIC_DATA_DIR, { recursive: true });

const START_COMMIT = "64c25c7f"; // 2025-12-31: SQLite foundation (skipping June 2025 PGlite/SDK scaffolding)
const FIRST_MERGE_SHA = "faa70b2b"; // 2026-04-14: first feature-branch merge on main

function git(args) {
    return execFileSync("git", args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
    });
}

// Single source of truth: read TERRAFORMS_LEVEL_DIMENSIONS directly from shared/extensions/terraforms-structure.ts
function readTerraformsLevelDimensions() {
    const filePath = path.join(
        REPO_ROOT,
        "shared/extensions/terraforms-structure.ts",
    );
    const src = fs.readFileSync(filePath, "utf8");
    const match = src.match(
        /TERRAFORMS_LEVEL_DIMENSIONS\s*=\s*\[([^\]]+)\]/s,
    );
    if (!match) {
        throw new Error(
            "Failed to read TERRAFORMS_LEVEL_DIMENSIONS from shared/extensions/terraforms-structure.ts",
        );
    }
    const dims = match[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(Number);
    if (dims.length !== 20 || dims.some((n) => !Number.isFinite(n))) {
        throw new Error(`Unexpected TERRAFORMS_LEVEL_DIMENSIONS: ${dims}`);
    }
    return dims;
}

const blobCache = new Map();
function readGitBlob(sha) {
    if (!sha || /^0+$/.test(sha)) return "";
    if (blobCache.has(sha)) return blobCache.get(sha);
    const res = spawnSync("git", ["cat-file", "-p", sha], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
    });
    const text = res.status === 0 ? res.stdout : "";
    blobCache.set(sha, text);
    return text;
}

function isTestPath(p) {
    const base = path.basename(p);
    return (
        base.includes(".test.") ||
        base.includes(".spec.") ||
        p.includes("/tests/") ||
        p.includes("/e2e/") ||
        p.includes("/testing/") ||
        base.endsWith("_test.rs") ||
        base === "tests.rs"
    );
}

const CODE_EXTS = new Set([
    ".ts",
    ".svelte",
    ".rs",
    ".sql",
    ".mjs",
    ".css",
    ".toml",
    ".yaml",
    ".yml",
    ".alloy",
]);

function isCodePath(p) {
    return CODE_EXTS.has(path.extname(p).toLowerCase());
}

// Parse contract queue count from indexer/src/domain/queues.ts at any historical commit
function parseQueuesCount(tree) {
    const sha = tree.get("indexer/src/domain/queues.ts");
    if (!sha) return 0;
    const text = readGitBlob(sha);
    const block = text.match(/QUEUE_NAMES\s*=\s*\{([\s\S]*?)\}\s*as\s+const/);
    if (block) {
        const entries = block[1].match(/^\s+\w+\s*:/gm) ?? [];
        return entries.length;
    }
    const fallback = text.match(/["'][a-z0-9-]+["']/g) ?? [];
    return Math.min(25, Math.max(0, new Set(fallback).size));
}

function parseHttpRoutesCount(tree) {
    const routesSha = tree.get("backend/src/http-routes.ts");
    if (routesSha) {
        const text = readGitBlob(routesSha);
        const obs =
            text.match(
                /\bregisterObserved(?:Get|Post|Put|Patch|Delete)\s*</g,
            ) ?? [];
        const direct =
            text.match(/\bapp\.(?:get|post|put|patch|delete)\s*(?:<|\()/g) ??
            [];
        return obs.length + direct.length;
    }
    // Pre-hexagonal backend registered routes directly in backend/src/index.ts or routes/*.ts
    let count = 0;
    for (const [p, sha] of tree.entries()) {
        if (
            p.startsWith("backend/src/") &&
            p.endsWith(".ts") &&
            !isTestPath(p) &&
            (p === "backend/src/index.ts" || p.includes("/routes/"))
        ) {
            const text = readGitBlob(sha);
            const m =
                text.match(
                    /\b(?:app|fastify|server)\.(?:get|post|put|patch|delete)\s*(?:<|\()/g,
                ) ?? [];
            count += m.length;
        }
    }
    return count;
}

function parseVersion(tree) {
    const sha = tree.get("package.json");
    if (!sha) return "0.0.0";
    try {
        return JSON.parse(readGitBlob(sha)).version ?? "0.0.0";
    } catch {
        return "0.0.0";
    }
}

function countTables(tree) {
    const tables = new Set();
    for (const [p, sha] of tree.entries()) {
        if (p.startsWith("database/migrations/") && p.endsWith(".sql")) {
            const sql = readGitBlob(sha);
            for (const m of sql.matchAll(
                /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z0-9_]+)[`"']?/gi,
            )) {
                tables.add(m[1].toLowerCase());
            }
        }
    }
    return tables.size;
}

function hasAny(tree, predicate) {
    for (const p of tree.keys()) {
        if (predicate(p)) return true;
    }
    return false;
}

function countMatching(tree, predicate) {
    let n = 0;
    for (const p of tree.keys()) {
        if (predicate(p)) n++;
    }
    return n;
}

// ============================================================================
// PERMANENT MOTHERBOARD CATALOG (Stable domain bays + real architectural roles)
// ============================================================================
const ZONES = [
    {
        id: "external",
        name: "Public External World",
        color: "#dad7cc",
        description: "Public RPC, marketplace APIs, and metadata gateways. Zero centralized ArtGod servers.",
    },
    {
        id: "bedrock",
        name: "Canonical Local Storage",
        color: "#718dbc",
        description: "Durable SQLite truth, local image cache, and the @artgod/shared contract substrate.",
    },
    {
        id: "bus",
        name: "NATS JetStream Spine",
        color: "#93d1de",
        description: "File-backed Workqueue stream (:42720, max_age=0) delivering wake-ups and bounded work.",
    },
    {
        id: "indexer",
        name: "Multi-Runtime Indexer",
        color: "#93d1de",
        description: "12 independent local Node.js workers with idempotent, at-least-once processing.",
    },
    {
        id: "extensions",
        name: "Bundled Extensions",
        color: "#f9a4cb",
        description: "Build-bundled, DB-activated collection extensions running on non-blocking side paths.",
    },
    {
        id: "backend",
        name: "Hexagonal Backend",
        color: "#f8fefe",
        description: "Fastify Ports & Adapters HTTP gateway (:42710) serving local read models and caches.",
    },
    {
        id: "surfaces",
        name: "User Surfaces & Telemetry",
        color: "#f6e518",
        description: "SvelteKit Userland + Isometric Blockspace, Desktop Admin, Hosted SSR, and Observability gantry.",
    },
    {
        id: "vault",
        name: "Rust Vault & Containment",
        color: "#ec7e15",
        description: "Air-gapped Rust supervisor, encrypted Ethereum keystore, native secret prompt, and stdin lease.",
    },
    {
        id: "trading",
        name: "Competitive Bidding Bot",
        color: "#f6e518",
        description: "Wallet-bound local bidding engine with immutable native mandate and restricted EIP-712 signer.",
    },
];

const COMPONENTS_CATALOG = {
    // External Public World (West perimeter edge connectors)
    "ext-rpc": {
        id: "ext-rpc",
        label: "Ethereum JSON-RPC & WS",
        shortLabel: "ETH RPC/WS",
        zone: "external",
        port: "8545 / 8546",
        bay: [-10.8, 0.55, -4.2],
        archetype: "edge_connector",
        color: "#93d1de",
        role: "Operator-selected EVM chain head & historical log/state ingress.",
        invariants: [
            "No centralized ArtGod RPC proxy; endpoints are operator-owned.",
            "Weighted multi-endpoint pool with resilience & budget gating.",
        ],
    },
    "ext-metadata": {
        id: "ext-metadata",
        label: "Metadata HTTP & IPFS",
        shortLabel: "HTTP / IPFS",
        zone: "external",
        port: "HTTP / IPFS",
        bay: [-10.8, 0.55, -1.4],
        archetype: "edge_connector",
        color: "#dad7cc",
        role: "Token URI payloads and canonical image media sources.",
        invariants: [
            "Normalized token_metadata remains canonical source of truth.",
            "Resilience fetch harness with retries and token-bucket throttling.",
        ],
    },
    "ext-opensea": {
        id: "ext-opensea",
        label: "OpenSea REST & Stream",
        shortLabel: "OPENSEA",
        zone: "external",
        port: "HTTPS / WSS",
        bay: [-10.8, 0.55, 1.5],
        archetype: "edge_connector",
        color: "#f6e518",
        role: "Optional capability-gated marketplace snapshots, live streams, and offer venue.",
        invariants: [
            "Optional in local desktop composition (auto / enabled / disabled).",
            "Stream events are wake-up hints; REST snapshots supply authority.",
        ],
    },
    "ext-vvv": {
        id: "ext-vvv",
        label: "VVV 111K Listings API",
        shortLabel: "VVV 111K",
        zone: "external",
        port: "HTTPS",
        bay: [-10.8, 0.55, 4.3],
        archetype: "edge_connector",
        color: "#f9a4cb",
        role: "Direct ETH listing venue feeding into the shared durable orderbook pipeline.",
        invariants: [
            "Settles through the same canonical order state as OpenSea.",
            "Powers passive multi-venue 111K market coverage.",
        ],
    },

    // Bedrock & Substrate
    "shared-core": {
        id: "shared-core",
        label: "@artgod/shared Substrate",
        shortLabel: "SHARED CORE",
        zone: "bedrock",
        port: "workspace:*",
        bay: [-1.0, 0.25, -0.4],
        archetype: "chassis",
        color: "#718dbc",
        role: "Shared TypeScript domain contracts, read models, RPC resilience, config manifest, and trading math.",
        invariants: [
            "Owns semantic vocabulary, SQLite connection policy, and route contracts.",
            "Zero runtime duplication across backend, indexer, trading, and frontend.",
        ],
    },
    "db-sqlite": {
        id: "db-sqlite",
        label: "SQLite Canonical Core",
        shortLabel: "SQLITE CORE",
        zone: "bedrock",
        port: "WAL / FS",
        bay: [1.35, 0.55, 0.0],
        archetype: "sqlite_monolith",
        color: "#718dbc",
        role: "Single local source of truth for blocks, transfers, fills, metadata, orders, bootstrap DAG, and trading jobs.",
        invariants: [
            "WAL mode + foreign_keys=ON + BEGIN IMMEDIATE write retry policy.",
            "SQLite—not JetStream—owns durable pipeline state and recovery cursors.",
        ],
    },
    "db-media": {
        id: "db-media",
        label: "Local Token Image Cache",
        shortLabel: "IMAGE CACHE",
        zone: "bedrock",
        port: "Sharp / FS",
        bay: [1.35, 0.55, 4.4],
        archetype: "media_vault",
        color: "#dad7cc",
        role: "Resized local canonical token image cache built via Sharp/libvips.",
        invariants: [
            "Non-blocking bootstrap side lane; never delays collection liveness.",
            "Separate from extension renderer artifacts.",
        ],
    },

    // Circulatory Bus
    "nats-broker": {
        id: "nats-broker",
        label: "NATS JetStream Spine",
        shortLabel: "NATS (:42720)",
        zone: "bus",
        port: "127.0.0.1:42720",
        bay: [-1.45, 0.62, 0.0],
        archetype: "nats_spine",
        color: "#93d1de",
        role: "File-backed Workqueue stream carrying wake-ups, bounded jobs, and gap-repair lanes.",
        invariants: [
            "max_age=0 so valid pending work survives machine downtime.",
            "Startup store-preservation maintenance protects unacknowledged jobs.",
        ],
    },

    // Indexer Engine (12 Worker Silicon Dies in permanent West district bays)
    "idx-scheduler": {
        id: "idx-scheduler",
        label: "scheduler-worker",
        shortLabel: "SCHEDULER",
        zone: "indexer",
        port: "42741",
        bay: [-7.1, 0.5, -4.4],
        archetype: "worker_die",
        color: "#93d1de",
        role: "Watches chain heads via WebSocket + HTTP polling; sole publisher of realtime sync jobs.",
        invariants: ["Only scheduler-worker publishes events-sync-realtime jobs."],
    },
    "idx-sync": {
        id: "idx-sync",
        label: "sync-worker",
        shortLabel: "SYNC WORKER",
        zone: "indexer",
        port: "42742",
        bay: [-5.2, 0.5, -4.4],
        archetype: "worker_die",
        color: "#718dbc",
        role: "Fetches blocks/logs/receipts, decodes transfers & fills, runs perpetual bounded gap repair.",
        invariants: [
            "Atomically commits blocks, transfers, fills, and downstream outbox rows.",
            "Continuously repairs live collection coverage from HEAD through bootstrap anchor.",
        ],
    },
    "idx-reorg": {
        id: "idx-reorg",
        label: "reorg-worker",
        shortLabel: "REORG",
        zone: "indexer",
        port: "42743",
        bay: [-7.1, 0.5, -2.2],
        archetype: "worker_die",
        color: "#ec7e15",
        role: "Verifies delayed block hashes, proves canonical ancestors, and rolls back orphaned blocks atomically.",
        invariants: [
            "Durable pending hash checks survive downtime and trigger bounded canonical resync.",
        ],
    },
    "idx-bootstrap": {
        id: "idx-bootstrap",
        label: "bootstrap-worker",
        shortLabel: "BOOTSTRAP DAG",
        zone: "indexer",
        port: "42747",
        bay: [-5.2, 0.5, -2.2],
        archetype: "worker_die",
        color: "#dad7cc",
        role: "Durable step scheduler: anchor -> enumeration -> metadata -> ownership -> backfill -> collection_live.",
        invariants: [
            "Progress-observed local leases prevent silent stalls.",
            "Side lanes (image cache, OpenSea, extensions) never block liveness.",
        ],
    },
    "idx-domain": {
        id: "idx-domain",
        label: "domain-worker",
        shortLabel: "DOMAIN CORE",
        zone: "indexer",
        port: "42744",
        bay: [-5.2, 0.5, 0.2],
        archetype: "worker_die",
        color: "#f8fefe",
        role: "Materializes canonical orders, async Seaport validation, metadata backlog, activities, and outbox.",
        invariants: [
            "Separates protocol fillability_status from marketplace source_status.",
            "Drains maker continuations and validation demand from SQLite durably.",
        ],
    },
    "idx-ext": {
        id: "idx-ext",
        label: "collection-extension-worker",
        shortLabel: "EXT WORKER",
        zone: "indexer",
        port: "42752",
        bay: [-7.1, 0.5, 0.2],
        archetype: "worker_die",
        color: "#f9a4cb",
        role: "Executes collection-specific artifact refresh and derived trait enrichment.",
        invariants: [
            "Strictly non-blocking side path; extension failures never block canonical metadata.",
        ],
    },
    "idx-offchain": {
        id: "idx-offchain",
        label: "offchain-ingest-worker",
        shortLabel: "OFFCHAIN",
        zone: "indexer",
        port: "42745",
        bay: [-5.2, 0.5, 2.5],
        archetype: "worker_die",
        color: "#f6e518",
        role: "Normalizes raw OpenSea and VVV observations into canonical order jobs.",
        invariants: [
            "Honors per-collection stream ingestion pause gates.",
        ],
    },
    "idx-os-stream": {
        id: "idx-os-stream",
        label: "opensea-stream-worker",
        shortLabel: "OS STREAM",
        zone: "indexer",
        port: "42746",
        bay: [-7.1, 0.5, 2.5],
        archetype: "worker_die",
        color: "#f6e518",
        role: "Maintains live per-collection OpenSea WebSocket subscriptions.",
        invariants: ["Capability-gated by OPENSEA_INTEGRATION_MODE and API key."],
    },
    "idx-os-boot": {
        id: "idx-os-boot",
        label: "opensea-bootstrap-worker",
        shortLabel: "OS BOOT",
        zone: "indexer",
        port: "42749",
        bay: [-7.1, 0.5, 4.6],
        archetype: "worker_die",
        color: "#93d1de",
        role: "Performs initial full OpenSea orderbook snapshot to establish offchain readiness.",
        invariants: ["OpenSea readiness is independent from onchain collection liveness."],
    },
    "idx-os-reconcile": {
        id: "idx-os-reconcile",
        label: "opensea-reconcile-worker",
        shortLabel: "RECONCILE",
        zone: "indexer",
        port: "42750",
        bay: [-5.2, 0.5, 4.6],
        archetype: "worker_die",
        color: "#f9a4cb",
        role: "Runs periodic full-venue orderbook reconciliation for OpenSea and VVV 111K listings.",
        invariants: ["Marks locally active-but-missing venue orders source_status=inactive."],
    },
    "idx-os-sched": {
        id: "idx-os-sched",
        label: "opensea-reconcile-scheduler",
        shortLabel: "REC SCHED",
        zone: "indexer",
        port: "42751",
        bay: [-3.4, 0.5, 4.6],
        archetype: "worker_die",
        color: "#93d1de",
        role: "Schedules periodic venue reconciliation and immediate stale-market refreshes on startup.",
        invariants: ["Prevents stale local orderbooks after offline desktop intervals."],
    },
    "idx-dlq": {
        id: "idx-dlq",
        label: "dead-letter-worker",
        shortLabel: "DEAD LETTER",
        zone: "indexer",
        port: "42748",
        bay: [-3.4, 0.5, -4.4],
        archetype: "worker_die",
        color: "#ec7e15",
        role: "Consumes exhausted or poisoned jobs for durable diagnostic visibility.",
        invariants: ["Separates unrecoverable failures from live queue throughput."],
    },

    // Bundled Extensions (North-West Pavilion)
    "ext-terraforms": {
        id: "ext-terraforms",
        label: "Terraforms Extension & Hypercastle",
        shortLabel: "TERRAFORMS",
        zone: "extensions",
        port: "bundled",
        bay: [-6.6, 0.65, -6.5],
        archetype: "hypercastle",
        color: "#f9a4cb",
        role: "First bundled extension: V2 renderer artifacts, Beacon events, and the contract-accurate 20-level Isometric Hypercastle (11,104 parcels).",
        invariants: [
            "20 level widths from TERRAFORMS_LEVEL_DIMENSIONS: [4,8,8,16,16,24,24,24,16,32,32,16,48,48,24,24,16,8,8,4].",
            "Build-bundled and DB-activated; never puts Terraforms literals into generic modules.",
        ],
    },
    "ext-111k": {
        id: "ext-111k",
        label: "111K Collection Extension",
        shortLabel: "111K EXT",
        zone: "extensions",
        port: "bundled",
        bay: [-3.7, 0.65, -6.5],
        archetype: "ext_crystal",
        color: "#f9a4cb",
        role: "Anchored mint-log & getTokenInfos inventory, derived trait catalogs, and VVV ETH listing support.",
        invariants: [
            "Verifies totalSupply checksum against exact anchor headers.",
            "Derived extension traits participate in standard facets without mutating token_metadata.",
        ],
    },

    // Hexagonal Fastify Backend (North-East Plateau)
    "be-routes": {
        id: "be-routes",
        label: "Hexagonal Backend Gateway",
        shortLabel: "BACKEND (:42710)",
        zone: "backend",
        port: "127.0.0.1:42710",
        bay: [5.4, 0.55, -3.9],
        archetype: "hex_backend",
        color: "#f8fefe",
        role: "Fastify Ports & Adapters HTTP boundary with Host/Origin/CSRF/deployment guards and OpenAPI contract.",
        invariants: [
            "Inbound HTTP adapters never call concrete SQLite or RPC adapters directly.",
            "Desktop binds strictly to numeric IPv4 loopback 127.0.0.1.",
        ],
    },
    "be-caches": {
        id: "be-caches",
        label: "Query & Blockspace Caches",
        shortLabel: "QUERY CACHE",
        zone: "backend",
        port: "in-memory",
        bay: [2.7, 0.55, -4.6],
        archetype: "cache_buffer",
        color: "#93d1de",
        role: "Bounded query cache, collection detail snapshots, and demand-loaded public blockspace caches.",
        invariants: [
            "Strictly derived from local read models; cache misses never mutate domain state.",
        ],
    },

    // Elevated User Surfaces & Rear Telemetry Gantry
    "ui-userland": {
        id: "ui-userland",
        label: "Desktop Userland + Blockspace",
        shortLabel: "USERLAND",
        zone: "surfaces",
        port: "localhost",
        bay: [3.5, 5.25, -2.9],
        archetype: "userland_deck",
        color: "#f6e518",
        role: "SvelteKit browser app: tokens, traits, realized prices, bid books, sandboxed previews, and Isometric Blockspace Explorer.",
        invariants: [
            "Unprivileged browser surface with zero Tauri IPC bridge and zero private-key access.",
            "Blockspace shows 32x32 isometric levels with deployment (❀) and anchor (⫯) markers.",
        ],
    },
    "ui-hosted": {
        id: "ui-hosted",
        label: "Hosted Read-Only SSR + Caddy",
        shortLabel: "HOSTED WEB",
        zone: "surfaces",
        port: "42700 / 443",
        bay: [-0.2, 5.15, -5.0],
        archetype: "hosted_deck",
        color: "#93d1de",
        role: "Optional operator-hosted read-only SvelteKit SSR deployment for published collections.",
        invariants: [
            "Same local stack with write/admin routes removed; never a centralized control plane.",
        ],
    },
    "ui-admin": {
        id: "ui-admin",
        label: "Desktop Admin (Tauri WebView)",
        shortLabel: "ADMIN UI",
        zone: "surfaces",
        port: "Tauri IPC",
        bay: [7.8, 4.75, -0.5],
        archetype: "admin_deck",
        color: "#f6e518",
        role: "Privileged native desktop control plane: Config, System, Wallets, Bots, Runtime Lifecycle console, System Tray.",
        invariants: [
            "Requests wallet actions over Tauri IPC but never sees passphrases or raw private keys.",
        ],
    },
    "obs-stack": {
        id: "obs-stack",
        label: "Local Observability Gantry",
        shortLabel: "OBSERVABILITY",
        zone: "surfaces",
        port: "42730–42753",
        bay: [-0.4, 6.2, -7.25],
        archetype: "obs_gantry",
        color: "#93d1de",
        role: "Optional local telemetry stack: Grafana, Prometheus, Loki, Tempo, Pyroscope, and Alloy.",
        invariants: [
            "All metrics/traces/profiles stay local on the operator's machine.",
        ],
    },

    // Southeast Fortified Security Enclave (Across Carved Moat)
    "rust-supervisor": {
        id: "rust-supervisor",
        label: "Rust Runtime Supervisor",
        shortLabel: "SUPERVISOR",
        zone: "vault",
        port: "Tauri Core",
        bay: [7.7, 0.35, 1.65],
        archetype: "rust_vault",
        color: "#ec7e15",
        role: "Orchestrates bundled NATS, backend, and indexer workers with fail-fast restart and binary integrity verification.",
        invariants: [
            "Verifies embedded SHA-256 integrity manifest of key-bearing runtime closure in release builds.",
            "Runs NATS store preservation before starting producers.",
        ],
    },
    "rust-keystore": {
        id: "rust-keystore",
        label: "Encrypted Keystore & Secret Prompt",
        shortLabel: "KEYSTORE VAULT",
        zone: "vault",
        port: "app-data / sidecar",
        bay: [7.7, 2.25, 1.65],
        archetype: "prompt_cube",
        color: "#f9a4cb",
        role: "Source-pinned eth-keystore (Geth scrypt N=2^18), Zeroizing buffers, and serialized dump-hardened native prompt sidecar.",
        invariants: [
            "Raw keys never touch WebView DOM, SQLite, .env, CLI args, or logs.",
            "Every bot start requires a fresh native passphrase prompt; zero session unlock cache.",
        ],
    },
    "rust-containment": {
        id: "rust-containment",
        label: "Secret-Envelope Stdin Bridge",
        shortLabel: "ENVELOPE v3",
        zone: "vault",
        port: "stdin lease",
        bay: [6.65, 2.65, 3.4],
        archetype: "secret_bridge",
        color: "#ec7e15",
        role: "Single-frame stdin secret handoff + live parent-liveness lease spanning the security moat.",
        invariants: [
            "Retained open stdin + OS parent containment kills bot fail-closed on parent death.",
            "Zeroizes complete frame before market bootstrap begins.",
        ],
    },
    "bot-engine": {
        id: "bot-engine",
        label: "Competitive Bidding Bot + Mandate Signer",
        shortLabel: "BIDDING BOT",
        zone: "trading",
        port: "42753 (opt)",
        bay: [5.6, 0.35, 5.15],
        archetype: "bidding_bot",
        color: "#f6e518",
        role: "Wallet-bound local competitive bidder with immutable native mandate and restricted EIP-712 Seaport 1.6 signer.",
        invariants: [
            "Enforces approved chain, collection ID, contract, OpenSea slug, per-NFT WETH ceiling, and quantity cap.",
            "Direct OpenSea snapshot & stream lanes; Userland mutations are untrusted proposals.",
        ],
    },
    "bot-sniping": {
        id: "bot-sniping",
        label: "Sniping Dock (Staged)",
        shortLabel: "SNIPING STUB",
        zone: "trading",
        port: "hidden",
        bay: [7.6, 0.35, 5.35],
        archetype: "dormant_dock",
        color: "#6b6663",
        role: "Retained containment recipient stub hidden from Admin UI (no active strategy).",
        invariants: ["Proves generic handoff/liveness containment path without exposing unimplemented UI."],
    },
};

const EDGES_CATALOG = {
    "e-rpc-sched": { id: "e-rpc-sched", from: "ext-rpc", to: "idx-scheduler", kind: "rpc", color: "#93d1de", label: "WS/HTTP chain heads" },
    "e-rpc-sync": { id: "e-rpc-sync", from: "ext-rpc", to: "idx-sync", kind: "rpc", color: "#93d1de", label: "Blocks, logs, receipts" },
    "e-rpc-boot": { id: "e-rpc-boot", from: "ext-rpc", to: "idx-bootstrap", kind: "rpc", color: "#93d1de", label: "Anchored enum & owners" },
    "e-meta-boot": { id: "e-meta-boot", from: "ext-metadata", to: "idx-bootstrap", kind: "media", color: "#dad7cc", label: "Token URI & images" },
    "e-meta-dom": { id: "e-meta-dom", from: "ext-metadata", to: "idx-domain", kind: "media", color: "#dad7cc", label: "Metadata refresh" },
    "e-os-stream": { id: "e-os-stream", from: "ext-opensea", to: "idx-os-stream", kind: "market", color: "#f6e518", label: "Live OpenSea events" },
    "e-os-boot": { id: "e-os-boot", from: "ext-opensea", to: "idx-os-boot", kind: "market", color: "#f6e518", label: "Full orderbook snapshot" },
    "e-os-rec": { id: "e-os-rec", from: "ext-opensea", to: "idx-os-reconcile", kind: "market", color: "#f6e518", label: "REST reconciliation" },
    "e-vvv-rec": { id: "e-vvv-rec", from: "ext-vvv", to: "idx-os-reconcile", kind: "market", color: "#f9a4cb", label: "111K ETH listings" },

    "e-sched-nats": { id: "e-sched-nats", from: "idx-scheduler", to: "nats-broker", kind: "queue", color: "#93d1de", label: "events-sync-realtime" },
    "e-sync-nats": { id: "e-sync-nats", from: "nats-broker", to: "idx-sync", kind: "queue", color: "#93d1de", label: "Sync & backfill jobs" },
    "e-boot-nats": { id: "e-boot-nats", from: "nats-broker", to: "idx-bootstrap", kind: "queue", color: "#93d1de", label: "Bootstrap wake-ups" },
    "e-dom-nats": { id: "e-dom-nats", from: "nats-broker", to: "idx-domain", kind: "queue", color: "#93d1de", label: "Orders/metadata/activity" },
    "e-off-nats": { id: "e-off-nats", from: "idx-offchain", to: "nats-broker", kind: "queue", color: "#93d1de", label: "Normalized order jobs" },
    "e-ext-nats": { id: "e-ext-nats", from: "nats-broker", to: "idx-ext", kind: "extension", color: "#f9a4cb", label: "Extension artifact jobs" },

    "e-nats-db": { id: "e-nats-db", from: "nats-broker", to: "db-sqlite", kind: "storage", color: "#718dbc", label: "Durable projection writes" },
    "e-db-media": { id: "e-db-media", from: "db-sqlite", to: "db-media", kind: "media", color: "#dad7cc", label: "Canonical image cache" },
    "e-tf-ext": { id: "e-tf-ext", from: "ext-terraforms", to: "idx-ext", kind: "extension", color: "#f9a4cb", label: "V2 artifacts & Beacon" },
    "e-111k-boot": { id: "e-111k-boot", from: "ext-111k", to: "idx-bootstrap", kind: "extension", color: "#f9a4cb", label: "Anchored mint inventory" },

    "e-db-be": { id: "e-db-be", from: "db-sqlite", to: "be-routes", kind: "storage", color: "#f8fefe", label: "Read models & transactions" },
    "e-be-cache": { id: "e-be-cache", from: "be-routes", to: "be-caches", kind: "cache", color: "#93d1de", label: "Query & blockspace cache" },
    "e-be-user": { id: "e-be-user", from: "be-routes", to: "ui-userland", kind: "http", color: "#93d1de", label: "Same-origin localhost HTTP" },
    "e-be-hosted": { id: "e-be-hosted", from: "be-routes", to: "ui-hosted", kind: "http", color: "#93d1de", label: "Read-only SSR contract" },

    "e-admin-sup": { id: "e-admin-sup", from: "ui-admin", to: "rust-supervisor", kind: "ipc", color: "#f6e518", label: "Privileged Tauri IPC" },
    "e-sup-vault": { id: "e-sup-vault", from: "rust-supervisor", to: "rust-keystore", kind: "secret", color: "#f9a4cb", label: "Native prompt & decrypt" },
    "e-vault-bot": { id: "e-vault-bot", from: "rust-keystore", to: "bot-engine", kind: "secret", color: "#ec7e15", label: "Secret-Envelope stdin lease" },
    "e-bot-db": { id: "e-bot-db", from: "bot-engine", to: "db-sqlite", kind: "bidding", color: "#f6e518", label: "Jobs & bid-book projection" },
    "e-bot-os": { id: "e-bot-os", from: "bot-engine", to: "ext-opensea", kind: "bidding", color: "#f6e518", label: "Signed Seaport 1.6 offers" },
};

// Evaluate full declarative snapshot from the exact file tree at a given commit
function evaluateTree(tree) {
    const prodByPkg = {
        indexer: 0,
        backend: 0,
        trading: 0,
        shared: 0,
        frontend: 0,
        "src-tauri": 0,
        database: 0,
        observability: 0,
    };
    let prodFiles = 0;
    let testFiles = 0;
    let migrations = 0;
    let useCases = 0;

    for (const p of tree.keys()) {
        if (p.startsWith("database/migrations/") && p.endsWith(".sql")) {
            migrations++;
        }
        if (
            p.startsWith("backend/src/application/use-cases/") &&
            p.endsWith(".ts") &&
            !isTestPath(p)
        ) {
            useCases++;
        }
        if (!isCodePath(p)) continue;
        const pkg = p.split("/")[0];
        if (isTestPath(p)) {
            testFiles++;
        } else {
            prodFiles++;
            if (pkg in prodByPkg) prodByPkg[pkg]++;
        }
    }

    const queues = parseQueuesCount(tree);
    const httpRoutes = parseHttpRoutesCount(tree);
    const version = parseVersion(tree);

    const components = {};
    const activate = (id, state) => {
        components[id] = { active: true, ...state };
    };

    // Shared substrate always present from Dec 31, 2025 onward
    activate("shared-core", {
        scale: Math.min(1.0, 0.35 + prodByPkg.shared / 320),
        files: prodByPkg.shared,
        variant: hasAny(tree, (p) => p === "config/settings.manifest.toml")
            ? "manifest"
            : "core",
        detail: `${prodByPkg.shared} shared modules`,
    });

    // SQLite Canonical Core
    if (migrations > 0 || hasAny(tree, (p) => p.includes("sqlite"))) {
        const hasMaintenance = tree.has(
            "indexer/src/runtime/sqlite-market-data-maintenance.ts",
        );
        activate("db-sqlite", {
            scale: Math.min(1.0, 0.2 + migrations / 92),
            count: migrations,
            files: prodByPkg.database,
            variant: hasMaintenance ? "wal_hardened" : "wal",
            detail: `${migrations} SQLite migrations`,
        });
    }

    // Local Token Image Cache
    if (hasAny(tree, (p) => p.includes("token-image-cache"))) {
        const hasServing = tree.has("shared/media/token-image-cache-paths.ts");
        activate("db-media", {
            scale: hasServing ? 1.0 : 0.7,
            variant: hasServing ? "static_served" : "bootstrap_lane",
            detail: hasServing
                ? "Sharp resized cache + backend static serving"
                : "Bootstrap image-cache side lane",
        });
    }

    // External Public World
    const hasWeightedRpc = hasAny(tree, (p) =>
        p.includes("weighted-rpc-transport"),
    );
    if (
        hasAny(
            tree,
            (p) =>
                p.startsWith("indexer/src/") || p.startsWith("shared/evm/"),
        )
    ) {
        activate("ext-rpc", {
            scale: hasWeightedRpc ? 1.0 : 0.65,
            variant: hasWeightedRpc ? "weighted_pool" : "single_rpc",
            detail: hasWeightedRpc
                ? "Weighted multi-endpoint RPC/WS resilience pool"
                : "JSON-RPC & WebSocket chain provider",
        });
    }
    if (
        hasAny(
            tree,
            (p) =>
                p.includes("metadata") &&
                (p.startsWith("indexer/src/") || p.startsWith("shared/media/")),
        )
    ) {
        activate("ext-metadata", {
            scale: hasAny(tree, (p) => p.includes("http-fetch-resilience"))
                ? 1.0
                : 0.7,
            variant: "http_ipfs",
            detail: "Token URI & IPFS metadata ingress",
        });
    }

    // NATS JetStream Spine
    if (
        queues > 0 ||
        hasAny(tree, (p) => p.includes("nats"))
    ) {
        const hasStoreRecovery = tree.has(
            "indexer/src/runtime/nats-job-stream-maintenance.ts",
        );
        activate("nats-broker", {
            scale: Math.min(1.0, 0.25 + queues / 22),
            count: Math.max(1, queues),
            variant: hasStoreRecovery ? "preserved_workqueue" : "workqueue",
            detail: `${Math.max(1, queues)} JetStream contract queues`,
        });
    }

    // 12 Indexer Workers
    const idxScaleBase = Math.min(1.0, 0.35 + prodByPkg.indexer / 420);
    if (
        tree.has("indexer/src/runtime/scheduler-worker.ts") ||
        tree.has("indexer/src/runtime/scheduler.ts")
    ) {
        activate("idx-scheduler", {
            scale: 0.65 + idxScaleBase * 0.35,
            variant: hasAny(tree, (p) => p.includes("sync-gap-scheduler"))
                ? "gap_aware"
                : "head_tracker",
            detail: "Realtime chain head tracker & scheduler",
        });
    }
    if (tree.has("indexer/src/runtime/sync-worker.ts")) {
        const hasGap = hasAny(tree, (p) =>
            p.includes("automatic-sync-executor"),
        );
        const hasFills = hasAny(tree, (p) =>
            p.startsWith("indexer/src/application/fills/"),
        );
        activate("idx-sync", {
            scale: 0.6 + (hasFills ? 0.2 : 0) + (hasGap ? 0.2 : 0),
            variant: hasGap
                ? "perpetual_gap_repair"
                : hasFills
                  ? "fill_decoding"
                  : "basic_sync",
            detail: hasGap
                ? "Transfers, fills, perpetual gap repair & outbox"
                : hasFills
                  ? "Transfers & multi-protocol fill decoding"
                  : "Block & transfer log sync",
        });
    }
    if (tree.has("indexer/src/runtime/reorg-worker.ts")) {
        const hasRecovery = hasAny(tree, (p) =>
            p.includes("reorg-recovery"),
        );
        activate("idx-reorg", {
            scale: hasRecovery ? 1.0 : 0.72,
            variant: hasRecovery ? "durable_recovery" : "basic_reorg",
            detail: hasRecovery
                ? "Delayed hash checks & atomic canonical resync"
                : "Block hash verification & rollback",
        });
    }
    if (tree.has("indexer/src/runtime/bootstrap-worker.ts")) {
        const hasDag = hasAny(tree, (p) =>
            p.includes("bootstrap-step-scheduler"),
        );
        activate("idx-bootstrap", {
            scale: hasDag ? 1.0 : 0.7,
            variant: hasDag ? "durable_dag" : "initial_bootstrap",
            detail: hasDag
                ? "Durable step DAG with progress-observed leases"
                : "Collection metadata & ownership bootstrap",
        });
    }
    if (tree.has("indexer/src/runtime/domain-worker.ts")) {
        const domainFiles = countMatching(
            tree,
            (p) =>
                (p.startsWith("indexer/src/application/orders/") ||
                    p.startsWith("indexer/src/application/metadata/") ||
                    p.startsWith("indexer/src/infra/domain/")) &&
                !isTestPath(p),
        );
        activate("idx-domain", {
            scale: Math.min(1.0, 0.55 + domainFiles / 55),
            files: domainFiles,
            variant: tree.has(
                "indexer/src/runtime/market-data-maintenance-loop.ts",
            )
                ? "orders_meta_maint"
                : "orders_meta",
            detail: `${domainFiles} domain projection & validation modules`,
        });
    }
    if (tree.has("indexer/src/runtime/collection-extension-worker.ts")) {
        activate("idx-ext", {
            scale: 0.9,
            variant: "side_lane",
            detail: "Non-blocking extension artifact & trait worker",
        });
    }
    if (tree.has("indexer/src/runtime/offchain-ingest-worker.ts")) {
        activate("idx-offchain", {
            scale: 0.85,
            variant: "normalizer",
            detail: "Offchain raw observation normalizer",
        });
    }
    if (tree.has("indexer/src/runtime/opensea-stream-worker.ts")) {
        activate("idx-os-stream", {
            scale: 0.9,
            variant: "stream",
            detail: "Live per-collection OpenSea WebSocket stream",
        });
        activate("ext-opensea", {
            scale: hasAny(tree, (p) => p.includes("opensea-api-resilience"))
                ? 1.0
                : 0.72,
            variant: "rest_and_stream",
            detail: "OpenSea REST orderbook & live stream API",
        });
    }
    if (tree.has("indexer/src/runtime/opensea-bootstrap-worker.ts")) {
        activate("idx-os-boot", {
            scale: 0.85,
            variant: "snapshot",
            detail: "Initial OpenSea full orderbook snapshot",
        });
    }
    if (tree.has("indexer/src/runtime/opensea-reconcile-worker.ts")) {
        const hasVvv = hasAny(tree, (p) => p.includes("vvv"));
        activate("idx-os-reconcile", {
            scale: hasVvv ? 1.0 : 0.82,
            variant: hasVvv ? "multi_venue_vvv" : "opensea_rest",
            detail: hasVvv
                ? "Multi-venue reconciliation (OpenSea + VVV 111K)"
                : "Periodic OpenSea REST orderbook reconciliation",
        });
        if (hasVvv) {
            activate("ext-vvv", {
                scale: 1.0,
                variant: "111k_listings",
                detail: "VVV 111K ETH listings venue endpoint",
            });
        }
    }
    if (tree.has("indexer/src/runtime/opensea-reconcile-scheduler-worker.ts")) {
        activate("idx-os-sched", {
            scale: 0.8,
            variant: "scheduler",
            detail: "Stale-market & periodic reconcile scheduler",
        });
    }
    if (tree.has("indexer/src/runtime/dead-letter-worker.ts")) {
        activate("idx-dlq", {
            scale: 0.85,
            variant: "dlq",
            detail: "Terminal job failure sink & diagnostics",
        });
    }

    // Bundled Extensions
    if (
        tree.has("shared/extensions/index.ts") ||
        tree.has("shared/extensions/terraforms.ts")
    ) {
        const hasHypercastle = tree.has(
            "shared/extensions/terraforms-structure.ts",
        );
        activate("ext-terraforms", {
            scale: hasHypercastle ? 1.0 : 0.55,
            count: hasHypercastle ? 20 : 6,
            variant: hasHypercastle ? "hypercastle_20" : "v2_artifacts",
            detail: hasHypercastle
                ? "20-level contract-accurate Hypercastle (11,104 parcels) + V2 artifacts"
                : "Terraforms V2 artifact renderer & sync watch specs",
        });
    }
    if (tree.has("shared/extensions/111k.ts")) {
        const hasTraits = tree.has("shared/extensions/111k-traits.ts");
        activate("ext-111k", {
            scale: hasTraits ? 1.0 : 0.72,
            variant: hasTraits ? "derived_traits" : "anchored_bootstrap",
            detail: hasTraits
                ? "Anchored mint inventory + derived trait catalogs"
                : "Anchored mint-log & getTokenInfos bootstrap",
        });
    }

    // Backend Gateway (evolves in-place from early Fastify -> Hexagonal Ports & Adapters!)
    if (prodByPkg.backend > 0) {
        const isHexagonal = tree.has("backend/src/http-routes.ts");
        activate("be-routes", {
            scale: Math.min(1.0, 0.35 + useCases / 85),
            count: Math.max(1, useCases || httpRoutes),
            files: prodByPkg.backend,
            variant: isHexagonal ? "hexagonal" : "monolith_api",
            detail: isHexagonal
                ? `Hexagonal Ports & Adapters · ${httpRoutes} routes · ${useCases} use cases`
                : `Early Fastify API · ${prodByPkg.backend} files`,
        });
    }
    if (hasAny(tree, (p) => p.startsWith("backend/src/infra/cache/"))) {
        const hasPublicBlockspace = hasAny(tree, (p) =>
            p.includes("public-blockspace-coverage"),
        );
        activate("be-caches", {
            scale: hasPublicBlockspace ? 1.0 : 0.68,
            variant: hasPublicBlockspace ? "query_and_blockspace" : "query_cache",
            detail: hasPublicBlockspace
                ? "Bounded query, collection detail & public blockspace caches"
                : "In-memory query & collection detail cache",
        });
    }

    // User Surfaces
    if (prodByPkg.frontend > 0) {
        const hasBlockspace = tree.has(
            "frontend/src/lib/components/BlockspaceIsometricGrid.svelte",
        );
        const hasBiddingUi = hasAny(tree, (p) =>
            p.includes("bidding-automation"),
        );
        activate("ui-userland", {
            scale: Math.min(1.0, 0.45 + prodByPkg.frontend / 320),
            files: prodByPkg.frontend,
            variant:
                hasBlockspace && hasBiddingUi
                    ? "blockspace_and_bidding"
                    : hasBlockspace
                      ? "blockspace"
                      : hasBiddingUi
                        ? "bidding"
                        : "browse",
            detail: hasBlockspace
                ? `SvelteKit Userland + Isometric Blockspace · ${prodByPkg.frontend} files`
                : `SvelteKit collection explorer · ${prodByPkg.frontend} files`,
        });
    }
    if (tree.has("Dockerfile.deploy") || tree.has("docker-compose.deploy.yml")) {
        const hasMulti = hasAny(tree, (p) => p.includes("public-web"));
        activate("ui-hosted", {
            scale: hasMulti ? 1.0 : 0.72,
            variant: hasMulti ? "multi_collection_ssr" : "single_collection_ssr",
            detail: hasMulti
                ? "Multi-collection read-only SvelteKit SSR + Caddy edge"
                : "Single-collection read-only SSR deploy stack",
        });
    }
    if (
        tree.has("src-tauri/src/runtime/supervisor.rs") ||
        hasAny(tree, (p) => p.startsWith("frontend/src/lib/admin/"))
    ) {
        const hasWalletAdmin = hasAny(tree, (p) =>
            p.startsWith("frontend/src/lib/admin/wallets/"),
        );
        activate("ui-admin", {
            scale: hasWalletAdmin ? 1.0 : 0.68,
            variant: hasWalletAdmin ? "full_control_plane" : "runtime_shell",
            detail: hasWalletAdmin
                ? "Tauri Admin: Config, System, Wallets, Bots & Tray"
                : "Tauri desktop runtime console & tray",
        });
    }

    // Local Observability Gantry (pods light up progressively: Loki -> Prometheus -> Tempo/Pyroscope -> Deployed!)
    const hasLoki = hasAny(tree, (p) => p.startsWith("observability/loki/"));
    const hasProm = hasAny(tree, (p) =>
        p.startsWith("observability/prometheus/"),
    );
    const hasTempo = hasAny(tree, (p) => p.startsWith("observability/tempo/"));
    const hasDeployObs = hasAny(tree, (p) =>
        p.includes("deploy-prometheus"),
    );
    if (hasLoki || hasProm || hasTempo) {
        const podCount =
            (hasLoki ? 3 : 0) + (hasProm ? 1 : 0) + (hasTempo ? 2 : 0);
        activate("obs-stack", {
            scale: hasDeployObs ? 1.0 : 0.6 + (podCount / 6) * 0.35,
            count: podCount,
            variant: hasDeployObs
                ? "full_local_and_deploy"
                : hasTempo
                  ? "logs_metrics_apm"
                  : hasProm
                    ? "logs_metrics"
                    : "logs",
            detail: `${podCount} telemetry services (Grafana/Loki${hasProm ? "/Prometheus" : ""}${hasTempo ? "/Tempo/Pyroscope" : ""})`,
        });
    }

    // Southeast Armored Security Enclave (Rust Supervisor, Keystore + Prompt, Secret-Envelope v1->v2->v3, Bidding Bot)
    if (tree.has("src-tauri/src/runtime/supervisor.rs")) {
        const hasIntegrity = tree.has(
            "src-tauri/src/runtime/runtime_integrity.rs",
        );
        activate("rust-supervisor", {
            scale: hasIntegrity ? 1.0 : 0.72,
            files: prodByPkg["src-tauri"],
            variant: hasIntegrity ? "integrity_verified" : "supervisor",
            detail: hasIntegrity
                ? `Rust Supervisor + SHA-256 runtime integrity manifest (${prodByPkg["src-tauri"]} Rust files)`
                : `Rust desktop runtime supervisor (${prodByPkg["src-tauri"]} Rust files)`,
        });
    }
    if (hasAny(tree, (p) => p.startsWith("src-tauri/src/wallet/"))) {
        const hasHardenedPrompt = tree.has(
            "src-tauri/sidecars/artgod-secret-prompt/src/owner_liveness.rs",
        );
        const hasVendoredKeystore = hasAny(tree, (p) =>
            p.startsWith("src-tauri/vendor/eth-keystore/"),
        );
        activate("rust-keystore", {
            scale: hasHardenedPrompt ? 1.0 : hasVendoredKeystore ? 0.88 : 0.72,
            variant: hasHardenedPrompt
                ? "hardened_scrypt_liveness"
                : hasVendoredKeystore
                  ? "scrypt_2_18"
                  : "keystore_prompt",
            detail: hasHardenedPrompt
                ? "eth-keystore (scrypt N=2^18) + dump-hardened owner-liveness prompt sidecar"
                : "Encrypted Ethereum keystore + native secret-prompt sidecar",
        });
    }
    if (tree.has("trading/src/runtime/secret-envelope.ts")) {
        const hasV3 = tree.has(
            "trading/src/runtime/fixtures/secret-envelope-v3.json",
        );
        const hasV2 = tree.has(
            "trading/src/runtime/fixtures/secret-envelope-v2.json",
        );
        const hasParentContain = tree.has(
            "src-tauri/crates/artgod-sensitive-process/src/lib.rs",
        );
        const envVer = hasV3 ? "v3" : hasV2 ? "v2" : "v1";
        activate("rust-containment", {
            scale: hasV3 ? 1.0 : hasV2 ? 0.84 : 0.65,
            variant: hasParentContain ? `${envVer}_contained` : envVer,
            detail: hasParentContain
                ? `secret-envelope ${envVer} stdin lease + OS parent containment`
                : `secret-envelope ${envVer} single-frame stdin handoff`,
        });
    }
    if (tree.has("trading/src/runtime/bidding-bot-runtime.ts")) {
        const hasMandate = tree.has(
            "trading/src/runtime/trading-signing-authority.ts",
        );
        const hasFullRuntime = tree.has(
            "trading/src/runtime/bidding-runtime.ts",
        );
        activate("bot-engine", {
            scale: Math.min(1.0, 0.55 + prodByPkg.trading / 80),
            files: prodByPkg.trading,
            variant: hasMandate
                ? "mandate_restricted"
                : hasFullRuntime
                  ? "live_bidder"
                  : "boot_harness",
            detail: hasMandate
                ? `Competitive Bidding Bot + Mandate-Restricted EIP-712 Signer (${prodByPkg.trading} files)`
                : hasFullRuntime
                  ? `Competitive Bidding Engine (${prodByPkg.trading} files)`
                  : "Wallet-bound bidding bot bootstrap",
        });
    }
    if (tree.has("trading/src/runtime/sniping-bot-runtime.ts")) {
        activate("bot-sniping", {
            scale: 0.85,
            variant: "staged_dormant",
            detail: "Staged sniping containment stub (hidden from UI)",
        });
    }

    // Active edges (only when both endpoints exist)
    const edges = [];
    for (const edge of Object.values(EDGES_CATALOG)) {
        if (components[edge.from] && components[edge.to]) {
            edges.push(edge.id);
        }
    }

    const activeWorkers = Object.keys(components).filter((id) =>
        id.startsWith("idx-"),
    ).length;
    const activeExtensions =
        (components["ext-terraforms"] ? 1 : 0) +
        (components["ext-111k"] ? 1 : 0);

    return {
        version,
        metrics: {
            prodFiles,
            testFiles,
            migrations,
            queues,
            workers: activeWorkers,
            httpRoutes,
            useCases,
            extensions: activeExtensions,
        },
        components,
        edges,
    };
}

function diffSnapshots(prev, curr) {
    if (!prev) {
        return {
            changedIds: Object.keys(curr.components),
            structural: true,
            metricJump: true,
        };
    }
    const changedIds = [];
    let structural = false;

    const allIds = new Set([
        ...Object.keys(prev.components),
        ...Object.keys(curr.components),
    ]);
    for (const id of allIds) {
        const a = prev.components[id];
        const b = curr.components[id];
        if (!a && b) {
            changedIds.push(id);
            structural = true;
        } else if (a && !b) {
            changedIds.push(id);
            structural = true;
        } else if (a && b) {
            if (a.variant !== b.variant) {
                changedIds.push(id);
                structural = true;
            } else if ((b.count ?? 0) !== (a.count ?? 0)) {
                const delta = Math.abs((b.count ?? 0) - (a.count ?? 0));
                if (
                    id === "nats-broker" ||
                    delta >= 2 ||
                    (id === "be-routes" && delta >= 3)
                ) {
                    changedIds.push(id);
                }
            } else if (Math.abs((b.scale ?? 0) - (a.scale ?? 0)) >= 0.08) {
                changedIds.push(id);
            }
        }
    }

    const edgeChanged =
        prev.edges.length !== curr.edges.length ||
        prev.edges.some((e, i) => e !== curr.edges[i]);
    if (edgeChanged) structural = true;

    const dm = curr.metrics.migrations - prev.metrics.migrations;
    const dq = curr.metrics.queues - prev.metrics.queues;
    const du = curr.metrics.useCases - prev.metrics.useCases;
    const dr = curr.metrics.httpRoutes - prev.metrics.httpRoutes;

    const metricJump =
        dm >= 2 ||
        Math.abs(dq) >= 1 ||
        du >= 3 ||
        dr >= 4;

    if (dm >= 2 && !changedIds.includes("db-sqlite")) changedIds.push("db-sqlite");
    if (dq !== 0 && !changedIds.includes("nats-broker"))
        changedIds.push("nats-broker");
    if ((du >= 3 || dr >= 4) && !changedIds.includes("be-routes"))
        changedIds.push("be-routes");

    return { changedIds, structural, metricJump };
}

function cleanCommitTitle(subject) {
    return subject
        .replace(/^Merge branch '([^']+)'(?:\s+into\s+\S+)?$/, (_, b) =>
            b
                .replace(/^(feature|fix|docs|audit|codex)\//, "")
                .replace(/[-_]/g, " "),
        )
        .replace(/^Merge pull request #\d+ from \S+\s*/, "")
        .trim();
}

// ============================================================================
// RUN SINGLE-PASS VIRTUAL TREE EXTRACTION ACROSS `main`
// ============================================================================
const t0 = Date.now();
const hypercastleDimensions = readTerraformsLevelDimensions();

// Seed virtual file tree right before START_COMMIT
const virtualTree = new Map();
const initialTreeRaw = git(["ls-tree", "-r", `${START_COMMIT}^`]);
for (const line of initialTreeRaw.split("\n")) {
    if (!line) continue;
    const [meta, filePath] = line.split("\t");
    const parts = meta.split(" ");
    const blobSha = parts[2];
    if (filePath && blobSha) {
        virtualTree.set(filePath, blobSha);
    }
}

// Stream all first-parent commits from START_COMMIT..main in one git invocation
const logRaw = git([
    "log",
    "--first-parent",
    "--reverse",
    "--raw",
    "--no-renames",
    "--format=COMMIT|%H|%P|%cs|%s",
    `${START_COMMIT}^..main`,
]);

const parsedCommits = [];
let currentCommit = null;
for (const line of logRaw.split("\n")) {
    if (!line) continue;
    if (line.startsWith("COMMIT|")) {
        const [, sha, parentsStr, date, ...subjParts] = line.split("|");
        const parents = parentsStr.trim().split(" ").filter(Boolean);
        currentCommit = {
            sha,
            shortSha: sha.slice(0, 8),
            date,
            subject: subjParts.join("|"),
            isMerge: parents.length > 1,
            changes: [],
        };
        parsedCommits.push(currentCommit);
    } else if (line.startsWith(":") && currentCommit) {
        // :oldMode newMode oldSha newSha status\tpath
        const tabIdx = line.indexOf("\t");
        if (tabIdx < 0) continue;
        const meta = line.slice(1, tabIdx).trim().split(/\s+/);
        const filePath = line.slice(tabIdx + 1);
        const newSha = meta[3];
        const status = meta[4];
        currentCommit.changes.push({ status, filePath, newSha });
    }
}

let inMergeEra = false;
const rawFrames = [];
let lastEmittedSnap = null;
let pendingReleaseTag = null;
let lastVersionSeen = null;

for (let i = 0; i < parsedCommits.length; i++) {
    const c = parsedCommits[i];
    if (c.sha.startsWith(FIRST_MERGE_SHA)) inMergeEra = true;

    for (const ch of c.changes) {
        if (ch.status === "D") {
            virtualTree.delete(ch.filePath);
        } else {
            virtualTree.set(ch.filePath, ch.newSha);
        }
    }

    const snap = evaluateTree(virtualTree);
    const isFirst = i === 0;
    const isLast = i === parsedCommits.length - 1;

    // Track public alpha release tags cleanly without emitting empty bump frames
    if (
        snap.version !== lastVersionSeen &&
        /^0\.[1-9]\.\d+-alpha(\.\d+)?$/.test(snap.version)
    ) {
        pendingReleaseTag = `v${snap.version}`;
        lastVersionSeen = snap.version;
    }

    // Ignore pure version bumps / chore commits unless first/last
    const isBumpOnly =
        !c.isMerge &&
        /^(bump to|v\d+\.\d+|0\.\d+\.\d+|chore:|docs:|ci:|cargo fmt)/i.test(
            c.subject,
        );

    const diff = diffSnapshots(lastEmittedSnap, snap);

    let keep = false;
    if (isFirst) {
        keep = true;
    } else if (isLast && diff.changedIds.length > 0) {
        keep = true;
    } else if (!inMergeEra) {
        // Pre-merge era: keep genuine structural steps and notable metric milestones
        keep =
            !isBumpOnly &&
            diff.changedIds.length > 0 &&
            (diff.structural || diff.metricJump);
    } else {
        // Merge era: keep merge commits with real structural/metric delta, plus rare direct structural commits
        if (c.isMerge) {
            keep =
                diff.changedIds.length > 0 &&
                (diff.structural || diff.metricJump);
        } else {
            keep = !isBumpOnly && diff.changedIds.length > 0 && diff.structural;
        }
    }

    if (keep) {
        const frameIdx = rawFrames.length;
        rawFrames.push({
            index: frameIdx,
            sha: c.sha,
            shortSha: c.shortSha,
            date: c.date,
            subject: c.subject,
            title: isFirst
                ? "SQLite canonical core foundation"
                : cleanCommitTitle(c.subject),
            isMerge: c.isMerge,
            era: inMergeEra ? "merge" : "foundation",
            version: snap.version,
            releaseTag: pendingReleaseTag,
            changedIds: diff.changedIds,
            metrics: snap.metrics,
            components: snap.components,
            edges: snap.edges,
        });
        pendingReleaseTag = null;
        lastEmittedSnap = snap;
    }
}

// Compute exact SQLite table count on the final frame + backfill firstSeenFrame per component
const finalTableCount = countTables(virtualTree);
if (rawFrames.length > 0) {
    rawFrames[rawFrames.length - 1].metrics.tables = finalTableCount;
}

const firstSeenFrame = {};
for (const frame of rawFrames) {
    for (const id of Object.keys(frame.components)) {
        if (firstSeenFrame[id] === undefined) {
            firstSeenFrame[id] = frame.index;
        }
    }
}
for (const comp of Object.values(COMPONENTS_CATALOG)) {
    comp.firstSeenFrame = firstSeenFrame[comp.id] ?? 0;
}

// Build curated Milestones anchored dynamically to real extracted frame indices
const milestoneFinders = [
    {
        id: "ms-genesis",
        label: "SQLite Genesis",
        find: (f) => f.index === 0,
    },
    {
        id: "ms-nats-sync",
        label: "NATS + Sync Core",
        find: (f) => Boolean(f.components["nats-broker"] && f.components["idx-sync"]),
    },
    {
        id: "ms-offchain",
        label: "OpenSea Stream",
        find: (f) => Boolean(f.components["idx-os-stream"]),
    },
    {
        id: "ms-observability",
        label: "Observability",
        find: (f) => Boolean(f.components["obs-stack"]),
    },
    {
        id: "ms-hexagonal",
        label: "Hexagonal Backend",
        find: (f) => f.components["be-routes"]?.variant === "hexagonal",
    },
    {
        id: "ms-desktop",
        label: "Rust Supervisor",
        find: (f) => Boolean(f.components["rust-supervisor"]),
    },
    {
        id: "ms-terraforms",
        label: "Terraforms Ext",
        find: (f) => Boolean(f.components["ext-terraforms"]),
    },
    {
        id: "ms-vault",
        label: "Wallet Vault",
        find: (f) => Boolean(f.components["rust-keystore"]),
    },
    {
        id: "ms-bidding",
        label: "Bidding Bot",
        find: (f) => f.components["bot-engine"]?.variant === "live_bidder",
    },
    {
        id: "ms-hypercastle",
        label: "Blockspace & Hypercastle",
        find: (f) => f.components["ext-terraforms"]?.variant === "hypercastle_20",
    },
    {
        id: "ms-envelope-v3",
        label: "Envelope v3 & Mandate",
        find: (f) =>
            f.components["rust-containment"]?.variant?.startsWith("v3") &&
            f.components["bot-engine"]?.variant === "mandate_restricted",
    },
    {
        id: "ms-111k-vvv",
        label: "111K + VVV",
        find: (f) => Boolean(f.components["ext-vvv"]),
    },
    {
        id: "ms-now",
        label: `v${rawFrames[rawFrames.length - 1].version} Now`,
        find: (f) => f.index === rawFrames.length - 1,
    },
];

const milestones = [];
const usedFrameIdx = new Set();
for (const mf of milestoneFinders) {
    const found = rawFrames.find(mf.find);
    if (found && !usedFrameIdx.has(found.index)) {
        usedFrameIdx.add(found.index);
        found.milestoneId = mf.id;
        milestones.push({
            id: mf.id,
            label: mf.label,
            frameIndex: found.index,
            date: found.date,
            shortSha: found.shortSha,
        });
    }
}

const timeline = {
    schemaVersion: 1,
    project: {
        name: "ArtGod",
        version: rawFrames[rawFrames.length - 1]?.version ?? "0.1.3-alpha",
        license: "AGPL-3.0-only",
        dateStart: rawFrames[0]?.date ?? "2025-12-31",
        dateEnd: rawFrames[rawFrames.length - 1]?.date ?? "2026-12-11",
        totalCommitsScanned: parsedCommits.length,
        frameCount: rawFrames.length,
        finalTableCount,
    },
    hypercastleDimensions,
    catalog: {
        zones: ZONES,
        components: COMPONENTS_CATALOG,
        edges: EDGES_CATALOG,
    },
    milestones,
    frames: rawFrames,
};

const jsonStr = JSON.stringify(timeline);
const outData = path.join(DATA_DIR, "timeline.json");
const outWeb = path.join(WEB_PUBLIC_DATA_DIR, "timeline.json");
fs.writeFileSync(outData, JSON.stringify(timeline, null, 2) + "\n", "utf8");
fs.writeFileSync(outWeb, jsonStr, "utf8");

console.log(
    `Extracted ${rawFrames.length} structural frames from ${parsedCommits.length} first-parent commits in ${Date.now() - t0}ms`,
);
console.log(
    `Output: data/timeline.json + web/public/data/timeline.json (${(jsonStr.length / 1024).toFixed(1)} KB compact)`,
);
console.log(`Hypercastle dimensions (${hypercastleDimensions.length} levels): [${hypercastleDimensions.join(", ")}]`);
console.log("Milestones:");
for (const ms of milestones) {
    console.log(
        `  [#${String(ms.frameIndex).padStart(3, " ")}] ${ms.date} ${ms.shortSha}  ${ms.label}`,
    );
}
