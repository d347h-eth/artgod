import {
    capturedMarketWork,
    prepareAvailable,
} from "../../indexer/tests/helpers/orderbook-work.js";
import { NFT111K_MAINNET_CONTRACT_ADDRESS as nftContract } from "@artgod/shared/extensions/111k";
import { seedAppliedMarketOrder } from "@artgod/shared/testing/applied-market";
import { SqliteCollectionPurgeRepository } from "../src/infra/collections/sqlite-collection-purge-repository.js";
import { it, expect } from "vitest";
import { zeroAddress } from "viem";
import { db } from "@artgod/shared/database";
import { createBackendApp } from "../src/index.js";
import { createBaseEnv } from "../src/config.test-fixture.js";
import { QUERY_CACHE_PROVIDERS } from "../src/ports/query-cache.js";
import { loadBackendConfig } from "../src/config.js";
import {
    createBlockspaceFixture,
    BLOCKSPACE_FIXTURE_SLUG,
} from "../src/testing/blockspace-fixture.js";
import { SqliteOrderbook } from "../../indexer/src/infra/offchain/sqlite-orderbook.js";
import { SqliteOrdersDomain } from "../../indexer/src/infra/domain/orders.js";
import { SqliteTokenSetRegistry } from "../../indexer/src/infra/token-sets/sqlite.js";
import { preparePlacement } from "../../indexer/src/application/offchain/placement-terms.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
} from "../../indexer/src/domain/offchain-jobs.js";
import {
    MARKET_WORK_STAGE,
    ORDERBOOK_VENUE,
} from "../../indexer/src/domain/orderbook.js";

it("publishes the listing before the last cursor and converges after an overlapping omission", async () => {
    const fixture = await createBlockspaceFixture();
    const env = createBaseEnv();
    const app = createBackendApp(
        loadBackendConfig({
            ...env,
            ARTGOD_DB_PATH: fixture.path,
            BACKEND_QUERY_CACHE_PROVIDER: QUERY_CACHE_PROVIDERS.Disabled,
        }),
    );
    const contract = "0x" + "1".repeat(40),
        hash = "0x" + "a".repeat(64),
        maker = "0x" + "2".repeat(40);
    try {
        const collectionId = fixture.collectionId,
            chainId = 1;
        db.raw
            .prepare(
                "UPDATE collections SET opensea_slug=? WHERE collection_id=?",
            )
            .run(BLOCKSPACE_FIXTURE_SLUG, collectionId);
        db.raw
            .prepare(
                "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,'1')",
            )
            .run(collectionId, contract);
        const binding = {
            chainId,
            collectionId,
            venue: ORDERBOOK_VENUE.OpenSea,
            slug: BLOCKSPACE_FIXTURE_SLUG,
            contract,
        };
        const book = new SqliteOrderbook(() => Date.now() - 10_000),
            sets = new SqliteTokenSetRegistry();
        const orders = new SqliteOrdersDomain(env.WETH_ADDRESS!, async () => {
            throw Error("Unexpected validation RPC");
        });
        const raw = {
            source: binding.venue,
            chainId,
            collectionId,
            orderId: hash,
            eventType: OPENSEA_REST_EVENT_TYPE.Listing,
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
            receivedAt: Date.now(),
            dedupeKey: hash,
            payload: {
                status: "ACTIVE",
                order_hash: hash,
                protocol_data: {
                    parameters: {
                        offerer: maker,
                        startTime: "1",
                        endTime: "2100000000",
                        offer: [
                            {
                                itemType: 2,
                                token: contract,
                                identifierOrCriteria: "1",
                            },
                        ],
                        consideration: [
                            {
                                itemType: 0,
                                token: zeroAddress,
                                startAmount: "792",
                                endAmount: "792",
                                recipient: maker,
                            },
                            {
                                itemType: 0,
                                token: zeroAddress,
                                startAmount: "8",
                                endAmount: "8",
                                recipient: "0x" + "3".repeat(40),
                            },
                        ],
                    },
                },
            },
        };
        const normalize = async () => {
            await prepareAvailable(book, sets, env.WETH_ADDRESS!);
            return capturedMarketWork().at(-1)!;
        };
        const price = async () => {
            const response = await app.inject({
                url: `/api/ethereum/${BLOCKSPACE_FIXTURE_SLUG}/1/card`,
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().token.listingPrice;
        };
        const first = book.beginRead(binding);
        first.observe(raw);
        const created = await normalize();
        orders.settlePreparedPlacement(created!, book);
        expect(await price()).toBe("800");
        first.close(); // offers endpoint failed
        expect(
            db.raw
                .prepare("SELECT cutoff FROM orderbook_markets")
                .pluck()
                .get(),
        ).toBe(0);
        const missing = book.beginRead(binding);
        await missing.complete();
        missing.close();
        const withdrawal = await normalize();
        orders.settlePreparedPlacement(withdrawal!, book);
        expect(await price()).toBeNull();

        const later = book.beginRead(binding);
        later.observe(raw);
        later.close();
        const relisted = await normalize();
        const empty = book.beginRead(binding);
        await empty.complete();
        empty.close();
        const again = await normalize();
        for (const job of [again!, relisted!, again!, relisted!])
            orders.settlePreparedPlacement(job, book);
        expect(await price()).toBeNull();
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                )
                .pluck()
                .get(),
        ).toBe(0);
        const posted = Math.floor(Date.now() / 1000) - 5;
        const introduce = async (n: string, localId = collectionId) => {
            const orderId = "0x" + n.repeat(64);
            const poll = book.beginRead({ ...binding, collectionId: localId });
            poll.observe({
                ...raw,
                orderId,
                collectionId: localId,
                dedupeKey: orderId,
                receivedAt: Date.now(),
                payload: {
                    ...raw.payload,
                    order_hash: orderId,
                    order_created_at: posted,
                },
            });
            await poll.complete();
            poll.close();
            await prepareAvailable(book, sets, env.WETH_ADDRESS!);
            return book.due(MARKET_WORK_STAGE.Settle, 1);
        };
        for (const work of await introduce("b"))
            orders.settlePreparedPlacement(work, book);
        const base = `/api/ethereum/${BLOCKSPACE_FIXTURE_SLUG}`;
        for (const url of [
            base + "/activity?kind=listings",
            base + "/1/activity?kind=listings",
            base + "/activity?kind=listings&maker=" + maker,
        ]) {
            const result = await app.inject({ url });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json().activities.items).toMatchObject([
                {
                    maker,
                    tokenId: "1",
                    sourceName: binding.venue,
                    occurredAt: posted,
                    price: "800",
                    currency: zeroAddress,
                },
            ]);
        }
        const late = await introduce("c");
        expect(late.length).toBeGreaterThan(0);
        new SqliteCollectionPurgeRepository().purgeCollectionData({
            chainId,
            collectionId,
        });
        const nextId = Number(
            db.raw
                .prepare(
                    "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,?,?,'erc721','live','contract_all_tokens',?)",
                )
                .run(binding.slug, contract, binding.slug).lastInsertRowid,
        );
        expect(nextId).not.toBe(collectionId);
        for (const work of late) orders.settlePreparedPlacement(work, book);
        for (const work of await introduce("c", nextId))
            orders.settlePreparedPlacement(work, book);
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM activities WHERE listing_day IS NOT NULL",
                )
                .pluck()
                .get(),
        ).toBe(0);
        expect(
            db.raw
                .prepare(
                    "SELECT collection_id FROM orderbook_routes WHERE native_id=?",
                )
                .pluck()
                .get("0x" + "c".repeat(64)),
        ).toBe(nextId);
    } finally {
        await app.close();
        fixture.close();
    }
});

