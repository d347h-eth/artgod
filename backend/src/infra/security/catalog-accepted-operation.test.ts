import {
    newOperationId,
    OPERATION_REPLAY_MS,
} from "@artgod/shared/security/application-authority";
import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { SqliteChainsReadModel } from "@artgod/shared/read-models";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import type { ApplicationAuthorityPort } from "@artgod/shared/security/application-authority";
import {
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_ENUMERATION_MODE,
} from "@artgod/shared/bootstrap/pipeline";
import { COLLECTION_STANDARD, type ChainRecord } from "@artgod/shared/types";
import {
    authorizeApplicationPort,
    currentOperationOutcome,
    withApplicationCaller,
} from "../../application/security/authorized-application.js";
import { CreateBootstrapRunUseCase } from "../../application/use-cases/bootstrap/create-bootstrap-run.js";
import { ScheduleSyncBackfillUseCase } from "../../application/use-cases/sync-backfill/schedule-sync-backfill.js";
import { SqliteBootstrapRunsRepository } from "../bootstrap/sqlite-bootstrap-runs.js";
import { SqliteBootstrapCommandQueue } from "../bootstrap/sqlite-bootstrap-command-queue.js";
import { ExtensionAwareCollectionCustomization } from "../collections/extension-aware-collection-customization.js";
import { SqliteCollectionCustomizationRecords } from "../collections/sqlite-collection-customization-records.js";
import { SqliteSyncBackfillCommandQueue } from "../sync-backfill/sqlite-sync-backfill-command-queue.js";
import {
    BACKEND_COMMAND_ACTION,
    SqliteBackendCommandOutbox,
} from "../queue/sqlite-backend-command-outbox.js";
import {
    ACCEPTED_MUTATION_UNIT,
    readAcceptedResult,
} from "./sqlite-accepted-operation.js";
import {
    CommandInProgressError,
    CommandResultUnavailableError,
    InstalledCommandExecutor,
} from "../../application/security/installed-command-executor.js";
import { CommandTargetResolver } from "../../application/security/command-targets.js";
import { CATALOG_MUTATION_RESOURCE } from "../../application/security/catalog-mutation-resources.js";

const chain: ChainRecord = {
    id: 1,
    type: "evm",
    publicChainId: 1,
    slug: "ethereum",
    name: "Ethereum",
};
let epoch = "first-epoch";
const authority: ApplicationAuthorityPort = {
    accept: async ({ sessionToken, ...input }) => ({
        ...input,
        principalId: "installation-operator",
        sessionHandle: sessionToken,
        epoch,
        acceptedAt: new Date().toISOString(),
    }),
};
const input = {
    chainRef: chain.slug,
    slug: "catalog-fixture",
    address: `0x${"1".repeat(40)}`,
    imageSourceField: "image",
    standard: COLLECTION_STANDARD.Erc721,
    metadataMode: BOOTSTRAP_METADATA_MODE.BestEffort,
    scope: { mode: BOOTSTRAP_ENUMERATION_MODE.Enumerable },
};
function authorized<T extends object>(
    port: T,
    resource: string = CATALOG_MUTATION_RESOURCE.createBootstrap,
) {
    const commands = new InstalledCommandExecutor(
        new CommandTargetResolver(
            1,
            { resolveChainRef: () => chain },
            { getJobById: () => null },
        ),
        readAcceptedResult,
        ACCEPTED_MUTATION_UNIT,
    );
    return authorizeApplicationPort(
        port,
        RUNTIME_SECURITY.scopes.catalogConfigure,
        authority,
        resource,
        (operation, input) =>
            commands.execute(operation, resource, input, false),
    );
}
const originalId = newOperationId();
function invoke<T>(operation: () => T, id = originalId): T {
    return withApplicationCaller(epoch, operation, id);
}
function count(table: string): number {
    return (
        db.prepare<[]>(`SELECT count(*) AS count FROM ${table}`).get() as {
            count: number;
        }
    ).count;
}

