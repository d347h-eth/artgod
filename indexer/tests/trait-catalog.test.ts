import {
    readCatalogFacets,
    readCatalogTokenDetailTraits,
    readViewStatus,
} from "@artgod/shared/read-models/trait-catalog";
import { zeroAddress, zeroHash } from "viem";
import { TOKEN_SET_SCHEMA_KIND } from "@artgod/shared/types/token-sets";
import { IMAGE_CACHE_MODE } from "@artgod/shared/media/token-image-cache";
import { createMetadataDomain } from "../src/runtime/create-metadata-domain.js";
import { HttpMetadataFetcher } from "../src/infra/metadata/http-fetcher.js";
import {
    DOMAIN_SYNC_PROJECTION,
    METADATA_REFRESH_REASON,
    METADATA_REFRESH_SOURCE,
} from "../src/domain/domain-jobs.js";
import {
    createMetadataPendingFollowups,
    createMetadataPollFollowups,
} from "../src/application/metadata/pending-followups.js";
import { advanceChainSyncRevision } from "../src/infra/storage/sqlite-chain-revisions.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import { nft111kEggPoll } from "../src/application/collection-extensions/111k.js";
import { METADATA_PENDING_REASON } from "../src/domain/metadata-pending.js";
import {
    METADATA_REFRESH_EXTENSION_ARTIFACT_TASK_STATUS,
    METADATA_REFRESH_RUN_STATUS,
} from "../src/domain/metadata-refresh-followups.js";
import { SqliteMetadataRefreshFollowups } from "../src/infra/metadata/sqlite-refresh-followups.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { SqliteStorage } from "../src/infra/storage/sqlite.js";
import { commitRollbackFixture } from "./helpers/rollback-fixture.js";
import { beforeAll, beforeEach, describe, it, expect } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    getTraitCatalogRebuild,
    requestTraitCatalogRebuild,
} from "@artgod/shared/database/trait-catalog-rebuilds";
import { readCanonicalTokenTraits } from "@artgod/shared/database/canonical-traits";
import {
    NFT111K_MAINNET_CONTRACT_ADDRESS,
    NFT111K_METADATA,
    NFT111K_STRUCTURED_BLOCK,
    nft111kTraitCatalog,
} from "@artgod/shared/extensions/111k";
import {
    TRAIT_CATALOG,
    TRAIT_CATALOG_REBUILD_STATUS as STATUS,
    type TraitCatalogMapper,
} from "@artgod/shared/types/trait-catalog";
import type { TraitFilter } from "@artgod/shared/types/browse";
import {
    COLLECTION_STATUS,
    TRADING_BIDDING_BID_SCOPE_KIND,
} from "@artgod/shared/types";
import { TOKEN_ATTRIBUTE_SOURCE_KIND } from "@artgod/shared/types/token-attributes";
import { SqliteCollectionPurgeRepository } from "../../backend/src/infra/collections/sqlite-collection-purge-repository.js";
import {
    advanceTraitCatalog,
    installedCatalogMapper,
} from "../src/application/collection-extensions/trait-catalog.js";
import { SqliteTraitCatalog } from "../src/infra/metadata/sqlite-trait-catalog.js";
import { SqliteMetadataStore } from "../src/infra/metadata/sqlite-metadata-store.js";
import { SqliteCollectionExtensions } from "../src/infra/collection-extensions/sqlite.js";
import { SqliteTokenAttributeWriter } from "../src/infra/attributes/sqlite-token-attributes.js";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { seedNativeTraitBid } from "./fixtures/native-trait-bid.js";
import {
    NFT111K_TEST_OWNER,
    nft111kTestInstall,
} from "./fixtures/111k-bootstrap.js";

const install = nft111kTestInstall();
const { chainId, collectionId } = install;
const contract = NFT111K_MAINNET_CONTRACT_ADDRESS;
const collectionSlug = "test-catalog";
const debug = { persistRawDebugPayloads: false };
const driMi = [{ key: NFT111K_METADATA.CollectionBlock, value: "DriMi" }];
const view = nft111kTraitCatalog.classify(driMi);
const mapperVersion = nft111kTraitCatalog.availableVersion(view);
const request = { chainId, collectionId, viewId: view.id, mapperVersion };
let resolve: () => TraitCatalogMapper;
let catalog: SqliteTraitCatalog;
let metadata: SqliteMetadataStore;

