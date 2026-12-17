import { NFT111K_METADATA, nft111kTraitCatalog } from "../extensions/111k.js";
import { TRAIT_CATALOG } from "../types/trait-catalog.js";
import { readViewStatus } from "./trait-catalog.js";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db, setDbPath } from "../database/db.js";
import {
    ARTGOD_SPAN_ATTRIBUTE,
    ARTGOD_SPAN_NAME,
} from "../observability/artgod-span-attributes.js";
import type { ApmPort, SpanAttributes } from "../observability/apm.js";
import {
    COLLECTION_STANDARD,
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
    OPENSEA_STREAM_INGESTION_STATUS,
    TOKEN_BROWSER_STATUS,
} from "../types/browse.js";
import {
    TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    TOKEN_ATTRIBUTE_SOURCE_KIND,
    type TokenAttributeSourceKind,
} from "../types/token-attributes.js";
import {
    TOKEN_RECORD_KIND,
    type TokenRecordKind,
} from "../types/token-records.js";
import { SqliteCollectionsReadModel } from "./collections.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const OWNER_A = "0x1111111111111111111111111111111111111111";
const OWNER_B = "0x2222222222222222222222222222222222222222";
const TEST_COLLECTION_EXTENSION_SOURCE_KEY = "test_extension";
const TEST_METADATA_TRAIT = { key: "Metadata Trait", value: "Canonical" };
const TEST_EXTENSION_TRAIT = { key: "Extension Trait", value: "Synthetic" };

class CapturingApm implements ApmPort {
    readonly spans: Array<{ name: string; attributes: SpanAttributes }> = [];

    async withSpan<T>(
        name: string,
        attributes: SpanAttributes,
        run: () => Promise<T>,
    ): Promise<T> {
        this.spans.push({ name, attributes });
        return run();
    }

    withSyncSpan<T>(name: string, attributes: SpanAttributes, run: () => T): T {
        this.spans.push({ name, attributes });
        return run();
    }
}