it("selects a route per token before paging and falls back to the remaining venue after settlement", async () => {
    const fixture = await createBlockspaceFixture(),
        env = createBaseEnv(),
        id = fixture.collectionId,
        at = Date.now() - 4000;
    const app = createBackendApp(
        loadBackendConfig({
            ...env,
            ARTGOD_DB_PATH: fixture.path,
            BACKEND_QUERY_CACHE_PROVIDER: QUERY_CACHE_PROVIDERS.Disabled,
        }),
    );
    const owner = "0x" + "2".repeat(40),
        book = new SqliteOrderbook();
    const domain = new SqliteOrdersDomain(env.WETH_ADDRESS!, async () => {
        throw Error("unexpected validation RPC");
    });
    const vvv = {
        chainId: 1,
        collectionId: id,
        venue: ORDERBOOK_VENUE.Vvv,
        slug: "111k",
        contract: nftContract,
    };
    const base = `/api/ethereum/${BLOCKSPACE_FIXTURE_SLUG}`;
    const get = async (url: string) => {
        const response = await app.inject({ url });
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
    };
    try {
        db.raw
            .prepare(
                "UPDATE collections SET address=?,opensea_slug=slug WHERE collection_id=?",
            )
            .run(nftContract, id);
        const market = book.bind(vvv)!;
        const token = db.raw.prepare(
            "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,?)",
        );
        for (const n of ["1", "2", "3"]) token.run(id, nftContract, n);
        const seed = (
            orderId: string,
            n: string,
            price: string,
            currency: string,
            venue: string,
        ) => {
            db.raw
                .prepare(
                    `INSERT INTO orders(id,chain_id,collection_id,kind,side,source,maker,contract_address,token_id,quantity,price,currency,fillability_status,source_status,observed_at,valid_until)
                VALUES(?,1,?,'seaport','sell',?,?,?,?,'1',?,?,'fillable','active',?,2100000000)`,
                )
                .run(
                    orderId,
                    id,
                    venue,
                    owner,
                    nftContract,
                    n,
                    price,
                    currency,
                    Math.floor(at / 1000),
                );
            if (venue === ORDERBOOK_VENUE.OpenSea)
                seedAppliedMarketOrder(orderId, at);
            else
                db.raw
                    .prepare(
                        `INSERT INTO orderbook_placements(market_id,collection_id,native_id,order_id,seller_target,position,present,confirmed_at,observed_at,price,fingerprint)
                VALUES(?,?,?,?,?,0,1,?,?,?,'fixture')`,
                    )
                    .run(
                        market.marketId,
                        id,
                        orderId,
                        orderId,
                        JSON.stringify([owner, n]),
                        at + 1000,
                        at + 1000,
                        price,
                    );
        };
        seed(
            "os-one",
            "1",
            "1000000000000000000",
            zeroAddress,
            ORDERBOOK_VENUE.OpenSea,
        );
        seed(
            "vvv-one",
            "1",
            "950000000000000000",
            env.WETH_ADDRESS!.toLowerCase(),
            ORDERBOOK_VENUE.Vvv,
        );
        seed(
            "os-two",
            "2",
            "800000000000000000",
            zeroAddress,
            ORDERBOOK_VENUE.OpenSea,
        );
        const page = await get(base + "?token_status=listed&limit=1");
        expect(page.tokens.totalItems).toBe(2);
        expect(
            page.tokens.items.map((t: { tokenId: string }) => t.tokenId),
        ).toEqual(["2"]);
        const next = await get(
            base +
                "?token_status=listed&limit=1&cursor=" +
                encodeURIComponent(page.tokens.nextCursor),
        );
        const first = (await get(base + "/1/card")).token,
            detail = (await get(base + "/1")).token;
        expect(first).toMatchObject({
            listingPrice: "950000000000000000",
            listingCurrency: env.WETH_ADDRESS!.toLowerCase(),
            listingRoute: {
                venue: ORDERBOOK_VENUE.Vvv,
                confirmedAt: at + 1000,
                href: "https://www.vvv.so/111k/floor?item=1",
            },
        });
        expect(next.tokens.items[0].listingRoute).toEqual(first.listingRoute);
        expect(detail.listingRoute).toEqual(first.listingRoute);
        const read = book.beginRead(vvv);
        await read.complete();
        read.close();
        for (const work of book.due(MARKET_WORK_STAGE.Settle, 1))
            domain.settlePreparedPlacement(work, book);
        expect((await get(base + "/1/card")).token).toMatchObject({
            listingPrice: "1000000000000000000",
            listingRoute: { venue: ORDERBOOK_VENUE.OpenSea, confirmedAt: at },
        });
        const currency = env.WETH_ADDRESS!.toLowerCase();
        seed(
            "fee-free",
            "1",
            "91000000000000000",
            currency,
            ORDERBOOK_VENUE.OpenSea,
        );
        seed(
            "with-fees",
            "1",
            "90590500000000000",
            currency,
            ORDERBOOK_VENUE.Vvv,
        );
        seed(
            "restricted",
            "1",
            "120000000000000000",
            currency,
            ORDERBOOK_VENUE.Vvv,
        );
        seed(
            "collection-wide",
            "1",
            "70000000000000000",
            currency,
            ORDERBOOK_VENUE.Vvv,
        );
        db.raw
            .prepare(
                "UPDATE orders SET side='buy' WHERE id IN ('fee-free','with-fees','restricted','collection-wide')",
            )
            .run();
        db.raw
            .prepare(
                "UPDATE orders SET price='91409500000000000' WHERE id='with-fees'",
            )
            .run();
        db.raw
            .prepare(
                "UPDATE orders SET source_scope_kind='collection',token_id=NULL WHERE id IN ('restricted','collection-wide')",
            )
            .run();
        db.raw
            .prepare(
                "UPDATE orderbook_placements SET restricted=1 WHERE order_id='restricted'",
            )
            .run();
        const seller = (await get(base + "/1/bidding/bids")).bidBook.bids;
        expect(seller).toMatchObject([
            {
                orderId: "fee-free",
                price: { wei: "91000000000000000" },
                sellerProceedsWei: "91000000000000000",
                route: { venue: ORDERBOOK_VENUE.OpenSea, href: null },
            },
            {
                orderId: "with-fees",
                price: { wei: "91409500000000000" },
                sellerProceedsWei: "90590500000000000",
                route: {
                    venue: ORDERBOOK_VENUE.Vvv,
                    nativeId: "with-fees",
                    confirmedAt: at + 1000,
                    href: null,
                },
            },
            {
                orderId: "collection-wide",
                price: { wei: "70000000000000000" },
                route: { href: null },
            },
        ]);
        const tokenOffers = await get(base + "/bidding/bids?bid_scope=token");
        expect(tokenOffers.bidBook.bids).toMatchObject([
            { orderId: "with-fees", price: { wei: "91409500000000000" } },
            { orderId: "fee-free", price: { wei: "91000000000000000" } },
        ]);
        const secondToken = await get(base + "/2/bidding/bids");
        expect(secondToken.bidBook.bids).toMatchObject([
            {
                orderId: "collection-wide",
                route: { href: null },
            },
        ]);
        const collectionOffers = await get(
            base + "/bidding/bids?bid_scope=collection",
        );
        expect(collectionOffers.bidBook.bids).toMatchObject([
            {
                orderId: "restricted",
                route: { href: null },
            },
            {
                orderId: "collection-wide",
                route: { href: null },
            },
        ]);
        const later = book.beginRead(vvv);
        later.observe({
            source: vvv.venue,
            chainId: 1,
            collectionId: id,
            orderId: "late",
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
            receivedAt: Date.now(),
            dedupeKey: "late",
            eventType: "listing",
            payload: {},
        });
        later.close();
        const ref = capturedMarketWork().at(-1)!;
        const other = Number(
            db.raw
                .prepare(
                    "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,'other',?,'erc721','live','contract_all_tokens','other')",
                )
                .run(nftContract).lastInsertRowid,
        );
        const otherMarket = book.bind({
            chainId: 1,
            collectionId: other,
            contract: nftContract,
            venue: ORDERBOOK_VENUE.OpenSea,
            slug: "other",
        })!;
        db.raw
            .prepare(
                "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,'4')",
            )
            .run(other, nftContract);
        db.raw
            .prepare(
                `INSERT INTO orders(id,chain_id,collection_id,kind,side,source,maker,contract_address,token_id,quantity,price,currency,fillability_status,source_status,valid_until)
            VALUES('other-ask',1,?,'seaport','sell',?,?,?,'4','1','455',?,'fillable','active',2100000000)`,
            )
            .run(
                other,
                ORDERBOOK_VENUE.OpenSea,
                owner,
                nftContract,
                zeroAddress,
            );
        seedAppliedMarketOrder("other-ask", at);
        const firstSlug = book.beginRead({
            ...vvv,
            venue: ORDERBOOK_VENUE.OpenSea,
            slug: BLOCKSPACE_FIXTURE_SLUG,
        });
        await firstSlug.complete();
        firstSlug.close();
        const siblingWithdrawals = db.raw
            .prepare(
                "SELECT change_id FROM orderbook_changes WHERE native_id='other-ask' AND present=0",
            )
            .all();
        expect(siblingWithdrawals).toEqual([]);
        new SqliteCollectionPurgeRepository().purgeCollectionData({
            chainId: 1,
            collectionId: id,
        });
        const replacement = Number(
            db.raw
                .prepare(
                    "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,?,?,'erc721','live','contract_all_tokens',?)",
                )
                .run(
                    BLOCKSPACE_FIXTURE_SLUG,
                    nftContract,
                    BLOCKSPACE_FIXTURE_SLUG,
                ).lastInsertRowid,
        );
        expect(replacement).not.toBe(id);
        await preparePlacement(
            ref,
            book,
            new SqliteTokenSetRegistry(),
            env.WETH_ADDRESS!,
        );
        domain.settlePreparedPlacement(ref, book);
        expect(
            db.raw
                .prepare(
                    "SELECT collection_id FROM orderbook_markets WHERE market_id=?",
                )
                .pluck()
                .get(otherMarket.marketId),
        ).toBe(other);
        await domain.handleOrderUpdateById({
            chainId: 1,
            collectionId: id,
            orderId: "other-ask",
            sourceStatus: "cancelled",
            reason: "cancel",
            observedAt: Math.floor(Date.now() / 1000),
        });
        expect(
            (await get("/api/ethereum/other/4/card")).token.listingPrice,
        ).toBe("455");
        for (const table of [
            "orders",
            "queue_outbox",
            "orderbook_markets",
            "orderbook_placements",
        ])
            expect(
                db.raw
                    .prepare(
                        `SELECT count(*) FROM ${table} WHERE collection_id=?`,
                    )
                    .pluck()
                    .get(id),
            ).toBe(0);
        expect(
            db.raw
                .prepare("SELECT count(*) FROM orderbook_changes")
                .pluck()
                .get(),
        ).toBe(0);
    } finally {
        await app.close();
        fixture.close();
    }
});
