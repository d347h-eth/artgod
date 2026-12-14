import { ORDER_STATUS } from "../../../shared/market-data/orders.ts";
import assert from "node:assert/strict";
import { REORG_RECOVERY_PHASE } from "../../../indexer/src/domain/reorg-recovery.ts";
import { assertCanonicalAcquisition } from "./oracle.mjs";
import { assertCanonicalFillFacts } from "./fill-oracle.mjs";

/** Unsupported deep-fork endpoint: retain work, never invent an ancestor/rollback. */
export async function verifyRefusedProof({
    world,
    ledger,
    observe,
    eventually,
    closeSources,
    reorgDepth,
}) {
    await closeSources();
    const acquiredHead = 108;
    const replacementHead = 110;
    assert.equal(
        ledger.forkBlock,
        103,
        "This bounded refusal fixture declares its common prefix explicitly",
    );
    world.setPhase("refusal-retained-a");
    world.advanceHead(acquiredHead);
    let before;
    await eventually(
        () => {
            const state = observe();
            const acquired =
                state.coverage.filter(
                    (row) =>
                        row.block_number > ledger.anchorBlock &&
                        row.block_number <= acquiredHead,
                ).length ===
                    acquiredHead - ledger.anchorBlock &&
                state.canonicalChecks.every(
                    (row) => row.block_number > acquiredHead - reorgDepth + 1,
                ) &&
                state.recovery.length === 0;
            if (!acquired) return false;
            try {
                assertCanonicalAcquisition({
                    snapshot: state,
                    ledger,
                    branch: "A",
                    head: acquiredHead,
                });
                before = state;
                return true;
            } catch {
                return false;
            }
        },
        "actual A history acquisition and all mature A checks before the deep fork",
        120_000,
    );
    world.setPhase("refusal-requested-b");
    world.switchBranch("B", { head: replacementHead });
    let after;
    await eventually(
        () => {
            const state = observe();
            const recovery = state.recovery.find(
                (row) =>
                    row.phase === REORG_RECOVERY_PHASE.AwaitingAncestor &&
                    row.checked_block >= 107 &&
                    row.last_error &&
                    row.retry_at > Date.now(),
            );
            if (!recovery) return false;
            const from = recovery.checked_block - reorgDepth;
            const heights = Array.from(
                { length: reorgDepth + 1 },
                (_, index) => from + index,
            );
            if (
                !heights.every((number) =>
                    world.trace.some(
                        (entry) =>
                            entry.type === "read" &&
                            entry.phase === "refusal-requested-b" &&
                            entry.method === "eth_getBlockByNumber" &&
                            entry.blockNumber === number &&
                            entry.view.branch === "B",
                    ),
                )
            )
                return false;
            after = state;
            return true;
        },
        "actual complete bounded B proof attempt retained without a matching ancestor",
        120_000,
    );
    assert.equal(after.recovery.length, 1);
    const [recovery] = after.recovery;
    assert.equal(
        recovery.stored_hash,
        ledger.blockAt("A", recovery.checked_block).hash,
    );
    assert.equal(
        recovery.observed_hash,
        ledger.blockAt("B", recovery.checked_block).hash,
    );
    for (const row of after.headers.filter(
        (row) => row.block_number > acquiredHead,
    )) {
        const previous = after.headers.find(
            (prev) => prev.block_number === row.block_number - 1,
        );
        // A later, independently scheduled realtime block can arrive
        // before its predecessor. Check its exact wire identity either way.
        if (previous)
            assert.equal(
                row.parent_hash,
                previous.block_hash,
                "Refused ancestry cannot splice a new fork onto retained headers",
            );
        const expected = ledger.blockAt("B", row.block_number);
        assert.equal(row.block_hash, expected.hash);
        assert.equal(row.parent_hash, expected.parentHash);
    }
    const listing = after.orders.find(
        (row) => row.id === ledger.orders.listing.orderHash,
    );
    assert.equal(listing?.block_number, 104);
    assert.equal(listing.fillability_status, ORDER_STATUS.Filled);
    assert.deepEqual(
        after.orders.map((o) => o.id).sort(),
        Object.values(ledger.orders)
            .map((order) => order.orderHash)
            .sort(),
    );
    assert.equal(
        after.revision,
        before.revision,
        "Unproved ancestry cannot advance the chain revision",
    );
    assert.deepEqual(
        after.owners,
        before.owners,
        "Unsupported recovery cannot overwrite retained ownership",
    );
    assert.deepEqual(
        after.transfers.filter((row) => row.block_number <= acquiredHead),
        before.transfers,
        "Unsupported recovery cannot delete retained transfer facts",
    );
    assertCanonicalFillFacts({
        snapshot: after,
        ledger,
        branch: "A",
        head: acquiredHead,
    });
    // Activity projection runs independently of acquisition. A legitimate A
    // job may append history after the retained snapshot; existing facts must
    // survive the unsupported fork, without requiring those queues to stop.
    const retainedHistory = after.activities.filter(
        (row) => row.block_number <= acquiredHead,
    );
    for (const retained of before.activities) {
        const index = retainedHistory.findIndex(
            (row) => JSON.stringify(row) === JSON.stringify(retained),
        );
        assert.ok(
            index >= 0,
            "Unsupported recovery cannot delete retained history",
        );
        retainedHistory.splice(index, 1);
    }
    // Independent historical gap repair can add the anchor header after the
    // retained snapshot. Every previously known hash and parent must survive.
    const retainedHeaders = new Map(
        after.headers.map((row) => [row.block_number, row]),
    );
    for (const retained of before.headers)
        assert.deepEqual(
            retainedHeaders.get(retained.block_number),
            retained,
            "Unsupported recovery cannot replace or delete retained fork headers",
        );
    return {
        endpoint: "awaiting-verified-ancestor",
        requestedBranch: "B",
        retainedBranch: "A",
        acquiredHead,
        replacementHead,
        commonPrefix: ledger.forkBlock,
        before,
        after,
        pendingObligations: {
            recovery: after.recovery,
            canonicalChecks: after.canonicalChecks,
            validation: after.pendingDemand,
            maker: after.unfinishedMaker,
            outbox: after.pendingOutbox,
        },
    };
}