function seedCollection() {
    db.prepare(
        "INSERT INTO collections(chain_id,collection_id,slug,address,standard,status,token_scope_kind) VALUES(?,?,?,?,'erc721',?,'contract_all_tokens')",
    ).run(
        chainId,
        collectionId,
        collectionSlug,
        contract,
        COLLECTION_STATUS.Live,
    );
    new SqliteCollectionExtensions(debug).upsertInstall(install);
}
function observe(
    tokenId: string,
    pairs: TraitFilter[],
    afterWrite?: () => void,
) {
    const attempt = metadata.begin(
        { chainId, collectionId, contract, tokenId, standard: "erc721" },
        {},
        1,
    )!;
    return metadata.complete(
        attempt,
        {
            uri: "test://debug-only",
            rawJson: "{}",
            attributes: pairs.map((pair) => ({
                traitType: pair.key,
                value: pair.value,
            })),
        },
        { ready: true },
        2,
        afterWrite,
    );
}
function own(tokenId: string) {
    db.prepare(
        "INSERT INTO nft_balances(chain_id,collection_id,contract_address,token_id,owner,amount,last_block_number,last_block_hash,last_block_timestamp,last_tx_hash,last_log_index) VALUES(?,?,?,?,?,'1',101,?,1,?,0)",
    ).run(
        chainId,
        collectionId,
        contract,
        tokenId,
        NFT111K_TEST_OWNER,
        zeroHash,
        zeroHash,
    );
}
function drain() {
    for (let i = 0; i < 1000; i++)
        if (!advanceTraitCatalog(chainId, catalog, resolve)) return;
    throw new Error("Catalog failed to settle");
}
function published(): number {
    return (
        db
            .prepare(
                "SELECT active_generation FROM trait_catalog_views WHERE view_id=?",
            )
            .get(view.id) as { active_generation: number }
    ).active_generation;
}
function values(generation: number, tokenId: string) {
    return db
        .prepare(
            "SELECT field_id AS key,value FROM trait_catalog_values WHERE generation=? AND token_id=? ORDER BY field_id,value",
        )
        .all(generation, tokenId);
}

