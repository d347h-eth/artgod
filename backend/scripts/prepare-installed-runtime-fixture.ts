import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    OPENSEA_INTEGRATION_MODE,
    OPENSEA_INTEGRATION_MODE_ENV,
} from "@artgod/shared/config/opensea-integration";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import {
    API_CSRF_HEADER_NAME,
    API_CSRF_ROUTE_PATH,
} from "@artgod/shared/http/api-security";
import { SharpTokenImageCache } from "../../indexer/src/infra/media/sharp-token-image-cache.js";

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
// Native fixture children use env_clear: parent temp settings are not inherited.
const childTemporaryDirectory = path.join(directory, "child-tmp");
mkdirSync(childTemporaryDirectory, { mode: 0o700 });
setDbPath(database);
await createMigrationRunner().runMigrations();
const collection = "security-fixture";
const inserted = db
    .prepare<
        [string, string]
    >("INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug,opensea_status,opensea_ready_at) VALUES (1,?,'0x1111111111111111111111111111111111111111','erc721','live','contract_all_tokens',?,'ready',CURRENT_TIMESTAMP)")
    .run(collection, collection);
db.prepare<[number]>(
    "INSERT INTO tokens(chain_id, collection_id, contract_address, token_id) " +
        "SELECT chain_id,collection_id,address,'1' FROM collections WHERE collection_id=?",
).run(Number(inserted.lastInsertRowid));
const mutation = {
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
};
const imageCacheDir = path.join(directory, "image-cache");
const svgMarkerAttribute = "data-installed-svg-executed";
// If this source acquires application-origin script authority it can use the
// admitted profile to submit a valid paused-job command. No wallet/worker runs.
const svgScript = `
document.documentElement.setAttribute(${JSON.stringify(svgMarkerAttribute)}, 'true');
(async () => {
    const response = await fetch(${JSON.stringify(API_CSRF_ROUTE_PATH)}, {credentials:'include'});
    const csrf = await response.json();
    await fetch(${JSON.stringify(mutation.path)}, {
        method:${JSON.stringify(mutation.method)}, credentials:'include',
        headers:{'content-type':'application/json',
            [${JSON.stringify(API_CSRF_HEADER_NAME)}]:csrf.token,
            [${JSON.stringify(mutation.operationHeader)}]:crypto.randomUUID()},
        body:${JSON.stringify(JSON.stringify(mutation.body))}
    });
})();`;
const originalSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="green"/><script><![CDATA[${svgScript}]]></script></svg>`;
const imageCache = new SharpTokenImageCache({
    rootDir: imageCacheDir,
    ipfsGatewayOrigin: "https://example.invalid",
    maxSourceBytes: 16 * 1024,
});
const cachedSvg = await imageCache.cacheTokenImage({
    chainId: 1,
    collectionId: Number(inserted.lastInsertRowid),
    tokenId: "1",
    sourceImageUrl: `data:image/svg+xml;base64,${Buffer.from(originalSvg).toString("base64")}`,
    requestedMaxDimension: null,
});
// Serve the real cached path through the token detail read model as well as
// the direct-navigation control. Only the admitted page can fetch the image.
db.prepare<[string, number]>(
    "INSERT INTO token_metadata (chain_id, collection_id, contract_address, token_id, image, attributes_json, raw_json) " +
        "SELECT chain_id, collection_id, contract_address, token_id, ?, '[]', '{}' FROM tokens WHERE collection_id=?",
).run(cachedSvg.publicPath, Number(inserted.lastInsertRowid));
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
        COMMON_MEDIA_CACHE_DIR: imageCacheDir,
        TMPDIR: childTemporaryDirectory,
        SQLITE_TMPDIR: childTemporaryDirectory,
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
    mutation,
    cachedSvg: {
        publicPath: cachedSvg.publicPath,
        markerAttribute: svgMarkerAttribute,
        sha256: createHash("sha256").update(originalSvg).digest("hex"),
    },
};
const manifestPath = path.join(directory, "backend-fixture.json");
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", {
    mode: 0o600,
});
console.log(manifestPath);
