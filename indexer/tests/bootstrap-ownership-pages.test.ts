import { ApplyBootstrapRunStepActionUseCase } from "../../backend/src/application/use-cases/bootstrap/apply-bootstrap-run-step-action.js";
import { processBootstrapMetadataBatch } from "../src/application/bootstrap-metadata-snapshot.js";
import { MetadataDomain } from "../src/application/metadata/domain.js";
import { resolveReadyBootstrapSteps } from "../src/application/bootstrap-step-reconciler.js";
import { RetryBootstrapRunFailedTasksUseCase } from "../../backend/src/application/use-cases/bootstrap/retry-bootstrap-run-failed-tasks.js";
import { SqliteBootstrapRunsRepository } from "../../backend/src/infra/bootstrap/sqlite-bootstrap-runs.js";
import { deferred } from "./helpers/deferred.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    BOOTSTRAP_ENUMERATION_MODE,
    BOOTSTRAP_METADATA_MODE,
    BOOTSTRAP_RUN_STATUS as Run,
    BOOTSTRAP_STEP_KEY as Step,
    BOOTSTRAP_STEP_ACTION as Action,
    serializeBootstrapStepDependencies,
    BOOTSTRAP_STEP_STATUS as Status,
} from "@artgod/shared/bootstrap/pipeline";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import {
    COLLECTION_STATUS,
    TRADING_JOB_STATUS,
    TOKEN_BROWSER_STATUS,
} from "@artgod/shared/types";
import { getSettingDefault } from "@artgod/shared/config/generated-settings-defaults";
import {
    SqliteChainsReadModel,
    SqliteCollectionsReadModel,
} from "@artgod/shared/read-models";
import { SqliteBiddingJobsRepository } from "../../backend/src/infra/trading/sqlite-bidding-jobs-repository.js";
import { SqliteNativeTokenRead } from "../../backend/src/infra/trading/sqlite-native-token-read.js";
import { UpsertTokenBiddingJobUseCase } from "../../backend/src/application/use-cases/trading/upsert-token-bidding-job.js";
import { SqliteMetadataStore } from "../src/infra/metadata/sqlite-metadata-store.js";
import { METADATA_PENDING_REASON } from "../src/domain/metadata-pending.js";
import { IMAGE_CACHE_MODE } from "@artgod/shared/media/token-image-cache";
import { RpcBudgetDeferred } from "@artgod/shared/evm/rpc-budget";
import {
    BootstrapEnumerationExecutor,
    type BootstrapEnumerationResolverPort,
} from "../src/application/bootstrap-enumeration-executor.js";
import {
    BootstrapInventoryMismatch,
    type BootstrapInventoryToken,
} from "../src/application/bootstrap-inventory.js";
import {
    BootstrapOwnershipExecutor,
    OWNERSHIP_PASS,
} from "../src/application/bootstrap-ownership-executor.js";
import type { BootstrapTokenOwnershipPort } from "../src/application/bootstrap-token-enumeration.js";
import { COLLECTION_STANDARD } from "../src/domain/collections.js";
import { SqliteBootstrapInventory } from "../src/infra/bootstrap/sqlite-inventory.js";
import { SqliteBootstrapRuns } from "../src/infra/bootstrap/sqlite-runs.js";
import { SqliteBootstrapSteps } from "../src/infra/bootstrap/sqlite-steps.js";
import { SqliteBootstrapStorage } from "../src/infra/bootstrap/sqlite.js";
import { SqliteCollectionRegistry } from "../src/infra/collections/sqlite.js";
import { bootstrapSnapshotClaim } from "../src/ports/bootstrap-steps.js";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { loadTestEnv } from "./helpers/test-env.js";

const contract = "0x1111111111111111111111111111111111111111";
const holder = "0x2222222222222222222222222222222222222222";
const anchor = {
    anchorBlock: 100,
    anchorHash: `0x${"12".repeat(32)}` as const,
    anchorTimestamp: 1234,
};
const replacementHash = `0x${"34".repeat(32)}` as const;
const retry = { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0 };

