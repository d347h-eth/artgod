import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { retainFailure } from "../src/infra/queue/sqlite-failure-reports.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { startQueueOutboxDrainer } from "../src/application/queue-outbox/drainer.js";
import { runWorker } from "../src/application/worker-runner.js";
import { checkDeliveryDeadline } from "../src/application/market-delivery-deadline.js";
import {
    DEAD_LETTER_KIND,
    DEAD_LETTER_ARCHIVE_KIND,
    type DeadLetterPayload,
} from "../src/domain/dead-letter.js";
import { ORDERBOOK_JOB, ORDERBOOK_POLICY } from "../src/domain/orderbook.js";
import type { JobEnvelope } from "../src/domain/jobs.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import type { QueueMessage, QueuePort } from "../src/ports/queue.js";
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
    const digest = createHash("sha256").update(bytes).digest("hex"),
        park = vi.fn();
    const make = (read: () => Promise<Uint8Array>) =>
        retainFailure(r, bytes.length + 5, { read, origin, digest }, park);
    await expect(
        make(async () => {
            throw Error("original unavailable");
        }),
    ).rejects.toThrow("unavailable");
    await expect(make(async () => Buffer.from("other"))).rejects.toThrow(
        "digest mismatch",
    );
    expect(park).not.toHaveBeenCalled();
    db.raw.exec(
        "CREATE TRIGGER broken_archive BEFORE INSERT ON queue_failure_archives BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;",
    );
    await expect(make(async () => bytes)).rejects.toThrow("disk unavailable");
    expect(park).not.toHaveBeenCalled();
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
            { job_id: "report-0", status: "failed_retry", attempts: 1 },
        ]);
    } finally {
        await stop();
    }
});
it("fences a late handler, preserves its original delivery deadline and releases its subscription", async () => {
    vi.useFakeTimers();
    const callbacks = new Map<
        string,
        (m: QueueMessage<unknown>) => Promise<void>
    >();
    const queue = {
        subscribe: async (name, handler) => {
            callbacks.set(name, handler);
            return async () => {};
        },
        publish: async () => {},
        close: async () => {},
    } as QueuePort;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const writes: string[] = [];
    await runWorker(
        queue,
        { queue: QUEUE_NAMES.OrderLifecycle, consumerName: "fixture" },
        async (job) => {
            if (job.jobId === "held") await held;
            checkDeliveryDeadline();
            writes.push(job.jobId);
        },
    );
    const envelope = (id: string): JobEnvelope => ({
        kind: ORDERBOOK_JOB.Apply,
        jobId: id,
        payload: {},
        attempt: 1,
        scheduledAt: Date.now(),
        chainId: 1,
        queue: QUEUE_NAMES.OrderLifecycle,
    });
    const message = (job: JobEnvelope) => ({
        data: job,
        ack: vi.fn(async () => {}),
        nack: vi.fn(async () => {}),
        touch: vi.fn(async () => {}),
        retainFailure: vi.fn(async () => {}),
    });
    const original = message(envelope("held")),
        handle = callbacks.get(QUEUE_NAMES.OrderLifecycle)!;
    const pending = handle(original);
    await vi.advanceTimersByTimeAsync(ORDERBOOK_POLICY.attemptMs + 1);
    await pending;
    expect(original.nack).toHaveBeenCalled();
    const other = message(envelope("other venue withdrawal"));
    await handle(other);
    expect(other.ack).toHaveBeenCalled();
    await handle(
        message({ ...envelope("independent fill"), kind: "inline-lifecycle" }),
    );
    release();
    await Promise.resolve();
    expect(writes).toEqual(["other venue withdrawal", "independent fill"]);
    const expired = message({
        ...envelope("old generation"),
        scheduledAt: Date.now() - ORDERBOOK_POLICY.deadlineMs,
    });
    await handle(expired);
    expect(expired.retainFailure).toHaveBeenCalledTimes(1);
    expect(expired.ack).toHaveBeenCalled();
});
