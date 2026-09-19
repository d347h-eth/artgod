import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    OPENSEA_INTEGRATION_MODE,
    OPENSEA_INTEGRATION_MODE_ENV,
} from "@artgod/shared/config/opensea-integration";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";

/** Fresh local fixture only. No wallet, chain RPC, or worker is started. */
const directory = path.resolve(process.argv[2] ?? "");
const root = path.resolve(import.meta.dirname, "../..");
if (
    !process.argv[2] ||
    !directory.startsWith(path.join(root, "tmp") + path.sep)
) {
    throw new Error("Supply a fresh fixture directory inside worktree tmp/");
}
mkdirSync(directory, { recursive: true });
const database = path.join(directory, "synthetic.sqlite");
if (existsSync(database))
    throw new Error(
        "Synthetic database already exists; choose a fresh fixture directory",
    );
const emptyEnv = path.join(directory, "empty.env");
writeFileSync(emptyEnv, "", { mode: 0o600 });
setDbPath(database);
await createMigrationRunner().runMigrations();
const collection = "security-fixture";
const inserted = db
    .prepare<
        [string, string]
    >("INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES (1,?,'0x1111111111111111111111111111111111111111','erc721','live','contract_all_tokens',?)")
    .run(collection, collection);
db.raw.close();
const manifest = {
    directory,
    database,
    collectionId: Number(inserted.lastInsertRowid),
    collectionSlug: collection,
    environment: {
        ARTGOD_WORKSPACE_ROOT: root,
        ARTGOD_ENV_FILE: emptyEnv,
        ARTGOD_DB_PATH: database,
        [RUNTIME_SECURITY.env.runtimeMode]: RUNTIME_SECURITY.modes.installed,
        RPC_URL_LIST: JSON.stringify([
            { url: "http://127.0.0.1:9", weight: 1 },
        ]),
        WETH_ADDRESS: "0x0000000000000000000000000000000000000002",
        CHAIN_ID: "1",
        [RUNTIME_SECURITY.env.natsUrl]: "tls://127.0.0.1:1",
        NATS_STREAM_PREFIX: "artgod-security-fixture",
        [OPENSEA_INTEGRATION_MODE_ENV]: OPENSEA_INTEGRATION_MODE.Disabled,
        BACKEND_METRICS_ENABLED: "false",
        BACKEND_APM_ENABLED: "false",
        BIDDING_ENABLED: "false",
    },
    mutation: {
        method: "PUT",
        path: `/api/ethereum/${collection}/bidding/jobs/collection`,
        body: {
            status: TRADING_JOB_STATUS.Paused,
            floorEth: "0.001",
            ceilingEth: "0.002",
            deltaEth: "0.0001",
            quantity: 1,
        },
        scope: RUNTIME_SECURITY.scopes.biddingConfigure,
        operationHeader: RUNTIME_SECURITY.headers.operationId,
    },
};
const manifestPath = path.join(directory, "backend-fixture.json");
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", {
    mode: 0o600,
});
console.log(manifestPath);