describe("SqliteCollectionsReadModel observability", () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), "artgod-collections-read-"));
        setDbPath(join(tempDir, "test.sqlite"));
        createSchema();
    });

    afterEach(() => {
        setDbPath(join(tmpdir(), "artgod-collections-read-closed.sqlite"));
        rmSync(tempDir, { recursive: true, force: true });
    });

    it("keeps pending members visible, uses scoped rarity and keeps canonical and derived values independent", () => {
        const reader = new SqliteCollectionsReadModel([ZERO_ADDRESS]);
        db.exec(
            "CREATE TABLE collection_extension_installs(chain_id INTEGER,collection_id INTEGER,enabled INTEGER,PRIMARY KEY(chain_id,collection_id)); INSERT INTO collection_extension_installs VALUES(1,1,1)",
        );
        db.exec(
            readFileSync(
                new URL(
                    "../../database/migrations/078_trait_catalogs.sql",
                    import.meta.url,
                ),
                "utf8",
            ),
        );
        db.exec(
            readFileSync(
                new URL(
                    "../../database/migrations/047_token_attributes_source_attribute_index.sql",
                    import.meta.url,
                ),
                "utf8",
            ),
        );
        const block = { key: NFT111K_METADATA.CollectionBlock, value: "DriMi" };
        const descriptor = nft111kTraitCatalog.classify([block]);
        const version = nft111kTraitCatalog.availableVersion(descriptor);
        const viewId = descriptor.id;
        db.prepare("INSERT INTO trait_catalog_views VALUES(1,1,?,?,1)").run(
            viewId,
            JSON.stringify(descriptor),
        );
        db.prepare(
            "INSERT INTO trait_catalog_generations(generation,chain_id,collection_id,view_id,mapper_version) VALUES(1,1,1,?,?)",
        ).run(viewId, version);
        const native = { key: "01 Background", value: "blue" };
        for (const id of ["1", "2", "3"]) {
            insertToken(id, id);
            insertBalance(id, id === "1" ? OWNER_A : OWNER_B);
            insertTokenTrait(id, native.key, native.value);
            insertTokenTrait(
                id,
                "Extension",
                "Value",
                TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
                "fixture",
            );
            if (id !== "3")
                db.prepare(
                    "INSERT INTO trait_catalog_members(chain_id,collection_id,view_id,token_id,revision,scope_key) VALUES(1,1,?,?,1,?)",
                ).run(viewId, id, block.key);
        }
        const projection = nft111kTraitCatalog.project(descriptor, version, [
            native,
        ]);
        db.prepare(
            "INSERT INTO trait_catalog_projections VALUES(1,1,?,1,'1',1,?)",
        ).run(viewId, JSON.stringify(projection.tree));
        db.prepare(
            "INSERT INTO trait_catalog_values(chain_id,collection_id,view_id,generation,token_id,field_id,label,value,native_key,native_value,native_field_key) VALUES(1,1,?,1,'1',?,?,?,?,?,?)",
        ).run(
            viewId,
            "background",
            "Background",
            "Blue",
            native.key,
            native.value,
            null,
        );
        const traitContext = {
            catalog: TRAIT_CATALOG.Derived,
            generation: 1,
            viewId,
        };
        const params = { chainId: 1, collectionId: 1, traitContext, limit: 4 };
        expect(readViewStatus(1, 1, nft111kTraitCatalog)).toMatchObject([
            { id: viewId, classified: 2, ready: 1, pinnedTraits: [block] },
        ]);
        db.prepare(
            "UPDATE trait_catalog_members SET scope_key=? WHERE token_id='2'",
        ).run(NFT111K_METADATA.CollectionBlockAlias);
        expect(
            readViewStatus(1, 1, nft111kTraitCatalog)[0].pinnedTraits,
        ).toEqual([]);
        for (const tokenStatus of [
            TOKEN_BROWSER_STATUS.All,
            TOKEN_BROWSER_STATUS.Listed,
            TOKEN_BROWSER_STATUS.ListedThenUnlisted,
        ]) {
            const page = reader.listCollectionTokens({
                ...params,
                tokenStatus,
            });
            expect(page.totalItems).toBe(2);
            expect(page.items.map((x) => x.tokenId)).toEqual(["1", "2"]);
            expect(page.items[1].attributes).toEqual([]);
            expect(
                reader.listCollectionTokens({
                    ...params,
                    tokenStatus,
                    traitFilters: [{ key: "background", value: "Blue" }],
                }).totalItems,
            ).toBe(1);
        }
        expect(
            reader.getCollectionTokenDetail({ ...params, tokenId: "1" })
                .attributes,
        ).toMatchObject([{ key: "background", native, rarityPercent: 50 }]);
        expect(
            reader.getCollectionTokenDetail({ ...params, tokenId: "2" })
                .traitTree,
        ).toBeNull();
        expect(() =>
            reader.getCollectionTokenPreview({ ...params, tokenId: "3" }),
        ).toThrow("outside this view");
        expect(
            reader
                .listCollectionHolders(params)
                .items.map((x) => x.heldPercent),
        ).toEqual([50, 50]);
        expect(
            reader
                .listCollectionTokenCardsByIds({
                    ...params,
                    tokenIds: ["1", "3"],
                })
                .map((x) => x.tokenId),
        ).toEqual(["1"]);
        expect(
            reader.listCollectionTraitCatalog({
                ...params,
                keys: ["background"],
            }),
        ).toMatchObject([
            { nativeKey: null, values: [{ native, tokenCount: 1 }] },
        ]);
        expect(
            reader.listCollectionTraitFacets(1, 1, undefined, {
                traitContext: {
                    ...traitContext,
                    catalog: TRAIT_CATALOG.Canonical,
                },
            }),
        ).toMatchObject([
            {
                key: native.key,
                nativeKey: native.key,
                values: [{ native, tokenCount: 2 }],
            },
        ]);
        expect(() =>
            reader.listCollectionHolders({
                ...params,
                traitContext: { ...traitContext, generation: 2 },
            }),
        ).toThrow("Reload");
        // The token's exact value can remain bound even when another value in
        // the same field makes navigation by native range ambiguous.
        const insertLevel = db.prepare(
            `INSERT INTO trait_catalog_values(chain_id,collection_id,view_id,generation,token_id,field_id,label,value,native_key,native_value,native_field_key)
             VALUES(1,1,?,1,?,'level','Level',?,'Level',?,?)`,
        );
        insertLevel.run(viewId, "1", "1", "1", "Level");
        const levelOnFirstToken = () =>
            reader
                .getCollectionTokenDetail({ ...params, tokenId: "1" })
                .attributes.find((trait) => trait.key === "level");
        const exactBinding = { key: "Level", value: "1" };
        expect(levelOnFirstToken()).toMatchObject({
            native: exactBinding,
            nativeKey: "Level",
        });
        db.prepare(
            "INSERT INTO trait_catalog_projections VALUES(1,1,?,1,'2',1,'[]')",
        ).run(viewId);
        insertLevel.run(viewId, "2", "2", "2", null);
        expect(levelOnFirstToken()).toMatchObject({
            native: exactBinding,
            nativeKey: null,
        });
        const groupContext = {
            viewId: null,
            generation: null,
            catalog: TRAIT_CATALOG.Canonical,
            groupId: descriptor.parent!.id,
        };
        // A group combines canonical facts from all child blocks regardless of projection readiness.
        const second = nft111kTraitCatalog.classify([
            { ...block, value: "another block" },
        ]);
        db.prepare("INSERT INTO trait_catalog_views VALUES(1,1,?,?,2)").run(
            second.id,
            JSON.stringify(second),
        );
        db.prepare(
            "INSERT INTO trait_catalog_generations(generation,chain_id,collection_id,view_id,mapper_version) VALUES(2,1,1,?,?)",
        ).run(second.id, version);
        db.prepare(
            "DELETE FROM trait_catalog_projections WHERE generation=1 AND token_id='2'",
        ).run();
        db.prepare(
            "UPDATE trait_catalog_members SET view_id=? WHERE token_id='2'",
        ).run(second.id);
        insertTokenTrait("1", block.key, block.value);
        insertTokenTrait("2", block.key, "another block");
        const groupTokens = reader.listCollectionTokens({
            ...params,
            traitContext: groupContext,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
        });
        expect(groupTokens.items.map((token) => token.tokenId).sort()).toEqual([
            "1",
            "2",
        ]);
        expect(
            reader.listCollectionTokens({
                ...params,
                traitContext: { ...groupContext, groupId: undefined },
                tokenStatus: TOKEN_BROWSER_STATUS.All,
            }).totalItems,
        ).toBe(3);
        expect(
            reader.listCollectionTraitFacets(1, 1, undefined, {
                traitContext: groupContext,
                keys: nft111kTraitCatalog.aggregateFacetKeys,
            }),
        ).toMatchObject([
            {
                key: block.key,
                values: [
                    { value: block.value, tokenCount: 1 },
                    { value: "another block", tokenCount: 1 },
                ],
            },
        ]);
    });

    it("exposes durable OpenSea readiness while current synchronization retries", () => {
        const readyAt = "2026-07-12 00:57:00";
        db.prepare(
            "INSERT INTO collections " +
                "(chain_id, collection_id, slug, address, standard, status, opensea_slug, opensea_status, opensea_ready_at, created_at, updated_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
            1,
            7,
            "ready-retrying",
            "0x7777777777777777777777777777777777777777",
            COLLECTION_STANDARD.Erc721,
            COLLECTION_STATUS.Live,
            "ready-retrying-opensea",
            OPENSEA_COLLECTION_STATUS.Retrying,
            readyAt,
            readyAt,
            readyAt,
        );

        const page = new SqliteCollectionsReadModel([
            ZERO_ADDRESS,
        ]).listCollections({
            chainId: 1,
            status: COLLECTION_STATUS.Live,
            limit: 10,
        });

        expect(page.items).toEqual([
            expect.objectContaining({
                collectionId: 7,
                openseaStatus: OPENSEA_COLLECTION_STATUS.Retrying,
                openseaReadyAt: readyAt,
            }),
        ]);
    });

    it("returns UTC completion times without advancing for an unfinished reconciliation", () => {
        const initialSnapshotAt = "2026-07-12 00:50:00";
        const reconciliationAt = "2026-07-12 00:55:00";
        db.prepare(
            "INSERT INTO collections " +
                "(chain_id, collection_id, slug, address, standard, status, opensea_snapshot_completed_at, created_at, updated_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
            1,
            8,
            "snapshot-heartbeat",
            "0x8888888888888888888888888888888888888888",
            COLLECTION_STANDARD.Erc721,
            COLLECTION_STATUS.Live,
            null,
            initialSnapshotAt,
            initialSnapshotAt,
        );

        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);
        const readSnapshotTime = () =>
            readModel.listCollections({ chainId: 1, limit: 10 }).items[0]
                ?.openseaSnapshotRefreshedAt;
        expect(readSnapshotTime()).toBeNull();

        db.prepare(
            "UPDATE collections SET opensea_snapshot_completed_at = ? WHERE chain_id = ? AND collection_id = ?",
        ).run(initialSnapshotAt, 1, 8);
        expect(readSnapshotTime()).toBe("2026-07-12T00:50:00Z");

        db.prepare(
            "UPDATE collections SET opensea_reconcile_completed_at = ? WHERE chain_id = ? AND collection_id = ?",
        ).run(reconciliationAt, 1, 8);

        expect(readSnapshotTime()).toBe("2026-07-12T00:55:00Z");

        // Starting a later attempt must not replace the last successful completion.
        db.prepare(
            "UPDATE collections SET opensea_reconcile_started_at = ? WHERE chain_id = ? AND collection_id = ?",
        ).run("2026-07-12 01:10:00", 1, 8);
        expect(readSnapshotTime()).toBe("2026-07-12T00:55:00Z");
    });

    it("does not run a previous-page token query on first page", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.Listed,
            limit: 1,
        });

        expect(page.prevCursor).toBeNull();
        expect(page.nextCursor).toEqual(expect.any(String));
        expect(page.totalItems).toBe(2);
        expect(apm.spans.map((span) => span.name)).not.toContain(
            "backend.collection.db.tokens_prev_cursor",
        );
        expect(apm.spans).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    name: "backend.collection.db.tokens_page",
                    attributes: expect.objectContaining({
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionTokenStatus]:
                            TOKEN_BROWSER_STATUS.Listed,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionCursorPresent]: false,
                    }),
                }),
            ]),
        );
    });

    it("hydrates listing prices after all-token page selection", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        insertToken("10", "1000");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            limit: 3,
        });

        expect(page.items.map((token) => token.tokenId)).toEqual([
            "1",
            "2",
            "10",
        ]);
        expect(page.items.map((token) => token.listingPrice)).toEqual([
            "100",
            "200",
            "1000",
        ]);
        expect(apm.spans).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    name: "backend.collection.db.tokens_listing_hydration",
                    attributes: expect.objectContaining({
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionTokenStatus]:
                            TOKEN_BROWSER_STATUS.All,
                        [ARTGOD_SPAN_ATTRIBUTE.TokensCount]: 3,
                    }),
                }),
            ]),
        );
    });

    it("hydrates token cards from normalized traits beyond metadata JSON", () => {
        insertToken("1", "100");
        insertTokenTrait("1", "Power", "9964");
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            limit: 1,
        });
        const cards = readModel.listCollectionTokenCardsByIds({
            chainId: 1,
            collectionId: 1,
            tokenIds: ["1"],
        });

        expect(page.items[0]?.attributes).toEqual([
            { key: "Power", value: "9964" },
        ]);
        expect(cards[0]?.attributes).toEqual([{ key: "Power", value: "9964" }]);
    });

    it("lists token rows without canonical metadata when normalized traits match", () => {
        insertBareToken("metadata-less-token");
        insertTokenTrait("metadata-less-token", "Power", "9964");
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            traitFilters: [{ key: "Power", value: "9964" }],
            limit: 1,
        });

        expect(page.items).toEqual([
            expect.objectContaining({
                tokenId: "metadata-less-token",
                name: null,
                image: null,
                attributes: [{ key: "Power", value: "9964" }],
            }),
        ]);
        expect(page.totalItems).toBe(1);
    });

    it("omits sources for blank tokens and inline or unsupported references", () => {
        insertBareToken("1");
        insertToken("2", "100");
        db.prepare(
            "UPDATE token_metadata SET uri = ?, image = ?, animation_url = ? WHERE token_id = '2'",
        ).run(
            "data:application/json,e30=",
            "data:image/png;base64,AA==",
            "javascript:alert(1)",
        );
        const reader = new SqliteCollectionsReadModel([ZERO_ADDRESS]);
        for (const tokenId of ["1", "2"]) {
            const detail = reader.getCollectionTokenDetail({
                chainId: 1,
                collectionId: 1,
                tokenId,
            });
            expect(detail.sources).toBeUndefined();
        }
    });

    it("prefers cached token image paths for token card read models", () => {
        insertToken("1", "100");
        db.prepare(
            "UPDATE token_metadata SET image = ? WHERE chain_id = ? AND collection_id = ? AND token_id = ?",
        ).run("ipfs://source-image", 1, 1, "1");
        db.prepare(
            "INSERT INTO token_image_cache " +
                "(chain_id, collection_id, token_id, source_image_url, requested_max_dimension, cache_key, content_type, source_bytes, cached_bytes, relative_path, public_path) " +
                "VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)",
        ).run(
            1,
            1,
            "1",
            "ipfs://source-image",
            "cache-key",
            "image/webp",
            100,
            80,
            "1/1/1/cache.webp",
            "/media/token-images/1/1/1/cache.webp",
        );
        const readModel = new SqliteCollectionsReadModel(
            [ZERO_ADDRESS],
            undefined,
            {
                ipfsGatewayOrigin: "https://gateway.example",
            },
        );

        const detail = readModel.getCollectionTokenDetail({
            chainId: 1,
            collectionId: 1,
            tokenId: "1",
        });
        expect(detail.image).toBe("/media/token-images/1/1/1/cache.webp");
        expect(detail.sources).toEqual({
            metadata: null,
            image: "https://gateway.example/ipfs/source-image",
            animation: null,
        });
        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            limit: 1,
        });
        const preview = readModel.getCollectionTokenPreview({
            chainId: 1,
            collectionId: 1,
            tokenId: "1",
        });
        const cards = readModel.listCollectionTokenCardsByIds({
            chainId: 1,
            collectionId: 1,
            tokenIds: ["1"],
        });

        expect(page.items[0]?.image).toBe(
            "/media/token-images/1/1/1/cache.webp",
        );
        expect(preview.image).toBe("/media/token-images/1/1/1/cache.webp");
        expect(cards[0]?.image).toBe("/media/token-images/1/1/1/cache.webp");
    });

    it("resolves uncached IPFS media through the configured gateway", () => {
        insertToken("1003", "100");
        db.prepare(
            "UPDATE token_metadata SET image = ?, animation_url = ? WHERE chain_id = ? AND collection_id = ? AND token_id = ?",
        ).run(
            "ipfs://bafybeie7t5ehlwnhs5jh3r5pbqx7q2gvjpvzgm3zsftxxwrupzsaiemlpq/1003.png",
            "ipfs://bafybeie7t5ehlwnhs5jh3r5pbqx7q2gvjpvzgm3zsftxxwrupzsaiemlpq/1003.html",
            1,
            1,
            "1003",
        );
        const readModel = new SqliteCollectionsReadModel(
            [ZERO_ADDRESS],
            undefined,
            {
                ipfsGatewayOrigin: "https://gateway.example/ipfs",
            },
        );

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            limit: 1,
        });
        const detail = readModel.getCollectionTokenDetail({
            chainId: 1,
            collectionId: 1,
            tokenId: "1003",
        });
        const preview = readModel.getCollectionTokenPreview({
            chainId: 1,
            collectionId: 1,
            tokenId: "1003",
        });
        const cards = readModel.listCollectionTokenCardsByIds({
            chainId: 1,
            collectionId: 1,
            tokenIds: ["1003"],
        });

        const imageUrl =
            "https://gateway.example/ipfs/bafybeie7t5ehlwnhs5jh3r5pbqx7q2gvjpvzgm3zsftxxwrupzsaiemlpq/1003.png";
        const animationUrl =
            "https://gateway.example/ipfs/bafybeie7t5ehlwnhs5jh3r5pbqx7q2gvjpvzgm3zsftxxwrupzsaiemlpq/1003.html";
        expect(page.items[0]?.image).toBe(imageUrl);
        expect(cards[0]?.image).toBe(imageUrl);
        expect(detail.image).toBe(imageUrl);
        expect(detail.animationUrl).toBe(animationUrl);
        expect(preview.image).toBe(imageUrl);
        expect(preview.animationUrl).toBe(animationUrl);
    });

    it("maps normalized token attributes onto token card and detail read models", () => {
        insertToken("1", "100");
        db.prepare(
            "UPDATE token_metadata SET attributes_json = ? WHERE chain_id = ? AND collection_id = ? AND token_id = ?",
        ).run(
            JSON.stringify([
                { traitType: "Mode", value: "RawOnly" },
                { traitType: "Rank", value: 1 },
            ]),
            1,
            1,
            "1",
        );
        insertTokenTrait("1", "Mode", "Terrain");
        insertTokenTrait("1", "Rank", "7");
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            limit: 1,
        });
        const detail = readModel.getCollectionTokenDetail({
            chainId: 1,
            collectionId: 1,
            tokenId: "1",
        });

        expect(page.items[0]?.attributes).toEqual([
            { key: "Mode", value: "Terrain" },
            { key: "Rank", value: "7" },
        ]);
        expect(detail.attributes).toEqual([
            {
                key: "Mode",
                value: "Terrain",
                tokenCount: null,
                rarityPercent: null,
                marketplaceBiddingSupported: true,
            },
            {
                key: "Rank",
                value: "7",
                tokenCount: null,
                rarityPercent: null,
                marketplaceBiddingSupported: true,
            },
        ]);
    });

    it("shares ordered normalized traits between cards and metadata-less previews", () => {
        insertBareToken("1");
        insertBareToken("2");
        insertTokenTrait(
            "1",
            TEST_METADATA_TRAIT.key,
            TEST_METADATA_TRAIT.value,
        );
        insertTokenTrait(
            "1",
            TEST_EXTENSION_TRAIT.key,
            TEST_EXTENSION_TRAIT.value,
            TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            TEST_COLLECTION_EXTENSION_SOURCE_KEY,
        );
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);
        const scope = { chainId: 1, collectionId: 1 };
        const preview = readModel.getCollectionTokenPreview({
            ...scope,
            tokenId: "1",
        });
        const [card] = readModel.listCollectionTokenCardsByIds({
            ...scope,
            tokenIds: ["1"],
        });

        expect(preview.attributes).toEqual([
            TEST_EXTENSION_TRAIT,
            TEST_METADATA_TRAIT,
        ]);
        expect(preview.attributes).toEqual(card.attributes);
        expect(preview.traitSummary).toBeNull();
        expect(
            readModel.getCollectionTokenPreview({ ...scope, tokenId: "2" })
                .attributes,
        ).toEqual([]);
    });

    it("lists only metadata-backed trait targets as marketplace-bidding supported", () => {
        insertBareToken("1");
        insertTokenTrait(
            "1",
            TEST_METADATA_TRAIT.key,
            TEST_METADATA_TRAIT.value,
        );
        insertTokenTrait(
            "1",
            TEST_EXTENSION_TRAIT.key,
            TEST_EXTENSION_TRAIT.value,
            TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            TEST_COLLECTION_EXTENSION_SOURCE_KEY,
        );
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        expect(
            readModel.listMarketplaceBiddingSupportedTraits({
                chainId: 1,
                collectionId: 1,
                traits: [TEST_METADATA_TRAIT, TEST_EXTENSION_TRAIT],
            }),
        ).toEqual([TEST_METADATA_TRAIT]);
    });

    it("marks trait facets as marketplace-supported only for metadata-backed values", () => {
        insertBareToken("1");
        insertTraitStat(TEST_METADATA_TRAIT.key, TEST_METADATA_TRAIT.value, 1);
        insertTraitStat(
            TEST_EXTENSION_TRAIT.key,
            TEST_EXTENSION_TRAIT.value,
            1,
        );
        insertTokenTrait(
            "1",
            TEST_METADATA_TRAIT.key,
            TEST_METADATA_TRAIT.value,
        );
        insertTokenTrait(
            "1",
            TEST_EXTENSION_TRAIT.key,
            TEST_EXTENSION_TRAIT.value,
            TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            TEST_COLLECTION_EXTENSION_SOURCE_KEY,
        );
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const facets = readModel.listCollectionTraitFacets(1, 1);

        expect(
            facets.flatMap((facet) =>
                facet.values.map((value) => ({
                    key: facet.key,
                    value: value.value,
                    marketplaceBiddingSupported:
                        value.marketplaceBiddingSupported,
                })),
            ),
        ).toEqual([
            {
                key: TEST_EXTENSION_TRAIT.key,
                value: TEST_EXTENSION_TRAIT.value,
                marketplaceBiddingSupported: false,
            },
            {
                key: TEST_METADATA_TRAIT.key,
                value: TEST_METADATA_TRAIT.value,
                marketplaceBiddingSupported: true,
            },
        ]);
    });

    it("marks extension-synthetic token rows as not marketplace-bidding supported", () => {
        insertBareToken("1");
        insertBareToken(
            "unminted-tile-921",
            TOKEN_RECORD_KIND.ExtensionSynthetic,
        );
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            limit: 10,
        });
        const syntheticDetail = readModel.getCollectionTokenDetail({
            chainId: 1,
            collectionId: 1,
            tokenId: "unminted-tile-921",
        });

        expect(page.totalItems).toBe(2);
        expect(page.marketplaceBiddingSupportedTotalItems).toBe(1);
        expect(
            page.items.map((token) => ({
                tokenId: token.tokenId,
                marketplaceBiddingSupported: token.marketplaceBiddingSupported,
            })),
        ).toEqual([
            {
                tokenId: "1",
                marketplaceBiddingSupported: true,
            },
            {
                tokenId: "unminted-tile-921",
                marketplaceBiddingSupported: false,
            },
        ]);
        expect(syntheticDetail.marketplaceBiddingSupported).toBe(false);
    });

    it("short-circuits listed-token trait filters when no tokens match", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        insertTokenTrait("1", "Hat", "Beanie");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.Listed,
            traitFilters: [{ key: "Mode", value: "Terrain" }],
            limit: 250,
        });

        expect(page.items).toEqual([]);
        expect(page.totalItems).toBe(0);
        expect(page.rangeStart).toBe(0);
        expect(apm.spans.map((span) => span.name)).toContain(
            ARTGOD_SPAN_NAME.CollectionTraitFilterTokenCandidates,
        );
        expect(apm.spans.map((span) => span.name)).not.toContain(
            "backend.collection.db.tokens_page",
        );
        expect(apm.spans.map((span) => span.name)).not.toContain(
            "backend.collection.db.tokens_count",
        );
    });

    it("uses exact trait candidates for listed-token pagination", () => {
        insertToken("1", "300");
        insertToken("2", "100");
        insertToken("3", "200");
        insertToken("4", "150");
        insertTokenTrait("1", "Hat", "Beanie");
        insertTokenTrait("1", "Mode", "Terrain");
        insertTokenTrait("2", "Hat", "Cap");
        insertTokenTrait("2", "Mode", "Terrain");
        insertTokenTrait("3", "Hat", "Beanie");
        insertTokenTrait("3", "Mode", "Space");
        insertTokenTrait("4", "Hat", "Beanie");
        insertTokenTrait("4", "Mode", "Terrain");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.Listed,
            traitFilters: [
                { key: "Hat", value: "Beanie" },
                { key: "Mode", value: "Terrain" },
            ],
            limit: 250,
        });

        expect(page.items.map((token) => token.tokenId)).toEqual(["4", "1"]);
        expect(page.items.map((token) => token.listingPrice)).toEqual([
            "150",
            "300",
        ]);
        expect(page.totalItems).toBe(2);
        expect(apm.spans.map((span) => span.name)).toContain(
            ARTGOD_SPAN_NAME.CollectionTraitFilterTokenCandidates,
        );
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.tokens_page",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 2,
                }),
            }),
        );
    });

    it("uses exact trait candidates for all-token pagination", () => {
        insertToken("1", "300");
        insertToken("2", "100");
        insertToken("3", "200");
        insertTokenTrait("1", "Mode", "Terrain");
        insertTokenTrait("2", "Mode", "Space");
        insertTokenTrait("3", "Mode", "Terrain");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            traitFilters: [{ key: "Mode", value: "Terrain" }],
            limit: 250,
        });

        expect(page.items.map((token) => token.tokenId)).toEqual(["1", "3"]);
        expect(page.totalItems).toBe(2);
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.tokens_page",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 2,
                }),
            }),
        );
    });

    it("uses exact trait candidates for listed-then-unlisted pagination", () => {
        insertToken("1", "300");
        insertToken("2", "100");
        insertToken("3", "200");
        insertTokenTrait("1", "Mode", "Terrain");
        insertTokenTrait("2", "Mode", "Space");
        insertTokenTrait("3", "Mode", "Terrain");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.ListedThenUnlisted,
            traitFilters: [{ key: "Mode", value: "Terrain" }],
            limit: 250,
        });

        expect(page.items.map((token) => token.tokenId)).toEqual(["3", "1"]);
        expect(page.totalItems).toBe(2);
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.tokens_page",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 2,
                }),
            }),
        );
    });

    it("uses owner candidates for all-token pagination", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        insertToken("3", "300");
        insertBalance("1", OWNER_A);
        insertBalance("2", OWNER_B);
        insertBalance("3", OWNER_A);
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            owner: OWNER_A,
            limit: 250,
        });

        expect(page.items.map((token) => token.tokenId)).toEqual(["1", "3"]);
        expect(page.totalItems).toBe(2);
        expect(apm.spans.map((span) => span.name)).toContain(
            ARTGOD_SPAN_NAME.CollectionOwnerTokenCandidates,
        );
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.tokens_page",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 2,
                }),
            }),
        );
    });

    it("intersects owner and trait candidates for token pagination", () => {
        insertToken("1", "300");
        insertToken("2", "100");
        insertToken("3", "200");
        insertTokenTrait("1", "Mode", "Terrain");
        insertTokenTrait("2", "Mode", "Terrain");
        insertTokenTrait("3", "Mode", "Space");
        insertBalance("1", OWNER_A);
        insertBalance("2", OWNER_B);
        insertBalance("3", OWNER_A);
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.ListedThenUnlisted,
            traitFilters: [{ key: "Mode", value: "Terrain" }],
            owner: OWNER_A,
            limit: 250,
        });

        expect(page.items.map((token) => token.tokenId)).toEqual(["1"]);
        expect(page.totalItems).toBe(1);
        const spanNames = apm.spans.map((span) => span.name);
        expect(spanNames).toContain(
            ARTGOD_SPAN_NAME.CollectionOwnerTokenCandidates,
        );
        expect(spanNames).toContain(
            ARTGOD_SPAN_NAME.CollectionTraitFilterTokenCandidates,
        );
        expect(
            spanNames.indexOf(ARTGOD_SPAN_NAME.CollectionOwnerTokenCandidates),
        ).toBeLessThan(
            spanNames.indexOf(
                ARTGOD_SPAN_NAME.CollectionTraitFilterTokenCandidates,
            ),
        );
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.tokens_page",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 1,
                }),
            }),
        );
    });

    it("short-circuits owner-filtered traits when the owner has no tokens", () => {
        insertToken("1", "100");
        insertTokenTrait("1", "Mode", "Terrain");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const page = readModel.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.All,
            traitFilters: [{ key: "Mode", value: "Terrain" }],
            owner: OWNER_A,
            limit: 250,
        });

        expect(page.items).toEqual([]);
        expect(page.totalItems).toBe(0);
        expect(apm.spans.map((span) => span.name)).toContain(
            ARTGOD_SPAN_NAME.CollectionOwnerTokenCandidates,
        );
        expect(apm.spans.map((span) => span.name)).not.toContain(
            ARTGOD_SPAN_NAME.CollectionTraitFilterTokenCandidates,
        );
        expect(apm.spans.map((span) => span.name)).not.toContain(
            "backend.collection.db.tokens_page",
        );
    });

    it("hydrates explicit token-card listings without changing caller order", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        insertToken("3", "1");
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const cards = readModel.listCollectionTokenCardsByIds({
            chainId: 1,
            collectionId: 1,
            tokenIds: ["2", "1"],
            includeListings: true,
        });

        expect(cards.map((token) => token.tokenId)).toEqual(["2", "1"]);
        expect(cards.map((token) => token.listingPrice)).toEqual([
            "200",
            "100",
        ]);
    });

    it("uses owner candidates for owner-scoped trait facets", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        insertToken("3", "300");
        insertTokenTrait("1", "Hat", "Beanie");
        insertTokenTrait("1", "Mode", "Terrain");
        insertTokenTrait("1", "Rank", "5");
        insertTokenTrait("2", "Mode", "Space");
        insertTokenTrait("2", "Rank", "100");
        insertTokenTrait("3", "Hat", "Cap");
        insertTokenTrait("3", "Mode", "Terrain");
        insertTokenTrait("3", "Rank", "9");
        insertBalance("1", OWNER_A);
        insertBalance("2", OWNER_B);
        insertBalance("3", OWNER_A);
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const facets = readModel.listCollectionTraitFacets(1, 1, OWNER_A, {
            rangeOnlyKeys: ["Rank"],
        });

        expect(facets).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    key: "Hat",
                    values: [
                        {
                            value: "Beanie",
                            tokenCount: 1,
                            marketplaceBiddingSupported: true,
                        },
                        {
                            value: "Cap",
                            tokenCount: 1,
                            marketplaceBiddingSupported: true,
                        },
                    ],
                }),
                expect.objectContaining({
                    key: "Mode",
                    values: [
                        {
                            value: "Terrain",
                            tokenCount: 2,
                            marketplaceBiddingSupported: true,
                        },
                    ],
                }),
                {
                    key: "Rank",
                    displayKind: "range",
                    minValue: "5",
                    maxValue: "9",
                    values: [],
                },
            ]),
        );
        expect(
            facets.find((facet) => facet.key === "Mode")?.values,
        ).not.toContainEqual({ value: "Space", tokenCount: 1 });
        expect(apm.spans.map((span) => span.name)).toContain(
            ARTGOD_SPAN_NAME.CollectionOwnerTokenCandidates,
        );
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.trait_facets",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 2,
                }),
            }),
        );
    });

    it("keeps owner-scoped marketplace support based on collection metadata traits", () => {
        insertTokenTrait(
            "1",
            TEST_METADATA_TRAIT.key,
            TEST_METADATA_TRAIT.value,
            TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            TEST_COLLECTION_EXTENSION_SOURCE_KEY,
        );
        insertTokenTrait(
            "2",
            TEST_METADATA_TRAIT.key,
            TEST_METADATA_TRAIT.value,
        );
        insertTokenTrait(
            "1",
            TEST_EXTENSION_TRAIT.key,
            TEST_EXTENSION_TRAIT.value,
            TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            TEST_COLLECTION_EXTENSION_SOURCE_KEY,
        );
        insertBalance("1", OWNER_A);
        insertBalance("2", OWNER_B);
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS]);

        const facets = readModel.listCollectionTraitFacets(1, 1, OWNER_A);

        expect(
            facets.flatMap((facet) =>
                facet.values.map((value) => ({
                    key: facet.key,
                    value: value.value,
                    tokenCount: value.tokenCount,
                    marketplaceBiddingSupported:
                        value.marketplaceBiddingSupported,
                })),
            ),
        ).toEqual([
            {
                key: TEST_EXTENSION_TRAIT.key,
                value: TEST_EXTENSION_TRAIT.value,
                tokenCount: 1,
                marketplaceBiddingSupported: false,
            },
            {
                key: TEST_METADATA_TRAIT.key,
                value: TEST_METADATA_TRAIT.value,
                tokenCount: 1,
                marketplaceBiddingSupported: true,
            },
        ]);
    });

    it("returns range-only trait facets without high-cardinality values", () => {
        insertTraitStat("Hat", "Beanie", 2);
        insertTraitStat("???", "123456789", 1);
        insertTraitStat("???", "42", 1);
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const facets = readModel.listCollectionTraitFacets(1, 1, undefined, {
            rangeOnlyKeys: ["???"],
        });

        expect(facets).toEqual([
            expect.objectContaining({
                key: "Hat",
                values: [
                    {
                        value: "Beanie",
                        tokenCount: 2,
                        marketplaceBiddingSupported: false,
                    },
                ],
            }),
            {
                key: "???",
                displayKind: "range",
                minValue: "42",
                maxValue: "123456789",
                values: [],
            },
        ]);
        expect(apm.spans).toEqual(
            expect.arrayContaining([
                {
                    name: "backend.collection.db.trait_facets",
                    attributes: {
                        [ARTGOD_SPAN_ATTRIBUTE.ChainId]: 1,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionId]: 1,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionOwnerPresent]: false,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionExcludeKeysCount]: 1,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionRangeOnlyKeysCount]: 1,
                    },
                },
                {
                    name: "backend.collection.db.trait_range_facets",
                    attributes: {
                        [ARTGOD_SPAN_ATTRIBUTE.ChainId]: 1,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionId]: 1,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionOwnerPresent]: false,
                        [ARTGOD_SPAN_ATTRIBUTE.CollectionRangeOnlyKeysCount]: 1,
                    },
                },
            ]),
        );
    });

    it("returns collection-wide trait catalog counts for requested keys", () => {
        insertTraitStat("Zone", "Holo", 2);
        insertTraitStat("Zone", "Dynacrypts", 1);
        insertTraitStat("Biome", "22", 3);
        insertTraitStat("Mode", "Terrain", 3);
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const facets = readModel.listCollectionTraitCatalog({
            chainId: 1,
            collectionId: 1,
            keys: ["Zone", "Biome", "Missing"],
        });

        expect(facets).toEqual([
            {
                key: "Biome",
                values: [{ value: "22", tokenCount: 3 }],
            },
            {
                key: "Missing",
                values: [],
            },
            {
                key: "Zone",
                values: [
                    { value: "Dynacrypts", tokenCount: 1 },
                    { value: "Holo", tokenCount: 2 },
                ],
            },
        ]);
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.trait_catalog",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionTraitCatalogKeysCount]: 3,
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionTraitFiltersCount]: 0,
                }),
            }),
        );
    });

    it("returns scoped trait catalog counts through exact trait candidates", () => {
        insertToken("1", "100");
        insertToken("2", "200");
        insertToken("3", "300");
        insertTokenTrait("1", "Level", "14");
        insertTokenTrait("1", "Zone", "Holo");
        insertTokenTrait("1", "Biome", "22");
        insertTokenTrait("2", "Level", "14");
        insertTokenTrait("2", "Zone", "Dynacrypts");
        insertTokenTrait("2", "Biome", "22");
        insertTokenTrait("3", "Level", "13");
        insertTokenTrait("3", "Zone", "Holo");
        insertTokenTrait("3", "Biome", "23");
        const apm = new CapturingApm();
        const readModel = new SqliteCollectionsReadModel([ZERO_ADDRESS], apm);

        const facets = readModel.listCollectionTraitCatalog({
            chainId: 1,
            collectionId: 1,
            keys: ["Zone", "Biome"],
            scopeTraitFilters: [{ key: "Level", value: "14" }],
        });

        expect(facets).toEqual([
            {
                key: "Biome",
                values: [{ value: "22", tokenCount: 2 }],
            },
            {
                key: "Zone",
                values: [
                    { value: "Dynacrypts", tokenCount: 1 },
                    { value: "Holo", tokenCount: 1 },
                ],
            },
        ]);
        expect(apm.spans.map((span) => span.name)).toContain(
            ARTGOD_SPAN_NAME.CollectionTraitFilterTokenCandidates,
        );
        expect(apm.spans).toContainEqual(
            expect.objectContaining({
                name: "backend.collection.db.trait_catalog",
                attributes: expect.objectContaining({
                    [ARTGOD_SPAN_ATTRIBUTE.CollectionCandidateTokenIdsCount]: 2,
                }),
            }),
        );
    });
});

