import { handleOpenSeaEvent } from "../src/runtime/opensea-stream-event.js";
import { SqliteActivityDomain } from "../src/infra/domain/activities.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { buildOffchainActivityJob } from "../src/application/offchain/dispatch.js";
import { MARKET_DATA_STORAGE_POLICY as storagePolicy } from "@artgod/shared/market-data/storage-policy";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { LISTING_MERGE } from "../src/domain/activities.js";
import { LISTING_DATE_ISSUE } from "../src/domain/offchain-jobs.js";
import { OpenSeaOrderbookSync } from "../src/application/offchain/opensea-orderbook-sync.js";
import { SqliteCollectionRegistry } from "../src/infra/collections/sqlite.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import { zeroAddress } from "viem";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { SqliteDailyListingPrices } from "../src/infra/storage/sqlite-daily-listing-prices.js";
import { preparePlacement } from "../src/application/offchain/placement-terms.js";
import { MarketAttemptTimeout } from "../src/application/market-work-deadline.js";
import { describeSighting } from "../src/application/offchain/source-observation.js";
import {
    ORDERBOOK_VENUE,
    ORDERBOOK_POLICY,
    MARKET_WORK_STAGE,
    InvalidMarketEvidence,
    type MarketWork,
} from "../src/domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL as channel,
    OPENSEA_REST_EVENT_TYPE,
    type OffchainOrderRawPayload,
} from "../src/domain/offchain-jobs.js";
import {
    getOpenSeaProtocolParameters,
    OPENSEA_STREAM_EVENT_TYPE as stream,
} from "@artgod/shared/opensea/payload";
import { SqliteCurrentAsks } from "@artgod/shared/database/current-asks";
import { capturedMarketWork } from "./helpers/orderbook-work.js";
import { processingTelemetry } from "./helpers/processing-observability.js";
import { startOrderbookWork } from "../src/application/offchain/orderbook-work.js";
import {
    BOOK_BACKLOG,
    BOOK_OPERATION,
} from "../src/application/offchain/orderbook-observability.js";
import {
    BOOK_METRIC,
    OrderbookTelemetry,
} from "../src/infra/observability/orderbook-telemetry.js";
import { SqliteOpenSeaOrderbookRuns } from "../src/infra/offchain/sqlite-orderbook-runs.js";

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
    const streamListing = () => ({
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
        vi.useRealTimers();
        db.raw.close();
    });
    const postedListing = (n: number, postedAt: number, price?: string) => {
        const row = raw(n, price);
        return {
            ...row,
            payload: { ...asRecord(row.payload), order_created_at: postedAt },
        };
    };
    it("captures the read's baseline status and carries an unsettled introduction through a correction", async () => {
        at = 1_800_057_610_000;
        const start = Math.floor(at / 1000);
        const aborted = book.beginRead(market);
        aborted.observe(postedListing(1, start));
        aborted.close();
        const first = book.beginRead(market);
        first.observe(postedListing(1, start));
        first.observe(postedListing(2, start));
        await first.complete();
        first.close();
        reconnect();
        at += 5000;
        const next = book.beginRead(market);
        next.observe(postedListing(2, start + 4, "700"));
        next.observe(postedListing(3, start + 1));
        next.observe(postedListing(3, start + 4, "700"));
        next.observe(postedListing(3, start + 4, "700"));
        next.close();
        const pending = book.due(MARKET_WORK_STAGE.Prepare, 1);
        expect(pending).toHaveLength(5);
        for (const item of pending.slice(0, 3)) await apply(item);
        expect(history()).toEqual([]);
        await apply(pending[4]!);
        await apply(pending[3]!);
        expect(history()).toMatchObject([
            { occurred_at: start + 1, price: "700" },
        ]);
    });

    it("uses an existing cutoff immediately while older prepared and raw work stays price-only", async () => {
        at = 1_800_057_610_000;
        const t = Math.floor(at / 1000);
        await complete(postedListing(1, t), postedListing(2, t));
        const [prepared, unprepared] = capturedMarketWork();
        await preparePlacement(prepared!, book, sets, zeroAddress);
        db.raw.exec("UPDATE orderbook_markets SET listing_baseline_at=NULL");
        reconnect();
        at += 10000;
        await complete(
            postedListing(1, t),
            postedListing(2, t),
            postedListing(3, t + 5),
            postedListing(4, 1),
            postedListing(5, 1_700_000_000),
        );
        await apply(prepared!);
        await apply(unprepared!);
        expect(history()).toEqual([]);
        for (const work of book.due(MARKET_WORK_STAGE.Prepare, 1))
            await apply(work);
        expect(placed(4)).toMatchObject({ price: "800" });
        expect(placed(5)).toMatchObject({ price: "800" });
        expect(history()).toMatchObject([{ occurred_at: t + 5 }]);
    });

    it.each([1, 1_800_057_610_000, 1_900_000_000])(
        "replaces an impossible stored horizon (%s) on the next complete read",
        async (bad) => {
            at = 1_800_057_610_000;
            const prior = at / 1000;
            await complete();
            db.raw
                .prepare("UPDATE orderbook_markets SET listing_baseline_at=?")
                .run(bad);
            at += 5000;
            await complete(
                postedListing(1, prior - 1),
                postedListing(2, prior + 1),
            );
            for (const work of capturedMarketWork()) await apply(work);
            expect(history()).toMatchObject([{ occurred_at: prior + 1 }]);
            expect(
                db.raw
                    .prepare(
                        "SELECT listing_baseline_at FROM orderbook_markets",
                    )
                    .pluck()
                    .get(),
            ).toBe(at / 1000);
        },
    );

    it("preserves a first baseline across clock rollback during completion and a delayed posting", async () => {
        at = 1_800_000_010_000;
        const started = at;
        const first = book.beginRead(market);
        at -= 2000;
        try {
            await first.complete();
        } finally {
            first.close();
        }
        const state = () =>
            db.raw
                .prepare(
                    "SELECT listing_baseline_at,polled_at,successful_at,next_fetch_at-refresh_ms AS scheduled_from FROM orderbook_markets",
                )
                .get();
        const original = started / 1000;
        expect(state()).toEqual({
            listing_baseline_at: original,
            polled_at: started,
            successful_at: started,
            scheduled_from: started,
        });
        at = started + 900000;
        await complete();
        expect(state()).toMatchObject({
            listing_baseline_at: original,
            successful_at: at,
            scheduled_from: at,
        });
        at += 900000;
        await complete(postedListing(1, original + 5));
        await apply(capturedMarketWork()[0]!);
        expect(history()).toMatchObject([{ occurred_at: original + 5 }]);
    });

    it("recognizes a stored baseline even when the last completion predates its start", async () => {
        at = 1_800_000_010_000;
        await complete();
        const original = at / 1000;
        db.raw.exec(
            "UPDATE orderbook_markets SET successful_at=polled_at-2000",
        );
        at += 900000;
        await complete();
        expect(
            db.raw
                .prepare("SELECT listing_baseline_at FROM orderbook_markets")
                .pluck()
                .get(),
        ).toBe(original);
    });

    async function complete(...rows: OffchainOrderRawPayload[]) {
        const read = book.beginRead(market);
        try {
            for (const row of rows) read.observe(row);
            await read.complete();
        } finally {
            read.close();
        }
    }
    const history = () =>
        db.raw
            .prepare(
                "SELECT token_id,maker,occurred_at,source_name,price,currency FROM activities ORDER BY occurred_at",
            )
            .all();

    it("retains a settled positive from a failed offers crawl without advancing absence or publishing jobs", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        at = 1_800_057_610_000;
        vi.setSystemTime(at + 30000);
        await complete(raw(1));
        await apply(capturedMarketWork()[0]!);
        const cutoff = () =>
            db.raw
                .prepare("SELECT cutoff FROM orderbook_markets")
                .pluck()
                .get();
        const prior = cutoff();
        at += 30000;
        const posted = Math.floor(at / 1000) - 1;
        const row = postedListing(2, posted, "900");
        const sync = new OpenSeaOrderbookSync(
            {
                forEachListing: async (_slug, _contract, visit) => {
                    await visit({
                        ...row,
                        orderId: row.orderId!,
                        sourceEventAt: 1,
                        payload: row.payload,
                    });
                    await apply(capturedMarketWork().at(-1)!);
                },
                forEachOffer: async () => {
                    throw Error("offers cursor failed");
                },
            },
            book,
        );
        await expect(
            sync.syncCollection(
                new SqliteCollectionRegistry().getCollection(1, 99)!,
                channel.Reconcile,
                2,
            ),
        ).rejects.toThrow("offers cursor failed");
        expect(cutoff()).toBe(prior);
        expect(placed(1)?.present).toBe(1);
        expect(placed(2)?.present).toBe(1);
        expect(history()).toEqual([
            {
                token_id: "42",
                maker,
                occurred_at: posted,
                source_name: market.venue,
                price: "800",
                currency: zeroAddress,
            },
        ]);
        expect(
            db.raw.prepare("SELECT count(*) FROM queue_outbox").pluck().get(),
        ).toBe(0);
    });

    it("rolls back a projected introduction and its metrics, then commits once after restart", async () => {
        await complete();
        at += 5000;
        const posted = Math.floor(at / 1000) - 1;
        await complete(postedListing(1, posted));
        const recording = await processingTelemetry();
        const observer = new OrderbookTelemetry(
            recording.apm,
            recording.metrics,
        );
        const stage = MARKET_WORK_STAGE.Settle;
        await preparePlacement(
            capturedMarketWork()[0]!,
            book,
            sets,
            zeroAddress,
        );
        const first = book.claim(stage, book.due(stage, 1)[0]!)!;
        db.raw.exec(
            "CREATE TEMP TRIGGER interrupt AFTER INSERT ON activities BEGIN SELECT RAISE(ABORT,'after projection'); END",
        );
        expect(() =>
            domain.settlePreparedPlacement(first, book, observer),
        ).toThrow("after projection");
        expect(placed(1)).toBeUndefined();
        expect(history()).toEqual([]);
        expect(
            db.raw.prepare("SELECT count(*) FROM orders").pluck().get(),
        ).toBe(0);
        expect(book.pendingChange(first)?.terms_json).toBeTruthy();
        expect(await recording.metrics.metricsText()).not.toContain(
            BOOK_METRIC.Listings,
        );
        book.failAttempt(stage, first, new Error("interrupted"));
        at += 2000;
        reconnect();
        const retry = book.claim(stage, book.due(stage, 1)[0]!)!;
        domain.settlePreparedPlacement(first, book, observer);
        expect(history()).toEqual([]);
        domain.settlePreparedPlacement(retry, book, observer);
        domain.settlePreparedPlacement(retry, book, observer);
        expect(history()).toMatchObject([
            { occurred_at: posted, price: "800" },
        ]);
        expect(placed(1)).toMatchObject({ present: 1 });
        expect(book.pendingChange(retry)).toBeUndefined();
        expect(
            await recording.value(BOOK_METRIC.Listings, {
                venue: market.venue,
                outcome: LISTING_MERGE.Created,
            }),
        ).toBe(1);
    });
    it("counts missing and invalid dates without blocking prices and merges same-day evidence only once", async () => {
        at = 1800057610000;
        await complete();
        at += 10000;
        const t = Math.floor(at / 1000);
        const recording = await processingTelemetry();
        const observer = new OrderbookTelemetry(
            recording.apm,
            recording.metrics,
        );
        await complete(
            raw(1, "100"),
            postedListing(2, t + 1, "200"),
            postedListing(3, t),
            postedListing(4, t - 1),
        );
        for (const work of capturedMarketWork()) {
            await preparePlacement(work, book, sets, zeroAddress);
            domain.settlePreparedPlacement(work, book, observer);
        }
        expect(history()).toMatchObject([{ occurred_at: t - 1, price: "100" }]);
        for (const outcome of [
            ...Object.values(LISTING_DATE_ISSUE),
            ...Object.values(LISTING_MERGE),
        ])
            expect(
                await recording.value(BOOK_METRIC.Listings, {
                    venue: market.venue,
                    outcome,
                }),
            ).toBe(1);
        expect(placed(2)).toMatchObject({ price: "200" });
        expect(await recording.metrics.metricsText()).not.toContain(maker);
    });

    it("counts date issues only once per eligible introduction across pending revisions", async () => {
        await complete();
        at += 10000;
        const t = Math.floor(at / 1000);
        const scheduled = raw(3);
        getOpenSeaProtocolParameters(scheduled.payload).startTime = String(
            t + 10,
        );
        await complete(
            raw(1),
            raw(1, "700"),
            postedListing(2, t + 1),
            postedListing(2, t + 1, "700"),
            scheduled,
        );
        const recording = await processingTelemetry();
        const observer = new OrderbookTelemetry(
            recording.apm,
            recording.metrics,
        );
        for (const w of capturedMarketWork()) {
            await preparePlacement(w, book, sets, zeroAddress);
            domain.settlePreparedPlacement(w, book, observer);
        }
        for (const outcome of Object.values(LISTING_DATE_ISSUE))
            expect(
                await recording.value(BOOK_METRIC.Listings, {
                    venue: market.venue,
                    outcome,
                }),
            ).toBe(1);
        expect(history()).toEqual([]);
    });
    it("never introduces a previously applied scheduled ask on a later pending revision", async () => {
        await complete();
        at += 10000;
        const t = Math.floor(at / 1000);
        const rows = ["800", "700"].map((price) => {
            const row = postedListing(1, t, price);
            getOpenSeaProtocolParameters(row.payload).startTime = String(
                t + 10,
            );
            return row;
        });
        await complete(...rows);
        const [first, second] = capturedMarketWork();
        await apply(first!);
        expect(history()).toEqual([]);
        at += 20000;
        await apply(second!);
        expect(placed(1)).toMatchObject({ price: "700" });
        expect(history()).toEqual([]);
    });
    function captureStream(eventAt: number) {
        const raw = { ...streamListing(), sourceEventAt: eventAt };
        const activity = buildOffchainActivityJob(raw);
        expect(activity).toBeTruthy();
        book.observeStream(market, raw, activity!);
    }
    async function deliverStream() {
        const jobs = new SqliteQueueOutbox().listDue(Date.now() + 10000, 10);
        expect(jobs).toHaveLength(1);
        const activity = new SqliteActivityDomain([zeroAddress], () =>
            Math.floor(at / 1000),
        );
        const payload = JSON.parse(jobs[0]!.jobJson).payload;
        await activity.handleActivityUpsert(payload);
        await activity.handleActivityUpsert(payload);
    }

    it.each(["stream first", "snapshot first", "overlap"] as const)(
        "keeps one day for conflicting OpenSea clocks after restart (%s)",
        async (order) => {
            const midnight =
                Math.floor(Date.now() / 1000 / storagePolicy.utcDaySeconds) *
                storagePolicy.utcDaySeconds;
            const posting = midnight - 2,
                eventTime = midnight + 1;
            at = (posting - 10) * 1000;
            await complete();
            at = (eventTime + 1) * 1000;
            if (order === "stream first") captureStream(eventTime);
            await complete(postedListing(1, posting));
            if (order === "snapshot first")
                await apply(capturedMarketWork()[0]!);
            if (order !== "stream first") captureStream(eventTime);
            // The broker can deliver after both prices settle and the worker restarts.
            for (const w of capturedMarketWork()) await apply(w);
            reconnect();
            at += storagePolicy.utcDaySeconds * 1000;
            await deliverStream();
            const first = order === "stream first" ? eventTime : posting;
            expect(history()).toMatchObject([{ occurred_at: first }]);
            if (order !== "stream first") {
                await complete(
                    postedListing(1, posting),
                    postedListing(2, eventTime, "700"),
                );
                await apply(capturedMarketWork().at(-1)!);
                expect(history()).toMatchObject([
                    { occurred_at: posting },
                    { occurred_at: eventTime, price: "700" },
                ]);
            }
        },
    );

    it("keeps actual stream activity while an interrupted, paused first read is retried", async () => {
        book = new SqliteOrderbook(() => at, { newOrders: 1, total: 1 });
        const first = book.beginRead(market);
        const t = Math.floor(at / 1000);
        first.observe(postedListing(2, t));
        expect(() => first.observe(postedListing(3, t))).toThrow(
            "waiting for settlement",
        );
        captureStream(t);
        first.close();
        reconnect();
        await complete(
            postedListing(1, t),
            postedListing(2, t),
            postedListing(3, t),
        );
        for (const w of capturedMarketWork()) await apply(w);
        expect(history()).toEqual([]);
        await deliverStream();
        expect(history()).toMatchObject([{ occurred_at: t }]);
    });

    it("keeps a redelivered stream event on the same day if its own price superseded the pending snapshot", async () => {
        const midnight =
            Math.floor(Date.now() / 1000 / storagePolicy.utcDaySeconds) *
            storagePolicy.utcDaySeconds;
        at = (midnight - 30) * 1000;
        await complete();
        at = (midnight - 1) * 1000;
        await complete(postedListing(1, midnight - 2));
        at += 3000;
        captureStream(midnight + 1);
        await deliverStream();
        const first = history();
        expect(first).toHaveLength(1);
        const jobs = capturedMarketWork();
        expect(jobs).toHaveLength(2);
        await apply(jobs[1]!);
        await apply(jobs[0]!);
        reconnect();
        await deliverStream();
        expect(history()).toEqual(first);
    });

    it.each(["pending", "applied"])(
        "preserves %s posting evidence through a two-second backward clock correction",
        async (state) => {
            const midnight =
                Math.floor(Date.now() / 1000 / storagePolicy.utcDaySeconds) *
                storagePolicy.utcDaySeconds;
            at = (midnight - 20) * 1000;
            await complete();
            at = (midnight + 1) * 1000;
            await complete(postedListing(1, midnight + 1));
            const [intro] = capturedMarketWork();
            if (state === "applied") await apply(intro!);
            at -= 2000;
            captureStream(midnight - 1);
            if (state === "pending") await apply(intro!);
            expect(history()).toMatchObject([{ occurred_at: midnight + 1 }]);
            await deliverStream();
            expect(history()).toMatchObject([{ occurred_at: midnight + 1 }]);
        },
    );

    it("correlates a second websocket arrival after the first frame overtakes a snapshot", async () => {
        const midnight =
            Math.floor(Date.now() / 1000 / storagePolicy.utcDaySeconds) *
            storagePolicy.utcDaySeconds;
        at = (midnight - 30) * 1000;
        await complete();
        at = (midnight - 1) * 1000;
        await complete(postedListing(1, midnight - 2));
        at += 3000;
        const frame = streamListing();
        const job = buildOffchainActivityJob(frame)!;
        book.observeStream(market, frame, job);
        const [snapshot, streamPrice] = capturedMarketWork();
        await apply(streamPrice!);
        await apply(snapshot!);
        await deliverStream();
        const outbox = new SqliteQueueOutbox();
        outbox.removeDisposablePublication(
            outbox.listDue(Date.now() + 10000, 10)[0]!.outboxId,
        );
        reconnect();
        // A fresh arrival after publication, not a replay of retained job bytes.
        book.observeStream(
            market,
            { ...frame, receivedAt: at + 1000 },
            buildOffchainActivityJob(frame)!,
        );
        await deliverStream();
        expect(history()).toMatchObject([{ occurred_at: midnight - 2 }]);
        expect(
            db.raw
                .prepare("SELECT listing_posted_at FROM orderbook_placements")
                .pluck()
                .get(),
        ).toBe(midnight - 2);
    });
    it("projects an overtaken introduction even for a valid stream without an activity job", async () => {
        await complete();
        at += 5000;
        const posted = Math.floor(at / 1000) - 1;
        await complete(postedListing(1, posted));
        at += 2000;
        book.observeStream(market, streamListing());
        const work = capturedMarketWork();
        expect(work).toHaveLength(2);
        await apply(work[1]!);
        expect(history()).toMatchObject([{ occurred_at: posted }]);
        await apply(work[0]!);
        expect(history()).toHaveLength(1);
    });
    it("keeps a good pending ask when an inadmissible stream clock prevents activity and price normalization", async () => {
        at = Date.now() - 10000;
        await complete();
        at = Date.now();
        const posted = Math.floor(at / 1000) - 1;
        await complete(postedListing(1, posted));
        const bad = {
            ...streamListing(),
            sourceEventAt:
                Math.floor(at / 1000) +
                storagePolicy.futureEventToleranceSeconds +
                60,
        };
        expect(buildOffchainActivityJob(bad)).toBeNull();
        book.observeStream(market, bad);
        for (const work of capturedMarketWork().reverse()) await apply(work);
        expect(history()).toMatchObject([
            { occurred_at: posted, price: "800" },
        ]);
        expect(placed(1)).toMatchObject({ price: "800" });
    });

    it.each(["expired", "other contract"] as const)(
        "retains a pending snapshot through a stream revision with cash terms (%s)",
        async (reason) => {
            at = Date.now() - 10000;
            await complete();
            const posted = Math.floor(at / 1000) + 1;
            at += 2000;
            await complete(postedListing(1, posted));
            at += 2000;
            const frame = streamListing();
            const body = frame.payload.payload;
            Object.assign(
                body,
                reason === "expired"
                    ? { expiration_date: new Date(at).toISOString() }
                    : { item: { nft_id: `ethereum/${maker}/42` } },
            );
            // Bypass the runtime contract prefilter to exercise the market binding
            // at intake as well as the normalizer's expiration check.
            book.observeStream(market, frame);
            for (const work of capturedMarketWork().reverse())
                await apply(work);
            expect(history()).toMatchObject([
                { occurred_at: posted, price: "800" },
            ]);
            expect(placed(1)).toMatchObject({ price: "800" });
            expect(book.diagnostics(book.bind(market)!.marketId).pending).toBe(
                0,
            );
        },
    );
    it.each(["base_price", "payment_token", "maker", "item"] as const)(
        "does not queue a malformed positive stream frame missing %s",
        async (field) => {
            at = Date.now() - 10000;
            await complete();
            const posted = Math.floor(at / 1000) + 1;
            at += 2000;
            await complete(postedListing(1, posted));
            at += 2000;
            const raw = streamListing();
            const frame = {
                ...raw.payload,
                payload: {
                    ...raw.payload.payload,
                    [field]: undefined,
                    event_timestamp: new Date(at).toISOString(),
                },
            };
            expect(() =>
                buildOffchainActivityJob({ ...raw, payload: frame }),
            ).toThrow();
            const registry = new SqliteCollectionRegistry();
            const observe = vi.spyOn(book, "observeStream");
            await handleOpenSeaEvent(
                { publish: vi.fn() },
                book,
                registry,
                market.slug,
                [registry.getCollection(1, 99)!],
                frame,
            );
            expect(observe).not.toHaveBeenCalled();
            expect(capturedMarketWork()).toHaveLength(1);
            await apply(capturedMarketWork()[0]!);
            expect(history()).toMatchObject([
                { occurred_at: posted, price: "800" },
            ]);
            expect(placed(1)).toMatchObject({ price: "800" });
            expect(book.diagnostics(book.bind(market)!.marketId).pending).toBe(
                0,
            );
        },
    );
    it("correlates a stream delivery before preparation and after another order wins the price", async () => {
        const midnight =
            Math.floor(Date.now() / 1000 / storagePolicy.utcDaySeconds) *
            storagePolicy.utcDaySeconds;
        at = (midnight - 30) * 1000;
        await complete();
        at = (midnight - 1) * 1000;
        await complete(
            postedListing(1, midnight - 4),
            postedListing(2, midnight - 3, "700"),
        );
        captureStream(midnight + 1);
        await deliverStream();
        expect(history()).toMatchObject([{ occurred_at: midnight - 4 }]);
        for (const work of capturedMarketWork()) await apply(work);
        expect(
            db.raw.prepare("SELECT order_id FROM activities").pluck().get(),
        ).toBe(hash(2));
        at += 5000;
        await deliverStream();
        expect(history()).toMatchObject([
            { occurred_at: midnight - 4, price: "700" },
        ]);
    });
    it("excludes unpriced, scheduled, unsupported, withdrawn and out-of-scope introductions", async () => {
        await complete();
        at += 3000;
        const posted = Math.floor(at / 1000) - 1;
        const unpriced = postedListing(1, posted);
        const future = postedListing(2, posted);
        const unsupported = postedListing(3, posted);
        const params = (row: OffchainOrderRawPayload) =>
            asRecord(asRecord(asRecord(row.payload).protocol_data).parameters);
        params(future).startTime = String(posted + 3000);
        params(unsupported).consideration = [
            { itemType: 1, token: maker, startAmount: "800" },
        ];
        await complete(
            { ...unpriced, payload: { order_created_at: posted } },
            future,
            unsupported,
            postedListing(4, posted),
        );
        const pending = capturedMarketWork();
        for (const work of pending.slice(0, 3)) await apply(work);
        await complete();
        for (const w of book.due(MARKET_WORK_STAGE.Settle, 1))
            domain.settlePreparedPlacement(w, book);
        await apply(pending[3]!);
        expect(placed(4)).toMatchObject({ present: 0 });
        db.raw
            .prepare(
                "UPDATE collections SET token_scope_kind=?,scope_start_token_id='100',scope_total_supply=10 WHERE collection_id=?",
            )
            .run(COLLECTION_TOKEN_SCOPE_KIND.TokenRange, market.collectionId);
        await complete(postedListing(5, posted));
        await apply(capturedMarketWork().at(-1)!);
        expect(placed(5)).toMatchObject({ price: null });
        expect(history()).toEqual([]);
    });
    it.each([true, false])(
        "settles an equal-price replacement once (withdrawal first %s)",
        async (withdrawalFirst) => {
            const posted = Math.floor(at / 1000) + 1;
            const { positive, withdrawal } = await captureReplacement(
                postedListing(2, posted),
            );
            await preparePlacement(positive, book, sets, zeroAddress);
            const best = vi.spyOn(
                SqliteDailyListingPrices.prototype,
                "bestAsk",
            );
            for (const work of withdrawalFirst
                ? [withdrawal, positive]
                : [positive, withdrawal])
                domain.settlePreparedPlacement(work, book);
            expect(best).toHaveBeenCalledTimes(withdrawalFirst ? 1 : 2);
            expect(history()).toMatchObject([
                { occurred_at: posted, price: "800" },
            ]);
            expect(placed(1)).toMatchObject({ present: 0 });
        },
    );
    async function apply(work: MarketWork) {
        await preparePlacement(work, book, sets, zeroAddress);
        domain.settlePreparedPlacement(work, book);
    }
    function placed(id: number) {
        return db.raw
            .prepare(
                "SELECT present,price,confirmed_at,change_id FROM orderbook_placements WHERE native_id=?",
            )
            .get(hash(id));
    }
    async function captureReplacement(replacement: OffchainOrderRawPayload) {
        const first = book.beginRead(market);
        first.observe(raw(1));
        await first.complete();
        first.close();
        await apply(capturedMarketWork()[0]!);
        at += 1000;
        const next = book.beginRead(market);
        next.observe({ ...replacement, receivedAt: at });
        await next.complete();
        next.close();
        const [, positive, withdrawal] = capturedMarketWork();
        expect(
            book.change(withdrawal!.changeId, market.collectionId)
                ?.replacement_id,
        ).toBe(positive!.changeId);
        return { positive: positive!, withdrawal: withdrawal! };
    }

    it.each(["invalid", "exhausted", "stale"] as const)(
        "settles a proven withdrawal when its replacement is %s and preserves recovery",
        async (failure) => {
            // Allow a next-day replay both inside and outside the existing
            // 24-hour admission window, independent of wall-clock test time.
            at = 1_800_057_000_000;
            const posted = Math.floor(at / 1000) + 1;
            const replacement = postedListing(2, posted, "700");
            if (failure === "invalid")
                replacement.payload = {
                    ...asRecord(replacement.payload),
                    taker: "invalid-address",
                };
            const { positive, withdrawal } =
                await captureReplacement(replacement);
            const prepare = MARKET_WORK_STAGE.Prepare,
                settle = MARKET_WORK_STAGE.Settle;
            const attempts =
                failure === "invalid" ? 1 : ORDERBOOK_POLICY.attempts;
            for (let attempt = 0; attempt < attempts; attempt++) {
                expect(book.due(settle, 1)).toHaveLength(0);
                expect(placed(1)).toMatchObject({ price: "800" });
                const work = book.claim(prepare, book.due(prepare, 1)[0]!)!;
                if (failure === "invalid") {
                    const error = await preparePlacement(
                        work,
                        book,
                        sets,
                        zeroAddress,
                    ).catch((e) => e);
                    expect(error).toBeInstanceOf(InvalidMarketEvidence);
                    book.failAttempt(prepare, work, error);
                } else {
                    book.failAttempt(
                        prepare,
                        work,
                        new MarketAttemptTimeout("interrupted preparation"),
                    );
                }
                at += 60_000;
            }
            expect(book.due(settle, 1).map((w) => w.changeId)).toEqual([
                withdrawal.changeId,
            ]);
            domain.settlePreparedPlacement(
                book.claim(settle, withdrawal)!,
                book,
            );
            expect(placed(1)).toMatchObject({ present: 0, price: null });
            expect(placed(2)).toBeUndefined();
            expect(history()).toEqual([]);
            expect(
                book.change(positive.changeId, market.collectionId)?.raw_json,
            ).toBeTruthy();

            const repeat = book.beginRead(market);
            repeat.observe(replacement);
            await repeat.complete();
            repeat.close();
            expect(book.due(prepare, 1)).toHaveLength(0);
            at += (failure === "stale" ? 24 : 1) * 3600000;
            if (failure === "invalid") {
                const corrected = book.beginRead(market);
                corrected.observe(raw(2, "700"));
                await corrected.complete();
                corrected.close();
            } else {
                expect(
                    book.replayQuarantined(
                        positive.changeId,
                        market.collectionId,
                    ),
                ).toBe(true);
            }
            const ready = book.claim(prepare, book.due(prepare, 1)[0]!)!;
            await preparePlacement(ready, book, sets, zeroAddress);
            domain.settlePreparedPlacement(
                book.claim(settle, book.due(settle, 1)[0]!)!,
                book,
            );
            expect(placed(2)).toMatchObject({ price: "700" });
            expect(history()).toMatchObject(
                failure === "stale"
                    ? []
                    : [{ occurred_at: posted, price: "700" }],
            );
            expect(
                book.change(positive.changeId, market.collectionId)?.raw_json,
            ).toBeNull();
        },
    );

    it("releases a quarantined replacement already overtaken before the withdrawal commits", async () => {
        const { positive, withdrawal } = await captureReplacement(
            raw(2, "700"),
        );
        book.failAttempt(
            MARKET_WORK_STAGE.Prepare,
            book.claim(MARKET_WORK_STAGE.Prepare, positive)!,
            new InvalidMarketEvidence("invalid replacement"),
        );
        const corrected = book.beginRead(market);
        corrected.observe(raw(2, "600"));
        await corrected.complete();
        corrected.close();
        await apply(capturedMarketWork().at(-1)!);
        expect(
            book.change(positive.changeId, market.collectionId)?.settled_at,
        ).toBeNull();
        domain.settlePreparedPlacement(
            book.claim(MARKET_WORK_STAGE.Settle, withdrawal)!,
            book,
        );
        expect(placed(2)).toMatchObject({ price: "600" });
        expect(
            book.change(positive.changeId, market.collectionId),
        ).toMatchObject({
            raw_json: null,
            quarantined_at: null,
        });
    });
    it("recovers both preparation and settlement from SQLite after downtime", async () => {
        const read = book.beginRead(market);
        read.observe(raw(1));
        read.observe(raw(2));
        await read.complete();
        read.close();
        const [one, two] = book.due(MARKET_WORK_STAGE.Prepare, 1);
        const interrupted = book.claim(MARKET_WORK_STAGE.Prepare, one!)!;
        await preparePlacement(
            book.claim(MARKET_WORK_STAGE.Prepare, two!)!,
            book,
            sets,
            zeroAddress,
        );
        expect(
            db.raw.prepare("SELECT count(*) FROM queue_outbox").pluck().get(),
        ).toBe(0);
        reconnect();
        at += 25 * 3600000;
        const recovered = book.claim(
            MARKET_WORK_STAGE.Prepare,
            book.due(MARKET_WORK_STAGE.Prepare, 1)[0]!,
        )!;
        await preparePlacement(interrupted, book, sets, zeroAddress);
        expect(book.change(one!.changeId, 99)?.terms_json).toBeNull();
        await preparePlacement(recovered, book, sets, zeroAddress);
        for (const row of book.due(MARKET_WORK_STAGE.Settle, 1)) {
            domain.settlePreparedPlacement(
                book.claim(MARKET_WORK_STAGE.Settle, row)!,
                book,
            );
        }
        expect(placed(1)).toMatchObject({ price: "800" });
        expect(placed(2)).toMatchObject({ price: "800" });
        expect(book.diagnostics(book.bind(market)!.marketId).pending).toBe(0);
    });

    it("reports a stopped price worker from SQLite and correlates the committed stream, preparation and settlement", async () => {
        const recording = await processingTelemetry();
        const observer = new OrderbookTelemetry(
            recording.apm,
            recording.metrics,
        );
        const runs = new SqliteOpenSeaOrderbookRuns();
        const { venue } = market;
        book = new SqliteOrderbook(() => at, undefined, observer);
        const sample = () => observer.health(venue, runs.health(1, venue), at);
        db.raw
            .prepare(
                "UPDATE collections SET opensea_status='ready' WHERE collection_id=?",
            )
            .run(market.collectionId);
        book.observeStream(market, streamListing());
        sample();
        const prepared = { venue, stage: BOOK_BACKLOG.Prepare },
            settled = { venue, stage: BOOK_BACKLOG.Settle };
        expect(await recording.value(BOOK_METRIC.Unread, { venue })).toBe(1);
        expect(await recording.value(BOOK_METRIC.Outstanding, prepared)).toBe(
            1,
        );
        at += 2500;
        sample();
        expect(await recording.value(BOOK_METRIC.Oldest, prepared)).toBe(2.5);
        const stopPrepare = startOrderbookWork(
            MARKET_WORK_STAGE.Prepare,
            1,
            book,
            (work) => preparePlacement(work, book, sets, zeroAddress),
            observer,
        );
        try {
            await vi.waitFor(() =>
                expect(book.due(MARKET_WORK_STAGE.Settle, 1)).toHaveLength(1),
            );
        } finally {
            await stopPrepare();
        }
        sample();
        expect(await recording.value(BOOK_METRIC.Outstanding, prepared)).toBe(
            0,
        );
        expect(await recording.value(BOOK_METRIC.Outstanding, settled)).toBe(1);
        const [candidate] = book.due(MARKET_WORK_STAGE.Settle, 1);
        db.raw.exec(
            "CREATE TEMP TRIGGER fail_settlement BEFORE UPDATE OF settled_at ON orderbook_changes BEGIN SELECT RAISE(ABORT,'rollback fixture'); END",
        );
        try {
            expect(() =>
                domain.settlePreparedPlacement(candidate!, book, observer),
            ).toThrow("rollback fixture");
            expect(await recording.metrics.metricsText()).not.toContain(
                BOOK_METRIC.Settlement,
            );
        } finally {
            db.raw.exec("DROP TRIGGER fail_settlement");
        }
        const stopSettle = startOrderbookWork(
            MARKET_WORK_STAGE.Settle,
            1,
            book,
            (work) => domain.settlePreparedPlacement(work, book, observer),
            observer,
        );
        try {
            await vi.waitFor(() =>
                expect(placed(1)).toMatchObject({ price: "800" }),
            );
        } finally {
            await stopSettle();
        }
        sample();
        expect(await recording.value(BOOK_METRIC.Outstanding, settled)).toBe(0);
        expect(await recording.value(BOOK_METRIC.Oldest, settled)).toBe(0);
        expect(
            await recording.value(BOOK_METRIC.Settlement + "_count", { venue }),
        ).toBe(1);
        const [streamSpan, prepareSpan, settleSpan] = recording.apm.spans;
        expect(streamSpan?.name).toBe(BOOK_OPERATION.Stream);
        expect(prepareSpan?.name).toBe(
            BOOK_OPERATION[MARKET_WORK_STAGE.Prepare],
        );
        expect(settleSpan?.name).toBe(BOOK_OPERATION[MARKET_WORK_STAGE.Settle]);
        expect(prepareSpan?.attributes.observedAt).toBe(
            streamSpan?.attributes.observedAt,
        );
        expect(settleSpan?.attributes.changeId).toBe(
            prepareSpan?.attributes.changeId,
        );
        expect(await recording.metrics.metricsText()).not.toMatch(
            /changeId|fetchId|collectionId|generation|observedAt|position/,
        );
    });

    it("settles 128 withdrawals without preparing their stranded introductions or reviving an old delivery", async () => {
        const read = book.beginRead(market);
        for (let i = 1; i <= 128; i++) read.observe(raw(i));
        await read.complete();
        read.close();
        const old = book.claim(
            MARKET_WORK_STAGE.Prepare,
            book.due(MARKET_WORK_STAGE.Prepare, 1)[0]!,
        )!;
        reconnect();
        at += 25 * 3600000;
        const empty = book.beginRead(market);
        await empty.complete();
        empty.close();
        let settled = 0;
        while (true) {
            const page = book.due(MARKET_WORK_STAGE.Settle, 1);
            if (!page.length) break;
            for (const row of page) {
                domain.settlePreparedPlacement(
                    book.claim(MARKET_WORK_STAGE.Settle, row)!,
                    book,
                );
                settled++;
            }
        }
        expect(settled).toBe(128);
        await apply(old);
        expect(placed(1)).toMatchObject({ present: 0, price: null });
        expect(book.diagnostics(book.bind(market)!.marketId).pending).toBe(0);
        const next = book.beginRead(market);
        next.observe(raw(129));
        next.close();
        expect(book.due(MARKET_WORK_STAGE.Prepare, 1)).toHaveLength(1);
    });
    it("links an early seller replacement to its original ID, refreshing once and rolling back on failure", async () => {
        const first = book.beginRead(market);
        first.observe(raw(1));
        await first.complete();
        first.close();
        await apply(capturedMarketWork()[0]!);
        at += 1000;
        const second = book.beginRead(market);
        second.observe(raw(2, "700"));
        const replacement = capturedMarketWork().at(-1)!;
        await apply(replacement);
        await second.complete();
        second.close();
        const withdrawal = capturedMarketWork().at(-1)!;
        expect(book.change(withdrawal.changeId, 99)?.replacement_id).toBe(
            replacement.changeId,
        );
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
        await apply(capturedMarketWork()[0]!);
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
        const latest = capturedMarketWork().at(-1)!;
        expect(book.change(latest.changeId, 99)?.confirmed_at).toBe(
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
        await apply(capturedMarketWork()[0]!);
        older.observe(raw(2));
        expect(await older.complete()).toBe(0);
        older.close();
        expect(capturedMarketWork()).toHaveLength(1);
        expect(placed(1)).toMatchObject({ present: 1, price: "800" });
        expect(placed(2)).toBeUndefined();
    });

    it("extends an undated applied stream quote without changing its material position in an older crawl", async () => {
        book.observeStream(market, streamListing());
        await apply(capturedMarketWork().at(-1)!);
        const original = db.raw
            .prepare("SELECT material_position FROM orderbook_placements")
            .pluck()
            .get();
        const crawl = book.beginRead(market);
        at += 23 * 3600000;
        book.observeStream(market, streamListing());
        expect(await crawl.complete()).toBe(0);
        crawl.close();
        await apply(capturedMarketWork().at(-1)!);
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

    it("uses the last complete poll to reject an older stream withdrawal and accepts a newer one", async () => {
        const first = book.beginRead(market);
        first.observe(raw(1));
        await first.complete();
        first.close();
        await apply(capturedMarketWork()[0]!);
        const firstTime = at;
        at += 900000;
        const repeat = book.beginRead(market);
        repeat.observe(raw(1));
        await repeat.complete();
        repeat.close();
        const withdraw = (when: number) =>
            book.observeStream(market, {
                ...raw(1),
                channel: channel.Stream,
                eventType: stream.OrderInvalidate,
                sourceEventAt: Math.floor(when / 1000),
            });
        withdraw(firstTime + 30000);
        expect(capturedMarketWork()).toHaveLength(1);
        expect(placed(1)).toMatchObject({ present: 1, price: "800" });
        at += 2000;
        withdraw(at);
        const [work] = book.due(MARKET_WORK_STAGE.Settle, 1);
        domain.settlePreparedPlacement(work!, book);
        expect(placed(1)).toMatchObject({ present: 0, price: null });
    });

    it("reads a later OpenSea page for corrections while deferring new orders and the absence cutoff", async () => {
        book = new SqliteOrderbook(() => at, { newOrders: 2, total: 4 });
        const orig = book.beginRead(market);
        orig.observe(raw(1));
        orig.observe(raw(4));
        await orig.complete();
        orig.close();
        for (const row of capturedMarketWork()) await apply(row);
        const cutoff = () =>
            db.raw
                .prepare("SELECT cutoff FROM orderbook_markets")
                .pluck()
                .get();
        const previous = cutoff();
        at += 1000;
        const unrelated = (n: number) => ({
            ...raw(n),
            payload: { order_hash: hash(n) },
        });
        const pending = book.beginRead(market);
        pending.observe(unrelated(7));
        pending.observe(unrelated(8));
        pending.close();
        const sync = new OpenSeaOrderbookSync(
            {
                forEachListing: async (_slug, _contract, visit) => {
                    for (const row of [unrelated(9), raw(1, "700")])
                        await visit({
                            ...row,
                            orderId: row.orderId!,
                            sourceEventAt: null,
                            payload: row.payload as Record<string, unknown>,
                        });
                },
                forEachOffer: async () => {},
            },
            book,
        );
        await expect(
            sync.syncCollection(
                new SqliteCollectionRegistry().getCollection(1, 99)!,
                channel.Reconcile,
                1,
            ),
        ).rejects.toThrow("waiting for settlement");
        expect(cutoff()).toBe(previous);
        await apply(capturedMarketWork().at(-1)!);
        expect(placed(1)).toMatchObject({ price: "700" });
        expect(placed(4)).toMatchObject({ present: 1, price: "800" });
    });
    it("bounds retries for the same input and allows fresh price changes while failed work is retained", async () => {
        book = new SqliteOrderbook(() => at, { newOrders: 1, total: 3 });
        const read = book.beginRead(market);
        read.observe(raw(1));
        read.close();
        let last!: MarketWork;
        for (let attempt = 0; attempt < ORDERBOOK_POLICY.attempts; attempt++) {
            const [due] = book.due(MARKET_WORK_STAGE.Prepare, 1);
            last = book.claim(MARKET_WORK_STAGE.Prepare, due!)!;
            book.failAttempt(
                MARKET_WORK_STAGE.Prepare,
                last,
                Error("temporary fixture error"),
            );
            expect(book.due(MARKET_WORK_STAGE.Prepare, 1)).toHaveLength(0);
            at += 60000;
        }
        const again = book.beginRead(market);
        again.observe(raw(1));
        again.observe(raw(2));
        again.close();
        expect(
            book.due(MARKET_WORK_STAGE.Prepare, 1).map((w) => w.changeId),
        ).not.toContain(last.changeId);
        expect(book.change(last.changeId, 99)?.raw_json).toBeTruthy();
        expect(book.replayQuarantined(last.changeId, 99)).toBe(true);
        expect(
            book.due(MARKET_WORK_STAGE.Prepare, 1).map((w) => w.changeId),
        ).toContain(last.changeId);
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
        const before = capturedMarketWork().at(-1)!;
        await apply(before);
        expect(book.change(before.changeId, 99)?.settled_at).not.toBeNull();
        at += 25 * 3600000;
        book.maintain(at);
        expect(book.change(before.changeId, 99)).toBeUndefined();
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
    it("fences failed attempts by market identity, generation and settlement", async () => {
        const read = book.beginRead(market);
        read.observe(raw(1));
        read.close();
        const work = book.due(MARKET_WORK_STAGE.Prepare, 1)[0]!;
        expect(
            book.claim(MARKET_WORK_STAGE.Prepare, { ...work, chainId: 2 }),
        ).toBeUndefined();
        const owned = book.claim(MARKET_WORK_STAGE.Prepare, work)!;
        book.failAttempt(
            MARKET_WORK_STAGE.Prepare,
            { ...owned, collectionId: 100 },
            new Error("wrong collection"),
        );
        expect(book.change(work.changeId, 99)?.quarantined_at).toBeNull();
        await apply(owned);
        book.failAttempt(
            MARKET_WORK_STAGE.Prepare,
            owned,
            new Error("late failure"),
        );
        expect(placed(1)).toMatchObject({ price: "800" });
        expect(book.change(work.changeId, 99)?.quarantined_at).toBeNull();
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
