import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, type NatsConnection } from "nats";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { NATS_JOB_STREAM_MAX_AGE_NANOS } from "@artgod/shared/queue/nats-job-stream";
import { ACCEPTED_MUTATION_UNIT } from "../security/sqlite-accepted-operation.js";
import { SqliteSyncBackfillCommandQueue } from "../sync-backfill/sqlite-sync-backfill-command-queue.js";
import { startBackendCommandPublisher } from "./backend-command-publisher.js";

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
    db.raw.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe("backend publisher lifecycle", () => {
    it("closes a NATS connection that completes after shutdown began and retains its command", async () => {
        ACCEPTED_MUTATION_UNIT.run(() =>
            new SqliteSyncBackfillCommandQueue().publishBackfillRanges([
                { chainId: 1, collectionId: null, fromBlock: 1, toBlock: 1 },
            ]),
        );
        let finishConnection!: (value: NatsConnection) => void;
        const pending = new Promise<NatsConnection>((resolve) => {
            finishConnection = resolve;
        });
        vi.mocked(connect).mockReturnValue(pending);
        const close = vi.fn(async () => undefined);
        const publish = vi.fn();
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
        const publisher = startBackendCommandPublisher({
            natsUrl: "nats://127.0.0.1:1",
            natsStreamPrefix: "fixture",
            mediaCache: { tokenImagesDir: path.join(directory, "media") },
        });
        expect(connect).toHaveBeenCalled();
        const stopped = publisher.stop();
        finishConnection(connection);
        await stopped;
        expect(close).toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
        expect(
            db.prepare<[]>("SELECT state FROM backend_command_outbox").get(),
        ).toEqual({ state: "pending" });
    });
});
