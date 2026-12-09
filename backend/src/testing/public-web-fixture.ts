import {
    ACTIVITY_KIND,
    ACTIVITY_SCOPE_KIND,
    ACTIVITY_SOURCE_KIND,
} from "@artgod/shared/types";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { db } from "@artgod/shared/database";
import { PUBLIC_WEB_FIXTURE } from "@artgod/shared/testing/public-web";
import { buildTokenImageCachePublicPath } from "@artgod/shared/media/token-image-cache-paths";
import {
    APP_DEPLOYMENT_MODE,
    PUBLIC_APP_DEPLOYMENT_ENV_KEY,
} from "@artgod/shared/config/deployment";
import { createBlockspaceFixture } from "./blockspace-fixture.js";
import { createBaseEnv } from "../config.test-fixture.js";
import { loadBackendConfig } from "../config.js";

/** Disposable SQLite/media only; no bootstrap, worker, queue or external API writes. */
export async function createPublicWebFixture() {
    const base = await createBlockspaceFixture();
    const mediaDir = join(dirname(base.path), "media");
    base.seedHead(200_000);
    const refs = [
        ...PUBLIC_WEB_FIXTURE.sites.map((site) => site.collectionRef),
        PUBLIC_WEB_FIXTURE.unpublishedRef,
    ];
    const collections = await Promise.all(
        refs.map(async (slug, index) => {
            const address = `0x${String(index + 2).repeat(40)}`;
            const owner = `0x${String(index + 5).repeat(40)}`;
            const id = base.seedCollection(slug, address);
            const token = PUBLIC_WEB_FIXTURE.tokenRef;
            const relativePath = `1/${id}/${token}/fixture.svg`;
            const image = buildTokenImageCachePublicPath(relativePath);
            const name = `${slug} #${token}`;
            db.prepare(
                "INSERT INTO tokens (chain_id, collection_id, contract_address, token_id) VALUES (1, ?, ?, ?)",
            ).run(id, address, token);
            db.prepare(
                "INSERT INTO token_metadata (chain_id, collection_id, contract_address, token_id, name, image, attributes_json, raw_json) VALUES (1, ?, ?, ?, ?, ?, '[]', '{}')",
            ).run(id, address, token, name, image);
            db.prepare(
                "INSERT INTO nft_balances (chain_id, collection_id, contract_address, token_id, owner, amount, last_block_number, last_block_hash, last_block_timestamp, last_tx_hash, last_log_index) VALUES (1, ?, ?, ?, ?, '1', 100, '0xblock100', 1200, '0xtransfer', 0)",
            ).run(id, address, token, owner);
            db.prepare(
                "INSERT INTO activities (chain_id, collection_id, scope_kind, kind, contract_address, token_id, occurred_at, source_kind, source_name, from_address, to_address, amount, dedupe_key) VALUES (1, ?, ?, ?, ?, ?, 1200, ?, ?, ?, ?, '1', ?)",
            ).run(
                id,
                ACTIVITY_SCOPE_KIND.Token,
                ACTIVITY_KIND.Transfer,
                address,
                token,
                ACTIVITY_SOURCE_KIND.Onchain,
                slug,
                address,
                owner,
                slug,
            );
            base.seedCoverage(index === 0 ? [17, 18, 100] : [40, 80], id);
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><text x="4" y="80">${slug}</text></svg>`;
            await mkdir(dirname(join(mediaDir, relativePath)), {
                recursive: true,
            });
            await writeFile(join(mediaDir, relativePath), svg);
            return { slug, id, owner, image, name };
        }),
    );
    const config = (provider = "memory") =>
        loadBackendConfig({
            ...createBaseEnv(),
            ARTGOD_DB_PATH: base.path,
            RPC_URL_LIST: '[{"url":"http://127.0.0.1:9","weight":1}]',
            NATS_URL: "nats://127.0.0.1:9",
            COMMON_MEDIA_CACHE_DIR: mediaDir,
            [PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode]:
                APP_DEPLOYMENT_MODE.PublicReadOnly,
            [PUBLIC_APP_DEPLOYMENT_ENV_KEY.Sites]: JSON.stringify([
                ...PUBLIC_WEB_FIXTURE.sites,
                { ...PUBLIC_WEB_FIXTURE.sites[0], hostname: "alias.localhost" },
                {
                    hostname: "missing.localhost",
                    chainRef: PUBLIC_WEB_FIXTURE.chainRef,
                    collectionRef: PUBLIC_WEB_FIXTURE.missingRef,
                },
            ]),
            BACKEND_QUERY_CACHE_PROVIDER: provider,
            BACKEND_QUERY_CACHE_TOKEN_PREVIEW_MAX_ENTRIES: "16",
        });
    return { ...base, mediaDir, collections, config };
}
