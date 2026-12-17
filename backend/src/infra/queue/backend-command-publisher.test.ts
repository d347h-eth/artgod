import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, deferred, type NatsConnection } from "nats";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { NATS_JOB_STREAM_MAX_AGE_NANOS } from "@artgod/shared/queue/nats-job-stream";
import { ACCEPTED_MUTATION_UNIT } from "../security/sqlite-accepted-operation.js";
import { SqliteSyncBackfillCommandQueue } from "../sync-backfill/sqlite-sync-backfill-command-queue.js";
import { startBackendCommandPublisher } from "./backend-command-publisher.js";
import {
    observeBackendDelivery,
    SqliteBackendCommandOutbox,
    BACKEND_DELIVERY_POLICY as policy,
} from "./sqlite-backend-command-outbox.js";
import { SqliteTokenImageCacheMaintenance } from "../media/sqlite-token-image-cache-maintenance.js";
import Database from "better-sqlite3";
import { outboxRetryDelayMs } from "@artgod/shared/queue/outbox-retry";

vi.mock("nats", async (importOriginal) => ({
    ...(await importOriginal<typeof import("nats")>()),
    connect: vi.fn(),
}));
let directory: string;
beforeEach(async () => {
    const root = path.resolve(
        import.meta.dirname,
        "../../../..",
        "tmp",
        "backend-publisher-tests",
    );
    mkdirSync(root, { recursive: true });
    directory = mkdtempSync(path.join(root, "run-"));
    setDbPath(path.join(directory, "synthetic.sqlite"));
    await createMigrationRunner().runMigrations();
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.development,
    );
});
afterEach(() => {
    vi.useRealTimers();
    db.raw.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function queueCleanupAndBackfills() {
    ACCEPTED_MUTATION_UNIT.run(() => {
        new SqliteTokenImageCacheMaintenance(
            directory,
        ).enqueueCollectionImageCacheDeletion({ chainId: 1, collectionId: 1 });
        new SqliteSyncBackfillCommandQueue().publishBackfillRanges([
            { chainId: 1, collectionId: 1, fromBlock: 1, toBlock: 1 },
            { chainId: 1, collectionId: 2, fromBlock: 2, toBlock: 2 },
        ]);
    });
}

function fixturePublisher() {
    return startBackendCommandPublisher({
        natsUrl: "nats://127.0.0.1:1",
        natsStreamPrefix: "fixture",
        mediaCache: { tokenImagesDir: path.join(directory, "media") },
    });
}

function mockBroker(publish: ReturnType<typeof vi.fn>) {
    const close = vi.fn(async () => undefined);
    const connection = {
        close,
        isClosed: () => false,
        jetstream: () => ({ publish }),
        jetstreamManager: async () => ({
            streams: {
                info: async () => ({
                    config: { max_age: NATS_JOB_STREAM_MAX_AGE_NANOS },
                }),
            },
        }),
    } as unknown as NatsConnection;
    vi.mocked(connect).mockResolvedValue(connection);
    return { connection, close };
}

describe("backend publisher lifecycle", () => {
    it("leaves an idle writer alone", () => {
        const other = new Database(db.raw.name);
        db.raw.pragma("busy_timeout=1");
        try {
            other.exec("BEGIN IMMEDIATE");
            expect(new SqliteBackendCommandOutbox("idle").claim()).toBeNull();
        } finally {
            other.close();
        }
    });

    it("advances unrelated work while keeping a failed collection in order after reopening", () => {
        queueCleanupAndBackfills();
        const outbox = new SqliteBackendCommandOutbox("origin");
        const cleanup = outbox.claim()!;
        outbox.settle(cleanup, new Error("cache unavailable"));
        setDbPath(db.raw.name);
        const restarted = new SqliteBackendCommandOutbox("next");
        restarted.recoverPreviousOwner();
        const independent = restarted.claim()!;
        expect(independent.payload).toMatchObject({ collectionId: 2 });
        restarted.settle(independent);
        expect(restarted.claim()).toBeNull();
    });
    it("bounds a stalled cache removal, then finishes a retry without deleting new files", async () => {
        vi.useFakeTimers();
        queueCleanupAndBackfills();
        const live = path.join(directory, "media", "1", "1");
        mkdirSync(live, { recursive: true });
        writeFileSync(path.join(live, "cached"), "old");
        const gate = deferred<void>();
        const rm = vi
            .spyOn(fs, "rm")
            .mockReturnValueOnce(gate)
            .mockResolvedValue(undefined);
        const publish = vi.fn().mockResolvedValue({});
        mockBroker(publish);
        const publisher = fixturePublisher();
        try {
            expect(rm).toHaveBeenCalledOnce();
            const retired = String(rm.mock.calls[0][0]);
            expect(readFileSync(path.join(retired, "cached"), "utf8")).toBe(
                "old",
            );
            mkdirSync(live, { recursive: true });
            writeFileSync(path.join(live, "cached"), "new");
            await vi.advanceTimersByTimeAsync(policy.AttemptTimeoutMs);
            expect(publish).toHaveBeenCalledOnce();
            expect(
                JSON.parse(Buffer.from(publish.mock.calls[0][1]).toString())
                    .collectionId,
            ).toBe(2);
            await vi.advanceTimersByTimeAsync(
                policy.RetryBaseDelayMs + policy.PollMs,
            );
            expect(publish).toHaveBeenCalledTimes(2);
            expect(rm.mock.calls.map(([file]) => String(file))).toEqual([
                retired,
                retired,
            ]);
            gate.resolve();
            await vi.advanceTimersByTimeAsync(1);
            expect(readFileSync(path.join(live, "cached"), "utf8")).toBe("new");
            expect(
                db
                    .prepare(
                        "SELECT state,attempts FROM backend_command_outbox ORDER BY enqueue_sequence",
                    )
                    .all(),
            ).toEqual([
                { state: "completed", attempts: 2 },
                { state: "completed", attempts: 1 },
                { state: "completed", attempts: 1 },
            ]);
        } finally {
            gate.resolve();
            const stopped = publisher.stop();
            await vi.advanceTimersByTimeAsync(policy.PollMs);
            await stopped;
        }
    });

    it("retains exhausted evidence and permits the next same-collection command", () => {
        vi.useFakeTimers();
        queueCleanupAndBackfills();
        const outbox = new SqliteBackendCommandOutbox("attempts");
        const cleanup = outbox.claim()!;
        outbox.settle(cleanup, new Error("busy"));
        outbox.settle(outbox.claim()!);
        for (let attempt = 2; attempt <= policy.MaxAttempts; attempt++) {
            vi.advanceTimersByTime(outboxRetryDelayMs(attempt - 1) - 1);
            expect(outbox.claim()).toBeNull();
            vi.advanceTimersByTime(1);
            const retry = outbox.claim()!;
            expect(retry.commandId).toBe(cleanup.commandId);
            expect(retry.attempt).toBe(attempt);
            expect(outbox.settle(cleanup)).toBe(false);
            outbox.settle(retry, new Error("busy"));
        }
        const terminal = db
            .prepare(
                "SELECT state,attempts,last_error,payload_json FROM backend_command_outbox WHERE command_id=?",
            )
            .get(cleanup.commandId);
        expect(terminal).toMatchObject({
            state: "rejected",
            attempts: policy.MaxAttempts,
            last_error: "Error: busy",
            payload_json: JSON.stringify(cleanup.payload),
        });
        const gauge = vi.fn();
        observeBackendDelivery({
            gauge,
            increment: vi.fn(),
            histogram: vi.fn(),
        });
        expect(gauge).toHaveBeenCalledWith("backend_command_rejected", 1);
        expect(gauge).toHaveBeenCalledWith("backend_command_outstanding", 1);
        expect(outbox.claim()?.payload).toMatchObject({ collectionId: 1 });
    });

    it("reuses the same publication ID after acknowledgement loss and ignores late success", async () => {
        vi.useFakeTimers();
        ACCEPTED_MUTATION_UNIT.run(() =>
            new SqliteSyncBackfillCommandQueue().publishBackfillRanges([
                { chainId: 1, collectionId: 1, fromBlock: 1, toBlock: 1 },
                { chainId: 1, collectionId: 2, fromBlock: 2, toBlock: 2 },
            ]),
        );
        const lost = deferred<void>();
        const publish = vi
            .fn()
            .mockReturnValueOnce(lost)
            .mockResolvedValue({});
        mockBroker(publish);
        const publisher = fixturePublisher();
        try {
            await vi.advanceTimersByTimeAsync(
                policy.AttemptTimeoutMs +
                    policy.RetryBaseDelayMs +
                    policy.PollMs,
            );
            expect(publish).toHaveBeenCalledTimes(3);
            expect(publish.mock.calls[0][2].msgID).toBe(
                publish.mock.calls[2][2].msgID,
            );
            expect(publish.mock.calls[1][2].msgID).not.toBe(
                publish.mock.calls[2][2].msgID,
            );
            lost.resolve();
            await vi.advanceTimersByTimeAsync(1);
            expect(
                db
                    .prepare(
                        "SELECT state,attempts FROM backend_command_outbox ORDER BY enqueue_sequence",
                    )
                    .all(),
            ).toEqual([
                { state: "completed", attempts: 2 },
                { state: "completed", attempts: 1 },
            ]);
        } finally {
            lost.resolve();
            const stopped = publisher.stop();
            await vi.advanceTimersByTimeAsync(policy.PollMs);
            await stopped;
        }
    });

    it("retries SQLite settlement without sending a second copy", async () => {
        vi.useFakeTimers();
        ACCEPTED_MUTATION_UNIT.run(() =>
            new SqliteSyncBackfillCommandQueue().publishBackfillRanges([
                { chainId: 1, collectionId: null, fromBlock: 1, toBlock: 1 },
            ]),
        );
        const publish = vi.fn().mockResolvedValue({});
        mockBroker(publish);
        vi.spyOn(
            SqliteBackendCommandOutbox.prototype,
            "settle",
        ).mockImplementationOnce(() => {
            throw new Error("busy");
        });
        const publisher = fixturePublisher();
        try {
            await vi.advanceTimersByTimeAsync(
                policy.RetryBaseDelayMs + policy.PollMs,
            );
            expect(publish).toHaveBeenCalledOnce();
            expect(
                db
                    .prepare(
                        "SELECT state,attempts FROM backend_command_outbox",
                    )
                    .get(),
            ).toEqual({ state: "completed", attempts: 1 });
        } finally {
            const stopped = publisher.stop();
            await vi.advanceTimersByTimeAsync(policy.PollMs);
            await stopped;
        }
    });

    it("reclaims an interrupted cleanup without detaching the replacement directory", async () => {
        queueCleanupAndBackfills();
        const media = new SqliteTokenImageCacheMaintenance(directory);
        const live = path.join(directory, "1", "1");
        mkdirSync(live, { recursive: true });
        writeFileSync(path.join(live, "a"), "old");
        const original = new SqliteBackendCommandOutbox("original");
        const first = original.claim()!;
        await expect(
            media.deleteCollectionImageCacheDirectory(
                { chainId: 1, collectionId: 1 },
                {
                    commandId: first.commandId,
                    detached: false,
                    markDetached() {
                        throw new Error("interrupted");
                    },
                },
            ),
        ).rejects.toThrow("interrupted");
        mkdirSync(live, { recursive: true });
        writeFileSync(path.join(live, "a"), "new");
        const next = new SqliteBackendCommandOutbox("replacement");
        next.recoverPreviousOwner();
        const retry = next.claim()!;
        await media.deleteCollectionImageCacheDirectory(
            { chainId: 1, collectionId: 1 },
            {
                commandId: retry.commandId,
                detached: retry.cacheDetached,
                markDetached: () => next.markCacheDetached(retry),
            },
        );
        expect(next.settle(retry)).toBe(true);
        expect(readFileSync(path.join(live, "a"), "utf8")).toBe("new");
    });

    it("stops without waiting for a hung connection and fences its late reply", async () => {
        vi.useFakeTimers();
        ACCEPTED_MUTATION_UNIT.run(() =>
            new SqliteSyncBackfillCommandQueue().publishBackfillRanges([
                { chainId: 1, collectionId: 1, fromBlock: 1, toBlock: 1 },
            ]),
        );
        const pending = deferred<NatsConnection>();
        const publish = vi.fn();
        const { connection, close } = mockBroker(publish);
        vi.mocked(connect).mockReturnValueOnce(pending);
        const publisher = fixturePublisher();
        await publisher.stop();
        pending.resolve(connection);
        await vi.advanceTimersByTimeAsync(0);
        expect(close).toHaveBeenCalledOnce();
        expect(publish).not.toHaveBeenCalled();
        expect(
            db.prepare("SELECT state FROM backend_command_outbox").get(),
        ).toEqual({ state: "pending" });
    });

    it("closes a NATS connection that completes after shutdown began and retains its command", async () => {
        ACCEPTED_MUTATION_UNIT.run(() =>
            new SqliteSyncBackfillCommandQueue().publishBackfillRanges([
                { chainId: 1, collectionId: null, fromBlock: 1, toBlock: 1 },
            ]),
        );
        const pending = deferred<NatsConnection>();
        const publish = vi.fn();
        const { connection, close } = mockBroker(publish);
        vi.mocked(connect).mockReturnValue(pending);
        const publisher = fixturePublisher();
        expect(connect).toHaveBeenCalled();
        const stopped = publisher.stop();
        pending.resolve(connection);
        await stopped;
        expect(close).toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
        expect(
            db.prepare<[]>("SELECT state FROM backend_command_outbox").get(),
        ).toEqual({ state: "pending" });
    });
});
