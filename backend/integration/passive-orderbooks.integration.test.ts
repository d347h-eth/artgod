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
import { SqliteQueueOutbox } from "../../indexer/src/infra/queue/sqlite-queue-outbox.js";
import { SqliteTokenSetRegistry } from "../../indexer/src/infra/token-sets/sqlite.js";
import { drainQueueOutbox } from "../../indexer/src/application/queue-outbox/drainer.js";
import { forwardPlacement } from "../../indexer/src/application/offchain/placement-terms.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
} from "../../indexer/src/domain/offchain-jobs.js";
import {
    ORDERBOOK_JOB,
    ORDERBOOK_VENUE,
    type ChangeRef,
} from "../../indexer/src/domain/orderbook.js";
import type { JobEnvelope } from "../../indexer/src/domain/jobs.js";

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
        const book = new SqliteOrderbook(),
            sets = new SqliteTokenSetRegistry(),
            outbox = new SqliteQueueOutbox();
        const orders = new SqliteOrdersDomain(env.WETH_ADDRESS!, async () => {
            throw Error("Unexpected validation RPC");
        });
        const handoffs: JobEnvelope<ChangeRef>[] = [];
        const queue = {
            publish: async <T>(_: unknown, job: JobEnvelope<T>) => {
                handoffs.push(job as JobEnvelope<ChangeRef>);
            },
        };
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
                order_hash: hash,
                price: { current: { value: "800" } },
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
                                startAmount: "800",
                            },
                        ],
                    },
                },
            },
        };
        const normalize = async () => {
            await drainQueueOutbox(outbox, queue);
            const jobs = handoffs.splice(0);
            for (const job of jobs) {
                expect(job.kind).toBe(ORDERBOOK_JOB.Raw);
                await forwardPlacement(
                    job,
                    book,
                    sets,
                    queue,
                    env.WETH_ADDRESS!,
                );
            }
            return handoffs.splice(0);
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
        const [created] = await normalize();
        orders.settlePlacement(created!, book);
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
        const [withdrawal] = await normalize();
        orders.settlePlacement(withdrawal!, book);
        expect(await price()).toBeNull();

        const later = book.beginRead(binding);
        later.observe(raw);
        later.close();
        const [relisted] = await normalize();
        const empty = book.beginRead(binding);
        await empty.complete();
        empty.close();
        const [again] = await normalize();
        for (const job of [again!, relisted!, again!, relisted!])
            orders.settlePlacement(job, book);
        expect(await price()).toBeNull();
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                )
                .pluck()
                .get(),
        ).toBe(0);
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
        const raw = db.raw
            .prepare(
                "SELECT job_json FROM queue_outbox ORDER BY outbox_id DESC LIMIT 1",
            )
            .pluck()
            .get();
        await forwardPlacement(
            JSON.parse(String(raw)),
            book,
            new SqliteTokenSetRegistry(),
            {
                publish: async (_, j) =>
                    domain.settlePlacement(j as JobEnvelope<ChangeRef>, book),
            },
            env.WETH_ADDRESS!,
        );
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
                route: { venue: ORDERBOOK_VENUE.OpenSea, href: null },
            },
            {
                orderId: "with-fees",
                price: { wei: "90590500000000000" },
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
        const ref = JSON.parse(
            String(
                db.raw
                    .prepare(
                        "SELECT job_json FROM queue_outbox ORDER BY outbox_id DESC LIMIT 1",
                    )
                    .pluck()
                    .get(),
            ),
        );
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
        await forwardPlacement(
            ref,
            book,
            new SqliteTokenSetRegistry(),
            {
                publish: async () => {
                    throw Error("purged delivery forwarded");
                },
            },
            env.WETH_ADDRESS!,
        );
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
