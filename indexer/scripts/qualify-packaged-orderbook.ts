// Exercise extracted desktop workers with their own Node, NATS, Chromium and
// Linux library paths. The bootstrap completion and token catalog are disposable.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { db, setDbPath } from "@artgod/shared/database";
import { MigrationRunner } from "@artgod/shared/migrations";
import {
    NFT111K_MAINNET_CONTRACT_ADDRESS as contract,
    NFT111K_EXTENSION_KEY,
} from "@artgod/shared/extensions/111k";
import { BOOTSTRAP_RUN_STATUS } from "@artgod/shared/bootstrap/pipeline";
import { COLLECTION_STATUS } from "@artgod/shared/types";
import { resolveProjectPath } from "@artgod/shared/utils/paths";
import {
    IsolatedNats,
    waitForFixture,
    stopFixtureChild,
} from "../tests/helpers/isolated-nats.js";

const [root, node, binary, work] = process.argv.slice(2).map((p) => resolve(p));
if (!work || !node || !root || !binary)
    throw Error(
        "Supply staged resources, Node, NATS binary and disposable output directory",
    );
await mkdir(work, { recursive: true });
const artifacts = await mkdtemp(join(work, "package-")),
    path = join(artifacts, "market.sqlite");
setDbPath(path);
await new MigrationRunner(join(root, "database/migrations")).runMigrations();
const portProbe = createServer();
await new Promise<void>((ready, fail) => {
    portProbe.once("error", fail);
    portProbe.listen(0, "127.0.0.1", ready);
});
const port = (portProbe.address() as { port: number }).port;
await new Promise<void>((done, fail) =>
    portProbe.close((e) => (e ? fail(e) : done())),
);
const broker = await IsolatedNats.start(
    binary,
    artifacts,
    join(artifacts, "broker"),
);
const log = await open(join(artifacts, "workers.log"), "w");
const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...parseEnv(
        await readFile(resolveProjectPath(".env.deploy.example"), "utf8"),
    ),
    ARTGOD_DB_PATH: path,
    CHAIN_ID: "1",
    ARTGOD_WORKSPACE_ROOT: root,
    BACKEND_HOST: "127.0.0.1",
    BACKEND_PORT: String(port),
    PUBLIC_APP_COLLECTION_REF: "public-fixture",
    COMMON_MEDIA_CACHE_DIR: join(artifacts, "media"),
    NATS_URL: broker.url,
    NATS_STREAM_PREFIX: "packaged-passive",
    OPENSEA_INTEGRATION_MODE: "enabled",
    OPENSEA_API_KEY: "",
    RPC_URL_LIST: JSON.stringify([{ url: "http://127.0.0.1:9", weight: 1 }]),
    INDEXER_METRICS_ENABLED: "false",
    INDEXER_APM_ENABLED: "false",
    BACKEND_METRICS_ENABLED: "false",
    BACKEND_APM_ENABLED: "false",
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
delete env.NODE_OPTIONS;
delete env.PLAYWRIGHT_BROWSERS_PATH;
const entries = [
    "backend/dist-desktop/server.mjs",
    ...[
        "opensea-reconcile-worker",
        "opensea-reconcile-scheduler-worker",
        "offchain-ingest-worker",
        "domain-worker",
        "dead-letter-worker",
    ].map((name) => "indexer/dist-desktop/" + name + ".mjs"),
];
const workers = entries.map((entry) =>
    spawn(node, [join(root, entry)], {
        cwd: root,
        env,
        stdio: ["ignore", log.fd, log.fd],
    }),
);
try {
    const collectionId = Number(
        db.raw
            .prepare(
                "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,bootstrap_anchor_block) VALUES(1,'public-fixture',?,'erc721',?,'contract_all_tokens',1)",
            )
            .run(contract, COLLECTION_STATUS.Live).lastInsertRowid,
    );
    db.raw
        .prepare(
            "INSERT INTO bootstrap_runs(chain_id,collection_id,request_slug,request_address,request_standard,metadata_mode,enumeration_mode,status,request_extension_key) VALUES(1,?,'public-fixture',?,'erc721','none','enumerable',?,?)",
        )
        .run(
            collectionId,
            contract,
            BOOTSTRAP_RUN_STATUS.Completed,
            NFT111K_EXTENSION_KEY,
        );
    await waitForFixture(
        async () => {
            const exited = workers.findIndex(
                (child) => child.exitCode !== null,
            );
            if (exited >= 0)
                throw Error(
                    entries[exited] +
                        " exited. " +
                        (
                            await readFile(
                                join(artifacts, "workers.log"),
                                "utf8",
                            )
                        ).slice(-1200),
                );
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
    const count = db.raw
        .prepare("SELECT count(*) FROM orderbook_routes")
        .pluck()
        .get();
    const winner = db.raw
        .prepare(
            `SELECT token_id,price FROM orderbook_routes WHERE side='sell' AND source_status='active'
        AND fillability_status='fillable' AND valid_from<=unixepoch() AND valid_until>unixepoch() ORDER BY LENGTH(price),price LIMIT 1`,
        )
        .get() as { token_id: string; price: string } | undefined;
    if (!winner) throw Error("Packaged read produced no eligible ask");
    db.raw
        .prepare(
            "INSERT OR IGNORE INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,?)",
        )
        .run(collectionId, contract, winner.token_id);
    const res = await fetch(
        `http://127.0.0.1:${port}/api/ethereum/public-fixture/${winner.token_id}/card`,
        { signal: AbortSignal.timeout(10000) },
    );
    const { token } = await res.json();
    if (
        !res.ok ||
        token?.listingRoute?.venue !== "vvv" ||
        token.listingPrice !== winner.price
    )
        throw Error("Packaged public price differs from settled VVV ask");
    console.log(
        JSON.stringify({
            deployment: root,
            venue: "live VVV",
            openSeaKey: false,
            fetchAttempts: db.raw
                .prepare(
                    "SELECT attempt FROM opensea_orderbook_runs WHERE status='completed'",
                )
                .pluck()
                .all(),
            priceableRoutes: count,
            price: token.listingPrice,
            route: token.listingRoute,
            tokenId: token.tokenId,
            workers: entries,
            artifacts,
        }),
    );
} finally {
    await Promise.all(workers.map((child) => stopFixtureChild(child)));
    await broker.stop();
    await log.close();
    db.raw.close();
}
