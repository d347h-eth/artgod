import { newOperationId } from "@artgod/shared/security/application-authority";
import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    SqliteChainsReadModel,
    SqliteCollectionsReadModel,
} from "@artgod/shared/read-models";
import type { ApplicationAuthorityPort } from "@artgod/shared/security/application-authority";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TOKEN_RECORD_KIND } from "@artgod/shared/types/token-records";
import {
    TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND,
    TRADING_JOB_STATUS,
} from "@artgod/shared/types";
import {
    authorizeApplicationPort,
    currentOperationOutcome,
    withApplicationCaller,
} from "../../application/security/authorized-application.js";
import {
    BIDDING_MUTATION_RESOURCE as resource,
    CommandTargetResolver,
} from "../../application/security/command-targets.js";
import {
    CommandInProgressError,
    CommandResultUnavailableError,
    InstalledCommandExecutor,
} from "../../application/security/installed-command-executor.js";
import { UpsertTokenBiddingJobUseCase } from "../../application/use-cases/trading/upsert-token-bidding-job.js";
import { ArchiveTokenBiddingJobUseCase } from "../../application/use-cases/trading/archive-token-bidding-job.js";
import { SqliteNativeTokenRead } from "../trading/sqlite-native-token-read.js";
import { SqliteBiddingJobsRepository } from "../trading/sqlite-bidding-jobs-repository.js";
import {
    ACCEPTED_MUTATION_UNIT,
    readAcceptedResult,
} from "./sqlite-accepted-operation.js";

const outcomes = RUNTIME_SECURITY.operationOutcomes;
const authority: ApplicationAuthorityPort = {
    accept: async ({ sessionToken, ...input }) => ({
        ...input,
        principalId: "operator",
        sessionHandle: sessionToken,
        epoch: "test",
        acceptedAt: new Date().toISOString(),
    }),
};
const target = {
    chainRef: "ethereum",
    collectionRef: "fixture",
    tokenRef: "1",
};
const draft = {
    ...target,
    status: TRADING_JOB_STATUS.Paused,
    floorEth: "0.001",
    ceilingEth: "0.002",
    deltaEth: "0.0001",
};

beforeEach(async () => {
    const root = path.resolve(
        import.meta.dirname,
        "../../../..",
        "tmp",
        "installed-command-tests",
    );
    mkdirSync(root, { recursive: true });
    setDbPath(
        path.join(mkdtempSync(path.join(root, "run-")), "fixture.sqlite"),
    );
    await createMigrationRunner().runMigrations();
    const collection = db
        .prepare<
            []
        >("INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug,opensea_ready_at) " + "VALUES (1,'fixture','0x1111111111111111111111111111111111111111','erc721','live','contract_all_tokens','fixture',CURRENT_TIMESTAMP)")
        .run();
    db.prepare<[number]>(
        "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) " +
            "SELECT chain_id,collection_id,address,'1' FROM collections WHERE collection_id=?",
    ).run(Number(collection.lastInsertRowid));
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
});
afterEach(() => {
    vi.unstubAllEnvs();
    db.raw.close();
});

function fixture(reader = readAcceptedResult) {
    const chains = new SqliteChainsReadModel();
    const collections = new SqliteNativeTokenRead(
        new SqliteCollectionsReadModel([
            "0x0000000000000000000000000000000000000000",
        ]),
    );
    const jobs = new SqliteBiddingJobsRepository();
    const executor = new InstalledCommandExecutor(
        new CommandTargetResolver(1, chains, jobs),
        reader,
        ACCEPTED_MUTATION_UNIT,
    );
    const wake = vi.fn(() => {
        expect(db.raw.inTransaction).toBe(false);
    });
    const signals = { publishBiddingJobCommandsChanged: wake };
    function protect<T extends object>(port: T, name: string) {
        return authorizeApplicationPort(
            port,
            RUNTIME_SECURITY.scopes.biddingConfigure,
            authority,
            name,
            (operation, dto) => executor.execute(operation, name, dto, false),
        );
    }
    const savePort = protect(
        new UpsertTokenBiddingJobUseCase(
            1,
            chains,
            collections,
            jobs,
            { listCollectionPriceTiers: () => [] },
            signals,
            ACCEPTED_MUTATION_UNIT,
        ),
        resource.token,
    );
    const archivePort = protect(
        new ArchiveTokenBiddingJobUseCase(
            1,
            chains,
            collections,
            jobs,
            signals,
            ACCEPTED_MUTATION_UNIT,
        ),
        resource.archiveToken,
    );
    return {
        save: () => savePort.upsertTokenBiddingJob(draft),
        archive: () => archivePort.archiveTokenBiddingJob(target),
        wake,
        protect,
        jobs,
    };
}

const ids = new Map<string, string>();
function verify<T>(
    id: string,
    operation: () => Promise<T>,
    expected: string,
    lookup = false,
) {
    return withApplicationCaller(
        "browser",
        async () => {
            try {
                return await operation();
            } finally {
                expect(currentOperationOutcome()).toBe(expected);
            }
        },
        ids.get(id) ?? ids.set(id, newOperationId()).get(id)!,
        lookup,
    );
}

function counts() {
    return db
        .prepare<
            []
        >("SELECT (SELECT count(*) FROM runtime_accepted_operations) AS receipts, " + "(SELECT count(*) FROM trading_job_commands) AS commands, " + "(SELECT count(*) FROM trading_jobs) AS jobs")
        .get();
}

