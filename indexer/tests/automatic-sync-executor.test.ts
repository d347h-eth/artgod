import { retainCanonicalCheckFixture } from "./helpers/reorg-recovery-fixture.js";
import { RpcWorkScope } from "../src/infra/rpc/work-scope.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { COLLECTION_STATUS } from "@artgod/shared/types";
import {
    AutomaticSyncExecutor,
    AUTOMATIC_SYNC_POLICY,
    startAutomaticSyncLoop,
} from "../src/application/automatic-sync-executor.js";
import {
    BackfillExecutionGate,
    BACKFILL_EXECUTION_MODE,
} from "../src/application/backfill-execution.js";
import {
    SyncGapScheduler,
    SYNC_GAP_POLICY,
} from "../src/application/sync-gap-scheduler.js";
import { buildSyncFollowUps } from "../src/application/sync-range-processing.js";
import { REORG_RECOVERY_PHASE } from "../src/domain/reorg-recovery.js";
import { ChainSyncConflict } from "../src/domain/chain-sync.js";
import { SYNC_WORK_COMPLETION } from "../src/domain/sync-work.js";
import { BACKFILL_ORDER_MAINTENANCE_POLICY } from "../src/domain/sync-jobs.js";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { loadTestEnv } from "./helpers/test-env.js";
import {
    insertCollection,
    emptyOnChainData,
    selectBalanceOwners,
    transferFixture,
} from "./helpers/ownership-fixture.js";
import {
    syncBlockFixture,
    FINALIZED_SYNC_CHECK_POLICY,
} from "./helpers/chain-fixture.js";
import {
    RecoveryRpc,
    reorgRecoveryServices,
    seedRecoveryHistory,
    pendingRecoveryRange,
    canonicalRecoveryBlock,
    REORG_FIXTURE as F,
} from "./helpers/reorg-recovery-fixture.js";