describe("local trait catalog lifecycle", () => {
    beforeAll(async () => {
        setDbPath(await createTempDbPath());
        await createMigrationRunner().runMigrations();
    });
    beforeEach(() => {
        db.exec(
            "DELETE FROM orders; DELETE FROM trading_jobs; DELETE FROM trading_bidding_price_tiers;",
        );
        db.exec(
            "DELETE FROM collection_extension_installs; DELETE FROM token_metadata; DELETE FROM tokens; DELETE FROM metadata_pending; DELETE FROM collections;",
        );
        seedCollection();
        const installed = installedCatalogMapper(
            new SqliteCollectionExtensions(debug),
        );
        resolve = () => installed(chainId, collectionId)!;
        catalog = new SqliteTraitCatalog(() => resolve());
        metadata = new SqliteMetadataStore(debug, catalog);
    });
    it("pins the preferred exact block key shared by all current members, including pending projections", () => {
        const primary = {
            key: NFT111K_METADATA.CollectionBlock,
            value: NFT111K_STRUCTURED_BLOCK.Backrooms,
        };
        const alias = {
            ...primary,
            key: NFT111K_METADATA.CollectionBlockAlias,
        };
        const id = nft111kTraitCatalog.classify([primary]).id;
        const pins = () =>
            readViewStatus(chainId, collectionId, nft111kTraitCatalog, id)[0]
                .pinnedTraits;
        observe("1", [alias, primary]);
        observe("2", [primary]);
        expect(pins()).toEqual([primary]);
        observe("2", [alias, primary]);
        expect(pins()).toEqual([primary]);
        observe("2", [alias]);
        expect(pins()).toEqual([alias]);
        observe("1", [primary]);
        expect(pins()).toEqual([]);
        observe("1", driMi);
        expect(pins()).toEqual([alias]);
        observe("2", driMi);
        expect(pins()).toEqual([]);
    });

    it("retains atomic source-owned projection work, replaces obsolete traits and rejects superseded leases", () => {
        const before = [
            ...driMi,
            { key: "a:b", value: "c" },
            { key: "a", value: "b:c" },
            { key: "a", value: "d" },
        ];
        observe("1", before);
        const old = catalog.claim(chainId, 10)!;
        expect(old.traits).toHaveLength(4);
        const later = catalog.claim(chainId, 1_000_000)!;
        catalog.finish(
            old,
            nft111kTraitCatalog.project(
                old.view,
                old.mapperVersion,
                old.traits,
            ),
        );
        expect(values(old.generation, "1")).toEqual([]);
        catalog.finish(
            later,
            nft111kTraitCatalog.project(
                later.view,
                later.mapperVersion,
                later.traits,
            ),
        );
        expect(values(old.generation, "1")).toHaveLength(4);

        const writer = new SqliteTokenAttributeWriter();
        writer.replaceTokenAttributes({
            chainId,
            collectionId,
            contractAddress: contract,
            tokenId: "1",
            sourceKind: TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            sourceKey: "fixture",
            attributes: [{ key: "extra", value: "extension" }],
        });
        expect(readCanonicalTokenTraits(chainId, collectionId, "1")).toEqual(
            old.traits,
        );
        expect(() =>
            observe("1", [], () => {
                throw new Error("rollback");
            }),
        ).toThrow("rollback");
        expect(values(old.generation, "1")).toHaveLength(4);
        observe("1", driMi);
        const stale = catalog.claim(chainId, 10)!;
        const egg = [{ key: NFT111K_METADATA.Type, value: "egg" }];
        observe("1", egg);
        catalog.finish(
            stale,
            nft111kTraitCatalog.project(
                stale.view,
                stale.mapperVersion,
                stale.traits,
            ),
        );
        drain();
        expect(values(old.generation, "1")).toEqual([]);
        expect(
            db
                .prepare("SELECT view_id,revision FROM trait_catalog_members")
                .get(),
        ).toEqual({
            view_id: nft111kTraitCatalog.classify(egg).id,
            revision: stale.revision + 1,
        });
        expect(
            db
                .prepare(
                    "SELECT uri,attributes_json,raw_json FROM token_metadata",
                )
                .get(),
        ).toEqual({ uri: null, attributes_json: null, raw_json: null });
    });
    it.each([
        [
            NFT111K_STRUCTURED_BLOCK.Plane,
            "Character 1 - Mini drif / 1body",
            "Characters",
        ],
        [NFT111K_STRUCTURED_BLOCK.Backrooms, "Painting 1 Artist", "Paintings"],
    ])(
        "publishes the structured %s mapper and preserves native trait orders and tier-backed bids",
        async (block, key, group) => {
            const facts = [
                { key: NFT111K_METADATA.CollectionBlock, value: block },
                { key, value: "First" },
            ];
            const selected = nft111kTraitCatalog.classify(facts);
            // Simulate the earlier application version which knew only the universal identity mapping.
            resolve = () => ({
                ...nft111kTraitCatalog,
                availableVersion: () => mapperVersion,
            });
            observe("1", facts);
            observe("2", [facts[0], { key, value: "Second" }]);
            drain();
            const before = db
                .prepare(
                    "SELECT active_generation AS generation FROM trait_catalog_views WHERE view_id=?",
                )
                .get(selected.id) as { generation: number };
            expect(values(before.generation, "1")).toContainEqual(facts[1]);
            const bid = seedNativeTraitBid(
                { chainId, collectionId, contract, collectionSlug },
                facts,
            );
            const originalJob = bid.lookup();
            const targetTraits = facts.map(({ key, value }) => ({
                type: key,
                value,
            }));
            expect(originalJob).toMatchObject({
                jobId: bid.job.jobId,
                quantity: 1,
                floorWei: "100000000000000000",
                targetTraits: expect.arrayContaining(targetTraits),
            });
            const originalOrder = bid.storedOrder();
            expect(originalOrder).toMatchObject({
                source_scope_kind: "attribute",
                source_encoded_token_ids: null,
            });
            const scope = await bid.orderScope(
                "1",
                selected.id,
                before.generation,
            );
            expect(scope).toMatchObject({
                kind: TRADING_BIDDING_BID_SCOPE_KIND.Trait,
                traits: expect.arrayContaining(targetTraits),
            });
            expect(scope?.traits).toHaveLength(targetTraits.length);
            expect(
                await bid.orderScope("2", selected.id, before.generation),
            ).toBeUndefined();
            resolve = () => nft111kTraitCatalog;
            const run = requestTraitCatalogRebuild({
                chainId,
                collectionId,
                viewId: selected.id,
                mapperVersion: nft111kTraitCatalog.availableVersion(selected),
            });
            drain();
            expect(
                getTraitCatalogRebuild(chainId, collectionId, run.runId)
                    ?.status,
            ).toBe(STATUS.Completed);
            const traits = readCanonicalTokenTraits(chainId, collectionId, "1");
            expect(traits).toHaveLength(2);
            expect(traits).toEqual(expect.arrayContaining(facts));
            expect(values(run.generation, "1")).toEqual([facts[0]]);
            const raw = db
                .prepare(
                    "SELECT tree_json FROM trait_catalog_projections WHERE generation=? AND token_id=?",
                )
                .get(run.generation, "1") as { tree_json: string };
            expect(JSON.parse(raw.tree_json)).toContainEqual(
                expect.objectContaining({ label: group }),
            );
            expect(run.generation).not.toBe(before.generation);
            expect(bid.lookup()).toEqual(originalJob);
            expect(bid.storedOrder()).toEqual(originalOrder);
            expect(
                await bid.orderScope("1", selected.id, run.generation),
            ).toEqual(scope);
            expect(
                await bid.orderScope("2", selected.id, run.generation),
            ).toBeUndefined();

            expect(bid.reapply()).toMatchObject([
                {
                    jobId: bid.job.jobId,
                    target: bid.job.target,
                    config: { floorEth: "0.15" },
                },
            ]);
            expect(bid.lookup()).toMatchObject({
                jobId: bid.job.jobId,
                floorWei: "150000000000000000",
            });
        },
    );

    it("resumes generation enumeration and atomically publishes current members, including entries behind its cursor", () => {
        for (let i = 1; i <= 130; i++) observe(String(i), driMi);
        drain();
        const active = published();
        const run = requestTraitCatalogRebuild(request);
        expect(requestTraitCatalogRebuild(request).runId).toBe(run.runId);
        expect(catalog.advanceRebuild(chainId)).toBe(true);
        const inFlight = catalog.claim(chainId, 10)!;
        observe(inFlight.tokenId, [
            { key: NFT111K_METADATA.Type, value: "egg" },
        ]);
        observe("0", driMi);
        catalog.finish(
            inFlight,
            nft111kTraitCatalog.project(view, mapperVersion, driMi),
        );
        catalog = new SqliteTraitCatalog(resolve);
        expect(published()).toBe(active);
        drain();
        expect(
            getTraitCatalogRebuild(chainId, collectionId, run.runId),
        ).toMatchObject({
            status: STATUS.Completed,
            processed: 130,
            total: 130,
        });
        expect(published()).toBe(run.generation);
        expect(values(run.generation, inFlight.tokenId)).toEqual([]);
        expect(values(run.generation, "0")).toEqual(driMi);
        expect(values(active, "1")).toEqual([]);
    });
    it("retains accepted data when classification fails and retries failed rebuilds from saved source", () => {
        resolve = () => ({
            ...nft111kTraitCatalog,
            classify() {
                throw new Error("classifier unavailable");
            },
        });
        observe("1", driMi);
        expect(
            db
                .prepare(
                    "SELECT view_id,classification_error FROM trait_catalog_members",
                )
                .get(),
        ).toMatchObject({
            view_id: nft111kTraitCatalog.unclassified.id,
            classification_error: expect.stringContaining(
                "classifier unavailable",
            ),
        });
        expect(
            readViewStatus(
                chainId,
                collectionId,
                nft111kTraitCatalog,
                nft111kTraitCatalog.unclassified.id,
            )[0],
        ).toMatchObject({ classified: 1, ready: 0, failed: 1 });
        resolve = () => nft111kTraitCatalog;
        expect(catalog.retryClassification(chainId, Date.now() + 60_000)).toBe(
            true,
        );
        drain();
        const old = published();
        const run = requestTraitCatalogRebuild(request);
        resolve = () => ({
            ...nft111kTraitCatalog,
            project() {
                throw new Error("invalid mapping");
            },
        });
        drain();
        expect(
            getTraitCatalogRebuild(chainId, collectionId, run.runId)?.status,
        ).toBe(STATUS.Failed);
        expect(published()).toBe(old);
        // The failed run had already enumerated token 1. Token 0 enters behind that cursor.
        observe("0", driMi);
        drain();
        expect(
            readViewStatus(
                chainId,
                collectionId,
                nft111kTraitCatalog,
                view.id,
            )[0],
        ).toMatchObject({
            classified: 2,
            ready: 1,
            failed: 1,
            latestRun: { status: STATUS.Failed },
        });
        resolve = () => nft111kTraitCatalog;
        requestTraitCatalogRebuild({ ...request, retryRunId: run.runId });
        drain();
        expect(published()).toBe(run.generation);
        expect(values(run.generation, "1")).toEqual(driMi);
        expect(values(run.generation, "0")).toEqual(driMi);
    });
    it("does not publish a rebuild over missing normalized links", () => {
        observe("1", driMi);
        drain();
        const active = published();
        const run = requestTraitCatalogRebuild(request);
        db.prepare(
            "DELETE FROM token_attributes WHERE chain_id=? AND collection_id=? AND token_id=?",
        ).run(chainId, collectionId, "1");
        drain();
        expect(
            getTraitCatalogRebuild(chainId, collectionId, run.runId),
        ).toMatchObject({
            status: STATUS.Failed,
            error: expect.stringContaining("canonical trait links"),
        });
        expect(published()).toBe(active);
    });
    it("fences removed observations on rollback and a reused collection ID after purge", () => {
        observe("1", driMi);
        const first = catalog.claim(chainId, 10)!;
        db.prepare(
            "UPDATE token_metadata SET block_number=? WHERE token_id=?",
        ).run(102, "1");
        commitRollbackFixture({
            storage: new SqliteStorage(),
            chainId,
            fromBlock: 102,
            owners: [],
        });
        expect(readCanonicalTokenTraits(chainId, collectionId, "1")).toEqual(
            [],
        );
        observe("1", driMi);
        const second = catalog.claim(chainId, 10)!;
        expect(second.revision).toBeGreaterThan(first.revision);
        catalog.finish(
            first,
            nft111kTraitCatalog.project(view, mapperVersion, driMi),
        );
        expect(values(first.generation, "1")).toEqual([]);
        requestTraitCatalogRebuild(request);
        new SqliteCollectionPurgeRepository().purgeCollectionData({
            chainId,
            collectionId,
        });
        seedCollection();
        observe("1", driMi);
        catalog.finish(
            second,
            nft111kTraitCatalog.project(view, mapperVersion, driMi),
        );
        drain();
        expect(published()).toBeGreaterThan(second.generation);
        expect(values(published(), "1")).toEqual(driMi);
    });
    it("projects bootstrap eggs, a pending hatch and a later mint through the runtime factory without refreshing source during rebuild", async () => {
        db.prepare(
            "UPDATE collections SET bootstrap_anchor_block=100 WHERE collection_id=?",
        ).run(collectionId);
        const documents = new Map<string, Record<string, unknown>>();
        let reads = 0;
        const domain = createMetadataDomain(
            {
                resolveTokenUri: async (_contract, tokenId) => {
                    reads++;
                    const doc = documents.get(tokenId);
                    return doc
                        ? "data:application/json," +
                              encodeURIComponent(JSON.stringify(doc))
                        : null;
                },
            },
            new HttpMetadataFetcher(),
            debug,
        );
        const bootstrap = {
            chainId,
            collectionId,
            tokenId: "81",
            blockNumber: 100,
            blockHash: zeroHash,
            reason: METADATA_REFRESH_REASON.BootstrapSnapshot,
            source: METADATA_REFRESH_SOURCE.Bootstrap,
        };
        documents.set("81", {
            image: "ipfs://fixture-egg",
            category: "egg",
            attributes: [{ trait_type: NFT111K_METADATA.Type, value: "egg" }],
        });
        expect(await domain.handleMetadataRefresh(bootstrap)).toMatchObject({
            tokenId: "81",
        });
        drain();
        const membership = (tokenId: string) =>
            db
                .prepare(
                    "SELECT m.view_id AS viewId,m.revision,v.active_generation AS generation FROM trait_catalog_members m JOIN trait_catalog_views v USING(chain_id,collection_id,view_id) WHERE m.chain_id=? AND m.collection_id=? AND m.token_id=?",
                )
                .get(chainId, collectionId, tokenId) as {
                viewId: string;
                revision: number;
                generation: number;
            };
        const egg = membership("81");
        expect(values(egg.generation, "81")).toEqual([
            { key: NFT111K_METADATA.Type, value: "egg" },
        ]);

        own("81");
        documents.delete("81");
        expect(
            await domain.handleMetadataRefresh({
                ...bootstrap,
                reason: METADATA_REFRESH_REASON.Pending,
                source: METADATA_REFRESH_SOURCE.Onchain,
            }),
        ).toBeNull();
        expect(membership("81")).toEqual(egg);
        db.prepare(
            "UPDATE metadata_pending SET due_at=0 WHERE collection_id=? AND token_id='81'",
        ).run(collectionId);
        documents.set("81", {
            image: "ipfs://fixture-reveal",
            attributes: [
                {
                    trait_type: NFT111K_METADATA.CollectionBlock,
                    value: "backrooms 2",
                },
                { trait_type: "Painting 1", value: "Example" },
                { trait_type: "Painting 1 Artist", value: "Example artist" },
            ],
        });
        const outbox = new SqliteQueueOutbox();
        const extensions = new SqliteCollectionExtensions(debug);
        const followups = new SqliteMetadataRefreshFollowups(
            outbox,
            installedCatalogMapper(extensions),
        );
        const retain = createMetadataPendingFollowups({
            chainId,
            followups,
            extensions,
            imagePolicy: {
                getImageCachePolicyConfig: () => ({
                    imageCacheMode: IMAGE_CACHE_MODE.RefreshOnMetadata,
                    maxDimension: null,
                }),
            },
            outbox,
        });
        expect(await domain.retryPending(chainId, retain)).toBeTruthy();
        const task = db
            .prepare(
                "SELECT run_id AS runId FROM metadata_refresh_extension_artifact_tasks WHERE collection_id=? AND token_id='81'",
            )
            .get(collectionId) as { runId: string };
        const settle = () =>
            followups.markExtensionArtifactTaskTerminal({
                runId: task.runId,
                tokenId: "81",
                extensionKey: install.extensionKey,
                status: METADATA_REFRESH_EXTENSION_ARTIFACT_TASK_STATUS.Succeeded,
            });
        expect(settle()).toBe(true);
        expect(settle()).toBe(false);
        expect(
            db
                .prepare(
                    "SELECT status,stats_queue_outbox_id FROM metadata_refresh_runs WHERE run_id=?",
                )
                .get(task.runId),
        ).toEqual({
            status: METADATA_REFRESH_RUN_STATUS.Finalized,
            stats_queue_outbox_id: null,
        });
        expect(
            db
                .prepare(
                    "SELECT queue_name FROM queue_outbox WHERE chain_id=? AND collection_id=?",
                )
                .pluck()
                .all(chainId, collectionId)
                .sort(),
        ).toEqual(
            [
                QUEUE_NAMES.CollectionExtensionArtifacts,
                QUEUE_NAMES.TokenImageCache,
            ].sort(),
        );
        const hatched = membership("81");
        expect(hatched.viewId).not.toBe(egg.viewId);
        expect(hatched.revision).toBeGreaterThan(egg.revision);
        expect(values(egg.generation, "81")).toEqual([]);
        expect(values(hatched.generation, "81")).toEqual([]);
        drain();
        expect(values(hatched.generation, "81")).not.toContainEqual({
            key: "Painting 1 Artist",
            value: "Example artist",
        });
        const sets = new SqliteTokenSetRegistry();
        const by = (key: string, value: string) =>
            sets.ensureTokenSet({
                chainId,
                collectionId,
                schema: {
                    kind: TOKEN_SET_SCHEMA_KIND.Attribute,
                    data: {
                        collection: contract,
                        attributes: [{ key, value }],
                    },
                },
            });
        const native = by("Painting 1 Artist", "Example artist");
        expect(native?.tokenCount).toBe(1);
        expect(by("Artist", "Example artist")).toBeNull();

        documents.set("82", {
            image: "ipfs://fixture-new-block",
            attributes: [
                {
                    trait_type: NFT111K_METADATA.CollectionBlock,
                    value: "Future artwork",
                },
            ],
        });
        db.prepare(
            "INSERT INTO nft_transfer_events(chain_id,collection_id,contract_address,from_address,to_address,token_id,amount,block_number,block_hash,block_timestamp,tx_hash,log_index,kind) VALUES(?,?,?,?,?,'82','1',102,?,1,?,0,'erc721')",
        ).run(
            chainId,
            collectionId,
            contract,
            zeroAddress,
            NFT111K_TEST_OWNER,
            zeroHash,
            zeroHash,
        );
        const mint = await domain.handleDomainSync({
            chainId,
            collectionId,
            fromBlock: 102,
            toBlock: 102,
            mode: "realtime",
            projection: DOMAIN_SYNC_PROJECTION.CurrentState,
            sourceKind: "fixture",
            sourceJobId: "mint",
        });
        expect(mint.updatedTokens.map((token) => token.tokenId)).toEqual([
            "82",
        ]);
        const readsAfterMint = reads;
        const newView = membership("82");
        drain();
        expect(values(newView.generation, "82")).toEqual([
            { key: NFT111K_METADATA.CollectionBlock, value: "Future artwork" },
        ]);
        const descriptor = nft111kTraitCatalog.classify(
            readCanonicalTokenTraits(chainId, collectionId, "81"),
        );
        const run = requestTraitCatalogRebuild({
            chainId,
            collectionId,
            viewId: descriptor.id,
            mapperVersion: nft111kTraitCatalog.availableVersion(descriptor),
        });
        drain();
        expect(
            getTraitCatalogRebuild(chainId, collectionId, run.runId)?.status,
        ).toBe(STATUS.Completed);
        expect(reads).toBe(readsAfterMint);
        expect(by("Painting 1 Artist", "Example artist")?.merkleRoot).toBe(
            native?.merkleRoot,
        );
        expect(
            db
                .prepare(
                    "SELECT COUNT(*) n FROM token_metadata WHERE chain_id=? AND collection_id=? AND (uri IS NOT NULL OR raw_json IS NOT NULL OR attributes_json IS NOT NULL)",
                )
                .get(chainId, collectionId),
        ).toEqual({ n: 0 });
        new SqliteCollectionPurgeRepository().purgeCollectionData({
            chainId,
            collectionId,
        });
    });

    it("commits an observed transition, catalog revision and retained effects together, once", () => {
        const trait = {
            key: NFT111K_METADATA.Type,
            value: NFT111K_METADATA.Egg,
        };
        const scope = { ...install, contract, trait };
        const id = "127";
        observe(id, [trait]);
        observe("128", driMi);
        own(id);
        drain();
        const allFacets = () =>
            readCatalogFacets({
                chainId,
                collectionId,
                traitContext: {
                    catalog: TRAIT_CATALOG.Canonical,
                    viewId: null,
                    generation: null,
                },
            });
        expect(allFacets()).toContainEqual(
            expect.objectContaining({
                key: trait.key,
                values: [
                    expect.objectContaining({
                        value: trait.value,
                        tokenCount: 1,
                    }),
                ],
            }),
        );
        db.prepare(
            "INSERT INTO metadata_pending(chain_id,collection_id,token_id,options_json,first_pending_at,due_at,exhausted_at,reason) VALUES(?,?,?,'{}',0,0,1,?)",
        ).run(chainId, collectionId, id, METADATA_PENDING_REASON.NotReady);
        const pending = () =>
            db
                .prepare(
                    "SELECT exhausted_at FROM metadata_pending WHERE chain_id=? AND collection_id=? AND token_id=?",
                )
                .get(chainId, collectionId, id);
        const snapshot = metadata.pollToken(scope, id)!;
        db.prepare(
            "UPDATE nft_balances SET last_block_number=108 WHERE collection_id=? AND token_id=?",
        ).run(collectionId, id);
        const artwork = {
            uri: "https://metadata.example/127.json",
            rawJson: "{}",
            image: "https://media.example/127.png",
            animationUrl: "https://media.example/127.gif",
            attributes: driMi.map(({ key, value }) => ({
                traitType: key,
                value,
            })),
        };
        const outbox = new SqliteQueueOutbox();
        const extensions = new SqliteCollectionExtensions(debug);
        const retain = createMetadataPollFollowups({
            chainId,
            followups: new SqliteMetadataRefreshFollowups(
                outbox,
                installedCatalogMapper(extensions),
            ),
            extensions,
            imagePolicy: {
                getImageCachePolicyConfig: () => ({
                    imageCacheMode: IMAGE_CACHE_MODE.RefreshOnMetadata,
                    maxDimension: null,
                }),
            },
            outbox,
        });
        const apply = (fail = false) =>
            metadata.applyPolledMetadata(
                scope,
                snapshot,
                artwork,
                (updated) => {
                    retain(
                        updated,
                        "observation",
                        nft111kEggPoll.refreshArtifacts,
                    );
                    if (fail) throw new Error("failed follow-up");
                },
            );
        const jobs = () =>
            db.raw
                .prepare(
                    "SELECT queue_name FROM queue_outbox WHERE collection_id=?",
                )
                .pluck()
                .all(collectionId);
        expect(() => apply(true)).toThrow("failed follow-up");
        expect(pending()).toEqual({ exhausted_at: 1 });
        expect(metadata.pollTokenIds(scope)).toEqual([id]);
        expect(jobs()).toEqual([]);
        expect(apply()).toBe(true);
        expect(pending()).toBeUndefined();
        expect(apply()).toBe(false);
        expect(metadata.pollTokenIds(scope)).toEqual([]);
        expect(readCanonicalTokenTraits(chainId, collectionId, id)).toEqual(
            driMi,
        );
        expect(
            db
                .prepare(
                    "SELECT image, animation_url, block_number FROM token_metadata WHERE collection_id=? AND token_id=?",
                )
                .get(collectionId, id),
        ).toEqual({
            image: artwork.image,
            animation_url: artwork.animationUrl,
            block_number: 108,
        });
        expect(jobs()).toEqual([QUEUE_NAMES.TokenImageCache]);
        expect(allFacets()).toMatchObject([
            {
                key: driMi[0].key,
                values: [{ value: driMi[0].value, tokenCount: 2 }],
            },
        ]);
        drain();
        expect(values(published(), id)).toEqual(driMi);
        expect(
            readCatalogTokenDetailTraits(
                {
                    chainId,
                    collectionId,
                    traitContext: {
                        catalog: TRAIT_CATALOG.Derived,
                        viewId: view.id,
                        generation: published(),
                    },
                },
                id,
            ),
        ).toMatchObject([{ ...driMi[0], tokenCount: 2, rarityPercent: 100 }]);
    });

    it("rejects a late poll on disable, pause, rollback, newer metadata, active retries or loss of ownership", () => {
        const trait = {
            key: NFT111K_METADATA.Type,
            value: NFT111K_METADATA.Egg,
        };
        const scope = { ...install, contract, trait };
        const id = "129";
        observe(id, [trait]);
        own(id);
        const apply = (
            snapshot: NonNullable<ReturnType<typeof metadata.pollToken>>,
        ) =>
            metadata.applyPolledMetadata(
                scope,
                snapshot,
                {
                    uri: "https://metadata.example/129",
                    rawJson: "{}",
                    attributes: [],
                },
                () => {
                    throw new Error("stale write");
                },
            );
        const snapshot = metadata.pollToken(scope, id)!;
        const installs = new SqliteCollectionExtensions(debug);
        installs.upsertInstall({ ...install, enabled: false });
        expect(apply(snapshot)).toBe(false);
        installs.upsertInstall(install);
        const status = db.prepare(
            "UPDATE collections SET status=? WHERE collection_id=?",
        );
        status.run(COLLECTION_STATUS.Paused, collectionId);
        expect(apply(snapshot)).toBe(false);
        status.run(COLLECTION_STATUS.Live, collectionId);
        advanceChainSyncRevision(chainId);
        expect(apply(snapshot)).toBe(false);
        const current = metadata.pollToken(scope, id)!;
        observe(id, [trait]);
        expect(apply(current)).toBe(false);
        const request = metadata.pollToken(scope, id)!;
        const attempt = metadata.begin(
            metadata.target(chainId, collectionId, id)!,
            {},
            1,
        )!;
        expect(apply(request)).toBe(false);
        expect(
            db
                .prepare(
                    "SELECT lease_owner FROM metadata_pending WHERE collection_id=? AND token_id=?",
                )
                .get(collectionId, id),
        ).toEqual({ lease_owner: attempt.owner });
        db.prepare("DELETE FROM metadata_pending WHERE collection_id=?").run(
            collectionId,
        );
        db.prepare("DELETE FROM nft_balances WHERE collection_id=?").run(
            collectionId,
        );
        expect(apply(request)).toBe(false);
        expect(readCanonicalTokenTraits(chainId, collectionId, id)).toEqual([
            trait,
        ]);
    });
});
