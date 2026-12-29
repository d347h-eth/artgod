import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { retainFailure } from "../src/infra/queue/sqlite-failure-reports.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { startQueueOutboxDrainer } from "../src/application/queue-outbox/drainer.js";
import {
    withinMarketAttempt,
    checkMarketAttemptDeadline,
} from "../src/application/market-work-deadline.js";
import {
    DEAD_LETTER_KIND,
    DEAD_LETTER_ARCHIVE_KIND,
    type DeadLetterPayload,
} from "../src/domain/dead-letter.js";
import { ORDERBOOK_POLICY } from "../src/domain/orderbook.js";
import { QUEUE_OUTBOX_STATUS } from "../src/domain/queue-outbox.js";
import type { JobEnvelope } from "../src/domain/jobs.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
const report = (n: number): JobEnvelope<DeadLetterPayload> => ({
    jobId: "report-" + n,
    kind: DEAD_LETTER_KIND,
    queue: QUEUE_NAMES.DeadLetter,
    chainId: 1,
    attempt: 0,
    scheduledAt: Date.now(),
    payload: {
        failedAt: Date.now(),
        error: "failure",
        original: {
            jobId: "job-" + n,
            kind: "legacy",
            queue: QUEUE_NAMES.OrdersUpsert,
            payload: "x".repeat(900),
            attempt: 5,
            chainId: 1,
            scheduledAt: Date.now(),
        },
    },
});
beforeEach(async () => {
    setDbPath(await createTempDbPath());
    await createMigrationRunner().runMigrations();
});
afterEach(() => {
    vi.useRealTimers();
    db.raw.close();
});
it("verifies the exact broker bytes before transferring custody, including digest and store failures", async () => {
    const r = report(1),
        bytes = Buffer.from(JSON.stringify(r.payload.original)),
        origin = {
            streamId: "stream:incarnation",
            sequence: 7,
            consumerName: "raw",
        };
    const digest = createHash("sha256").update(bytes).digest("hex");
    const make = (read: () => Promise<Uint8Array>) =>
        retainFailure(r, bytes.length + 5, { read, origin, digest });
    await expect(
        make(async () => {
            throw Error("original unavailable");
        }),
    ).rejects.toThrow("unavailable");
    await expect(make(async () => Buffer.from("other"))).rejects.toThrow(
        "digest mismatch",
    );
    expect(
        db.raw.prepare("SELECT count(*) FROM queue_outbox").pluck().get(),
    ).toBe(0);
    db.raw.exec(
        "CREATE TRIGGER broken_archive BEFORE INSERT ON queue_failure_archives BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;",
    );
    await expect(make(async () => bytes)).rejects.toThrow("disk unavailable");
    expect(
        db.raw.prepare("SELECT count(*) FROM queue_outbox").pluck().get(),
    ).toBe(0);
    db.raw.exec("DROP TRIGGER broken_archive");
    await make(async () => bytes);
    await make(async () => bytes);
    expect(
        db.raw
            .prepare("SELECT original_bytes FROM queue_failure_archives")
            .pluck()
            .all(),
    ).toEqual([bytes]);
    expect(
        db.raw.prepare("SELECT job_kind FROM queue_outbox").pluck().all(),
    ).toEqual([DEAD_LETTER_ARCHIVE_KIND]);
});
it("drains several pages immediately with a damaged first report", async () => {
    const outbox = new SqliteQueueOutbox(),
        seen: string[] = [];
    for (let n = 0; n < 215; n++) outbox.enqueueDisposable(report(n));
    db.raw
        .prepare(
            "UPDATE queue_outbox SET job_json='damaged' WHERE job_id='report-0'",
        )
        .run();
    const stop = startQueueOutboxDrainer(
        outbox,
        {
            publish: async (_, j) => {
                seen.push(j.jobId);
            },
        },
        { pollMs: 60000, retryBaseDelayMs: 60000 },
    );
    try {
        await vi.waitFor(() => expect(seen.length).toBe(214), {
            timeout: 5000,
        });
        expect(
            db.raw
                .prepare("SELECT job_id,status,attempts FROM queue_outbox")
                .all(),
        ).toEqual([
            {
                job_id: "report-0",
                status: QUEUE_OUTBOX_STATUS.FailedTerminal,
                attempts: 1,
            },
        ]);
    } finally {
        await stop();
    }
});
it("releases a timed-out SQLite attempt and fences its late write", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const writes: string[] = [];
    const first = withinMarketAttempt(async () => {
        await held;
        checkMarketAttemptDeadline();
        writes.push("expired");
    });
    const timedOut = expect(first).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(ORDERBOOK_POLICY.attemptMs + 1);
    await timedOut;
    await withinMarketAttempt(async () => {
        checkMarketAttemptDeadline();
        writes.push("other venue");
    });
    release();
    await Promise.resolve();
    expect(writes).toEqual(["other venue"]);
});