describe("direct automatic sync execution", () => {
    loadTestEnv();
    let now: number;
    let dbPath: string;
    beforeEach(async () => {
        dbPath = await createTempDbPath();
        setDbPath(dbPath);
        await createMigrationRunner().runMigrations();
        now = 1000;
    });

    function services(rpc = new RecoveryRpc(200)) {
        return reorgRecoveryServices(rpc, {
            now: () => now,
            retryDelayMs: 100,
        });
    }
    function scanner(s: ReturnType<typeof services>) {
        return new SyncGapScheduler(s.registry, s.gaps, {
            chainId: 1,
            batchSize: 2,
            now: () => now,
        });
    }
    function retain(
        s: ReturnType<typeof services>,
        collectionId: number,
        fromBlock: number,
        toBlock: number,
    ) {
        // These isolated repair fixtures have an already-covered newer tail.
        cover(collectionId, toBlock + 1, F.Head - 1);
        s.gaps.saveProgress({
            chainId: 1,
            collectionId,
            expected: s.gaps.getProgress(1, collectionId),
            progress: {
                anchorBlock: 100,
                cursorBlock: fromBlock - 1,
                lastHeadCheckAt: now,
                pending: {
                    repairId: `repair:${collectionId}`,
                    fromBlock,
                    toBlock,
                    retryAt: now,
                },
            },
        });
    }

    function cover(
        collectionId: number,
        from: number,
        to: number,
        missing: number[] = [],
    ) {
        const skip = new Set(missing);
        const insert = db.prepare(
            "INSERT OR IGNORE INTO collection_sync_blocks(chain_id,collection_id,block_number) VALUES(1,?,?)",
        );
        db.writeTransaction(() => {
            for (let n = from; n <= to; n++)
                if (!skip.has(n)) insert.run(collectionId, n);
        })();
    }

    it("hands a mature stored orphan to durable recovery and resumes older gaps after restart", async () => {
        const rpc = new RecoveryRpc(F.Fork, 200);
        let s = services(rpc);
        const f = seedRecoveryHistory();
        cover(f.collectionId, F.Orphan + 1, 200);
        db.prepare(
            "DELETE FROM collection_sync_blocks WHERE chain_id=1 AND collection_id=? AND block_number<=?",
        ).run(f.collectionId, F.Orphan);
        retain(s, f.collectionId, F.Fork, F.Orphan);
        expect(s.checks.hasPending(1, now)).toBe(false);
        expect(await s.executor.runDue()).toBe(false);
        expect(
            s.checks.nextDue({ chainId: 1, now, upperBound: 200 }),
        ).toMatchObject({
            blockNumber: F.Orphan,
            blockHash: syncBlockFixture(F.Orphan).hash,
        });
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toMatchObject({
            fromBlock: F.Fork,
            toBlock: F.Orphan,
        });
        expect(
            db.prepare("SELECT COUNT(*) count FROM queue_outbox").get(),
        ).toEqual({ count: 0 });

        db.raw.close();
        setDbPath(dbPath);
        s = services(rpc);
        expect(await s.recovery.checkDue()).toBe(true);
        expect(s.recoveries.getRecovery(1)?.phase).toBe(
            REORG_RECOVERY_PHASE.Resync,
        );
        expect(selectBalanceOwners(1, f.collectionId, "1")).toEqual([
            { owner: F.Owner, amount: "1" },
        ]);
        let passes = 0;
        while (s.recoveries.getRecovery(1) && passes++ < 100)
            expect(await s.executor.runDue()).toBe(true);
        expect(s.recoveries.getRecovery(1)).toBeNull();
        now += 101;
        for (let pass = 0; pass < 10; pass++)
            if (!(await s.executor.runDue())) break;
        expect(s.storage.getBlockHash(1, F.Orphan)).toBe(
            canonicalRecoveryBlock(F.Orphan).hash,
        );
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                F.Anchor,
                F.Orphan,
            ),
        ).toBe(F.Orphan - F.Anchor + 1);
    });

    it("recovers a competing stored fork during retained resync through polling after restart", async () => {
        const rpc = new RecoveryRpc();
        let s = services(rpc);
        const f = seedRecoveryHistory();
        retain(s, f.collectionId, 101, 102);
        retainCanonicalCheckFixture(s.storage, F.Orphan);
        expect(await s.recovery.checkDue()).toBe(true);
        const previous = pendingRecoveryRange();

        // Another acquisition saves its fork after rollback at the new revision.
        s.storage.persistSyncResult({
            checkpoint: s.storage.captureSyncCheckpoint(1),
            canonicalCheck: FINALIZED_SYNC_CHECK_POLICY,
            blocks: [syncBlockFixture(F.Orphan)],
            data: emptyOnChainData(),
            collections: [s.registry.getCollection(1, f.collectionId)!],
        });
        expect(await s.executor.runDue()).toBe(false);
        expect(pendingRecoveryRange()).toEqual(previous);
        expect(
            s.checks.nextDue({ chainId: 1, now, upperBound: F.Head }),
        ).toMatchObject({ blockNumber: F.Orphan });

        db.raw.close();
        setDbPath(dbPath);
        s = services(rpc);
        now += 101;
        await s.recovery.resumeDue();
        expect(await s.recovery.checkDue()).toBe(true);
        expect(s.storage.captureSyncCheckpoint(1).revision).toBe(2);
        expect(pendingRecoveryRange()).toMatchObject({
            fromBlock: previous.fromBlock,
            revision: 2,
        });
        expect(pendingRecoveryRange().recoveryId).not.toBe(previous.recoveryId);

        for (let pass = 0; pass < 4 && s.recoveries.getRecovery(1); pass++)
            expect(await s.executor.runDue()).toBe(true);
        expect(s.recoveries.getRecovery(1)).toBeNull();
        now += 101;
        for (let pass = 0; pass < 4; pass++)
            if (!(await s.executor.runDue())) break;
        expect(s.storage.getBlockHash(1, F.Orphan)).toBe(
            canonicalRecoveryBlock(F.Orphan).hash,
        );
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                F.Anchor,
                F.Orphan,
            ),
        ).toBe(F.Orphan - F.Anchor + 1);
    });

    it("keeps acquisition pending when conflict verification cannot be retained", async () => {
        const rpc = new RecoveryRpc(F.Fork, 200),
            s = services(rpc),
            f = seedRecoveryHistory();
        cover(f.collectionId, F.Orphan + 1, 200);
        db.prepare(
            "DELETE FROM collection_sync_blocks WHERE chain_id=1 AND collection_id=? AND block_number<=?",
        ).run(f.collectionId, F.Orphan);
        retain(s, f.collectionId, F.Fork, F.Orphan);
        db.exec(
            "CREATE TEMP TRIGGER fail_conflict_check BEFORE UPDATE OF canonical_check_pending ON blocks WHEN NEW.canonical_check_pending=1 BEGIN SELECT RAISE(ABORT,'verification unavailable'); END;",
        );
        expect(await s.executor.runDue()).toBe(false);
        expect(s.checks.hasPending(1, now)).toBe(false);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending?.toBlock).toBe(
            F.Orphan,
        );
        expect(s.storage.getBlockHash(1, F.Orphan)).toBe(
            syncBlockFixture(F.Orphan).hash,
        );
        db.exec("DROP TRIGGER fail_conflict_check;");
        now += 101;
        expect(await s.executor.runDue()).toBe(false);
        expect(s.checks.hasPending(1, now)).toBe(true);
    });

    it("does not rearm verification for ordinary acquisition fencing errors", async () => {
        const s = services(new RecoveryRpc(200)),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        const retainCheck = vi.spyOn(s.checks, "retain");
        vi.spyOn(s.commit, "commitSyncRange").mockImplementationOnce(() => {
            throw new ChainSyncConflict("Acquisition revision changed");
        });
        expect(await s.executor.runDue()).toBe(false);
        expect(retainCheck).not.toHaveBeenCalled();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending?.toBlock).toBe(
            102,
        );
    });

    it("removes covered suffixes before fetching while retaining every older missing block", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        const logs = vi.spyOn(rpc, "getLogs");
        cover(f.collectionId, 100, 106, [101, 102]);
        retain(s, f.collectionId, 101, 106);
        await s.executor.runDue();
        expect(logs).not.toHaveBeenCalled();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toMatchObject({
            fromBlock: 101,
            toBlock: 104,
        });
        await s.executor.runDue();
        expect(logs).not.toHaveBeenCalled();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toMatchObject({
            fromBlock: 101,
            toBlock: 102,
        });
        await s.executor.runDue();
        expect(logs).toHaveBeenCalled();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toBeNull();
    });

    it("fetches only the newest still-missing part of a partially covered batch", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        cover(f.collectionId, 100, 106, [101, 102, 105]);
        retain(s, f.collectionId, 101, 106);
        const logs = vi.spyOn(rpc, "getLogs");
        await s.executor.runDue();
        expect(
            logs.mock.calls.every(
                ([range]) => range.fromBlock === 105 && range.toBlock === 105,
            ),
        ).toBe(true);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toMatchObject({
            fromBlock: 101,
            toBlock: 104,
        });
    });

    it.each([null, 0])(
        "fills newer holes despite 16 no-pending anchors above RPC HEAD (check time=%s)",
        async (lastHeadCheckAt) => {
            now = 2 * SYNC_GAP_POLICY.HeadRecheckIntervalMs;
            const rpc = new RecoveryRpc(300);
            vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(201);
            const s = reorgRecoveryServices(rpc, { now: () => now });
            const blocked = Array.from(
                { length: SYNC_GAP_POLICY.CollectionsPerPass },
                (_, n) =>
                    insertCollection({
                        chainId: 1,
                        slug: `anchor-above-head-${n}`,
                        address: F.Owner,
                        anchorBlock: 300,
                    }),
            );
            for (const id of blocked)
                expect(
                    s.gaps.saveProgress({
                        chainId: 1,
                        collectionId: id,
                        expected: null,
                        progress: {
                            anchorBlock: 300,
                            cursorBlock: null,
                            pending: null,
                            lastHeadCheckAt,
                        },
                    }),
                ).toBe(true);
            const f = transferFixture();
            retain(s, f.collectionId, 101, 102);
            const expected = s.gaps.getProgress(1, f.collectionId)!;
            expect(
                s.gaps.saveProgress({
                    chainId: 1,
                    collectionId: f.collectionId,
                    expected,
                    progress: {
                        ...expected,
                        lastHeadCheckAt,
                        pending: {
                            ...expected.pending!,
                            retryAt: now + AUTOMATIC_SYNC_POLICY.RetryDelayMs,
                        },
                    },
                }),
            ).toBe(true);
            cover(f.collectionId, 103, 200, [199, 200]);
            const detector = scanner(s);
            const checkedAt = now;
            // The bounded startup check visits the above-head page first.
            await s.executor.runDue();
            for (let pass = 0; pass < 6; pass++) {
                await detector.scan(200);
                await s.executor.runDue();
                expect(
                    s.storage.countCollectionSyncedBlocksInRange(
                        1,
                        f.collectionId,
                        199,
                        200,
                    ),
                ).toBe(2);
                expect(
                    s.gaps.getProgress(1, f.collectionId)?.lastHeadCheckAt,
                ).toBeGreaterThanOrEqual(checkedAt);
                for (const id of blocked)
                    expect(s.gaps.getProgress(1, id)).toEqual({
                        anchorBlock: 300,
                        cursorBlock: null,
                        pending: null,
                        lastHeadCheckAt,
                    });
                now += AUTOMATIC_SYNC_POLICY.PollMs;
            }
        },
    );

    it("finishes the running range before checking HEAD and replacing older progress", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(201);
        retain(s, f.collectionId, 101, 102);
        cover(f.collectionId, 103, 200);
        const old = s.gaps.getProgress(1, f.collectionId)!.pending;
        const entered = Promise.withResolvers<void>(),
            release = Promise.withResolvers<void>();
        let held = false;
        rpc.beforeLogs = async (filter) => {
            if (filter.fromBlock !== 101 || held) return;
            held = true;
            entered.resolve();
            await release.promise;
        };
        const running = s.executor.runDue();
        await entered.promise;
        db.prepare(
            "DELETE FROM collection_sync_blocks WHERE chain_id=1 AND collection_id=? AND block_number IN (199,200)",
        ).run(f.collectionId);
        now += SYNC_GAP_POLICY.HeadRecheckIntervalMs;
        await scanner(s).scan(200);
        expect(s.executor.runDue()).toBe(running);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toEqual(old);
        release.resolve();
        await running;
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                101,
                102,
            ),
        ).toBe(2);
        expect(s.gaps.getProgress(1, f.collectionId)?.lastHeadCheckAt).toBe(
            1000,
        );
        await s.executor.runDue();
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                199,
                200,
            ),
        ).toBe(2);
        expect(s.gaps.getProgress(1, f.collectionId)?.lastHeadCheckAt).toBe(
            now,
        );
        expect(s.gaps.getProgress(1, f.collectionId)?.cursorBlock).toBe(198);
    });

    it("repairs a downtime hole before older saved work without waiting 30 minutes", async () => {
        const rpc = new RecoveryRpc(300, 201),
            s = services(rpc),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        cover(f.collectionId, 103, 200, [199, 200]);
        const prior = s.gaps.getProgress(1, f.collectionId)!;
        now += 60_000;
        await s.executor.runDue();
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                199,
                200,
            ),
        ).toBe(2);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                101,
                102,
            ),
        ).toBe(0);
        expect(s.gaps.getProgress(1, f.collectionId)?.lastHeadCheckAt).toBe(
            now,
        );
        expect(prior.lastHeadCheckAt).toBe(1000);
    });

    it("repairs a newly eligible hole before older work without waiting for the broader timer", async () => {
        const rpc = new RecoveryRpc(300, 201),
            s = services(rpc),
            f = transferFixture();
        const head = vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(201);
        retain(s, f.collectionId, 101, 106);
        cover(f.collectionId, 107, 200);
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending?.toBlock).toBe(
            104,
        );
        const lookup = vi.spyOn(s.gaps, "findNewestGap");
        cover(f.collectionId, 201, 203, [202]);
        head.mockResolvedValue(204);
        now += 1000;
        await s.executor.runDue();
        expect(lookup).toHaveBeenCalledWith(
            1,
            f.collectionId,
            { fromBlock: 201, toBlock: 203 },
            2,
        );
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                202,
                202,
            ),
        ).toBe(1);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                101,
                104,
            ),
        ).toBe(0);
        expect(s.gaps.getProgress(1, f.collectionId)?.lastHeadCheckAt).toBe(
            1000,
        );
    });

    it("finishes incremental check pages before fetching older work when a later collection has the newer hole", async () => {
        const rpc = new RecoveryRpc(300, 201),
            s = services(rpc);
        const head = vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(201);
        const ids = Array.from(
            { length: SYNC_GAP_POLICY.CollectionsPerPass + 1 },
            (_, index) =>
                insertCollection({
                    chainId: 1,
                    slug: `incremental-${index}`,
                    address: F.Owner,
                    anchorBlock: 100,
                }),
        );
        for (const id of ids) {
            retain(s, id, 101, 110);
            cover(id, 111, 200);
        }
        await s.executor.runDue();
        await s.executor.runDue();
        const last = ids.at(-1)!;
        expect(s.gaps.getProgress(1, last)?.pending?.toBlock).toBe(110);
        for (const id of ids) cover(id, 201, 203, id === last ? [202] : []);
        head.mockResolvedValue(204);
        now += 1000;
        const reads = rpc.logReads;
        await s.executor.runDue();
        expect(rpc.logReads).toBe(reads);
        expect(s.gaps.getProgress(1, last)?.pending?.toBlock).toBe(110);
        await s.executor.runDue();
        expect(
            s.storage.countCollectionSyncedBlocksInRange(1, last, 202, 202),
        ).toBe(1);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(1, last, 109, 110),
        ).toBe(0);
    });

    it("finishes all resume-check pages before spending RPC on older pending ranges", async () => {
        const rpc = new RecoveryRpc(300, 201),
            s = services(rpc);
        const ids = Array.from(
            { length: SYNC_GAP_POLICY.CollectionsPerPass + 1 },
            (_, index) => {
                const id = insertCollection({
                    chainId: 1,
                    slug: `resume-page-${index}`,
                    address: `0x${String(index + 1).padStart(40, "0")}`,
                    anchorBlock: 100,
                });
                retain(s, id, 101, 102);
                cover(
                    id,
                    103,
                    200,
                    index === SYNC_GAP_POLICY.CollectionsPerPass
                        ? [199, 200]
                        : [],
                );
                return id;
            },
        );
        const logs = vi.spyOn(rpc, "getLogs");
        expect(await s.executor.runDue()).toBe(true);
        expect(logs).not.toHaveBeenCalled();
        expect(await s.executor.runDue()).toBe(true);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                ids.at(-1)!,
                199,
                200,
            ),
        ).toBe(2);
        for (const id of ids)
            expect(
                s.storage.countCollectionSyncedBlocksInRange(1, id, 101, 102),
            ).toBe(0);
    });

    it("checks HEAD and selects replacement work after waiting for another backfill", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(201);
        retain(s, f.collectionId, 101, 102);
        cover(f.collectionId, 103, 200, [199, 200]);
        const gate = new BackfillExecutionGate(),
            release = Promise.withResolvers<void>();
        const holder = gate.run(
            BACKFILL_EXECUTION_MODE.SerializedCurrentState,
            () => release.promise,
        );
        const head = vi.spyOn(rpc, "getBlockNumber");
        const executor = new AutomaticSyncExecutor({
            reorgDepth: 1,
            rpc,
            storage: s.storage,
            commit: s.commit,
            canonicalChecks: s.checks,
            gaps: s.gaps,
            gapWorkEnabled: true,
            workScope: new RpcWorkScope(),
            gapScheduler: scanner(s),
            recoveries: s.recoveries,
            collectionsPort: s.registry,
            collectionExtensions: { getInstall: () => null },
            chainId: 1,
            bidderIndex: { isActive: () => false, shouldEmit: () => false },
            wethAddress: F.Weth,
            batchSize: 2,
            gate,
            now: () => now,
        });
        const waiting = executor.runDue();
        await Promise.resolve();
        expect(head).not.toHaveBeenCalled();
        now += SYNC_GAP_POLICY.HeadRecheckIntervalMs;
        release.resolve();
        await holder;
        await waiting;
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                101,
                102,
            ),
        ).toBe(0);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                199,
                200,
            ),
        ).toBe(2);
        expect(head).toHaveBeenCalledTimes(2);
    });

    it("does no RPC polling when idle and executes at most one bounded range per pass", async () => {
        const rpc = new RecoveryRpc(200),
            head = vi.spyOn(rpc, "getBlockNumber"),
            s = services(rpc);
        await s.executor.runDue();
        expect(head).not.toHaveBeenCalled();
        const first = insertCollection({
            chainId: 1,
            slug: "first",
            address: F.Owner,
            anchorBlock: 100,
        });
        const second = insertCollection({
            chainId: 1,
            slug: "second",
            address: F.OrphanOwner,
            anchorBlock: 100,
        });
        retain(s, first, 101, 102);
        retain(s, second, 103, 104);
        await s.executor.runDue();
        expect(
            s.storage.countCollectionSyncedBlocksInRange(1, first, 101, 102),
        ).toBe(0);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(1, second, 103, 104),
        ).toBe(2);
        expect(s.gaps.getProgress(1, first)?.pending).not.toBeNull();
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, first)?.pending).toBeNull();
        expect(head).toHaveBeenCalledTimes(4);
    });

    it("holds older history while the newest batch awaits retry", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc);
        const first = insertCollection({
                chainId: 1,
                slug: "bad",
                address: F.Owner,
                anchorBlock: 100,
            }),
            second = insertCollection({
                chainId: 1,
                slug: "good",
                address: F.OrphanOwner,
                anchorBlock: 100,
            });
        cover(first, 100, 200, [105, 106]);
        cover(second, 100, 200, [101, 102]);
        retain(s, first, 105, 106);
        retain(s, second, 101, 102);
        vi.spyOn(rpc, "getLogs").mockRejectedValueOnce(
            new Error("provider unavailable"),
        );
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, first)?.pending?.retryAt).toBe(1100);
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, second)?.pending).not.toBeNull();
        expect(s.gaps.getProgress(1, first)?.pending).not.toBeNull();
        now += 100;
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, first)?.pending).toBeNull();
        expect(s.gaps.getProgress(1, second)?.pending).not.toBeNull();
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, second)?.pending).toBeNull();
    });

    it("processes ready peers at the newest height while another peer awaits retry", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc);
        const retrying = insertCollection({
            chainId: 1,
            slug: "retrying-peer",
            address: F.Owner,
            anchorBlock: 100,
        });
        const ready = insertCollection({
            chainId: 1,
            slug: "ready-peer",
            address: F.OrphanOwner,
            anchorBlock: 100,
        });
        const older = insertCollection({
            chainId: 1,
            slug: "older-peer",
            address: F.Weth,
            anchorBlock: 100,
        });
        retain(s, retrying, 105, 106);
        retain(s, ready, 105, 106);
        retain(s, older, 101, 102);
        const repair = s.gaps
            .listDueRepairsAtNewestPendingHeight({
                upperBound: Number.MAX_SAFE_INTEGER,
                chainId: 1,
                now,
                limit: 16,
            })
            .find((r) => r.collectionId === retrying)!;
        s.gaps.deferRetry(1, repair, now + 100);
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, ready)?.pending).toBeNull();
        expect(s.gaps.getProgress(1, retrying)?.pending).not.toBeNull();
        expect(s.gaps.getProgress(1, older)?.pending).not.toBeNull();
    });

    it("reselects a newer collection range that appears while waiting for another backfill", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        const gate = new BackfillExecutionGate(),
            release = Promise.withResolvers<void>();
        const holder = gate.run(
            BACKFILL_EXECUTION_MODE.SerializedCurrentState,
            () => release.promise,
        );
        const executor = new AutomaticSyncExecutor({
            reorgDepth: 1,
            rpc,
            storage: s.storage,
            commit: s.commit,
            canonicalChecks: s.checks,
            gaps: s.gaps,
            gapWorkEnabled: true,
            workScope: new RpcWorkScope(),
            gapScheduler: scanner(s),
            recoveries: s.recoveries,
            collectionsPort: s.registry,
            collectionExtensions: { getInstall: () => null },
            chainId: 1,
            bidderIndex: { isActive: () => false, shouldEmit: () => false },
            wethAddress: F.Weth,
            batchSize: 2,
            gate,
            now: () => now,
        });
        const waiting = executor.runDue();
        await Promise.resolve();
        const newer = insertCollection({
            chainId: 1,
            slug: "new-range-while-waiting",
            address: F.Owner,
            anchorBlock: 100,
        });
        retain(s, newer, 105, 106);
        release.resolve();
        await holder;
        await waiting;
        expect(s.gaps.getProgress(1, newer)?.pending).toBeNull();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).not.toBeNull();
    });

    it("coalesces polling and drains admitted work before shutdown", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        const entered = Promise.withResolvers<void>(),
            release = Promise.withResolvers<void>();
        rpc.beforeLogs = async () => {
            entered.resolve();
            await release.promise;
        };
        const first = s.executor.runDue();
        expect(s.executor.runDue()).toBe(first);
        await entered.promise;
        const stop = startAutomaticSyncLoop(s.executor, 10);
        let stopped = false;
        const stopping = stop().then(() => {
            stopped = true;
        });
        await Promise.resolve();
        expect(stopped).toBe(false);
        release.resolve();
        await stopping;
        expect(stopped).toBe(true);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toBeNull();
        const reads = rpc.logReads;
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(rpc.logReads).toBe(reads);
    });

    it.each(["pause", "anchor", "purge"])(
        "rejects all writes when a gap member changes by %s during RPC",
        async (change) => {
            const rpc = new RecoveryRpc(200),
                s = services(rpc),
                f = transferFixture();
            retain(s, f.collectionId, 101, 102);
            let changed = false;
            rpc.beforeLogs = async () => {
                if (changed) return;
                changed = true;
                if (change === "pause")
                    db.prepare(
                        "UPDATE collections SET status = ? WHERE collection_id = ?",
                    ).run(COLLECTION_STATUS.Paused, f.collectionId);
                if (change === "anchor")
                    db.prepare(
                        "UPDATE collections SET bootstrap_anchor_block = 101 WHERE collection_id = ?",
                    ).run(f.collectionId);
                if (change === "purge")
                    db.prepare(
                        "DELETE FROM collections WHERE collection_id = ?",
                    ).run(f.collectionId);
            };
            await s.executor.runDue();
            expect(
                s.storage.countCollectionSyncedBlocksInRange(
                    1,
                    f.collectionId,
                    101,
                    102,
                ),
            ).toBe(0);
            expect(
                db.prepare("SELECT COUNT(*) AS count FROM queue_outbox").get(),
            ).toEqual({ count: 0 });
            expect(s.storage.getBlockHash(1, 101)).toBeNull();
        },
    );

    it("reloads gap eligibility after waiting for the current-state gate", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        const gate = new BackfillExecutionGate(),
            release = Promise.withResolvers<void>();
        const holder = gate.run(
            BACKFILL_EXECUTION_MODE.SerializedCurrentState,
            () => release.promise,
        );
        const executor = new AutomaticSyncExecutor({
            reorgDepth: 1,
            rpc,
            storage: s.storage,
            commit: s.commit,
            canonicalChecks: s.checks,
            gaps: s.gaps,
            gapWorkEnabled: true,
            workScope: new RpcWorkScope(),
            gapScheduler: scanner(s),
            recoveries: s.recoveries,
            collectionsPort: s.registry,
            collectionExtensions: { getInstall: () => null },
            chainId: 1,
            bidderIndex: { isActive: () => false, shouldEmit: () => false },
            wethAddress: F.Weth,
            batchSize: 2,
            gate,
            now: () => now,
        });
        const running = executor.runDue();
        await Promise.resolve();
        db.prepare(
            "UPDATE collections SET status = ? WHERE collection_id = ?",
        ).run(COLLECTION_STATUS.Paused, f.collectionId);
        release.resolve();
        await holder;
        await running;
        expect(rpc.logReads).toBe(0);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).not.toBeNull();
    });

    it("rolls back facts, balance, coverage and required publications when advancing gap progress fails", () => {
        const s = services(),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        const repair = s.gaps.listDueRepairsAtNewestPendingHeight({
            upperBound: Number.MAX_SAFE_INTEGER,
            chainId: 1,
            now,
            limit: 1,
        })[0];
        const data = emptyOnChainData();
        data.collectionScoped.nftTransferEvents.push(
            f.transfer(102, 1, F.Owner, F.OrphanOwner),
        );
        const result = {
            canonicalCheck: FINALIZED_SYNC_CHECK_POLICY,
            checkpoint: s.storage.captureSyncCheckpoint(1),
            blocks: [101, 102].map(syncBlockFixture),
            data,
            collections: [s.registry.getCollection(1, f.collectionId)!],
        };
        const followUps = buildSyncFollowUps(
            1,
            result.collections,
            { fromBlock: 101, toBlock: 102 },
            [
                {
                    fanoutId: repair.repairId,
                    sourceJobId: repair.repairId,
                    sourceKind: "fixture",
                },
            ],
            "backfill",
            data,
            BACKFILL_ORDER_MAINTENANCE_POLICY.CurrentState,
        );
        db.exec(
            "CREATE TEMP TRIGGER fail_gap_progress BEFORE UPDATE ON collection_sync_gap_scans WHEN NEW.pending_job_id IS NULL BEGIN SELECT RAISE(ABORT, 'progress unavailable'); END;",
        );
        expect(() =>
            s.commit.commitSyncRange({
                mode: "backfill",
                result,
                followUps,
                completion: {
                    kind: SYNC_WORK_COMPLETION.GapRepair,
                    batch: { fromBlock: 101, toBlock: 102, repairs: [repair] },
                    retryAt: now,
                },
            }),
        ).toThrow("progress unavailable");
        expect(selectBalanceOwners(1, f.collectionId, "1")).toEqual([]);
        expect(s.storage.getBlockHash(1, 101)).toBeNull();
        expect(s.gaps.getProgress(1, f.collectionId)?.pending?.repairId).toBe(
            repair.repairId,
        );
        expect(
            db.prepare("SELECT COUNT(*) AS count FROM queue_outbox").get(),
        ).toEqual({ count: 0 });
    });

    it("rolls back a shared acquisition after the second member's progress write fails", async () => {
        const s = services(),
            first = insertCollection({
                chainId: 1,
                slug: "first-member",
                address: F.Owner,
                anchorBlock: 100,
            }),
            second = insertCollection({
                chainId: 1,
                slug: "second-member",
                address: F.OrphanOwner,
                anchorBlock: 100,
            });
        retain(s, first, 101, 102);
        retain(s, second, 101, 102);
        db.exec(
            `CREATE TEMP TRIGGER fail_second_member BEFORE UPDATE ON collection_sync_gap_scans WHEN NEW.collection_id = ${second} AND NEW.pending_job_id IS NULL BEGIN SELECT RAISE(ABORT, 'member progress unavailable'); END;`,
        );
        await s.executor.runDue();
        for (const id of [first, second]) {
            expect(
                s.storage.countCollectionSyncedBlocksInRange(1, id, 101, 102),
            ).toBe(0);
            expect(s.gaps.getProgress(1, id)?.pending).toMatchObject({
                fromBlock: 101,
                toBlock: 102,
                retryAt: 1100,
            });
        }
        expect(
            db.prepare("SELECT COUNT(*) AS count FROM queue_outbox").get(),
        ).toEqual({ count: 0 });
        db.exec("DROP TRIGGER fail_second_member;");
        now += 100;
        await s.executor.runDue();
        for (const id of [first, second])
            expect(s.gaps.getProgress(1, id)?.pending).toBeNull();
    });

    it("does not complete a gap from an incomplete header result", () => {
        const s = services(),
            f = transferFixture();
        retain(s, f.collectionId, 101, 102);
        const repair = s.gaps.listDueRepairsAtNewestPendingHeight({
            upperBound: Number.MAX_SAFE_INTEGER,
            chainId: 1,
            now,
            limit: 1,
        })[0];
        expect(() =>
            s.commit.commitSyncRange({
                mode: "backfill",
                result: {
                    checkpoint: s.storage.captureSyncCheckpoint(1),
                    canonicalCheck: FINALIZED_SYNC_CHECK_POLICY,
                    blocks: [syncBlockFixture(102)],
                    data: emptyOnChainData(),
                    collections: [s.registry.getCollection(1, f.collectionId)!],
                },
                followUps: [],
                completion: {
                    kind: SYNC_WORK_COMPLETION.GapRepair,
                    batch: { fromBlock: 101, toBlock: 102, repairs: [repair] },
                    retryAt: now,
                },
            }),
        ).toThrow(ChainSyncConflict);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).not.toBeNull();
        expect(s.storage.getBlockHash(1, 102)).toBeNull();
    });

    it("keeps gap progress paused while disabled and still completes canonical reorg resync", async () => {
        const rpc = new RecoveryRpc();
        const s = reorgRecoveryServices(rpc, {
            now: () => now,
            gapWorkEnabled: false,
        });
        const f = seedRecoveryHistory();
        retain(s, f.collectionId, 101, 102);
        const pending = s.gaps.getProgress(1, f.collectionId);
        const head = vi.spyOn(rpc, "getBlockNumber");
        const logs = vi.spyOn(rpc, "getLogs");
        expect(await s.executor.runDue()).toBe(false);
        expect(head).not.toHaveBeenCalled();
        expect(logs).not.toHaveBeenCalled();
        expect(s.gaps.getProgress(1, f.collectionId)).toEqual(pending);

        await s.recovery.checkBlock(
            retainCanonicalCheckFixture(s.storage, F.Orphan),
        );
        expect(s.recoveries.getRecovery(1)?.phase).toBe(
            REORG_RECOVERY_PHASE.Resync,
        );
        await s.executor.runDue();
        await s.executor.runDue();
        expect(s.recoveries.getRecovery(1)).toBeNull();
        expect(s.storage.getBlockHash(1, F.Orphan)).toBe(
            canonicalRecoveryBlock(F.Orphan).hash,
        );
        expect(s.gaps.getProgress(1, f.collectionId)).toEqual(pending);
    });

    it("prioritizes retained resync and atomically rolls back acquisition if continuation storage fails", async () => {
        const s = services(new RecoveryRpc());
        const f = seedRecoveryHistory();
        await s.recovery.checkBlock(
            retainCanonicalCheckFixture(s.storage, F.Orphan),
        );
        const range = pendingRecoveryRange();
        retain(s, f.collectionId, 101, 102);
        db.exec(
            "CREATE TEMP TRIGGER fail_resync_progress BEFORE UPDATE ON chain_reorg_recoveries WHEN NEW.range_from > OLD.range_from BEGIN SELECT RAISE(ABORT, 'continuation unavailable'); END;",
        );
        await s.executor.runDue();
        expect(pendingRecoveryRange()).toEqual(range);
        expect(s.storage.getBlockHash(1, F.Orphan)).toBeNull();
        expect(
            db.prepare("SELECT COUNT(*) AS count FROM queue_outbox").get(),
        ).toEqual({ count: 0 });
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).not.toBeNull();
        db.exec("DROP TRIGGER fail_resync_progress;");
        now += 100;
        await s.executor.runDue();
        expect(pendingRecoveryRange()).toMatchObject({
            fromBlock: 107,
            toBlock: 107,
        });
    });

    it("rejects acquisition after an earlier mismatch replaces its recovery during RPC", async () => {
        const rpc = new RecoveryRpc(),
            s = services(rpc),
            f = seedRecoveryHistory();
        await s.recovery.checkBlock(
            retainCanonicalCheckFixture(s.storage, F.Orphan),
        );
        const old = pendingRecoveryRange();
        const original = rpc.getBlock.bind(rpc);
        let newer = false;
        rpc.getBlock = async (number) =>
            newer ? canonicalRecoveryBlock(number, 103) : original(number);
        rpc.beforeLogs = async () => {
            if (newer) return;
            newer = true;
            await s.recovery.checkBlock(
                retainCanonicalCheckFixture(s.storage, 104),
            );
        };
        await s.executor.runDue();
        expect(s.recoveries.getRecovery(1)).toMatchObject({
            phase: REORG_RECOVERY_PHASE.AwaitingAncestor,
            checkedBlock: 104,
            revision: 1,
        });
        expect(s.recoveries.getRecovery(1)!.recoveryId).not.toBe(
            old.recoveryId,
        );
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                f.collectionId,
                105,
                106,
            ),
        ).toBe(0);
        expect(
            db.prepare("SELECT COUNT(*) AS count FROM queue_outbox").get(),
        ).toEqual({ count: 0 });
    });

    it("retains gap intent above a temporarily shortened head without acquiring it", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc),
            f = transferFixture();
        retain(s, f.collectionId, 106, 107);
        vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(105);
        await s.executor.runDue();
        expect(rpc.logReads).toBe(0);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toMatchObject({
            fromBlock: 106,
            toBlock: 107,
        });
        await scanner(s).scan(105);
        expect(s.gaps.getProgress(1, f.collectionId)?.pending).toMatchObject({
            fromBlock: 106,
            toBlock: 107,
        });
    });
    it("leaves the recent tail to realtime and selects only eligible history", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc);
        const head = vi.spyOn(rpc, "getBlockNumber").mockResolvedValue(107);
        const recent = transferFixture().collectionId;
        cover(recent, 100, 110, [108, 109, 110]);
        retain(s, recent, 108, 110);
        const historical = insertCollection({
            chainId: 1,
            slug: "eligible-history",
            address: F.Owner,
            anchorBlock: 100,
        });
        cover(historical, 100, 110, [101, 102]);
        retain(s, historical, 101, 102);
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, recent)?.pending?.toBlock).toBe(110);
        expect(s.gaps.getProgress(1, historical)?.pending).toBeNull();
        expect(
            s.storage.countCollectionSyncedBlocksInRange(
                1,
                historical,
                101,
                102,
            ),
        ).toBe(2);
        head.mockResolvedValue(111);
        now += AUTOMATIC_SYNC_POLICY.PollMs;
        await s.executor.runDue();
        expect(s.gaps.getProgress(1, recent)?.pending).toMatchObject({
            fromBlock: 108,
            toBlock: 108,
        });
    });

    it("uses the configured 32-block boundary and includes the anchor only when mature", async () => {
        const rpc = new RecoveryRpc(200, 131);
        const head = vi.spyOn(rpc, "getBlockNumber");
        const s = reorgRecoveryServices(rpc, {
            now: () => now,
            reorgDepth: 32,
        });
        const id = insertCollection({
            chainId: 1,
            slug: "anchor-at-tail-boundary",
            address: F.Owner,
            anchorBlock: 100,
        });
        const logs = vi.spyOn(rpc, "getLogs");
        expect(await s.executor.runDue()).toBe(false);
        expect(s.gaps.getProgress(1, id)).toBeNull();
        expect(logs).not.toHaveBeenCalled();
        now += AUTOMATIC_SYNC_POLICY.PollMs;
        head.mockResolvedValue(132);
        expect(await s.executor.runDue()).toBe(true);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(1, id, 100, 100),
        ).toBe(1);
        expect(
            s.storage.countCollectionSyncedBlocksInRange(1, id, 101, 132),
        ).toBe(0);
        expect(s.checks.hasPending(1, now)).toBe(false);
    });

    it.each([0, 10, 31, 32])(
        "does no historical fetching before a positive history boundary at HEAD=%s",
        async (head) => {
            const rpc = new RecoveryRpc(200, head);
            const s = reorgRecoveryServices(rpc, {
                now: () => now,
                reorgDepth: 32,
            });
            insertCollection({
                chainId: 1,
                slug: "young-chain",
                address: F.Owner,
                anchorBlock: 1,
            });
            const logs = vi.spyOn(rpc, "getLogs");
            expect(await s.executor.runDue()).toBe(false);
            expect(logs).not.toHaveBeenCalled();
        },
    );

    it("reconsiders global priority after trimming a full page of covered suffixes", async () => {
        const rpc = new RecoveryRpc(200),
            s = services(rpc);
        const logs = vi.spyOn(rpc, "getLogs");
        const older: number[] = [];
        for (
            let index = 0;
            index < SYNC_GAP_POLICY.CollectionsPerPass + 1;
            index++
        ) {
            const id = insertCollection({
                chainId: 1,
                slug: `covered-suffix-${index}`,
                address: `0x${(index + 1).toString(16).padStart(40, "0")}`,
                anchorBlock: 100,
            });
            const last = index === SYNC_GAP_POLICY.CollectionsPerPass;
            cover(id, 100, 106, [last ? 106 : 105]);
            retain(s, id, last ? 106 : 105, 106);
            if (!last) older.push(id);
        }
        await s.executor.runDue();
        // Finish the second startup page before examining repair selection.
        await s.executor.runDue();
        expect(logs).not.toHaveBeenCalled();
        expect(
            older.every(
                (id) => s.gaps.getProgress(1, id)?.pending?.toBlock === 105,
            ),
        ).toBe(true);
        await s.executor.runDue();
        expect(logs).toHaveBeenCalled();
        expect(
            logs.mock.calls.every(
                ([filter]) =>
                    filter.fromBlock === 106 && filter.toBlock === 106,
            ),
        ).toBe(true);
        expect(
            older.every(
                (id) => s.gaps.getProgress(1, id)?.pending?.toBlock === 105,
            ),
        ).toBe(true);
        logs.mockClear();
        await s.executor.runDue();
        expect(logs).toHaveBeenCalled();
        expect(
            logs.mock.calls.every(
                ([filter]) =>
                    filter.fromBlock === 105 && filter.toBlock === 105,
            ),
        ).toBe(true);
        expect(older.every((id) => !s.gaps.getProgress(1, id)?.pending)).toBe(
            true,
        );
    });

    it("finds the globally newest range beyond the first 16 older rows and keeps membership bounded", () => {
        const s = services();
        const ids: number[] = [];
        db.writeTransaction(() => {
            for (let index = 0; index < 4096; index++) {
                const id = insertCollection({
                    chainId: 1,
                    slug: `pending-${index}`,
                    address: `0x${(index + 1).toString(16).padStart(40, "0")}`,
                    anchorBlock: 100,
                });
                retain(s, id, 108, 110);
                ids.push(id);
            }
        })();
        const newestId = ids.at(-1)!;
        retain(s, newestId, 199, 200);
        const newest = s.gaps.listDueRepairsAtNewestPendingHeight({
            upperBound: Number.MAX_SAFE_INTEGER,
            chainId: 1,
            now,
            limit: 16,
        });
        expect(newest.map((repair) => repair.collectionId)).toEqual([newestId]);
        s.gaps.deferRetry(1, newest[0], now + 100);
        expect(
            s.gaps.listDueRepairsAtNewestPendingHeight({
                upperBound: Number.MAX_SAFE_INTEGER,
                chainId: 1,
                now,
                limit: 16,
            }),
        ).toEqual([]);
        now += 100;
        expect(
            s.gaps
                .listDueRepairsAtNewestPendingHeight({
                    upperBound: Number.MAX_SAFE_INTEGER,
                    chainId: 1,
                    now,
                    limit: 16,
                })
                .map((repair) => repair.collectionId),
        ).toEqual([newestId]);
        db.prepare("UPDATE collections SET status=? WHERE collection_id=?").run(
            COLLECTION_STATUS.Paused,
            newestId,
        );
        expect(
            s.gaps
                .listDueRepairsAtNewestPendingHeight({
                    upperBound: Number.MAX_SAFE_INTEGER,
                    chainId: 1,
                    now,
                    limit: 16,
                })
                .map((repair) => repair.collectionId),
        ).toEqual(ids.slice(0, 16));
    });
});
