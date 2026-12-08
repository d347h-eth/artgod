import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
} from "@artgod/shared/types";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { OpenSeaMarketScheduling } from "../src/application/offchain/opensea-reconcile.js";
import { OpenSeaReconcilePolicy } from "../src/domain/opensea-reconcile-policy.js";
import {
    OPENSEA_RECONCILE_REASON as reason,
    OPENSEA_JOB_KIND,
} from "../src/domain/opensea-jobs.js";
import { SqliteOpenSeaOrderbookRuns } from "../src/infra/offchain/sqlite-orderbook-runs.js";
import { SqliteCollectionRegistry } from "../src/infra/collections/sqlite.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import {
    VenueReader,
    startVenueReaders,
    FETCH_STATUS,
} from "../src/application/offchain/market-fetch.js";
import {
    MarketIntakePaused,
    ORDERBOOK_POLICY as policy,
    ORDERBOOK_VENUE,
} from "../src/domain/orderbook.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
let runs: SqliteOpenSeaOrderbookRuns,
    book: SqliteOrderbook,
    collections: SqliteCollectionRegistry,
    scheduling: OpenSeaMarketScheduling;
beforeEach(async () => {
    setDbPath(await createTempDbPath());
    await createMigrationRunner().runMigrations();
    book = new SqliteOrderbook();
    runs = new SqliteOpenSeaOrderbookRuns();
    collections = new SqliteCollectionRegistry();
    scheduling = new OpenSeaMarketScheduling(
        collections,
        runs,
        new OpenSeaReconcilePolicy({
            reconcileIntervalMs: policy.refreshMs,
            staleStartThresholdMs: 2 * policy.refreshMs,
        }),
        policy.refreshMs,
    );
});
afterEach(() => db.raw.close());
function seed(
    id: number,
    slug: string | null,
    offset: number | null,
    status: string = COLLECTION_STATUS.Live,
) {
    db.raw
        .prepare(
            `INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind,opensea_slug,opensea_status,opensea_reconcile_completed_at)
        VALUES(?,1,?,'0xcollection','erc721',?,'contract_all_tokens',?,?,datetime(?/1000.0,'unixepoch'))`,
        )
        .run(
            id,
            "local-" + id,
            status,
            slug,
            OPENSEA_COLLECTION_STATUS.Ready,
            offset === null ? null : Date.now() - offset,
        );
}
it("schedules exact slugs independently, including missed wakes, and skips fresh, missing and inactive books", async () => {
    seed(91, "first", null);
    seed(92, "second", null);
    seed(93, "fresh", 0);
    seed(94, null, null);
    seed(95, "inactive", null, "paused");
    const queue = { publish: vi.fn(async () => {}) };
    await scheduling.schedule(queue, 1, reason.StartupStale);
    await scheduling.schedule(queue, 1, reason.Scheduled);
    expect(queue.publish).toHaveBeenCalledTimes(2);
    const rows = db.raw
        .prepare(
            "SELECT collection_id,slug FROM orderbook_markets ORDER BY collection_id",
        )
        .all();
    expect(rows).toEqual([
        { collection_id: 91, slug: "first" },
        { collection_id: 92, slug: "second" },
    ]);
    const read = vi.fn(async () => {}),
        reader = new VenueReader(
            1,
            ORDERBOOK_VENUE.OpenSea,
            runs,
            read,
            policy.refreshMs,
        );
    await reader.check();
    await reader.check();
    expect(read).toHaveBeenCalledTimes(2);
    await reader.check();
    expect(read).toHaveBeenCalledTimes(2);
});
it.each([
    [ORDERBOOK_VENUE.Vvv, FETCH_STATUS.Completed],
    [ORDERBOOK_VENUE.OpenSea, FETCH_STATUS.Exhausted],
] as const)(
    "retries a %s capacity pause on the short delay while preserving previous fetch failures",
    async (venue, finalStatus) => {
        seed(91, "scope", null);
        const market = book.bind({
            chainId: 1,
            collectionId: 91,
            venue,
            slug: "scope",
            contract: "0xcollection",
        })!;
        let now = Date.now();
        const [{ fetchId }] = runs.schedule(1, venue, now);
        const durable = db.raw.prepare(
            "SELECT status,attempt,retry_at FROM opensea_orderbook_runs WHERE run_id=?",
        );
        const remoteError = new Error("venue unavailable");
        const read = vi.fn(async () => {}).mockRejectedValue(remoteError);
        const reader = new VenueReader(
            1,
            venue,
            runs,
            read,
            policy.refreshMs,
            () => now,
        );
        const firstDelay = 1000;
        for (let attempt = 1; attempt < policy.attempts; attempt++) {
            await reader.check(fetchId);
            const due = now + firstDelay * 2 ** (attempt - 1);
            expect(durable.get(fetchId)).toEqual({
                status: FETCH_STATUS.Pending,
                attempt,
                retry_at: due,
            });
            now = due;
        }

        read.mockRejectedValue(new MarketIntakePaused(market.marketId));
        for (let pause = 0; pause < 2; pause++) {
            await reader.check(fetchId);
            const due = now + firstDelay;
            expect(durable.get(fetchId)).toEqual({
                status: FETCH_STATUS.Pending,
                attempt: policy.attempts - 1,
                retry_at: due,
            });
            const calls = read.mock.calls.length;
            now = due - 1;
            await reader.check(fetchId);
            expect(read).toHaveBeenCalledTimes(calls);
            now = due;
        }

        if (finalStatus === FETCH_STATUS.Completed)
            read.mockResolvedValue(undefined);
        else read.mockRejectedValue(remoteError);
        await reader.check(fetchId);
        expect(durable.get(fetchId)).toMatchObject({
            status: finalStatus,
            attempt: policy.attempts,
        });
    },
);

