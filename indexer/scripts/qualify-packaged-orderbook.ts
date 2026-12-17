// The manual live check reads VVV's listings API. --offline starts the same
// sealed package with an unbound collection and no external work to process.
import { existsSync } from "node:fs";
import {
    mkdir,
    mkdtemp,
    readFile,
    realpath,
    writeFile,
} from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { json } from "node:stream/consumers";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { db, setDbPath } from "@artgod/shared/database";
import { MigrationRunner } from "@artgod/shared/migrations";
import {
    NFT111K_MAINNET_CHAIN_ID as chainId,
    NFT111K_MAINNET_CONTRACT_ADDRESS,
    NFT111K_EXTENSION_KEY,
} from "@artgod/shared/extensions/111k";
import { BOOTSTRAP_RUN_STATUS } from "@artgod/shared/bootstrap/pipeline";
import { COLLECTION_STATUS } from "@artgod/shared/types";
import type { TokenCard } from "@artgod/shared/types/browse";
import type { BrowserPairingChallenge } from "@artgod/shared/security/browser-session";
import { APP_DEPLOYMENT_MODE } from "@artgod/shared/config/deployment";
import { getSettingDefault } from "@artgod/shared/config/generated-settings-defaults";
import { OPENSEA_INTEGRATION_MODE } from "@artgod/shared/config/opensea-integration";
import { buildTokenCardPath } from "@artgod/shared/http/collection-routes";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { ORDERBOOK_VENUE } from "@artgod/shared/market-data/orders";
import {
    isRuntimeReadyLog,
    RUNTIME_READY_MESSAGE,
} from "@artgod/shared/runtime/readiness";
import { fixtureRoot } from "../../scripts/build/runtime-authority-fixture.mjs";
import {
    fixtureBrokerVersion,
    fixtureGatewayOptions,
    startInstalledFixture,
} from "../../scripts/security/installed-fixture.mjs";
import { waitForFixture } from "../tests/helpers/isolated-nats.js";

const { values, positionals } = parseArgs({
    options: { offline: { type: "boolean" } },
    allowPositionals: true,
});
const [root, node, binary, work] = positionals.map((p) => resolve(p));
if (!work || !node || !root || !binary || positionals.length !== 4)
    throw Error(
        "Supply staged resources, Node, NATS binary and disposable output under worktree tmp/ [--offline]",
    );
const tmp = join(fixtureRoot, "tmp");
if (work !== tmp && !work.startsWith(tmp + sep))
    throw Error("Use an output directory under worktree tmp/");
fixtureBrokerVersion(binary);
process.umask(0o077);
await mkdir(work, { recursive: true });
const artifacts = await mkdtemp(join(work, "package-"));
if (!(await realpath(artifacts)).startsWith((await realpath(tmp)) + sep))
    throw Error("Package artifacts must stay under worktree tmp/");
const path = join(artifacts, "market.sqlite");
const envFile = join(artifacts, "empty.env");
await writeFile(envFile, "", { flag: "wx" });
const collectionRef = "public-fixture";
const chainRef = "ethereum";
const contract = values.offline
    ? "0x1111111111111111111111111111111111111111"
    : NFT111K_MAINNET_CONTRACT_ADDRESS;
const env: Record<string, string> = {
    ARTGOD_DB_PATH: path,
    ARTGOD_ENV_FILE: envFile,
    TMPDIR: artifacts,
    SQLITE_TMPDIR: artifacts,
    CHAIN_ID: String(chainId),
    ARTGOD_WORKSPACE_ROOT: root,
    PUBLIC_APP_DEPLOYMENT_MODE: APP_DEPLOYMENT_MODE.PublicSingleCollection,
    PUBLIC_APP_CHAIN_REF: chainRef,
    PUBLIC_APP_COLLECTION_REF: collectionRef,
    COMMON_MEDIA_CACHE_DIR: join(artifacts, "media"),
    NATS_STREAM_PREFIX: "packaged-passive",
    OPENSEA_INTEGRATION_MODE: OPENSEA_INTEGRATION_MODE.Enabled,
    OPENSEA_API_KEY: "",
    RPC_URL_LIST: JSON.stringify([{ url: "http://127.0.0.1:9", weight: 1 }]),
    WETH_ADDRESS: getSettingDefault("WETH_ADDRESS"),
    SEAPORT_CONDUIT_CONTROLLER: getSettingDefault("SEAPORT_CONDUIT_CONTROLLER"),
    INDEXER_METRICS_ENABLED: "false",
    INDEXER_APM_ENABLED: "false",
    BACKEND_METRICS_ENABLED: "false",
    BACKEND_APM_ENABLED: "false",
    BIDDING_ENABLED: "false",
};
const appDir = resolve(root, "../../../../..");
if (existsSync(join(appDir, "AppRun"))) {
    env.APPDIR = appDir;
    env.LD_LIBRARY_PATH = [
        join(appDir, "usr/lib"),
        join(appDir, "usr/lib64"),
        join(appDir, "usr/lib/x86_64-linux-gnu"),
    ].join(":");
}