describe("installed token command transactions", () => {
    it("rejects extension-only identities without creating a job, wake-up or receipt", async () => {
        db.prepare("UPDATE tokens SET record_kind=? WHERE token_id=?").run(
            TOKEN_RECORD_KIND.ExtensionSynthetic,
            target.tokenRef,
        );
        const { save, wake } = fixture();
        await expect(verify("save", save, outcomes.rejected)).rejects.toThrow(
            "not available for marketplace bidding",
        );
        expect(counts()).toEqual({ receipts: 0, commands: 0, jobs: 0 });
        expect(wake).not.toHaveBeenCalled();
    });

    it("persists only the public result and replays it after save and archive", async () => {
        const { save, archive, wake } = fixture();
        const saved = await verify("save", save, outcomes.committed);
        expect(saved.job.status).toBe(TRADING_JOB_STATUS.Paused);
        const archived = await verify("archive", archive, outcomes.committed);
        expect(archived.job.status).toBe(TRADING_JOB_STATUS.Archived);
        expect(await verify("save", save, outcomes.committed, true)).toEqual(
            saved,
        );
        expect(
            await verify("archive", archive, outcomes.committed, true),
        ).toEqual(archived);
        expect(wake).toHaveBeenCalledTimes(2);
        expect(counts()).toEqual({ receipts: 2, commands: 3, jobs: 1 });
    });

    it("rolls back both token writes with their commands and receipt if final result storage fails", async () => {
        const { save, archive, wake } = fixture();
        const abortOnResult = () =>
            db.exec(
                "CREATE TRIGGER reject_result BEFORE UPDATE OF result_json ON runtime_accepted_operations " +
                    "BEGIN SELECT RAISE(ABORT,'receipt storage interrupted'); END",
            );
        abortOnResult();
        await expect(verify("save", save, outcomes.rejected)).rejects.toThrow(
            "receipt storage interrupted",
        );
        expect(counts()).toEqual({ receipts: 0, commands: 0, jobs: 0 });
        expect(wake).not.toHaveBeenCalled();
        db.exec("DROP TRIGGER reject_result");
        await verify("save", save, outcomes.committed);
        abortOnResult();
        await expect(
            verify("archive", archive, outcomes.rejected),
        ).rejects.toThrow("receipt storage interrupted");
        expect(counts()).toEqual({ receipts: 1, commands: 1, jobs: 1 });
        expect(wake).toHaveBeenCalledTimes(1);
    });

    it("never executes or returns legacy partial token results as public receipts", async () => {
        const { save, wake } = fixture();
        await verify("save", save, outcomes.committed);
        for (const result of [null, { job: {}, commands: [1] }]) {
            db.prepare<[string]>(
                "UPDATE runtime_accepted_operations SET result_json=?",
            ).run(JSON.stringify({ result }));
            await expect(
                verify("save", save, outcomes.unknown, true),
            ).rejects.toBeInstanceOf(CommandResultUnavailableError);
            await expect(
                verify("save", save, outcomes.unknown),
            ).rejects.toBeInstanceOf(CommandResultUnavailableError);
        }
        expect(counts()).toEqual({ receipts: 1, commands: 1, jobs: 1 });
        expect(wake).toHaveBeenCalledTimes(1);
    });

    it("leaves an unreadable result uncertain and does not run the mutation", async () => {
        const { save, wake } = fixture(() => {
            throw new Error("receipt not readable");
        });
        await expect(verify("save", save, outcomes.unknown)).rejects.toThrow(
            "receipt not readable",
        );
        expect(counts()).toEqual({ receipts: 0, commands: 0, jobs: 0 });
        expect(wake).not.toHaveBeenCalled();
    });

    it("blocks conflicting token, batch and job-ID aliases while permitting another token", async () => {
        const { save, protect, archive } = fixture();
        const saved = await verify("seed", save, outcomes.committed);
        let release!: () => void;
        let entered!: () => void;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        const started = new Promise<void>((resolve) => {
            entered = resolve;
        });
        const hold = protect(
            {
                write: async (identity: typeof target) => {
                    if (identity.tokenRef === target.tokenRef) {
                        entered();
                        await pending;
                    }
                    return ACCEPTED_MUTATION_UNIT.run(() => saved);
                },
            },
            resource.token,
        );
        const first = verify(
            "first",
            () => hold.write(target),
            outcomes.committed,
        );
        await started;
        try {
            const prohibited = vi.fn((_input: unknown) => {
                throw new Error("unexpected execution");
            });
            const id = protect({ write: prohibited }, resource.archiveJob);
            const batch = protect({ write: prohibited }, resource.batch);
            await expect(
                verify("archive", archive, outcomes.rejected),
            ).rejects.toBeInstanceOf(CommandInProgressError);
            await expect(
                verify(
                    "alternate",
                    () =>
                        id.write({
                            chainRef: "1",
                            collectionRef: target.collectionRef.toUpperCase(),
                            jobId: saved.job.jobId,
                        }),
                    outcomes.rejected,
                ),
            ).rejects.toBeInstanceOf(CommandInProgressError);
            await expect(
                verify(
                    "batch",
                    () =>
                        batch.write({
                            ...target,
                            selection: {
                                type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
                                tokenIds: ["1", "2"],
                            },
                        }),
                    outcomes.rejected,
                ),
            ).rejects.toBeInstanceOf(CommandInProgressError);
            expect(prohibited).not.toHaveBeenCalled();
            await verify(
                "other",
                () => hold.write({ ...target, tokenRef: "2" }),
                outcomes.committed,
            );
        } finally {
            release();
            await first;
        }
    });
});