it("promotes a legacy manual wake even when fresh, and its duplicate cannot reopen the completed read", async () => {
    seed(91, "manual", 0);
    const now = Date.now(),
        read = vi.fn(async () => {
            const observation = book.beginRead({
                chainId: 1,
                collectionId: 91,
                venue: ORDERBOOK_VENUE.OpenSea,
                contract: "0xcollection",
                slug: "manual",
            });
            await observation.complete();
            observation.close();
        });
    const reader = new VenueReader(
        1,
        ORDERBOOK_VENUE.OpenSea,
        runs,
        read,
        policy.refreshMs,
    );
    const job = {
        chainId: 1,
        collectionId: 91,
        kind: OPENSEA_JOB_KIND.ReconcileCollection,
        queue: QUEUE_NAMES.OpenSeaReconcile,
        jobId: "manual",
        payload: { chainId: 1, collectionId: 91, reason: reason.Manual },
        attempt: 1,
        scheduledAt: now,
    };
    await scheduling.legacy(job, reader);
    await scheduling.legacy(job, reader);
    expect(read).toHaveBeenCalledTimes(1);
    expect(
        db.raw
            .prepare("SELECT count(*) FROM opensea_orderbook_runs")
            .pluck()
            .get(),
    ).toBe(1);
});
it.each([ORDERBOOK_VENUE.Vvv, ORDERBOOK_VENUE.OpenSea])(
    "keeps the other reader running while %s is held or fails to subscribe",
    async (held) => {
        seed(91, "scope", null);
        const venues = [ORDERBOOK_VENUE.OpenSea, ORDERBOOK_VENUE.Vvv],
            other = venues.find((v) => v !== held)!;
        for (const venue of venues) {
            book.bind({
                chainId: 1,
                collectionId: 91,
                venue,
                contract: "0xcollection",
                slug: "scope",
            });
            runs.schedule(1, venue, Date.now());
        }
        let release!: () => void;
        const hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const calls: string[] = [],
            readers = new Map(
                venues.map((venue) => [
                    venue,
                    new VenueReader(
                        1,
                        venue,
                        runs,
                        async () => {
                            if (venue === held) await hold;
                            calls.push(venue);
                        },
                        policy.refreshMs,
                    ),
                ]),
            );
        let failures = 0;
        const stop = startVenueReaders(
            readers,
            async (venue) => {
                if (venue === held && failures++ === 0)
                    throw Error("offline subscription");
                return async () => {};
            },
            () => () => {},
            10,
        );
        try {
            await vi.waitFor(() => expect(calls).toContain(other));
            expect(calls).not.toContain(held);
            release();
            await vi.waitFor(() => expect(calls).toContain(held));
            expect(failures).toBeGreaterThan(1);
        } finally {
            release();
            await stop();
        }
    },
);
