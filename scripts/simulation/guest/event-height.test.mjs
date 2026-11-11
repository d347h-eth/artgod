import assert from "node:assert/strict";
import test from "node:test";
import { decodeEventLog, encodeFunctionData } from "viem";
import {
    ORDER_SOURCE_STATUS,
    ORDER_STATUS,
} from "../../../shared/market-data/orders.ts";
import {
    ERC721_ABI,
    ERC721_EVENT_NAME,
} from "../../../indexer/src/abi/index.ts";
import { createBaselineLedger } from "../world/ledger.mjs";
import { createSimulationWorld } from "../world/world.mjs";
import { CONTRACT_ABI } from "../world/wire.mjs";
import {
    assertEventHeightCompletion,
    assertPendingEventHeight,
    eventHeightWorldOptions,
} from "./event-height.mjs";

const epochSeconds = 1_800_000_000;
const ledger = createBaselineLedger({
    epochSeconds,
    eventHeightApproval: true,
});
const event = ledger.eventHeightApproval;
const orderId = ledger.orders.listing.orderHash;

test("the event-height world emits one real approval on a quiet, distinct B history", () => {
    const baseline = createBaselineLedger({ epochSeconds });
    const height = event.blockNumber;
    const block = ledger.blockAt(event.branch, height);
    assert.equal(block.logs.length, 1);
    const [log] = block.logs;
    assert.equal(log.address, ledger.addresses.nft);
    assert.equal(log.transactionHash, event.txHash);
    assert.equal(log.blockHash, event.blockHash);
    const decoded = decodeEventLog({ abi: ERC721_ABI, ...log });
    assert.equal(decoded.eventName, ERC721_EVENT_NAME.ApprovalForAll);
    assert.equal(decoded.args.owner.toLowerCase(), ledger.addresses.seller);
    assert.equal(decoded.args.operator.toLowerCase(), ledger.addresses.seaport);
    assert.equal(decoded.args.approved, true);
    assert.equal(
        block.parentHash,
        baseline.blockAt(event.branch, height - 1).hash,
    );
    assert.notEqual(block.hash, baseline.blockAt(event.branch, height).hash);
    assert.equal(
        ledger.blockAt(event.branch, height + 1).parentHash,
        block.hash,
    );
    assert.deepEqual(
        ledger.blockAt("A", height),
        baseline.blockAt("A", height),
    );
    assert.deepEqual(
        ledger.stateAt(event.branch, height),
        ledger.stateAt(event.branch, height - 1),
    );
});

test("order-local external errors are phase scoped and have a finite use count", async () => {
    const options = eventHeightWorldOptions({ maintenance: true });
    const script = options.scripts[0];
    const world = createSimulationWorld({
        ...options,
        epochSeconds,
        providers: {
            default: { branch: event.branch, head: event.blockNumber },
        },
        scripts: [{ ...script, uses: 2 }],
    });
    const read = () =>
        world.handleRpc("default", {
            jsonrpc: "2.0",
            id: 1,
            method: "eth_call",
            params: [
                {
                    to: ledger.addresses.nft,
                    data: encodeFunctionData({
                        abi: CONTRACT_ABI,
                        functionName: "ownerOf",
                        args: [1n],
                    }),
                },
                { blockHash: event.blockHash, requireCanonical: true },
            ],
        });
    try {
        const ownership = await read();
        world.setPhase(script.when.phase);
        await assert.rejects(read, script.fault);
        await assert.rejects(read, script.fault);
        assert.equal(await read(), ownership);
        assert.equal(world.snapshot().scripts[0].remainingUses, 0);
        assert.equal(
            world.trace.filter(
                (entry) =>
                    entry.type === "fault-injected" &&
                    entry.fault === script.id,
            ).length,
            2,
        );
    } finally {
        world.close();
    }
    for (const uses of [null, 0, 129, 1.5])
        assert.throws(
            () =>
                createSimulationWorld({
                    ...options,
                    scripts: [{ ...script, uses }],
                }),
            /script uses must be between 1 and 128/,
        );
});

function observation({ pending = false } = {}) {
    return {
        revision: 0,
        recovery: [],
        headers: [
            { block_number: event.blockNumber, block_hash: event.blockHash },
        ],
        coverage: [{ block_number: event.blockNumber }],
        orders: [
            {
                id: orderId,
                source_status: ORDER_SOURCE_STATUS.Active,
                fillability_status: ORDER_STATUS.Fillable,
                state_revision: 1,
            },
        ],
        validationProofs: [
            {
                order_id: orderId,
                revision: 1,
                generation: 3,
                pending: pending ? 1 : 0,
                minimum_block: pending ? event.blockNumber : null,
                required_at: 30_000,
                anchor_independent: 0,
                lease_version: 2,
                proof_revision: 1,
                proof_chain_revision: 0,
                proof_block: pending
                    ? event.blockNumber - 1
                    : event.blockNumber,
                proof_at: pending ? 20_000 : 40_000,
            },
        ],
    };
}

test("inline completion needs proof at H even when no per-order floor was retained", () => {
    const before = observation({ pending: true });
    const settled = observation();
    assert.equal(
        assertEventHeightCompletion(settled, before, orderId, event).proof
            .minimum_block,
        null,
    );
    for (const mutate of [
        (state) => {
            state.validationProofs[0].proof_block--;
        },
        (state) => {
            state.validationProofs[0].proof_at = 29_999;
        },
        (state) => {
            state.validationProofs[0].pending = 1;
        },
        (state) => {
            state.validationProofs[0].proof_revision--;
        },
        (state) => {
            state.revision++;
        },
        (state) => {
            state.coverage = [];
        },
        (state) => {
            state.headers[0].block_hash = ledger.blockAt(
                "A",
                event.blockNumber,
            ).hash;
        },
    ]) {
        const corrupted = structuredClone(settled);
        mutate(corrupted);
        assert.throws(() =>
            assertEventHeightCompletion(corrupted, before, orderId, event),
        );
    }
});

test("a pending H handoff survives a new lease with its original requirement", () => {
    const state = observation({ pending: true });
    const expected = structuredClone(
        assertPendingEventHeight(state, orderId, event.blockNumber),
    );
    state.validationProofs[0].lease_version++;
    assertPendingEventHeight(state, orderId, event.blockNumber, expected);
    for (const change of [
        { minimum_block: event.blockNumber - 1 },
        { minimum_block: null },
        { generation: expected.generation - 1 },
        { required_at: expected.required_at - 1 },
        { revision: expected.revision - 1 },
        { pending: 0 },
    ]) {
        const corrupted = observation({ pending: true });
        Object.assign(corrupted.validationProofs[0], change);
        assert.throws(() =>
            assertPendingEventHeight(
                corrupted,
                orderId,
                event.blockNumber,
                expected,
            ),
        );
    }
    state.validationProofs = [];
    assert.throws(
        () =>
            assertPendingEventHeight(
                state,
                orderId,
                event.blockNumber,
                expected,
            ),
        /pending handoff row/,
    );
});