function createSchema(): void {
    db.exec(`
        CREATE TABLE collections (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            slug TEXT NOT NULL,
            address TEXT NOT NULL,
            standard TEXT NOT NULL,
            status TEXT NOT NULL,
            token_scope_kind TEXT NOT NULL DEFAULT 'contract_all_tokens',
            scope_start_token_id TEXT,
            scope_total_supply INTEGER,
            deployment_block INTEGER,
            bootstrap_anchor_block INTEGER,
            opensea_slug TEXT,
            opensea_status TEXT,
            opensea_ready_at TEXT,
            opensea_snapshot_completed_at TEXT,
            opensea_reconcile_started_at TEXT,
            opensea_reconcile_completed_at TEXT,
            opensea_stream_ingestion_status TEXT NOT NULL DEFAULT '${OPENSEA_STREAM_INGESTION_STATUS.Enabled}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (chain_id, collection_id)
        );
        CREATE TABLE collection_scope_tokens (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT NOT NULL,
            PRIMARY KEY (chain_id, collection_id, token_id)
        );
        CREATE TABLE tokens (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT NOT NULL,
            record_kind TEXT NOT NULL DEFAULT '${TOKEN_RECORD_KIND.Canonical}',
            token_sort_bucket INTEGER GENERATED ALWAYS AS (
                CASE WHEN token_id <> '' AND token_id NOT GLOB '*[^0-9]*' THEN 0 ELSE 1 END
            ) VIRTUAL,
            token_sort_length INTEGER GENERATED ALWAYS AS (
                CASE WHEN token_id <> '' AND token_id NOT GLOB '*[^0-9]*'
                    THEN LENGTH(CASE WHEN LTRIM(token_id, '0') = '' THEN '0' ELSE LTRIM(token_id, '0') END)
                    ELSE 0
                END
            ) VIRTUAL,
            token_sort_value TEXT GENERATED ALWAYS AS (
                CASE WHEN token_id <> '' AND token_id NOT GLOB '*[^0-9]*'
                    THEN CASE WHEN LTRIM(token_id, '0') = '' THEN '0' ELSE LTRIM(token_id, '0') END
                    ELSE token_id
                END
            ) VIRTUAL,
            PRIMARY KEY (chain_id, collection_id, token_id)
        );
        CREATE INDEX tokens_collection_numeric_sort_idx
            ON tokens (chain_id, collection_id, token_sort_bucket, token_sort_length, token_sort_value, token_id);
        CREATE TABLE token_metadata (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT NOT NULL,
            name TEXT,
            uri TEXT,
            image TEXT,
            animation_url TEXT,
            attributes_json TEXT,
            updated_at TEXT,
            PRIMARY KEY (chain_id, collection_id, token_id)
        );
        CREATE TABLE token_image_cache (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT NOT NULL,
            source_image_url TEXT NOT NULL,
            requested_max_dimension INTEGER,
            cache_key TEXT NOT NULL,
            content_type TEXT NOT NULL,
            source_bytes INTEGER NOT NULL,
            cached_bytes INTEGER NOT NULL,
            width INTEGER,
            height INTEGER,
            relative_path TEXT NOT NULL,
            public_path TEXT NOT NULL,
            created_at TEXT,
            updated_at TEXT,
            PRIMARY KEY (chain_id, collection_id, token_id)
        );
        CREATE TABLE chains(public_chain_id INTEGER,slug TEXT);
        CREATE TABLE orderbook_routes (
            route_id INTEGER PRIMARY KEY, id TEXT UNIQUE,venue TEXT DEFAULT 'opensea',native_id TEXT DEFAULT '',slug TEXT DEFAULT 'fixture',
            market_id INTEGER DEFAULT 1,route_collection_id INTEGER GENERATED ALWAYS AS (collection_id) VIRTUAL,
            target_token TEXT GENERATED ALWAYS AS (token_id) VIRTUAL,price_norm TEXT GENERATED ALWAYS AS (CASE WHEN ltrim(price,'0')='' THEN '0' ELSE ltrim(price,'0') END) VIRTUAL,
            contract TEXT DEFAULT '',confirmed_at INTEGER DEFAULT 2000000000000,
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT,
            price TEXT,
            currency TEXT,
            source_scope_kind TEXT NOT NULL,
            side TEXT,
            source_status TEXT NOT NULL,
            fillability_status TEXT NOT NULL,
            valid_from INTEGER,
            valid_until INTEGER
        );
        CREATE TABLE attribute_keys (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            key TEXT NOT NULL
        );
        CREATE TABLE attributes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            attribute_key_id INTEGER NOT NULL,
            value TEXT NOT NULL
        );
        CREATE TABLE collection_trait_stats (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            attribute_key_id INTEGER NOT NULL,
            attribute_id INTEGER NOT NULL,
            token_count INTEGER NOT NULL
        );
        CREATE TABLE token_attributes (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT NOT NULL,
            attribute_id INTEGER NOT NULL,
            source_kind TEXT NOT NULL,
            source_key TEXT NOT NULL
        );
        CREATE TABLE nft_balances (
            chain_id INTEGER NOT NULL,
            collection_id INTEGER NOT NULL,
            token_id TEXT NOT NULL,
            owner TEXT NOT NULL,
            amount TEXT NOT NULL
        );
    `);
}

