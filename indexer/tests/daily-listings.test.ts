import {
    capturedMarketWork,
    prepareAvailable,
} from "./helpers/orderbook-work.js";
import { inspectOrderProcessing } from "../scripts/order-processing-inspection.js";
import { VvvListingsApiAdapter } from "../src/infra/offchain/vvv-listings-api.js";
import { VvvListingsOrderbookSync } from "../src/application/offchain/vvv-listings-orderbook-sync.js";
import { NOOP_ORDERBOOK_OBSERVER } from "../src/application/offchain/orderbook-observability.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { loadTestEnv } from "./helpers/test-env.js";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    SqliteActivitiesReadModel,
    SqliteCollectionsReadModel,
} from "@artgod/shared/read-models";
import {
    ACTIVITY_KIND,
    ACTIVITY_SOURCE_KIND,
    ACTIVITY_SCOPE_KIND,
    ACTIVITY_FEED_FILTER_KIND,
    LISTING_HISTORY_POLICY,
} from "@artgod/shared/types";
import { TOKEN_BROWSER_STATUS } from "@artgod/shared/types/browse";
import { MARKET_DATA_STORAGE_POLICY as POLICY } from "@artgod/shared/market-data/storage-policy";
import { currentAskRouteSql } from "@artgod/shared/database/current-asks";
import { SqliteDailyListingPrices } from "../src/infra/storage/sqlite-daily-listing-prices.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteActivityDomain } from "../src/infra/domain/activities.js";
import { SqliteMarketDataMaintenance } from "../src/infra/storage/sqlite-market-data-maintenance.js";
import { MaintainMarketData } from "../src/application/storage/maintain-market-data.js";
import { ORDER_STATUS, ORDER_SOURCE_STATUS } from "../src/domain/orders.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import {
    seedAppliedMarketOrder,
    seedAppliedMarketOrders,
} from "@artgod/shared/testing/applied-market";
import {
    MARKET_WORK_STAGE,
    ORDERBOOK_POLICY,
    type MarketWork,
} from "../src/domain/orderbook.js";
import { OFFCHAIN_ORDER_SOURCE } from "../src/domain/offchain-jobs.js";

const ETH = "0x0000000000000000000000000000000000000000";
const WETH = "0x0000000000000000000000000000000000000001";
const SELLER = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const CONTRACT = "0x3333333333333333333333333333333333333333";
const FIRST = 1_800_057_610; // Ten seconds after a UTC day boundary.