beforeEach(async () => {
    const root = path.resolve(
        import.meta.dirname,
        "../../../..",
        "tmp",
        "catalog-accepted-tests",
    );
    mkdirSync(root, { recursive: true });
    setDbPath(
        path.join(mkdtempSync(path.join(root, "run-")), "synthetic.sqlite"),
    );
    await createMigrationRunner().runMigrations();
    epoch = "first-epoch";
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
});
afterEach(() => {
    db.raw.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function bootstrap() {
    const repository = new SqliteBootstrapRunsRepository();
    const useCase = new CreateBootstrapRunUseCase(
        1,
        {
            enabled: false,
            mode: "disabled",
            reason: null,
            missingKeys: [],
            requiredKeys: [],
        },
        { resolveChainRef: () => chain },
        repository,
        { resolveExtensionKey: () => null },
        new ExtensionAwareCollectionCustomization(
            { getInstallByCollectionId: () => null },
            new SqliteCollectionCustomizationRecords(),
        ),
        new SqliteBootstrapCommandQueue(),
        ACCEPTED_MUTATION_UNIT,
    );
    return { repository, useCase: authorized(useCase) };
}

describe("accepted catalog transactions and durable queue ownership", () => {
    it("never executes an expired operation again after pruning its receipt", async () => {
        const writes = vi.fn(() => ({ queuedJobs: 1 }));
        const port = authorized(
            {
                scheduleBackfill: (_input: { chainRef: string }) =>
                    ACCEPTED_MUTATION_UNIT.run(writes),
            },
            CATALOG_MUTATION_RESOURCE.backfill,
        );
        const id = newOperationId();
        const submit = () =>
            invoke(() => port.scheduleBackfill({ chainRef: chain.slug }), id);
        const first = await submit();
        const outbox = new SqliteBackendCommandOutbox("test");
        const now = Date.now();
        const advance = vi
            .spyOn(Date, "now")
            .mockReturnValue(now + OPERATION_REPLAY_MS - 60_000);
        try {
            outbox.prune(Date.now());
            epoch = "replacement";
            expect(await submit()).toEqual(first);
            expect(writes).toHaveBeenCalledOnce();
            advance.mockReturnValue(now + OPERATION_REPLAY_MS + 60_000);
            outbox.prune(Date.now());
            expect(count("runtime_accepted_operations")).toBe(0);
            await expect(submit()).rejects.toBeInstanceOf(
                CommandResultUnavailableError,
            );
            // The clock is corrected after an accidental jump and the app restarts.
            advance.mockRestore();
            setDbPath(db.raw.name);
            await expect(submit()).rejects.toBeInstanceOf(
                CommandResultUnavailableError,
            );
            expect(first).toEqual({ queuedJobs: 1 });
            expect(writes).toHaveBeenCalledOnce();
        } finally {
            advance.mockRestore();
        }
    });

    it("recovers an undated legacy receipt but cannot execute a missing legacy ID", async () => {
        const stored = { chainRef: chain.slug, z: 1, Z: 2 };
        const legacy = crypto.randomUUID();
        const task = vi.fn(() => ACCEPTED_MUTATION_UNIT.run(() => stored));
        const raw = { scheduleBackfill: (_input: typeof stored) => task() };
        const resource = CATALOG_MUTATION_RESOURCE.backfill;
        const oldWriter = authorizeApplicationPort(
            raw,
            RUNTIME_SECURITY.scopes.catalogConfigure,
            authority,
            resource,
        );
        await invoke(() => oldWriter.scheduleBackfill(stored), legacy);
        const port = authorized(raw, resource);
        const submit = (id: string) =>
            invoke(() => port.scheduleBackfill(stored), id);
        expect(await submit(legacy)).toEqual(stored);
        await expect(submit(crypto.randomUUID())).rejects.toBeInstanceOf(
            CommandResultUnavailableError,
        );
        await expect(
            submit(newOperationId(Date.now() + 60_000)),
        ).rejects.toBeInstanceOf(CommandResultUnavailableError);
        expect(task).toHaveBeenCalledOnce();
    });

    it("never submits a lookup and distinguishes an overlapping probe from a different operation", async () => {
        let release!: () => void;
        let enter!: () => void;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        const entered = new Promise<void>((resolve) => {
            enter = resolve;
        });
        const resource = CATALOG_MUTATION_RESOURCE.openSeaSync;
        const commands = new InstalledCommandExecutor(
            new CommandTargetResolver(1, new SqliteChainsReadModel(), {
                getJobById: () => null,
            }),
            readAcceptedResult,
            ACCEPTED_MUTATION_UNIT,
        );
        const probe = vi.fn(
            async (definition: { chainRef: string; collectionRef: string }) => {
                if (definition.collectionRef === input.slug) {
                    enter();
                    await pending;
                }
                return ACCEPTED_MUTATION_UNIT.run(() => ({
                    confirmed: definition.collectionRef,
                }));
            },
        );
        const port = authorizeApplicationPort(
            { startSync: probe },
            RUNTIME_SECURITY.scopes.catalogConfigure,
            authority,
            resource,
            (operation, dto) =>
                commands.execute(operation, resource, dto, false),
        );
        const outcomes = RUNTIME_SECURITY.operationOutcomes;
        const ids = new Map<string, string>();
        const run = (
            id: string,
            lookup = false,
            collectionRef = input.slug,
            chainRef = chain.slug,
        ) =>
            withApplicationCaller(
                epoch,
                async () => {
                    try {
                        const result = await port.startSync({
                            chainRef,
                            collectionRef,
                        });
                        return { result, outcome: currentOperationOutcome() };
                    } catch (error) {
                        return { error, outcome: currentOperationOutcome() };
                    }
                },
                ids.get(id) ?? ids.set(id, newOperationId()).get(id)!,
                lookup,
            );
        expect(await run("missing", true)).toEqual({
            error: expect.any(CommandResultUnavailableError),
            outcome: outcomes.unknown,
        });
        expect(probe).not.toHaveBeenCalled();
        const first = run("first");
        await entered;
        try {
            expect(await run("first", true)).toEqual({
                error: expect.any(CommandInProgressError),
                outcome: outcomes.pending,
            });
            expect(await run("first")).toEqual({
                error: expect.any(CommandInProgressError),
                outcome: outcomes.pending,
            });
            expect(
                await run("second", false, input.slug.toUpperCase(), "1"),
            ).toEqual({
                error: expect.any(CommandInProgressError),
                outcome: outcomes.rejected,
            });
            expect((await run("other", false, "other")).outcome).toBe(
                outcomes.committed,
            );
            expect(probe).toHaveBeenCalledTimes(2);
        } finally {
            release();
        }
        const saved = await first;
        expect(saved).toEqual({
            result: { confirmed: input.slug },
            outcome: outcomes.committed,
        });
        expect(await run("first", true)).toEqual(saved);
        expect(probe).toHaveBeenCalledTimes(2);
        expect((await run("after")).outcome).toBe(outcomes.committed);
        expect(count("runtime_accepted_operations")).toBe(3);
    });
    it("recovers the original receipt when a failure follows the database commit", async () => {
        const port = authorized(
            {
                scheduleBackfill: (definition: { chainRef: string }) => {
                    ACCEPTED_MUTATION_UNIT.run(() => ({
                        chainRef: definition.chainRef,
                    }));
                    throw new Error("lost wake-up");
                },
            },
            CATALOG_MUTATION_RESOURCE.backfill,
        );
        const command = { chainRef: chain.slug };
        await invoke(async () => {
            expect(await port.scheduleBackfill(command)).toEqual(command);
            expect(currentOperationOutcome()).toBe(
                RUNTIME_SECURITY.operationOutcomes.committed,
            );
        });
        expect(count("runtime_accepted_operations")).toBe(1);
    });
    it("replays a bootstrap result after changed state and new session/epoch without repeating effects", async () => {
        const { useCase } = bootstrap();
        const report = vi.fn();
        const first = await invoke(() => useCase.createRun(input, report));
        expect(report).toHaveBeenCalled();
        db.prepare<[number]>(
            "UPDATE collections SET status='live' WHERE collection_id=?",
        ).run(first.collectionId);
        epoch = "next-epoch";
        expect(await invoke(() => useCase.createRun(input))).toEqual(first);
        expect(count("bootstrap_runs")).toBe(1);
        expect(count("backend_command_outbox")).toBe(1);
        expect(count("runtime_accepted_operations")).toBe(1);
        const row = db
            .prepare<
                []
            >("SELECT o.accepted_operation_id,a.result_json FROM backend_command_outbox o JOIN runtime_accepted_operations a ON a.operation_id=o.accepted_operation_id")
            .get() as { accepted_operation_id: string; result_json: string };
        expect(row.accepted_operation_id).toBeTruthy();
        expect(JSON.parse(row.result_json).result).toEqual(first);
        await expect(
            invoke(() =>
                useCase.createRun({ ...input, slug: "different-input" }),
            ),
        ).rejects.toThrow("different input");
    });
    it("rolls back collection, customization, run, command and receipt after a late write failure", async () => {
        const tables = [
            "collections",
            "collection_customization_features",
            "bootstrap_runs",
            "bootstrap_run_events",
            "backend_command_outbox",
            "runtime_accepted_operations",
        ];
        const before = tables.map(count);
        const { repository, useCase } = bootstrap();
        const queueRequestedRun = repository.queueRequestedRun.bind(repository);
        vi.spyOn(repository, "queueRequestedRun").mockImplementation(
            (requestedRun) => {
                queueRequestedRun(requestedRun);
                throw new Error("late persistence failure");
            },
        );
        await invoke(async () => {
            await expect(useCase.createRun(input)).rejects.toThrow(
                "late persistence failure",
            );
            expect(currentOperationOutcome()).toBe(
                RUNTIME_SECURITY.operationOutcomes.rejected,
            );
        });
        expect(tables.map(count)).toEqual(before);
    });
    it("stores all backfill commands atomically and retries their original identifiers after publisher restart", async () => {
        const useCase = authorized(
            new ScheduleSyncBackfillUseCase(
                1,
                3,
                { resolveChainRef: () => chain },
                { listBlockspaceCollections: () => [] },
                new SqliteSyncBackfillCommandQueue(),
                undefined,
                ACCEPTED_MUTATION_UNIT,
            ),
            CATALOG_MUTATION_RESOURCE.backfill,
        );
        const result = await invoke(() =>
            useCase.scheduleBackfill({
                chainRef: chain.slug,
                fromBlock: 1,
                toBlock: 7,
            }),
        );
        expect(result.queuedJobs).toBe(3);
        const old = new SqliteBackendCommandOutbox("old-owner");
        const claimed = old.claim()!;
        expect(claimed.action).toBe(BACKEND_COMMAND_ACTION.publish);
        expect(claimed.payload).toMatchObject({
            payload: { fromBlock: 1, toBlock: 3 },
        });
        const fresh = new SqliteBackendCommandOutbox("fresh-owner");
        fresh.recoverPreviousOwner();
        const reclaimed = fresh.claim()!;
        expect(reclaimed.payload).toEqual(claimed.payload);
        expect(reclaimed.generation).toBe(claimed.generation + 1);
        expect(old.isCurrent(claimed)).toBe(false);
        expect(old.settle(claimed)).toBe(false);
        expect(fresh.settle(reclaimed)).toBe(true);
        expect(
            await invoke(() =>
                useCase.scheduleBackfill({
                    chainRef: chain.slug,
                    fromBlock: 1,
                    toBlock: 7,
                }),
            ),
        ).toEqual(result);
        expect(count("backend_command_outbox")).toBe(3);
    });
    it("preserves enqueue order and unique message identity for distinct accepted operations at one timestamp", async () => {
        vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
        const useCase = authorized(
            new ScheduleSyncBackfillUseCase(
                1,
                3,
                { resolveChainRef: () => chain },
                { listBlockspaceCollections: () => [] },
                new SqliteSyncBackfillCommandQueue(),
                undefined,
                ACCEPTED_MUTATION_UNIT,
            ),
            CATALOG_MUTATION_RESOURCE.backfill,
        );
        await invoke(
            () =>
                useCase.scheduleBackfill({
                    chainRef: chain.slug,
                    fromBlock: 1,
                    toBlock: 1,
                }),
            newOperationId(),
        );
        await invoke(
            () =>
                useCase.scheduleBackfill({
                    chainRef: chain.slug,
                    fromBlock: 1,
                    toBlock: 1,
                }),
            newOperationId(),
        );
        const publisher = new SqliteBackendCommandOutbox("publisher");
        const first = publisher.claim()!;
        publisher.settle(first);
        const second = publisher.claim()!;
        expect((first.payload as { jobId: string }).jobId).not.toBe(
            (second.payload as { jobId: string }).jobId,
        );
        const sequence = db
            .prepare<
                []
            >("SELECT command_id FROM backend_command_outbox ORDER BY enqueue_sequence")
            .all() as { command_id: string }[];
        expect(sequence.map((row) => row.command_id)).toEqual([
            first.commandId,
            second.commandId,
        ]);
    });
    it("quarantines a command whose receipt has an unrelated subsystem scope", async () => {
        const { useCase } = bootstrap();
        await invoke(() => useCase.createRun(input));
        db.prepare<[string]>(
            "UPDATE runtime_accepted_operations SET action=?",
        ).run(RUNTIME_SECURITY.scopes.biddingConfigure);
        expect(new SqliteBackendCommandOutbox("publisher").claim()).toBeNull();
        expect(
            db.prepare<[]>("SELECT state FROM backend_command_outbox").get(),
        ).toEqual({ state: "rejected" });
    });
    it("denies raw enqueue and quarantines invalid provenance without starving later accepted work", async () => {
        const queue = new SqliteBootstrapCommandQueue();
        expect(() =>
            queue.publishBootstrapStart({
                chainId: 1,
                runId: 1,
                collectionId: 1,
            }),
        ).toThrow("mutation transaction");
        db.prepare<[]>(
            "INSERT INTO backend_command_outbox(command_id,action,payload_json,state,created_at) VALUES('forged','publish','{}','pending',1)",
        ).run();
        const { useCase } = bootstrap();
        await invoke(() => useCase.createRun(input));
        const publisher = new SqliteBackendCommandOutbox("publisher");
        expect(publisher.claim()).not.toBeNull();
        expect(
            db
                .prepare<
                    []
                >("SELECT state,last_error FROM backend_command_outbox WHERE command_id='forged'")
                .get(),
        ).toMatchObject({
            state: "rejected",
            last_error: expect.stringContaining("provenance"),
        });
    });
});