function insertToken(tokenId: string, price: string): void {
    db.prepare(
        "INSERT INTO tokens (chain_id, collection_id, token_id) VALUES (?, ?, ?)",
    ).run(1, 1, tokenId);
    db.prepare(
        "INSERT INTO token_metadata (chain_id, collection_id, token_id, name, image, animation_url, attributes_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(1, 1, tokenId, `Token ${tokenId}`, null, null, "[]", "2026-01-01");
    db.prepare(
        "INSERT INTO orderbook_routes (id, chain_id, collection_id, token_id, price, currency, source_scope_kind, side, source_status, fillability_status, valid_from, valid_until) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
        `order-${tokenId}`,
        1,
        1,
        tokenId,
        price,
        ZERO_ADDRESS,
        "token",
        "sell",
        "active",
        "fillable",
        null,
        null,
    );
}

function insertBareToken(
    tokenId: string,
    recordKind: TokenRecordKind = TOKEN_RECORD_KIND.Canonical,
): void {
    db.prepare(
        "INSERT INTO tokens (chain_id, collection_id, token_id, record_kind) VALUES (?, ?, ?, ?)",
    ).run(1, 1, tokenId, recordKind);
}

function insertBalance(tokenId: string, owner: string, amount = "1"): void {
    db.prepare(
        "INSERT INTO nft_balances (chain_id, collection_id, token_id, owner, amount) VALUES (?, ?, ?, ?, ?)",
    ).run(1, 1, tokenId, owner, amount);
}

function insertTokenTrait(
    tokenId: string,
    key: string,
    value: string,
    sourceKind: TokenAttributeSourceKind = TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
    sourceKey = TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
): void {
    const keyId = getOrCreateAttributeKey(key);
    const attributeId = getOrCreateAttribute(keyId, value);
    db.prepare(
        "INSERT INTO token_attributes (chain_id, collection_id, token_id, attribute_id, source_kind, source_key) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(1, 1, tokenId, attributeId, sourceKind, sourceKey);
}

function getOrCreateAttributeKey(key: string): number {
    const row = db
        .prepare(
            "SELECT id FROM attribute_keys WHERE chain_id = ? AND collection_id = ? AND key = ?",
        )
        .get(1, 1, key) as { id: number } | undefined;
    if (row) {
        return row.id;
    }
    const result = db
        .prepare(
            "INSERT INTO attribute_keys (chain_id, collection_id, key) VALUES (?, ?, ?)",
        )
        .run(1, 1, key);
    return Number(result.lastInsertRowid);
}

function getOrCreateAttribute(attributeKeyId: number, value: string): number {
    const row = db
        .prepare(
            "SELECT id FROM attributes WHERE chain_id = ? AND collection_id = ? AND attribute_key_id = ? AND value = ?",
        )
        .get(1, 1, attributeKeyId, value) as { id: number } | undefined;
    if (row) {
        return row.id;
    }
    const result = db
        .prepare(
            "INSERT INTO attributes (chain_id, collection_id, attribute_key_id, value) VALUES (?, ?, ?, ?)",
        )
        .run(1, 1, attributeKeyId, value);
    return Number(result.lastInsertRowid);
}

function insertTraitStat(key: string, value: string, tokenCount: number): void {
    const keyResult = db
        .prepare(
            "INSERT INTO attribute_keys (chain_id, collection_id, key) VALUES (?, ?, ?)",
        )
        .run(1, 1, key);
    const attributeResult = db
        .prepare(
            "INSERT INTO attributes (chain_id, collection_id, attribute_key_id, value) VALUES (?, ?, ?, ?)",
        )
        .run(1, 1, keyResult.lastInsertRowid, value);
    db.prepare(
        "INSERT INTO collection_trait_stats (chain_id, collection_id, attribute_key_id, attribute_id, token_count) VALUES (?, ?, ?, ?, ?)",
    ).run(
        1,
        1,
        keyResult.lastInsertRowid,
        attributeResult.lastInsertRowid,
        tokenCount,
    );
}