function fixture(runId = 42, collectionId = runId) {
    let now = 1_000;
    db.prepare(
        "INSERT INTO collections (collection_id,chain_id,slug,address,standard,status,token_scope_kind) VALUES (?,1,?,?,?,?,?) ON CONFLICT(collection_id) DO NOTHING",
    ).run(
        collectionId,
        "inventory-" + collectionId,
        contract,
        COLLECTION_STANDARD.Erc721,
        COLLECTION_STATUS.Bootstrapping,
        COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
    );
    db.prepare(
        "INSERT INTO bootstrap_runs (run_id,chain_id,collection_id,request_slug,request_address,request_standard,metadata_mode,enumeration_mode,request_image_cache_mode,status) VALUES (?,1,?,?,?,?,?,?,?,?)",
    ).run(
        runId,
        collectionId,
        "inventory-" + collectionId,
        contract,
        COLLECTION_STANDARD.Erc721,
        BOOTSTRAP_METADATA_MODE.BestEffort,
        BOOTSTRAP_ENUMERATION_MODE.Enumerable,
        IMAGE_CACHE_MODE.Off,
        Run.Queued,
    );
    const runs = new SqliteBootstrapRuns(),
        steps = new SqliteBootstrapSteps(() => now),
        storage = new SqliteBootstrapStorage(),
        collections = new SqliteCollectionRegistry();
    runs.updateRunAnchor({ runId, ...anchor });
    for (const key of [
        Step.Enumeration,
        Step.Metadata,
        Step.Ownership,
        Step.Backfill,
    ])
        db.prepare(
            "INSERT INTO bootstrap_run_steps (run_id,step_key,status,blocking) VALUES (?,?,?,1)",
        ).run(runId, key, Status.Pending);
    const claim = (
        key:
            | typeof Step.Enumeration
            | typeof Step.Metadata
            | typeof Step.Ownership,
        leaseOwner = "first",
    ) => {
        steps.markStepReady(runId, key);
        expect(
            steps.claimReadySteps({
                runId,
                stepKeys: [key],
                nowMs: now,
                leaseOwner,
                leaseUntil: now + 100,
                limit: 1,
            }),
        ).toHaveLength(1);
        return bootstrapSnapshotClaim(runs.getRun(runId)!, leaseOwner)!;
    };
    const enumerate = (
        leaseOwner: string,
        enumerate: BootstrapEnumerationResolverPort["enumerate"],
    ) =>
        new BootstrapEnumerationExecutor(
            { enumerate },
            new SqliteBootstrapInventory(storage),
            runs,
            steps,
            60_000,
        ).execute({
            ...bootstrapSnapshotClaim(runs.getRun(runId)!, leaseOwner)!,
            metadataBatchSize: 2,
            traceId: "inventory-test",
        });
    const seedInventory = async (tokens: BootstrapInventoryToken[]) => {
        claim(Step.Enumeration);
        await enumerate("first", async ({ pages }) => {
            pages.saveTokens({
                checked: tokens.length,
                total: tokens.length,
                tokens,
            });
        });
    };
    const seed = async (tokens: BootstrapInventoryToken[]) => {
        await seedInventory(tokens);
        steps.markStepSucceeded(runId, Step.Metadata, {
            completed: tokens.length,
            total: tokens.length,
        });
        return claim(Step.Ownership);
    };
    const expire = () => {
        now += 101;
    };
    const header = vi.fn(async () => ({
        number: anchor.anchorBlock,
        hash: anchor.anchorHash,
        parentHash: replacementHash,
        timestamp: anchor.anchorTimestamp,
        transactions: [],
    }));
    const owner = (
        readOwner: BootstrapTokenOwnershipPort["readOwner"],
        width = 2,
    ) =>
        new BootstrapOwnershipExecutor(
            { readOwner },
            { getBlock: header },
            storage,
            steps,
            runs,
            collections,
            width,
        );
    const balance = () =>
        db
            .prepare(
                "SELECT token_id,owner,last_block_hash FROM nft_balances WHERE collection_id=? ORDER BY token_id",
            )
            .all(collectionId);
    return {
        runId,
        header,
        claim,
        enumerate,
        seed,
        seedInventory,
        expire,
        owner,
        balance,
        runs,
        steps,
        storage,
        collections,
    };
}
describe("durable anchored inventory and ownership", () => {
    loadTestEnv();
    beforeEach(async () => {
        setDbPath(await createTempDbPath());
        await createMigrationRunner().runMigrations();
    });
    it("requires a matching resolver hash and the collection's current bootstrap anchor", () => {
        const f = fixture();
        const claim = f.claim(Step.Enumeration);
        const write = vi.fn();
        expect(
            f.steps.writeSnapshotStep(
                {
                    ...claim,
                    run: { ...claim.run, anchorBlockHash: replacementHash },
                },
                Step.Enumeration,
                write,
            ),
        ).toBe(false);
        f.collections.markBootstrapStarted(1, f.runId, anchor.anchorBlock + 1);
        expect(f.steps.writeSnapshotStep(claim, Step.Enumeration, write)).toBe(
            false,
        );
        expect(write).not.toHaveBeenCalled();
    });

    it("resumes discovered candidates and validated holders across two worker exits", async () => {
        const f = fixture();
        f.claim(Step.Enumeration);
        await expect(
            f.enumerate("first", async ({ pages }) => {
                pages.saveCandidates(10, ["10", "2", "2"]);
                pages.saveCandidates(20, []);
                throw new RpcBudgetDeferred(1);
            }),
        ).rejects.toBeInstanceOf(RpcBudgetDeferred);
        f.expire();
        f.claim(Step.Enumeration, "second");
        await expect(
            f.enumerate("second", async ({ pages }) => {
                expect(pages.position.nextBlock).toBe(20);
                pages.saveCandidates(30, ["1", "10"]);
                expect(pages.listCandidates(null, 2)).toEqual(["1", "2"]);
                pages.saveTokens({
                    checked: 2,
                    total: 3,
                    afterTokenId: "2",
                    tokens: [{ tokenId: "1", owner: holder }],
                });
                throw new RpcBudgetDeferred(1);
            }),
        ).rejects.toBeInstanceOf(RpcBudgetDeferred);
        expect(f.steps.getStep(f.runId, Step.Metadata)?.status).toBe(
            Status.Pending,
        );
        f.expire();
        f.claim(Step.Enumeration, "third");
        await f.enumerate("third", async ({ pages }) => {
            expect(pages.position).toMatchObject({
                nextBlock: 30,
                afterTokenId: "2",
                checked: 2,
                present: 1,
                firstTokenId: "1",
            });
            expect(
                pages.listCandidates(pages.position.afterTokenId, 2),
            ).toEqual(["10"]);
            pages.saveTokens({
                checked: 3,
                total: 3,
                afterTokenId: "10",
                tokens: [{ tokenId: "10", owner: holder }],
            });
        });
        expect(f.storage.listMetadataTaskTokenIds(f.runId)).toEqual([
            "1",
            "10",
        ]);
        expect(
            f.storage
                .listOwnershipTasksDueNow(f.runId, Date.now(), 5)
                .map((task) => task.anchorOwner),
        ).toEqual([holder, holder]);
        expect(
            db.prepare("SELECT 1 FROM bootstrap_enumeration_candidates").get(),
        ).toBeUndefined();
        expect(
            db.prepare("SELECT 1 FROM bootstrap_enumeration_checkpoints").get(),
        ).toBeUndefined();
    });
    it("reclaims only the superseded collection run's unfinished enumeration", async () => {
        const old = fixture(41),
            sibling = fixture(42);
        for (const f of [old, sibling]) {
            f.claim(Step.Enumeration);
            await expect(
                f.enumerate("first", async ({ pages }) => {
                    pages.saveCandidates(12, ["9"]);
                    pages.saveTokens({
                        checked: 1,
                        total: 2,
                        tokens: [{ tokenId: "9" }],
                    });
                    throw new Error("RPC unavailable");
                }),
            ).rejects.toThrow("RPC unavailable");
            expect(f.storage.getMetadataTaskCounts(f.runId).pending).toBe(1);
        }

        const failedStep = old.steps.getStep(old.runId, Step.Enumeration);
        const replacement = fixture(43, old.runId);
        await replacement.seed([{ tokenId: "7" }]);

        expect(
            db
                .prepare("SELECT run_id FROM bootstrap_enumeration_checkpoints")
                .all(),
        ).toEqual([{ run_id: sibling.runId }]);
        expect(
            db
                .prepare("SELECT run_id FROM bootstrap_enumeration_candidates")
                .all(),
        ).toEqual([{ run_id: sibling.runId }]);
        for (const [run, pending] of [
            [old, 0],
            [sibling, 1],
            [replacement, 1],
        ] as const) {
            expect(run.storage.getMetadataTaskCounts(run.runId).pending).toBe(
                pending,
            );
            expect(run.storage.getOwnershipTaskCounts(run.runId).pending).toBe(
                pending,
            );
        }
        expect(old.runs.getRun(old.runId)?.status).toBe(Run.Failed);
        expect(old.steps.getStep(old.runId, Step.Enumeration)).toEqual(
            failedStep,
        );
    });
    it("restarts discovery on a new hash at the same height and discards contradictory inventory on retry", async () => {
        const f = fixture();
        f.claim(Step.Enumeration);
        await expect(
            f.enumerate("first", async ({ pages }) => {
                pages.saveCandidates(12, ["9"]);
                pages.saveTokens({
                    checked: 1,
                    total: 2,
                    tokens: [{ tokenId: "9", owner: holder }],
                });
                throw new RpcBudgetDeferred(1);
            }),
        ).rejects.toBeInstanceOf(RpcBudgetDeferred);
        f.runs.updateRunAnchor({
            runId: f.runId,
            ...anchor,
            anchorHash: replacementHash,
        });
        f.expire();
        f.claim(Step.Enumeration, "next");
        await expect(
            f.enumerate("next", async ({ pages }) => {
                expect(pages.position).toMatchObject({
                    nextBlock: null,
                    total: null,
                    checked: 0,
                    present: 0,
                });
                expect(pages.candidateCount()).toBe(0);
                expect(f.storage.getOwnershipTaskCounts(f.runId).total).toBe(0);
                pages.saveTokens({
                    checked: 1,
                    total: 1,
                    tokens: [{ tokenId: "5" }],
                });
                throw new BootstrapInventoryMismatch("inconsistent supply");
            }),
        ).rejects.toThrow("inconsistent supply");
        expect(f.runs.getRun(f.runId)?.status).toBe(Run.Failed);
        expect(f.storage.getMetadataTaskCounts(f.runId).total).toBe(0);
        expect(f.storage.getOwnershipTaskCounts(f.runId).total).toBe(0);
    });
    it("bounds fallback lookups, preserves proven holders and publishes the exact anchor once all owners settle", async () => {
        const f = fixture();
        const tokens = ["1", "2", "3", "4"].map((tokenId) => ({ tokenId }));
        const claim = await f.seed([
            { tokenId: "0", owner: holder },
            ...tokens,
        ]);
        let active = 0,
            peak = 0;
        const reads = vi.fn<BootstrapTokenOwnershipPort["readOwner"]>(
            async ({ tokenId, block }) => {
                expect(block).toEqual({
                    chainId: 1,
                    blockNumber: anchor.anchorBlock,
                    blockHash: anchor.anchorHash,
                });
                peak = Math.max(peak, ++active);
                await new Promise((resolve) =>
                    setTimeout(resolve, tokenId === "1" ? 15 : 1),
                );
                active--;
                return holder;
            },
        );
        const executor = f.owner(reads);
        expect(await executor.process(claim, 3, retry)).toBe(
            OWNERSHIP_PASS.More,
        );
        expect(f.balance()).toEqual([]);
        expect(await executor.process(claim, 3, retry)).toBe(
            OWNERSHIP_PASS.Settled,
        );
        expect(peak).toBe(2);
        expect(reads.mock.calls.map(([task]) => task.tokenId).sort()).toEqual([
            "1",
            "2",
            "3",
            "4",
        ]);
        expect(f.balance()).toEqual(
            ["0", "1", "2", "3", "4"].map((token_id) => ({
                token_id,
                owner: holder,
                last_block_hash: anchor.anchorHash,
            })),
        );
        expect(
            f.collections.getCollection(1, f.runId)?.bootstrapLastSyncedBlock,
        ).toBe(anchor.anchorBlock);
    });
    it.each(["expiry", "pause", "replacement", "anchor"])(
        "fences both in-flight success and error after %s",
        async (change) => {
            const f = fixture();
            const claim = await f.seed([
                { tokenId: "1" },
                { tokenId: "2" },
                { tokenId: "3" },
            ]);
            const pending = deferred<void>();
            const reads = vi.fn<BootstrapTokenOwnershipPort["readOwner"]>(
                async ({ tokenId }) => {
                    await pending.promise;
                    if (tokenId === "2") throw new Error("late RPC failure");
                    return holder;
                },
            );
            const running = f.owner(reads).process(claim, 3, retry);
            await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
            if (change === "expiry") f.expire();
            if (change === "pause")
                db.prepare(
                    "UPDATE bootstrap_run_steps SET status=? WHERE run_id=? AND step_key=?",
                ).run(Status.Paused, f.runId, Step.Ownership);
            if (change === "replacement") {
                f.expire();
                f.claim(Step.Ownership, "replacement");
            }
            if (change === "anchor")
                f.runs.updateRunAnchor({
                    runId: f.runId,
                    ...anchor,
                    anchorHash: replacementHash,
                });
            pending.resolve();
            expect(await running).toBe(OWNERSHIP_PASS.Waiting);
            expect(reads).toHaveBeenCalledTimes(2);
            expect(f.storage.getOwnershipTaskCounts(f.runId)).toMatchObject({
                pending: 3,
                retry: 0,
                succeeded: 0,
            });
            expect(f.balance()).toEqual([]);
        },
    );
    it("retries uncertain RPC without rereading successful owners", async () => {
        const f = fixture();
        const claim = await f.seed(
            ["1", "2", "3"].map((tokenId) => ({ tokenId })),
        );
        f.storage.markOwnershipTaskSucceeded({
            runId: f.runId,
            tokenId: "1",
            attempts: 1,
            owner: holder,
        });
        const reads = vi
            .fn<BootstrapTokenOwnershipPort["readOwner"]>()
            .mockRejectedValueOnce(new Error("history temporarily unavailable"))
            .mockResolvedValue(holder);
        const executor = f.owner(reads, 1);
        expect(await executor.process(claim, 2, retry)).toBe(
            OWNERSHIP_PASS.More,
        );
        expect(f.balance()).toEqual([]);
        expect(await executor.process(claim, 2, retry)).toBe(
            OWNERSHIP_PASS.Settled,
        );
        expect(reads.mock.calls.map(([task]) => task.tokenId)).toEqual([
            "2",
            "3",
            "2",
        ]);
        expect(f.balance()).toHaveLength(3);
    });
    it("skips a selected batch, releases ownership after restart and rejects late results even after explicit retry", async () => {
        const f = fixture();
        f.runs.updateRunStatus(f.runId, Run.Metadata);
        await f.seedInventory(
            ["1", "2", "3", "4"].map((tokenId) => ({ tokenId, owner: holder })),
        );
        db.prepare(
            "UPDATE bootstrap_run_steps SET depends_on_json=? WHERE run_id=? AND step_key=?",
        ).run(
            serializeBootstrapStepDependencies([Step.Metadata]),
            f.runId,
            Step.Ownership,
        );
        const first = f.claim(Step.Metadata);
        const gate = deferred<void>();
        const started = deferred<void>();
        const read = vi.fn(
            async (_contract: string, id: string) =>
                "https://example.org/" + id,
        );
        let replay = false;
        const metadata = new MetadataDomain({
            store: new SqliteMetadataStore({ persistRawDebugPayloads: false }),
            resolver: { resolveTokenUri: read },
            fetcher: {
                fetchMetadata: async (uri) => {
                    const name = replay ? "retry" : "first";
                    if (!replay && uri.endsWith("/2")) return null;
                    if (!replay && uri.endsWith("/3")) {
                        started.resolve();
                        await gate.promise;
                    }
                    return { uri, name, attributes: [], rawJson: "{}" };
                },
            },
            readiness: { isReady: () => true },
        });
        const onSettled = vi.fn();
        const batch = (claim: typeof first) =>
            processBootstrapMetadataBatch({
                claim,
                steps: f.steps,
                storage: f.storage,
                metadata,
                batchSize: 4,
                concurrency: 1,
                retry,
                onSettled,
            });
        const running = batch(first);
        await started.promise;
        const runs = new SqliteBootstrapRunsRepository();
        const queue = {
            publishBootstrapStart: vi.fn(async () => {}),
            publishBootstrapMetadataProcess: vi.fn(),
            publishBootstrapImageCacheProcess: vi.fn(),
        };
        const chains = new SqliteChainsReadModel();
        const input = { chainRef: "1", runId: f.runId };
        await new ApplyBootstrapRunStepActionUseCase(
            1,
            chains,
            runs,
            queue,
        ).applyStepAction({
            ...input,
            stepKey: Step.Metadata,
            action: Action.Skip,
        });
        expect(f.storage.getMetadataTaskCounts(f.runId)).toMatchObject({
            succeeded: 1,
            skipped: 3,
            pending: 0,
            retry: 0,
            failedTerminal: 0,
        });
        expect(
            db
                .prepare(
                    "SELECT token_id FROM metadata_pending WHERE collection_id=?",
                )
                .all(f.runId),
        ).toEqual([]);
        expect(f.steps.getStep(f.runId, Step.Metadata)?.status).toBe(
            Status.Ready,
        );
        // Reclaim from SQLite without delivering the wake-up or resolving the old HTTP response.
        expect(
            (await batch(f.claim(Step.Metadata, "restarted"))).complete,
        ).toBe(true);
        expect(f.steps.getStep(f.runId, Step.Metadata)?.status).toBe(
            Status.Skipped,
        );
        expect(onSettled).toHaveBeenCalledOnce();
        expect(
            resolveReadyBootstrapSteps(f.steps.listRunSteps(f.runId)),
        ).toContain(Step.Ownership);
        expect(
            await f.owner(vi.fn()).process(f.claim(Step.Ownership), 4, retry),
        ).toBe(OWNERSHIP_PASS.Settled);
        const list = () =>
            db
                .prepare(
                    "SELECT t.token_id, m.name FROM tokens t LEFT JOIN token_metadata m USING(chain_id,collection_id,token_id) WHERE t.collection_id=? ORDER BY t.token_id",
                )
                .all(f.runId);
        expect(list()).toEqual(
            ["1", "2", "3", "4"].map((token_id) => ({
                token_id,
                name: token_id === "1" ? "first" : null,
            })),
        );
        expect(read).toHaveBeenCalledTimes(3);
        replay = true;
        expect(
            (
                await new RetryBootstrapRunFailedTasksUseCase(
                    1,
                    chains,
                    runs,
                    queue,
                ).retryFailedTasks(input)
            ).updatedCount,
        ).toBe(3);
        expect((await batch(f.claim(Step.Metadata, "retry"))).complete).toBe(
            true,
        );
        gate.resolve();
        await running;
        expect(read).toHaveBeenCalledTimes(6);
        expect(list()).toEqual(
            ["1", "2", "3", "4"].map((token_id) => ({
                token_id,
                name: token_id === "1" ? "first" : "retry",
            })),
        );
        expect(f.storage.getMetadataTaskCounts(f.runId)).toMatchObject({
            succeeded: 4,
            retry: 0,
            total: 4,
        });
        expect(onSettled).toHaveBeenCalledTimes(2);
    });

    it.each([0, 5, 75])(
        "publishes all 75 verified IDs with %i metadata failures and keeps retries independent",
        async (failed) => {
            const f = fixture();
            const tokens = Array.from({ length: 75 }, (_, i) => ({
                tokenId: String(i + 1),
                owner: holder,
            }));
            const claim = await f.seed(tokens);
            const scope = { chainId: 1, collectionId: claim.run.collectionId };
            const metadata = new SqliteMetadataStore({
                persistRawDebugPayloads: false,
            });
            const observation = {
                uri: "https://example.org/metadata",
                name: "Available",
                rawJson: JSON.stringify({ name: "Available" }),
                attributes: [],
            };
            for (const { tokenId } of tokens) {
                const attempt = metadata.begin(
                    metadata.target(1, scope.collectionId, tokenId)!,
                    {},
                    1000,
                )!;
                if (Number(tokenId) <= failed) {
                    metadata.defer(
                        attempt,
                        METADATA_PENDING_REASON.FetchUnavailable,
                        1001,
                    );
                    f.storage.markMetadataTaskRetry(
                        f.runId,
                        tokenId,
                        retry.maxAttempts,
                        0,
                        "unavailable",
                        true,
                    );
                } else {
                    metadata.complete(
                        attempt,
                        observation,
                        { ready: true },
                        1001,
                    );
                    f.storage.markMetadataTaskSucceeded(f.runId, tokenId, 1);
                }
            }
            const read = new SqliteCollectionsReadModel([
                getSettingDefault("WETH_ADDRESS"),
            ]);
            const page = () =>
                read.listCollectionTokens({
                    ...scope,
                    tokenStatus: TOKEN_BROWSER_STATUS.All,
                    limit: 100,
                });
            expect(page().totalItems).toBe(75 - failed);
            const executor = f.owner(vi.fn());
            expect(await executor.process(claim, 74, retry)).toBe(
                OWNERSHIP_PASS.More,
            );
            expect(page().totalItems).toBe(75 - failed);
            expect(await executor.process(claim, 74, retry)).toBe(
                OWNERSHIP_PASS.Settled,
            );
            expect(page().marketplaceBiddingSupportedTotalItems).toBe(75);
            expect(
                page().items.filter((token) => !token.hasMetadata),
            ).toHaveLength(failed);
            expect(f.storage.getMetadataTaskCounts(f.runId)).toMatchObject({
                failedTerminal: failed,
                succeeded: 75 - failed,
            });
            if (!failed) return;

            db.prepare(
                "UPDATE collections SET status=? WHERE collection_id=?",
            ).run(COLLECTION_STATUS.Live, scope.collectionId);
            const detail = () =>
                read.getCollectionTokenDetail({ ...scope, tokenId: "1" });
            expect(detail()).toMatchObject({
                hasMetadata: false,
                currentHolder: holder,
                attributes: [],
                image: null,
                name: null,
            });
            const jobs = new UpsertTokenBiddingJobUseCase(
                1,
                new SqliteChainsReadModel(),
                new SqliteNativeTokenRead(read),
                new SqliteBiddingJobsRepository(),
                { listCollectionPriceTiers: () => [] },
                { publishBiddingJobCommandsChanged() {} },
            );
            const { job } = await jobs.upsertTokenBiddingJob({
                chainRef: "1",
                collectionRef: claim.run.requestSlug,
                tokenRef: "1",
                status: TRADING_JOB_STATUS.Paused,
                floorEth: "0.01",
                ceilingEth: "0.02",
                deltaEth: "0.001",
            });
            expect(job.status).toBe(TRADING_JOB_STATUS.Paused);
            db.prepare(
                "UPDATE metadata_pending SET due_at=0 WHERE collection_id=? AND token_id='1'",
            ).run(scope.collectionId);
            const pending = metadata.claimDue(1, 2000)!;
            metadata.complete(pending, observation, { ready: true }, 2001);
            expect(detail()).toMatchObject({
                hasMetadata: true,
                name: observation.name,
            });
            expect(page().totalItems).toBe(75);
            expect(
                f.storage.getMetadataTaskCounts(f.runId).failedTerminal,
            ).toBe(failed);
        },
    );

    it.each(["during", "after"])(
        "keeps a verified ID when the user retries failed metadata %s ownership",
        async (timing) => {
            const f = fixture();
            const claim = await f.seed([{ tokenId: "1", owner: holder }]);
            f.storage.markMetadataTaskRetry(
                f.runId,
                "1",
                retry.maxAttempts,
                0,
                "unavailable",
                true,
            );
            const retryTasks = new RetryBootstrapRunFailedTasksUseCase(
                1,
                new SqliteChainsReadModel(),
                new SqliteBootstrapRunsRepository(),
                {
                    publishBootstrapStart: async () => {},
                    publishBootstrapMetadataProcess: async () => {},
                    publishBootstrapImageCacheProcess: async () => {},
                },
            );
            const publish = async () => {
                expect(await f.owner(vi.fn()).process(claim, 1, retry)).toBe(
                    OWNERSHIP_PASS.Settled,
                );
            };
            if (timing === "after") await publish();
            const result = await retryTasks.retryFailedTasks({
                chainRef: "1",
                runId: f.runId,
            });
            expect(result.updatedCount).toBe(1);
            if (timing === "during") await publish();
            expect(f.balance()).toHaveLength(1);
            expect(f.storage.getMetadataTaskCounts(f.runId).retry).toBe(1);
            expect(
                db
                    .prepare(
                        "SELECT token_id FROM tokens WHERE collection_id=?",
                    )
                    .all(claim.run.collectionId),
            ).toEqual([{ token_id: "1" }]);
        },
    );

    it("rolls back balance publication when the collection checkpoint fails and resumes without another RPC", async () => {
        const f = fixture();
        const claim = await f.seed([{ tokenId: "1", owner: holder }]);
        f.storage.markMetadataTaskRetry(
            f.runId,
            "1",
            retry.maxAttempts,
            0,
            "unavailable",
            true,
        );
        const token = () =>
            db
                .prepare(
                    "SELECT 1 FROM tokens WHERE collection_id=? AND token_id='1'",
                )
                .get(claim.run.collectionId);
        const reads = vi.fn<BootstrapTokenOwnershipPort["readOwner"]>();
        const executor = f.owner(reads);
        db.exec(
            "CREATE TRIGGER fail_checkpoint BEFORE UPDATE OF bootstrap_last_synced_block ON collections BEGIN SELECT RAISE(ABORT,'checkpoint unavailable'); END;",
        );
        await expect(executor.process(claim, 1, retry)).rejects.toThrow(
            "checkpoint unavailable",
        );
        expect(f.balance()).toEqual([]);
        expect(token()).toBeUndefined();
        expect(f.steps.getStep(f.runId, Step.Ownership)?.status).toBe(
            Status.Running,
        );
        db.exec("DROP TRIGGER fail_checkpoint");
        expect(await executor.process(claim, 1, retry)).toBe(
            OWNERSHIP_PASS.Settled,
        );
        expect(reads).not.toHaveBeenCalled();
        expect(f.balance()).toHaveLength(1);
        expect(token()).toBeDefined();
    });
    it("fences a late canonical header after the ownership lease is replaced", async () => {
        const f = fixture();
        const claim = await f.seed([{ tokenId: "1", owner: holder }]);
        const entered = deferred<void>();
        const release = deferred<void>();
        const readHeader = f.header.getMockImplementation()!;
        f.header.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            return readHeader();
        });
        const owner = f.owner(vi.fn());
        const old = owner.process(claim, 1, retry);
        await entered.promise;
        f.expire();
        const next = f.claim(Step.Ownership, "replacement");
        release.resolve();
        expect(await old).toBe(OWNERSHIP_PASS.Waiting);
        expect(f.balance()).toEqual([]);
        expect(f.steps.getStep(f.runId, Step.Ownership)?.leaseOwner).toBe(
            "replacement",
        );
        expect(await owner.process(next, 1, retry)).toBe(
            OWNERSHIP_PASS.Settled,
        );
        expect(f.balance()).toHaveLength(1);
    });

    it("rejects equal-sized task sets with substituted membership at the metadata handoff", async () => {
        const f = fixture();
        f.claim(Step.Enumeration);
        await expect(
            f.enumerate("first", async ({ pages }) => {
                pages.saveTokens({
                    checked: 2,
                    total: 2,
                    tokens: [{ tokenId: "1" }, { tokenId: "2" }],
                });
                db.prepare(
                    "UPDATE bootstrap_ownership_snapshot_tasks SET token_id=? WHERE run_id=? AND token_id=?",
                ).run("3", f.runId, "2");
            }),
        ).rejects.toBeInstanceOf(BootstrapInventoryMismatch);
        expect(f.steps.getStep(f.runId, Step.Metadata)?.status).toBe(
            Status.Pending,
        );
        expect(f.storage.getMetadataTaskCounts(f.runId).total).toBe(0);
    });

    it("verifies the live header before publishing reused holders and blocks an orphaned anchor", async () => {
        const f = fixture();
        const claim = await f.seed([{ tokenId: "1", owner: holder }]);
        f.header.mockResolvedValueOnce({
            number: anchor.anchorBlock,
            hash: replacementHash,
            parentHash: replacementHash,
            timestamp: anchor.anchorTimestamp,
            transactions: [],
        });
        const reads = vi.fn<BootstrapTokenOwnershipPort["readOwner"]>();
        expect(await f.owner(reads).process(claim, 1, retry)).toBe(
            OWNERSHIP_PASS.Settled,
        );
        expect(reads).not.toHaveBeenCalled();
        expect(f.header).toHaveBeenCalledExactlyOnceWith(anchor.anchorBlock, {
            fresh: true,
        });
        expect(f.balance()).toEqual([]);
        expect(f.runs.getRun(f.runId)?.status).toBe(Run.Failed);
    });
    it.each(["terminal", "missing balance", "mismatched identity"])(
        "blocks catch-up on %s ownership evidence",
        async (kind) => {
            const f = fixture();
            const claim = await f.seed([{ tokenId: "1" }]);
            if (kind !== "terminal") {
                f.storage.markOwnershipTaskSucceeded({
                    runId: f.runId,
                    tokenId: "1",
                    owner: holder,
                    attempts: 1,
                });
                if (kind === "missing balance")
                    db.prepare(
                        "DELETE FROM nft_balance_snapshots WHERE run_id=?",
                    ).run(f.runId);
                else
                    db.prepare(
                        "UPDATE bootstrap_ownership_snapshot_tasks SET anchor_block_hash=? WHERE run_id=?",
                    ).run(replacementHash, f.runId);
            }
            await f
                .owner(async () => null)
                .process(claim, 2, { ...retry, maxAttempts: 1 });
            expect(f.runs.getRun(f.runId)?.status).toBe(Run.Failed);
            expect(f.steps.getStep(f.runId, Step.Backfill)?.status).toBe(
                Status.Pending,
            );
            expect(f.balance()).toEqual([]);
        },
    );
});