setDbPath(path);
await new MigrationRunner(join(root, "database/migrations")).runMigrations();
const collectionId = Number(
    db.raw
        .prepare(
            "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,bootstrap_anchor_block) VALUES(?,?,?,'erc721',?,'contract_all_tokens',1)",
        )
        .run(chainId, collectionRef, contract, COLLECTION_STATUS.Live)
        .lastInsertRowid,
);
if (!values.offline)
    db.raw
        .prepare(
            "INSERT INTO bootstrap_runs(chain_id,collection_id,request_slug,request_address,request_standard,metadata_mode,enumeration_mode,status,request_extension_key) VALUES(?,?,?,?,'erc721','none','enumerable',?,?)",
        )
        .run(
            chainId,
            collectionId,
            collectionRef,
            contract,
            BOOTSTRAP_RUN_STATUS.Completed,
            NFT111K_EXTENSION_KEY,
        );

const { child, next, command } = startInstalledFixture(artifacts, {
    directory: artifacts,
    nodeBinary: node,
    backendArtifact: join(root, "backend/dist-desktop/server.mjs"),
    maintenanceArtifact: join(
        root,
        "indexer/dist-desktop/nats-job-stream-maintenance.mjs",
    ),
    natsBinary: binary,
    chainId,
    streamPrefix: env.NATS_STREAM_PREFIX,
    environment: env,
    orderbookWorkers: true,
});

const { roles, routes, cookies, browser, scopes } = RUNTIME_SECURITY;

// Exercise the public route through the real HTTPS gateway and a read-only
// session. Neither admission replies nor cookies are written to test output.
async function readCard(
    status: { origin: string; rootCertificate: string },
    tokenRef: string,
) {
    const { origin } = status;
    const tls = fixtureGatewayOptions(status);
    async function call<T>(path: string, cookie?: string, body?: object) {
        const response = await new Promise<IncomingMessage>(
            (accept, reject) => {
                const req = request(
                    origin + path,
                    {
                        ...tls,
                        method: body ? "POST" : "GET",
                        headers: {
                            origin,
                            "content-type": "application/json",
                            ...(cookie && { cookie }),
                        },
                        signal: AbortSignal.timeout(10_000),
                    },
                    accept,
                );
                req.on("error", () => reject(Error("Gateway request failed")));
                req.end(body ? JSON.stringify(body) : undefined);
            },
        );
        if (response.statusCode !== 200) {
            response.resume();
            throw Error(
                `Gateway returned HTTP ${response.statusCode} on ${path}`,
            );
        }
        const data = await json(response).catch(() => {
            throw Error("Invalid gateway response");
        });
        return {
            data: data as T,
            cookies: response.headers["set-cookie"] ?? [],
        };
    }
    function requireCookie(headers: string[], name: string) {
        const pair = headers
            .find((value) => value.startsWith(name + "="))
            ?.split(";")[0];
        if (!pair) throw Error("Missing gateway cookie");
        return pair;
    }
    const pair = await call<BrowserPairingChallenge>(
        routes.pairing,
        undefined,
        {},
    );
    const admission = await command("admit", {
        challenge: pair.data.challenge,
        scopes: [scopes.catalogRead],
    });
    const ticket = new URLSearchParams(admission.ticketUrl.split("#")[1]).get(
        browser.ticketParameter,
    );
    if (!ticket) throw Error("Missing native admission ticket");
    const session = await call(
        routes.redeem,
        requireCookie(pair.cookies, cookies.pairing),
        { ticket },
    );
    const card = await call<{ token: TokenCard }>(
        buildTokenCardPath({ chainRef, collectionRef, tokenRef }),
        requireCookie(session.cookies, cookies.session),
    );
    return card.data.token;
}