describe("permanent daily listings and current asks", () => {
    loadTestEnv();
    let now: number;
    let storage: SqliteMarketDataMaintenance;
    let feed: SqliteActivitiesReadModel;
    let domain: SqliteActivityDomain;
    let prices: SqliteDailyListingPrices;
    let orders: SqliteOrdersDomain;
    beforeEach(async () => {
        now = FIRST + 100;
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now * 1000);
        const path = await createTempDbPath();
        setDbPath(path);
        await createMigrationRunner().runMigrations();
        storage = new SqliteMarketDataMaintenance(db);
        await new MaintainMarketData(storage, {
            nowSeconds: () => now,
        }).recover();
        db.exec("DELETE FROM collections");
        db.prepare(
            "INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind) VALUES (1,1,'daily',?,'erc721','live','contract_all_tokens')",
        ).run(CONTRACT);
        db.prepare(
            "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES (1,1,?,'1'),(1,1,?,'2')",
        ).run(CONTRACT, CONTRACT);
        domain = new SqliteActivityDomain([ETH, WETH], () => now);
        feed = new SqliteActivitiesReadModel();
        prices = new SqliteDailyListingPrices(db, [ETH, WETH]);
        orders = new SqliteOrdersDomain(
            WETH,
            async () => ({ status: ORDER_STATUS.Fillable, reason: "fixture" }),
            undefined,
            () => now,
        );
    });
    afterEach(() => {
        vi.restoreAllMocks();
        db.raw.close();
        vi.useRealTimers();
    });

    function vvvListing(n: number, listedAt = FIRST) {
        return {
            orderHash: "0x" + n.toString(16).padStart(64, "0"),
            seller: SELLER,
            tokenId: n,
            priceWei: "45000000000000000",
            buyerPaysWei: "45202500000000000",
            listedAt,
            expiresAt: FIRST + 10 * POLICY.utcDaySeconds,
        };
    }
    async function drain(book: SqliteOrderbook) {
        const sets = new SqliteTokenSetRegistry();
        do {
            await prepareAvailable(book, sets, WETH);
            const page = book.due(MARKET_WORK_STAGE.Settle, 1);
            if (!page.length) return;
            for (const work of page) orders.settlePreparedPlacement(work, book);
        } while (true);
    }
    async function vvv(
        book: SqliteOrderbook,
        listings: ReturnType<typeof vvvListing>[],
        updatedAt: unknown,
        settlePages = false,
    ) {
        const market = book.bind({
            chainId: 1,
            collectionId: 1,
            contract: CONTRACT,
            slug: "daily",
            venue: OFFCHAIN_ORDER_SOURCE.Vvv,
        })!;
        const api = new VvvListingsApiAdapter(
            undefined,
            async () =>
                Response.json({
                    chainId: 1,
                    contract: CONTRACT,
                    count: listings.length,
                    updatedAt,
                    listings,
                }),
            { wait: async () => {} },
        );
        const sync = new VvvListingsOrderbookSync(api, book, {
            ...NOOP_ORDERBOOK_OBSERVER,
            async measure(operation, context, work) {
                const result = await work();
                if (settlePages && context.page) await drain(book);
                return result;
            },
        });
        await sync.read(
            {
                market,
                fetchId: now,
                attempt: 1,
                expiresAt: Date.now() + 60000,
            },
            () => true,
            new AbortController().signal,
            () => {},
        );
    }

    it("keeps a large repeated book and duplicate pages free of listing work across midnight", async () => {
        const book = new SqliteOrderbook();
        const rows = Array.from({ length: 1000 }, (_, i) => vvvListing(i + 1));
        db.exec("CREATE TEMP TABLE writes(name TEXT)");
        for (const table of [
            "activities",
            "orders",
            "orderbook_placements",
            "orderbook_changes",
            "queue_outbox",
            "orderbook_markets",
        ])
            for (const action of ["INSERT", "UPDATE", "DELETE"])
                db.exec(
                    `CREATE TEMP TRIGGER count_${table}_${action} AFTER ${action} ON ${table} BEGIN INSERT INTO writes VALUES ('${table}'); END`,
                );
        const sample = async () => {
            db.exec("DELETE FROM writes");
            const start = performance.now();
            await vvv(book, rows, now, true);
            const writes = Object.fromEntries(
                db.raw
                    .prepare("SELECT name,count(*) FROM writes GROUP BY name")
                    .raw()
                    .all() as [string, number][],
            );
            console.info(
                "VVV",
                rows.length,
                Math.round(performance.now() - start),
                "ms",
                writes,
            );
            expect(writes.queue_outbox).toBeUndefined();
            return writes;
        };
        expect((await sample()).activities).toBeUndefined();
        now += 60;
        vi.setSystemTime(now * 1000);
        rows.push(vvvListing(1001, now - 1));
        const added = await sample();
        expect(added.activities).toBe(1);
        expect(added.orderbook_placements).toBe(2);
        const sequence = () =>
            db
                .prepare(
                    "SELECT seq FROM sqlite_sequence WHERE name='activities'",
                )
                .get();
        const before = sequence();
        expect(
            inspectOrderProcessing({
                databasePath: db.raw.name,
                chainId: 1,
                limit: 1,
                counts: true,
            }).counts?.dailyListings,
        ).toBe(1);
        now += POLICY.utcDaySeconds;
        vi.setSystemTime(now * 1000);
        for (let i = 0; i < 2; i++) {
            if (i) rows.push(...rows.slice(0, ORDERBOOK_POLICY.pageRows));
            const { orderbook_markets, ...work } = await sample();
            expect(orderbook_markets).toBeGreaterThan(0);
            expect(work).toEqual({});
            expect(sequence()).toEqual(before);
        }
    }, 30000);

    it.each([1, FIRST * 1000, FIRST + 101, FIRST + 160, "abc", undefined])(
        "keeps Asks, withdrawals and the cutoff independent of a bad VVV build clock (%s)",
        async (updatedAt) => {
            const book = new SqliteOrderbook();
            const state = () =>
                db.raw
                    .prepare(
                        "SELECT cutoff,listing_baseline_at FROM orderbook_markets",
                    )
                    .get();
            const current = (tokenId: string) =>
                prices.bestAsk(
                    {
                        chain_id: 1,
                        collection_id: 1,
                        token_id: tokenId,
                        maker: SELLER,
                    },
                    now,
                );
            const first = vvvListing(1);
            const start = now;
            await vvv(book, [first], updatedAt);
            await drain(book);
            expect(current("1")?.price).toBe(first.buyerPaysWei);
            expect(state()).toEqual({ cutoff: 1, listing_baseline_at: start });
            expect(list().items).toEqual([]);
            now += 10;
            vi.setSystemTime(now * 1000);
            const next = vvvListing(2, now - 1);
            // Keep future input ahead of the new local clock on the next read.
            const later =
                typeof updatedAt === "number" && updatedAt > start
                    ? updatedAt + 10
                    : updatedAt;
            await vvv(book, [next], later);
            await drain(book);
            expect(current("1")).toBeUndefined();
            expect(current("2")?.price).toBe(next.buyerPaysWei);
            expect(state()).toEqual({ cutoff: 2, listing_baseline_at: start });
            expect(list().items).toMatchObject([
                { tokenId: "2", occurredAt: now - 1 },
            ]);
        },
    );
    it("preserves the cached horizon and withdraws missing asks through a mid-read clock rollback", async () => {
        const clock = vi.fn(() => now * 1000);
        const book = new SqliteOrderbook(clock);
        await vvv(book, [vvvListing(1)], FIRST + 10);
        await drain(book);
        // Start on time, then step back before the writer commits the book.
        clock.mockReturnValueOnce(now * 1000).mockReturnValue((now - 2) * 1000);
        await vvv(book, [vvvListing(2, FIRST + 20)], now);
        await drain(book);
        expect(
            db
                .prepare(
                    "SELECT cutoff,listing_baseline_at FROM orderbook_markets",
                )
                .get(),
        ).toEqual({ cutoff: 2, listing_baseline_at: FIRST + 10 });
        expect(
            db.raw
                .prepare(
                    "SELECT native_id FROM orderbook_placements WHERE present=1",
                )
                .pluck()
                .all(),
        ).toEqual([vvvListing(2).orderHash]);
        expect(list().items).toMatchObject([
            { tokenId: "2", occurredAt: FIRST + 20 },
        ]);
    });
    it.each([false, true])(
        "retains the canonical VVV price reference when settlement crosses midnight (%s)",
        async (delayed) => {
            const book = new SqliteOrderbook();
            const ask = vvvListing(1, FIRST + 20);
            await vvv(book, [], FIRST);
            await vvv(book, [ask], FIRST + 30);
            if (delayed) {
                now = FIRST + POLICY.utcDaySeconds;
                vi.setSystemTime(now * 1000);
            }
            await drain(book);
            const id = db.raw
                .prepare(
                    "SELECT order_id FROM orderbook_placements WHERE native_id=?",
                )
                .pluck()
                .get(ask.orderHash);
            expect(id).toBeTypeOf("string");
            expect(id).not.toBe(ask.orderHash);
            expect(list().items).toMatchObject([
                {
                    orderId: id,
                    occurredAt: ask.listedAt,
                    price: ask.buyerPaysWei,
                },
            ]);
        },
    );

    it("uses the cached VVV build time, buyer cost and original posting through all Listings reads", async () => {
        const book = new SqliteOrderbook();
        const baseline = vvvListing(2);
        await vvv(book, [baseline], FIRST + 10);
        await drain(book);
        expect(list().items).toHaveLength(0);
        const posted = FIRST + 20;
        const ask = vvvListing(1, posted);
        // Newer than the first source build, older than the previous local poll.
        await vvv(book, [ask], FIRST + 30);
        await drain(book);
        const items = list().items;
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            maker: SELLER,
            tokenId: "1",
            sourceName: OFFCHAIN_ORDER_SOURCE.Vvv,
            occurredAt: posted,
            price: ask.buyerPaysWei,
            currency: ETH,
            amount: "1",
        });
        expect(
            feed.listTokenActivities({
                chainId: 1,
                collectionId: 1,
                tokenId: "1",
                limit: 10,
            }).items,
        ).toEqual(items);
        expect(
            feed.listCollectionActivities({
                chainId: 1,
                collectionId: 1,
                maker: SELLER,
                limit: 10,
            }).items,
        ).toEqual(items);
        expect(
            prices.bestAsk(
                { chain_id: 1, collection_id: 1, token_id: "1", maker: SELLER },
                now,
            )?.price,
        ).toBe(ask.buyerPaysWei);
        expect(
            db.prepare("SELECT price FROM orders WHERE token_id='1'").get(),
        ).toEqual({ price: ask.priceWei });
        now += 2 * POLICY.utcDaySeconds;
        vi.setSystemTime(now * 1000);
        book.maintain(Date.now());
        expect(
            db
                .prepare(
                    "SELECT count(*) AS n FROM orderbook_placements WHERE present=0",
                )
                .get(),
        ).toEqual({ n: 0 });
        await vvv(book, [baseline], now);
        await drain(book);
        expect(list().items).toEqual(items);
        now += 2 * POLICY.utcDaySeconds;
        vi.setSystemTime(now * 1000);
        book.maintain(Date.now());
        await vvv(book, [ask], now);
        await drain(book);
        expect(list().items).toEqual(items);
    });

    it("starts each venue independently, ties provenance to the earliest event and keeps today's seller winner across venues", async () => {
        const book = new SqliteOrderbook();
        // An OpenSea seller has a cheaper WETH route when VVV first goes live.
        order("cheap", "200", { currency: WETH });
        await event("cheap", FIRST + 40);
        const ask = vvvListing(1, FIRST + 20);
        await vvv(book, [vvvListing(2, FIRST + 30)], FIRST + 35);
        await drain(book);
        expect(list().items).toMatchObject([
            {
                sourceName: OFFCHAIN_ORDER_SOURCE.OpenSea,
                occurredAt: FIRST + 40,
            },
        ]);
        const added = { ...ask, listedAt: FIRST + 37 };
        const other = {
            ...vvvListing(3, FIRST + 38),
            tokenId: 1,
            seller: OTHER,
        };
        await vvv(book, [added, other], FIRST + 60);
        await drain(book);
        expect(list().items).toMatchObject([
            { maker: OTHER, price: other.buyerPaysWei },
            {
                maker: SELLER,
                sourceName: OFFCHAIN_ORDER_SOURCE.Vvv,
                occurredAt: added.listedAt,
                price: "200",
                currency: WETH,
            },
        ]);
        await event("tie", added.listedAt);
        expect(list().items[1]).toMatchObject({
            sourceName: OFFCHAIN_ORDER_SOURCE.OpenSea,
            occurredAt: added.listedAt,
        });
        const equalPriceRelist = { ...vvvListing(4, FIRST + 70), tokenId: 1 };
        await vvv(book, [equalPriceRelist], FIRST + 80);
        await drain(book);
        expect(list().items).toHaveLength(2);
        now += POLICY.utcDaySeconds;
        vi.setSystemTime(now * 1000);
        const tomorrow = { ...vvvListing(5, now - 1), tokenId: 1 };
        await vvv(book, [tomorrow], now);
        await drain(book);
        expect(list().items).toMatchObject([
            {
                occurredAt: now - 1,
                price: tomorrow.buyerPaysWei,
                sourceName: OFFCHAIN_ORDER_SOURCE.Vvv,
            },
            { maker: OTHER, price: other.buyerPaysWei },
            { maker: SELLER, price: "200", currency: WETH },
        ]);
    });
    it("resets the source horizon with passive state and fences a prepared pre-reset introduction", async () => {
        const book = new SqliteOrderbook();
        await vvv(book, [], FIRST);
        await vvv(book, [vvvListing(1, FIRST + 10)], FIRST + 20);
        await prepareAvailable(book, new SqliteTokenSetRegistry(), WETH);
        const late = book.due(MARKET_WORK_STAGE.Settle, 1)[0]!;
        storage.resetPassive(Date.now());
        orders.settlePreparedPlacement(late, book);
        const restarted = new SqliteOrderbook();
        await vvv(restarted, [vvvListing(1, FIRST + 10)], FIRST + 50);
        await drain(restarted);
        expect(list().items).toHaveLength(0);
        await vvv(
            restarted,
            [
                vvvListing(2, FIRST + 40),
                { ...vvvListing(3, FIRST + 60), tokenId: 1 },
            ],
            FIRST + 90,
        );
        await drain(restarted);
        expect(list().items).toMatchObject([
            { tokenId: "1", occurredAt: FIRST + 60 },
        ]);
    });

    function insertOrder(
        id: string,
        price: string,
        options: {
            maker?: string;
            token?: string;
            until?: number;
            from?: number;
            currency?: string;
        } = {},
    ) {
        db.prepare(
            "INSERT INTO orders(id,chain_id,collection_id,kind,maker,contract_address,token_id,source_scope_kind,side,price,currency,quantity,fillability_status,source_status,valid_from,valid_until) VALUES (?,1,1,'seaport',?, ?,?,'token','sell',?,?,'1',?,?,?,?)",
        ).run(
            id,
            options.maker ?? SELLER,
            CONTRACT,
            options.token ?? "1",
            price,
            options.currency ?? ETH,
            ORDER_STATUS.Fillable,
            ORDER_SOURCE_STATUS.Active,
            options.from ?? FIRST - 100,
            options.until ?? now + 3600,
        );
    }
    function order(...args: Parameters<typeof insertOrder>) {
        insertOrder(...args);
        seedAppliedMarketOrder(args[0], now * 1000);
    }
    const list = () =>
        feed.listCollectionActivities({
            chainId: 1,
            collectionId: 1,
            kind: ACTIVITY_FEED_FILTER_KIND.Listings,
            limit: 100,
        });
    const event = (
        id: string,
        at = FIRST,
        maker = SELLER,
        token = "1",
        currency = ETH,
        price = "999999",
    ) =>
        domain.handleActivityUpsert({
            chainId: 1,
            collectionId: 1,
            scopeKind: ACTIVITY_SCOPE_KIND.Token,
            kind: ACTIVITY_KIND.ListingCreated,
            contract: CONTRACT,
            tokenId: token,
            maker,
            side: "sell",
            orderId: id,
            occurredAt: at,
            sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
            sourceName: "opensea",
            sourceEventKey: id,
            price,
            currency,
        });

    it("stores one row per seller/token/day, not per order or currency; duplicates are no-op writes", async () => {
        order("stable", "20");
        await event("a");
        await event("b", FIRST + 10, SELLER, "1", WETH);
        await event("c", FIRST + 20, OTHER);
        await event("d", FIRST + 30, SELLER, "2");
        const before = db.raw.prepare("SELECT total_changes() AS n").get();
        now++;
        await event("a");
        for (let i = 0; i < 1_000; i++) await event(`spam-${i}`, FIRST + 50);
        expect(db.raw.prepare("SELECT total_changes() AS n").get()).toEqual(
            before,
        );
        expect(list().items).toHaveLength(3);
        expect(
            list().items.find((r) => r.tokenId === "1" && r.maker === SELLER)
                ?.occurredAt,
        ).toBe(FIRST);
        expect(list().listingHistory).toEqual(LISTING_HISTORY_POLICY);
        expect(
            db
                .prepare(
                    "SELECT COUNT(*) AS n FROM activities WHERE price IS NULL OR payload_json IS NOT NULL",
                )
                .get(),
        ).toEqual({ n: 0 });
    });

    it("uses the current best seller ask, not the first price, last event or cheapest other seller", async () => {
        order("old", "100");
        order("cheaper", "20", { currency: WETH });
        order("other", "1", { maker: OTHER });
        await event("old");
        await event("other", FIRST + 10, OTHER);
        const first = list().items.find((r) => r.maker === SELLER)!;
        expect(first).toMatchObject({
            occurredAt: FIRST,
            price: "20",
            currency: WETH,
            orderId: "cheaper",
        });
        await orders.handleOrderUpdateById({
            chainId: 1,
            collectionId: 1,
            orderId: "cheaper",
            reason: "cancel",
            sourceStatus: ORDER_SOURCE_STATUS.Cancelled,
            observedAt: now,
        });
        expect(list().items.find((r) => r.maker === SELLER)).toMatchObject({
            id: first.id,
            occurredAt: FIRST,
            price: "100",
            orderId: "old",
        });
        db.prepare("UPDATE orders SET fillability_status=? WHERE id='old'").run(
            ORDER_STATUS.NoApproval,
        );
        prices.refreshSeller(
            { chain_id: 1, collection_id: 1, token_id: "1", maker: SELLER },
            now,
        );
        expect(list().items.find((r) => r.maker === SELLER)).toMatchObject({
            id: first.id,
            occurredAt: FIRST,
            price: "100",
            currency: ETH,
            orderId: "old",
        });
        db.prepare("UPDATE orders SET fillability_status=? WHERE id='old'").run(
            ORDER_STATUS.Fillable,
        );
        expect(list().items.find((r) => r.maker === SELLER)?.price).toBe("100");
    });

    it("re-reads prices after a reconciliation committed before the maintenance writer lock", async () => {
        order("cheap", "10");
        order("remaining", "20");
        await event("cheap");
        const write = db.writeTransaction.bind(db);
        vi.spyOn(db, "writeTransaction").mockImplementationOnce((operation) => {
            // An independent reconcile can commit after candidate selection.
            // Both observations deliberately have the same timestamp.
            write(() => {
                db.prepare(
                    "UPDATE orders SET source_status=? WHERE id='cheap'",
                ).run(ORDER_SOURCE_STATUS.Inactive);
                prices.refreshSeller(
                    {
                        chain_id: 1,
                        collection_id: 1,
                        token_id: "1",
                        maker: SELLER,
                    },
                    now,
                );
            })();
            expect(list().items[0]?.price).toBe("20");
            return write(operation);
        });
        prices.refreshBatch(now);
        expect(list().items[0]?.price).toBe("20");
    });

    it("holds the writer lock while reading best asks and retries the complete price batch", async () => {
        order("ask", "10");
        await event("ask");
        db.prepare(
            "UPDATE orderbook_placements SET price='20' WHERE order_id='ask'",
        ).run();
        const competitor = new Database(db.raw.name, { timeout: 0 });
        const best = prices.bestAsk.bind(prices);
        const read = vi
            .spyOn(prices, "bestAsk")
            .mockImplementation((seller, at) => {
                expect(db.raw.inTransaction).toBe(true);
                expect(() =>
                    competitor
                        .prepare("UPDATE orders SET price='30' WHERE id='ask'")
                        .run(),
                ).toThrow(expect.objectContaining({ code: "SQLITE_BUSY" }));
                return best(seller, at);
            });
        const record = prices.recordPrice.bind(prices);
        const writes = vi
            .spyOn(prices, "recordPrice")
            .mockImplementationOnce((observation) => {
                record(observation);
                // Deliberately inject the driver's error vocabulary after a write.
                throw new Database.SqliteError("fixture busy", "SQLITE_BUSY");
            });
        try {
            prices.refreshBatch(now);
            expect(writes).toHaveBeenCalledTimes(2);
            expect(read).toHaveBeenCalledTimes(2);
            expect(list().items[0]?.price).toBe("20");
        } finally {
            competitor.close();
        }
    });

    it("excludes expiry at the exact second, future starts, unsupported currencies and invalid prices without waiting for cleanup", async () => {
        order("boundary", "1", { until: now });
        order("future", "2", { from: now + 1 });
        order("unsupported", "3", { currency: "usdc" });
        order("bad", "-1");
        order("best", "0004");
        order("larger", "10");
        await event("best");
        expect(list().items[0]).toMatchObject({
            price: "0004",
            orderId: "best",
        });
        now++;
        prices.refreshBatch(now);
        expect(list().items[0]).toMatchObject({
            price: "2",
            orderId: "future",
        });
    });

    it("keeps rows forever across idle expiry, maintenance, restart and a later relisting", async () => {
        order("gone", "10", { until: now + 1 });
        await event("gone");
        const pinned = list().items[0]!;
        now += 180 * POLICY.utcDaySeconds;
        while (storage.maintainBatch(now)) {
            /* drain finite bounded passes */
        }
        await new MaintainMarketData(storage, {
            nowSeconds: () => now,
        }).recover();
        expect(list().items[0]).toMatchObject({
            id: pinned.id,
            occurredAt: FIRST,
            price: "10",
        });
        expect(db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({
            n: 0,
        });
        order("return", "30");
        expect(list().items).toHaveLength(1); // REST/current orders alone do not invent a new day's event.
        await event("return", now);
        expect(list().items).toHaveLength(2);
        expect(list().items.map((r) => r.price)).toEqual(["30", "10"]);
        expect(list().items[1]).toMatchObject({
            id: pinned.id,
            occurredAt: FIRST,
        });
    });

    it("corrects late earlier events only downward and keeps one daily identity through cancellation/relisting", async () => {
        await event("later", FIRST + 50);
        const id = list().items[0]!.id;
        await event("earlier", FIRST);
        await event("repeat", FIRST + 80);
        expect(list().items).toHaveLength(1);
        expect(list().items[0]).toMatchObject({ id, occurredAt: FIRST });
    });

    it("retains the latest historical observation regardless of delivery order, including unchanged prices", async () => {
        now = FIRST + 2 * POLICY.utcDaySeconds;
        const observations = [
            { at: FIRST, price: "10" },
            { at: FIRST + 10, price: "20" },
            { at: FIRST + 20, price: "10" },
        ];
        for (const sequence of [
            [0, 2, 1],
            [0, 1, 2],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ]) {
            db.prepare("DELETE FROM activities").run();
            for (const index of sequence) {
                const observation = observations[index]!;
                await event(
                    String(index),
                    observation.at,
                    SELLER,
                    "1",
                    ETH,
                    observation.price,
                );
            }
            expect(list().items[0]).toMatchObject({
                occurredAt: FIRST,
                price: "10",
            });
            expect(
                db.prepare("SELECT listing_price_at FROM activities").get(),
            ).toEqual({ listing_price_at: FIRST + 20 });
            const before = db.prepare("SELECT total_changes() AS n").get();
            await event("duplicate", FIRST + 20, SELLER, "1", ETH, "10");
            expect(db.prepare("SELECT total_changes() AS n").get()).toEqual(
                before,
            );
        }
    });

    it("remembers a newer unchanged current-price observation before the day becomes historical", async () => {
        order("unchanged", "10");
        await event("first");
        now += 100;
        prices.refreshOrder(1, "unchanged", now);
        const observedAt = now;
        now += POLICY.utcDaySeconds;
        await event("delayed", observedAt - 1, SELLER, "1", ETH, "20");
        expect(list().items[0]).toMatchObject({
            occurredAt: FIRST,
            price: "10",
        });
        expect(
            db.prepare("SELECT listing_price_at FROM activities").get(),
        ).toEqual({ listing_price_at: observedAt });
    });

    it("refreshes a seller price when REST marks the cheaper ask absent, before midnight freezes the row", async () => {
        now = FIRST - 10 + POLICY.utcDaySeconds - 1;
        vi.setSystemTime(now * 1000);
        order("cheaper", "10");
        order("remaining", "20");
        db.prepare("UPDATE orders SET source=?,observed_at=?").run(
            OFFCHAIN_ORDER_SOURCE.OpenSea,
            now - 3600,
        );
        await event("cheaper", now - 500);
        const pinned = list().items[0]!;
        db.raw
            .prepare(
                "UPDATE collections SET opensea_slug=slug WHERE collection_id=1",
            )
            .run();
        const book = new SqliteOrderbook(() => now * 1000);
        const binding = db.raw
            .prepare(
                "SELECT chain_id AS chainId,collection_id AS collectionId,venue,slug,contract FROM orderbook_markets LIMIT 1",
            )
            .get() as Parameters<typeof book.beginRead>[0];
        const observation = book.beginRead(binding);
        observation.observe({
            source: binding.venue,
            chainId: 1,
            collectionId: 1,
            orderId: "remaining",
            channel: "reconcile",
            eventType: "rest.listing",
            receivedAt: now * 1000,
            dedupeKey: "remaining",
            payload: {},
        });
        expect(await observation.complete()).toBe(1);
        observation.close();
        const id = Number(
            db.raw
                .prepare(
                    "SELECT change_id FROM orderbook_changes WHERE present=0",
                )
                .pluck()
                .get(),
        );
        const change = book.change(id, 1)!;
        book.saveTerms(change, {
            order: null,
            price: null,
            restricted: false,
            verifiedHash: null,
        });
        orders.settlePreparedPlacement(
            {
                changeId: change.change_id,
                generation: change.generation,
                chainId: change.chain_id,
                collectionId: change.collection_id,
            },
            book,
        );
        expect(list().items[0]).toMatchObject({
            id: pinned.id,
            occurredAt: pinned.occurredAt,
            price: "20",
        });
        now++;
        prices.refreshBatch(now);
        expect(list().items[0]).toMatchObject({ id: pinned.id, price: "20" });
    });

    async function pendingSellerReplacement() {
        const old = "0x" + "a".repeat(64),
            next = "0x" + "b".repeat(64);
        order(old, "800");
        await event(old, now - 30);
        db.raw
            .prepare(
                "UPDATE collections SET opensea_slug=slug WHERE collection_id=1",
            )
            .run();
        const book = new SqliteOrderbook(() => now * 1000);
        const binding = db.raw
            .prepare(
                "SELECT chain_id AS chainId,collection_id AS collectionId,venue,slug,contract FROM orderbook_markets LIMIT 1",
            )
            .get() as Parameters<typeof book.beginRead>[0];
        const read = book.beginRead(binding);
        read.observe({
            chainId: 1,
            collectionId: 1,
            source: binding.venue,
            orderId: next,
            dedupeKey: next,
            channel: "reconcile",
            eventType: "rest.listing",
            receivedAt: now * 1000,
            payload: {
                order_hash: next,
                price: { current: { value: "700" } },
                protocol_data: {
                    parameters: {
                        offerer: SELLER,
                        startTime: "1",
                        endTime: "2100000000",
                        offer: [
                            {
                                itemType: 2,
                                token: CONTRACT,
                                identifierOrCriteria: "1",
                            },
                        ],
                        consideration: [
                            { itemType: 0, token: ETH, startAmount: "700" },
                        ],
                    },
                },
            },
        });
        await read.complete();
        read.close();
        return { book, old, next };
    }

    it("settles a ready replacement with its withdrawal before midnight and keeps the previous daily row", async () => {
        now = Math.floor(now / 86400) * 86400 + 86399;
        vi.setSystemTime(now * 1000);
        const { book, next } = await pendingSellerReplacement();
        await prepareAvailable(book, new SqliteTokenSetRegistry(), WETH);
        const jobs = capturedMarketWork();
        const forward = (job: MarketWork) =>
            orders.settlePreparedPlacement(job, book);
        forward(jobs[1]!);
        expect(list().items[0]).toMatchObject({ orderId: next, price: "700" });
        now += 2;
        vi.setSystemTime(now * 1000);
        forward(jobs[0]!);
        expect(list().items[0]).toMatchObject({ orderId: next, price: "700" });
    });

    it("replays a quarantined replacement on the next UTC day while preserving the previous seller price", async () => {
        const midnight =
            (Math.floor(now / POLICY.utcDaySeconds) + 1) * POLICY.utcDaySeconds;
        now = midnight - 600;
        vi.setSystemTime(now * 1000);
        const { book, old, next } = await pendingSellerReplacement();
        const prepare = MARKET_WORK_STAGE.Prepare,
            settle = MARKET_WORK_STAGE.Settle;
        const [replacement] = book.due(prepare, 1);
        for (let i = 0; i < ORDERBOOK_POLICY.attempts; i++) {
            const work = book.claim(prepare, book.due(prepare, 1)[0]!)!;
            book.failAttempt(
                prepare,
                work,
                new Error("temporary preparation failure"),
            );
            now += 60;
            vi.setSystemTime(now * 1000);
        }
        orders.settlePreparedPlacement(
            book.claim(settle, book.due(settle, 1)[0]!)!,
            book,
        );
        const seller = {
            chain_id: 1,
            collection_id: 1,
            token_id: "1",
            maker: SELLER,
        };
        expect(prices.bestAsk(seller, now)).toBeUndefined();
        expect(list().items[0]).toMatchObject({ orderId: old, price: "800" });

        now = midnight + 1;
        vi.setSystemTime(now * 1000);
        await event("today", now);
        expect(book.replayQuarantined(replacement!.changeId, 1)).toBe(true);
        await prepareAvailable(book, new SqliteTokenSetRegistry(), WETH);
        orders.settlePreparedPlacement(
            book.claim(settle, book.due(settle, 1)[0]!)!,
            book,
        );
        expect(prices.bestAsk(seller, now)).toMatchObject({
            id: next,
            price: "700",
        });
        expect(list().items).toMatchObject([
            { orderId: next, price: "700" },
            { orderId: old, price: "800" },
        ]);
    });

    it("uses identical daily rows for token, maker-filtered and unfiltered activity APIs", async () => {
        await event("one");
        await event("two", FIRST + 10);
        order("live", "8");
        for (const page of [
            feed.listTokenActivities({
                chainId: 1,
                collectionId: 1,
                tokenId: "1",
                limit: 100,
            }),
            feed.listCollectionActivities({
                chainId: 1,
                collectionId: 1,
                maker: SELLER,
                limit: 100,
            }),
            feed.listCollectionActivities({
                chainId: 1,
                collectionId: 1,
                limit: 100,
            }),
        ])
            expect(page.items).toEqual(list().items);
    });

    it("serves the card grid from current best asks across sellers with the same expiry rules", () => {
        order("seller", "20");
        order("other", "10", { maker: OTHER });
        order("expired", "1", { until: now });
        const cards = new SqliteCollectionsReadModel([ETH, WETH]);
        const page = cards.listCollectionTokens({
            chainId: 1,
            collectionId: 1,
            tokenStatus: TOKEN_BROWSER_STATUS.Listed,
            limit: 100,
        });
        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
            tokenId: "1",
            listingPrice: "10",
        });
    });

    it("selects a price-ordered seller index without sorting or grouping order history", () => {
        const sql = currentAskRouteSql({
            chain: "?",
            collection: "?",
            token: "?",
            maker: "?",
            currencyCount: 2,
        });
        const plan = db.raw
            .prepare("EXPLAIN QUERY PLAN " + sql)
            .all(1, 1, "1", SELLER, ETH, WETH, now, now) as {
            detail: string;
        }[];
        expect(
            plan.some((r) =>
                r.detail.includes("orderbook_current_seller_ask_idx"),
            ),
        ).toBe(true);
        expect(plan.some((r) => /TEMP B-TREE|SCAN orders/.test(r.detail))).toBe(
            false,
        );
    });

    it("keeps multiple current asks and bids beyond the old history budget while spam produces one row", async () => {
        db.raw.transaction(() => {
            for (let i = 0; i < 10_001; i++)
                insertOrder(`live-${i}`, String(100 + i));
            insertOrder("passive-bid", "90");
            // Materialize the same placements with one collection scan.
            seedAppliedMarketOrders(1, now * 1000);
            db.prepare(
                "UPDATE orders SET side='buy' WHERE id='passive-bid'",
            ).run();
        })();
        await event("live-0");
        await event("live-10000", FIRST + 10);
        while (storage.maintainBatch(now)) {
            /* bounded online batches */
        }
        expect(db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({
            n: 10_002,
        });
        expect(list().items).toHaveLength(1);
        expect(list().items[0]).toMatchObject({
            price: "100",
            orderId: "live-0",
            occurredAt: FIRST,
        });
        // Inspect the actual card-grid query, not a simplified stand-in: only
        // the winning ask per token should require a canonical order-table read.
        const prepare = db.raw.prepare.bind(db.raw);
        const plans: string[] = [];
        const spy = vi
            .spyOn(db.raw, "prepare")
            .mockImplementation((sql: string) => {
                const statement = prepare(sql);
                if (sql.includes("SELECT ask.route_id")) {
                    const all = statement.all.bind(statement);
                    statement.all = (...bindings: unknown[]) => {
                        const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(
                            ...bindings,
                        ) as { detail: string }[];
                        plans.push(...plan.map((row) => row.detail));
                        return all(...bindings);
                    };
                }
                return statement;
            });
        try {
            const cards = new SqliteCollectionsReadModel([
                ETH,
                WETH,
            ]).listCollectionTokens({
                chainId: 1,
                collectionId: 1,
                tokenStatus: TOKEN_BROWSER_STATUS.Listed,
                limit: 100,
            });
            expect(cards.items).toHaveLength(1);
            expect(cards.items[0]?.listingPrice).toBe("100");
            expect(
                plans.some((detail) =>
                    detail.includes("orderbook_current_token_ask_idx"),
                ),
            ).toBe(true);
            expect(
                plans.some((detail) => /SCAN (o|ask)(\s|$)/.test(detail)),
            ).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });

    it("keeps pagination stable across current-price updates and splits the UTC midnight boundary", async () => {
        await event("yesterday", FIRST - 11);
        await event("today", FIRST);
        const params = {
            chainId: 1,
            collectionId: 1,
            kind: ACTIVITY_FEED_FILTER_KIND.Listings,
            limit: 1,
        };
        const firstPage = feed.listCollectionActivities(params);
        expect(firstPage.totalItems).toBe(2);
        expect(firstPage.items[0]?.occurredAt).toBe(FIRST);
        order("current", "42");
        await event("spam", FIRST + 50);
        const next = feed.listCollectionActivities({
            ...params,
            cursor: firstPage.nextCursor!,
        });
        expect(next.items[0]).toMatchObject({
            occurredAt: FIRST - 11,
            price: "999999",
        });
        // Null prevCursor on page two means the first page (omit the cursor).
        expect(next.rangeStart).toBe(2);
        const previous = feed.listCollectionActivities({
            ...params,
            cursor: next.prevCursor ?? undefined,
        });
        expect(previous.items[0]).toMatchObject({
            id: firstPage.items[0]!.id,
            occurredAt: FIRST,
            price: "42",
        });
        expect(previous.totalItems).toBe(2);
    });
});
