import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { zeroAddress } from "viem";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { SqliteDailyListingPrices } from "../src/infra/storage/sqlite-daily-listing-prices.js";
import { forwardPlacement } from "../src/application/offchain/placement-terms.js";
import { describeSighting } from "../src/application/offchain/source-observation.js";
import { ORDERBOOK_VENUE, type ChangeRef } from "../src/domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL as channel,
    OPENSEA_REST_EVENT_TYPE,
    type OffchainOrderRawPayload,
} from "../src/domain/offchain-jobs.js";
import { OPENSEA_STREAM_EVENT_TYPE as stream } from "@artgod/shared/opensea/payload";
import { SqliteCurrentAsks } from "@artgod/shared/database/current-asks";
import type { JobEnvelope } from "../src/domain/jobs.js";

const market = {
    chainId: 1,
    collectionId: 99,
    venue: ORDERBOOK_VENUE.OpenSea,
    contract: "0x" + "1".repeat(40),
    slug: "fixture",
};
const maker = "0x" + "2".repeat(40),
    hash = (n: number) => "0x" + n.toString(16).padStart(64, "0");
describe("durable source observations", () => {
    let book: SqliteOrderbook,
        domain: SqliteOrdersDomain,
        sets: SqliteTokenSetRegistry,
        at: number,
        path: string;
    const raw = (n: number, price = "800"): OffchainOrderRawPayload => ({
        source: market.venue,
        chainId: 1,
        collectionId: 99,
        orderId: hash(n),
        eventType: OPENSEA_REST_EVENT_TYPE.Listing,
        receivedAt: at,
        dedupeKey: hash(n),
        channel: channel.Reconcile,
        payload: {
            order_hash: hash(n),
            price: { current: { value: price } },
            protocol_data: {
                parameters: {
                    offerer: maker,
                    startTime: "1",
                    endTime: "2100000000",
                    offer: [
                        {
                            itemType: 2,
                            token: market.contract,
                            identifierOrCriteria: "42",
                        },
                    ],
                    consideration: [
                        { itemType: 0, token: zeroAddress, startAmount: price },
                    ],
                },
            },
        },
    });
    const reconnect = () => {
        setDbPath(path);
        book = new SqliteOrderbook(() => at);
        domain = new SqliteOrdersDomain(
            zeroAddress,
            async () => {
                throw Error("unexpected validation RPC");
            },
            undefined,
            () => Math.floor(at / 1000),
        );
        sets = new SqliteTokenSetRegistry();
    };
    beforeEach(async () => {
        at = Date.now();
        path = await createTempDbPath();
        setDbPath(path);
        await createMigrationRunner().runMigrations();
        db.raw
            .prepare(
                "INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(99,1,'fixture',?,'erc721','live','contract_all_tokens','fixture')",
            )
            .run(market.contract);
        reconnect();
    });
    afterEach(() => {
        vi.restoreAllMocks();
        db.raw.close();
    });
    function messages() {
        return db.raw
            .prepare("SELECT job_json FROM queue_outbox ORDER BY outbox_id")
            .pluck()
            .all()
            .map((row) => JSON.parse(String(row)) as JobEnvelope<ChangeRef>);
    }
    async function apply(job: JobEnvelope<ChangeRef>) {
        await forwardPlacement(
            job,
            book,
            sets,
            {
                publish: async (_, next) =>
                    domain.settlePlacement(
                        next as JobEnvelope<ChangeRef>,
                        book,
                    ),
            },
            zeroAddress,
        );
    }
    function placed(id: number) {
        return db.raw
            .prepare(
                "SELECT present,price,confirmed_at,change_id FROM orderbook_placements WHERE native_id=?",
            )
            .get(hash(id));
    }
    it("resends only unresolved evidence across restart after receipts are removed", async () => {
        const read = book.beginRead(market);
        read.observe(raw(1));
        read.observe(raw(2));
        await read.complete();
        read.close();
        const [one, two] = messages();
        await apply(one!);
        let normalized!: JobEnvelope<ChangeRef>;
        await forwardPlacement(
            two!,
            book,
            sets,
            {
                publish: async (_, next) => {
                    normalized = next as JobEnvelope<ChangeRef>;
                },
            },
            zeroAddress,
        );
        const facts = book.change(two!.payload.changeId, 99)!;
        expect(facts.terms_json).not.toBeNull();
        db.raw.exec("DELETE FROM queue_outbox");
        reconnect();
        at += 15 * 60000 + 1;
        const next = book.beginRead(market);
        next.observe(raw(1));
        next.observe(raw(2));
        await next.complete();
        next.close();
        const resend = messages();
        expect(resend).toHaveLength(1);
        expect(resend[0]!.payload).toEqual({
            changeId: two!.payload.changeId,
            generation: 2,
        });
        expect(book.change(two!.payload.changeId, 99)).toMatchObject({
            position: facts.position,
            observed_at: facts.observed_at,
            terms_json: facts.terms_json,
        });
        domain.settlePlacement(normalized, book);
        expect(placed(2)).toBeUndefined();
        await apply(resend[0]!);
        expect(placed(2)).toMatchObject({ present: 1, price: "800" });
        expect(book.change(two!.payload.changeId, 99)).toMatchObject({
            raw_json: null,
            terms_json: null,
        });
    });
    it("links an early seller replacement to its original ID, refreshing once and rolling back on failure", async () => {
        const first = book.beginRead(market);
        first.observe(raw(1));
        await first.complete();
        first.close();
        await apply(messages()[0]!);
        at += 1000;
        const second = book.beginRead(market);
        second.observe(raw(2, "700"));
        const replacement = messages().at(-1)!;
        await apply(replacement);
        await second.complete();
        second.close();
        const withdrawal = messages().at(-1)!;
        expect(
            book.change(withdrawal.payload.changeId, 99)?.replacement_id,
        ).toBe(replacement.payload.changeId);
        const refresh = vi
            .spyOn(SqliteDailyListingPrices.prototype, "refreshSeller")
            .mockImplementationOnce(() => {
                throw Error("writer interrupted");
            });
        await expect(apply(withdrawal)).rejects.toThrow("writer interrupted");
        expect(placed(1)).toMatchObject({ present: 1 });
        refresh.mockClear();
        await apply(withdrawal);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(placed(1)).toMatchObject({ present: 0 });
        expect(placed(2)).toMatchObject({ present: 1, price: "700" });
    });
    it("a newer stream sighting survives an overlapping omission and a late delivery after purge is obsolete", async () => {
        const read = book.beginRead(market);
        read.observe(raw(1));
        await read.complete();
        read.close();
        await apply(messages()[0]!);
        const overlapping = book.beginRead(market);
        at += 2000;
        const sighting = {
            ...raw(1),
            sourceEventAt: Math.floor(at / 1000),
            channel: channel.Stream,
        };
        book.observeStream(market, sighting);
        expect(await overlapping.complete()).toBe(0);
        overlapping.close();
        const latest = messages().at(-1)!;
        expect(book.change(latest.payload.changeId, 99)?.confirmed_at).toBe(
            Math.floor(at / 1000) * 1000,
        );
        const purged = book.beginRead(market);
        db.raw.prepare("DELETE FROM collections WHERE collection_id=99").run();
        purged.observe(raw(3));
        await purged.complete();
        purged.close();
        await apply(latest);
        expect(
            db.raw
                .prepare("SELECT count(*) FROM orderbook_changes")
                .pluck()
                .get(),
        ).toBe(0);
        expect(
            db.raw
                .prepare("SELECT count(*) FROM orderbook_markets")
                .pluck()
                .get(),
        ).toBe(0);
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM sqlite_temp_schema WHERE name LIKE 'source_read_%'",
                )
                .pluck()
                .get(),
        ).toBe(0);
    });
    it("ignores late pages and absences from a crawl superseded by a complete newer read", async () => {
        const older = book.beginRead(market),
            newer = book.beginRead(market);
        newer.observe(raw(1));
        await newer.complete();
        newer.close();
        await apply(messages()[0]!);
        older.observe(raw(2));
        expect(await older.complete()).toBe(0);
        older.close();
        expect(messages()).toHaveLength(1);
        expect(placed(1)).toMatchObject({ present: 1, price: "800" });
        expect(placed(2)).toBeUndefined();
    });

    it("extends an undated applied stream quote without changing its material position in an older crawl", async () => {
        const event = () => ({
            source: market.venue,
            chainId: 1,
            collectionId: 99,
            orderId: hash(1),
            eventType: stream.ItemListed,
            receivedAt: at,
            sourceEventAt: Math.floor(at / 1000),
            dedupeKey: String(at),
            channel: channel.Stream,
            payload: {
                event_type: stream.ItemListed,
                payload: {
                    order_hash: hash(1),
                    maker,
                    base_price: "800",
                    payment_token: { address: zeroAddress },
                    item: { nft_id: `ethereum/${market.contract}/42` },
                },
            },
        });
        book.observeStream(market, event());
        await apply(messages().at(-1)!);
        const original = db.raw
            .prepare("SELECT material_position FROM orderbook_placements")
            .pluck()
            .get();
        const crawl = book.beginRead(market);
        at += 23 * 3600000;
        book.observeStream(market, event());
        expect(await crawl.complete()).toBe(0);
        crawl.close();
        await apply(messages().at(-1)!);
        expect(placed(1)).toMatchObject({
            present: 1,
            price: "800",
            confirmed_at: Math.floor(at / 1000) * 1000,
        });
        expect(
            db.raw
                .prepare("SELECT material_position FROM orderbook_placements")
                .pluck()
                .get(),
        ).toBe(original);
        expect(
            new SqliteCurrentAsks(db.raw, [zeroAddress]).forSeller(
                1,
                99,
                "42",
                maker,
                Math.floor(at / 1000) + 7200,
            )?.price,
        ).toBe("800");
    });

    it("paces one stalled market while corrections and other markets proceed, and reclaims only settled evidence", async () => {
        book = new SqliteOrderbook(() => at, { newOrders: 2, total: 4 });
        const read = book.beginRead(market);
        read.observe(raw(1));
        read.observe({
            ...raw(2),
            payload: { ...(raw(2).payload as object), protocol_data: null },
        });
        // A distinct token/seller is unrelated new work.
        const unrelated = {
            ...raw(3),
            payload: { ...(raw(3).payload as object), protocol_data: null },
        };
        expect(() => read.observe(unrelated)).toThrow("waiting for settlement");
        read.observe(raw(1, "700"));
        read.close();
        expect(
            db.raw
                .prepare("SELECT cutoff FROM orderbook_markets")
                .pluck()
                .get(),
        ).toBe(0);
        const other = book.beginRead({
            ...market,
            venue: ORDERBOOK_VENUE.Vvv,
            slug: "111k",
        });
        other.observe({
            ...raw(4),
            source: ORDERBOOK_VENUE.Vvv,
            payload: {},
            eventType: "offer",
        });
        await other.complete();
        other.close();
        const before = messages().at(-1)!;
        await apply(before);
        expect(
            book.change(before.payload.changeId, 99)?.settled_at,
        ).not.toBeNull();
        at += 25 * 3600000;
        book.maintain(at);
        expect(book.change(before.payload.changeId, 99)).toBeUndefined();
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                )
                .pluck()
                .get(),
        ).toBe(3);
    });
    it("prunes replay-safe receipts by age and both count ceilings without discarding pending changes", () => {
        const first = book.bind(market)!.marketId,
            second = book.bind({
                ...market,
                venue: ORDERBOOK_VENUE.Vvv,
                slug: "111k",
            })!.marketId;
        const seed = db.raw
            .prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<100003)
            INSERT INTO orderbook_changes(market_id,native_id,position,present,fingerprint,observed_at,confirmed_at,delivered_at,settled_at)
            SELECT ?,CAST(n AS TEXT),n,0,'',?,?,?,? FROM seq`);
        seed.run(first, at, at, at, at);
        seed.run(second, at, at, at, at + 1);
        const read = book.beginRead(market);
        read.observe(raw(11));
        read.close();
        while (book.maintain(at) > 0) {}
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NOT NULL GROUP BY market_id ORDER BY market_id",
                )
                .pluck()
                .all(),
        ).toEqual([100000, 100000]);
        at += 24 * 3600000 + 5;
        book.maintain(at);
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NOT NULL",
                )
                .pluck()
                .get(),
        ).toBeLessThan(200000);
        expect(
            db.raw
                .prepare(
                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                )
                .pluck()
                .get(),
        ).toBe(1);
    }, 30000);
    it("cannot quarantine an unrelated change through a misrouted reference", async () => {
        const read = book.beginRead(market);
        read.observe(raw(1));
        read.close();
        const job = messages()[0]!,
            bad = { ...job, chainId: 2, attempt: 5 };
        await expect(apply(bad)).rejects.toThrow("chain mismatch");
        book.fail(bad);
        book.park(bad, new Error("bad routing"));
        expect(book.change(job.payload.changeId, 99)).toMatchObject({
            quarantined_at: null,
            failed_attempts: 0,
        });
        await apply(job);
        expect(placed(1)).toMatchObject({ price: "800" });
    });

    it("does no per-order work on a complete repeat read of 100,000 applied bids", async () => {
        const marketId = book.bind(market)!.marketId;
        const currency = "0x" + "3".repeat(40);
        const bid = {
            ...raw(1),
            eventType: OPENSEA_REST_EVENT_TYPE.ItemOffer,
            payload: {
                order_hash: hash(1),
                remaining_quantity: 1,
                price: { currency: "WETH", decimals: 18, value: "800" },
                protocol_data: {
                    parameters: {
                        offerer: maker,
                        startTime: "1",
                        endTime: "2100000000",
                        offer: [
                            {
                                itemType: 1,
                                token: currency,
                                identifierOrCriteria: "0",
                                startAmount: "800",
                                endAmount: "800",
                            },
                        ],
                        consideration: [
                            {
                                itemType: 2,
                                token: market.contract,
                                identifierOrCriteria: "42",
                                startAmount: "1",
                                endAmount: "1",
                                recipient: maker,
                            },
                        ],
                    },
                },
            },
        };
        const fingerprint = describeSighting(bid).fingerprint;
        const canonical = db.raw
            .prepare(`INSERT INTO orders(id,chain_id,collection_id,kind,side,source,maker,contract_address,token_id,quantity,price,currency,valid_until,fillability_status,source_status,observed_at,validated_at)
            VALUES(?,1,99,'seaport','buy','opensea',?,?,'42','1','800',?,2100000000,'fillable','active',?,?)`);
        const insert = db.raw.prepare(
            "INSERT INTO orderbook_placements(market_id,collection_id,native_id,order_id,price,position,present,confirmed_at,fingerprint) VALUES(?,99,?,?,'800',0,1,?,?)",
        );
        db.writeTransaction(() => {
            for (let n = 1; n <= 100000; n++) {
                const id = hash(n),
                    seconds = Math.floor(at / 1000);
                canonical.run(
                    id,
                    maker,
                    market.contract,
                    currency,
                    seconds,
                    seconds,
                );
                insert.run(marketId, id, id, at, fingerprint);
            }
        })();
        at += 15 * 60_000;
        const read = book.beginRead(market);
        const start = performance.now();
        for (let n = 1; n <= 100000; n++)
            read.observe({ ...bid, orderId: hash(n) });
        expect(await read.complete()).toBe(0);
        read.close();
        for (const table of [
            "orderbook_changes",
            "queue_outbox",
            "order_validation_demand",
        ])
            expect(
                db.raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get(),
            ).toBe(0);
        console.log(
            JSON.stringify({
                unchangedPlacements: 100000,
                ms: Math.round(performance.now() - start),
            }),
        );
    }, 60000);
});