try {
    const readyEvent = await next();
    if (readyEvent.event !== "ready")
        throw Error("Expected native fixture readiness");
    let { status } = readyEvent;
    const assertRunning = () => {
        if (child.exitCode !== null || child.signalCode !== null)
            throw Error(
                `Installed fixture exited. Inspect private logs in ${artifacts}`,
            );
    };
    const ready = [
        [
            roles.indexerOpenSeaReconcile,
            RUNTIME_READY_MESSAGE.OpenSeaReconcileWorker,
        ],
        [
            roles.indexerOpenSeaReconcileScheduler,
            RUNTIME_READY_MESSAGE.OpenSeaReconcileSchedulerWorker,
        ],
        [
            roles.indexerOffchainIngest,
            RUNTIME_READY_MESSAGE.OffchainIngestWorker,
        ],
        [roles.indexerDomain, RUNTIME_READY_MESSAGE.DomainWorker],
    ] as const;
    const workersReady = async () => {
        assertRunning();
        for (const [role, message] of ready) {
            const log = await readFile(
                join(artifacts, status.epoch, role + ".stdout.log"),
                "utf8",
            );
            if (
                !log
                    .split("\n")
                    .some((line) => isRuntimeReadyLog(line, message))
            )
                return false;
        }
        return true;
    };
    await waitForFixture(workersReady, "packaged orderbook worker startup");
    if (values.offline) {
        // Reopen the same JetStream store with fresh native credentials. A
        // clean first launch alone cannot detect stale consumer inboxes.
        const previousEpoch = status.epoch;
        status = await command("restart");
        if (status.epoch === previousEpoch)
            throw Error("Expected a fresh runtime identity on restart");
        await waitForFixture(workersReady, "packaged orderbook worker restart");
    }
    if (!values.offline)
        await waitForFixture(
            () => {
                assertRunning();
                const failed = db.raw
                    .prepare(
                        "SELECT error_message FROM opensea_orderbook_runs WHERE status='exhausted' LIMIT 1",
                    )
                    .pluck()
                    .get();
                if (failed) throw Error(String(failed));
                return (
                    !!db.raw
                        .prepare(
                            "SELECT 1 FROM opensea_orderbook_runs WHERE status='completed'",
                        )
                        .get() &&
                    !db.raw
                        .prepare(
                            "SELECT 1 FROM orderbook_changes WHERE settled_at IS NULL",
                        )
                        .get()
                );
            },
            "complete keyless packaged read",
            360000,
        );
    const winner = values.offline
        ? { token_id: "1", price: null }
        : (db.raw
              .prepare(
                  `SELECT token_id,price FROM orderbook_routes WHERE side='sell' AND source_status='active'
        AND fillability_status='fillable' AND valid_from<=unixepoch() AND valid_until>unixepoch() ORDER BY LENGTH(price),price LIMIT 1`,
              )
              .get() as { token_id: string; price: string } | undefined);
    if (!winner) throw Error("Packaged read produced no eligible ask");
    db.raw
        .prepare(
            "INSERT OR IGNORE INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(?,?,?,?)",
        )
        .run(chainId, collectionId, contract, winner.token_id);
    const token = await readCard(status, winner.token_id);
    if (
        values.offline &&
        db.raw.prepare("SELECT 1 FROM orderbook_markets").get()
    )
        throw Error("Offline fixture unexpectedly registered a market");
    if (
        token?.tokenId !== winner.token_id ||
        (!values.offline &&
            token.listingRoute?.venue !== ORDERBOOK_VENUE.Vvv) ||
        token.listingPrice !== winner.price
    )
        throw Error("Packaged token card differs from the expected ask");
    assertRunning();
    console.log(
        JSON.stringify({
            deployment: root,
            venue: values.offline ? "offline fixture" : "live VVV",
            openSeaKey: false,
            fetchAttempts: db.raw
                .prepare(
                    "SELECT attempt FROM opensea_orderbook_runs WHERE status='completed'",
                )
                .pluck()
                .all(),
            priceableRoutes: db.raw
                .prepare("SELECT count(*) FROM orderbook_routes")
                .pluck()
                .get(),
            price: token.listingPrice,
            route: token.listingRoute,
            tokenId: token.tokenId,
            workers: status.children.map(({ role }: { role: string }) => role),
            artifacts,
        }),
    );
} finally {
    child.stdin.end();
    db.raw.close();
}
