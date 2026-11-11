import assert from "node:assert/strict";
import test from "node:test";
import {
    createPublicClient,
    custom,
    decodeEventLog,
    encodeFunctionData,
} from "viem";
import {
    ORDER_SOURCE_STATUS,
    ORDER_STATUS,
} from "../../../shared/market-data/orders.ts";
import {
    ERC721_ABI,
    ERC721_EVENT_NAME,
} from "../../../indexer/src/abi/index.ts";
import { COLLECTION_SCOPED_MAKER_TRIGGER_REASON } from "../../../indexer/src/domain/maker-triggers.ts";
import { MAKER_TRIGGER_SCOPE } from "../../../indexer/src/domain/order-jobs.ts";
import { createBaselineLedger } from "../world/ledger.mjs";
import { createSimulationWorld } from "../world/world.mjs";
import { RPC_RESPONSE_EVENT } from "../world/contract.mjs";
import { CONTRACT_ABI } from "../world/wire.mjs";
import {
    assertEventHeightCompletion,
    assertPendingEventHeight,
    EVENT_HEIGHT_PROPERTY,
    eventHeightWorldOptions,
    prepareEventHeight,
} from "./event-height.mjs";
import { RUNTIME_PROCESS } from "./runtime-manifest.mjs";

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

// Driver ordering guard. The actual process and SQLite/transport receipts
// are supplied by the separate production VM scenario.
function laggedMakerFixture(onHealingPause) {
    const world = createSimulationWorld({
        ...eventHeightWorldOptions({ maintenance: false }),
        epochSeconds,
        providers: {
            default: { branch: event.branch, head: event.blockNumber - 1 },
        },
    });
    const acquired = observation();
    const state = {
        ...acquired,
        headers: [],
        coverage: [],
        makerRuns: [],
        collectionId: 42,
    };
    state.validationProofs[0].proof_block = event.blockNumber - 1;
    const { cacheTime } = createPublicClient({
        transport: custom({
            request() {
                throw new Error("Unexpected RPC");
            },
        }),
    });
    let now = 100_000;
    const signals = [];
    const child = {
        pid: 42,
        exitCode: null,
        signalCode: null,
        paused: false,
        kill(signal) {
            this.paused = signal === "SIGSTOP";
            if (this.paused && state.makerRuns.length)
                onHealingPause(state.makerRuns[0]);
            signals.push({
                signal,
                now,
                head: world.providerView("default").head,
            });
            return true;
        },
    };
    const context = {
        world,
        processes: [{ id: RUNTIME_PROCESS.Domain, child }],
        observe: () => structuredClone(state),
        now: () => now,
        closeRestSources: async () => {},
        quiet: () => true,
        readProcessState: () => (child.paused ? "T" : "R"),
        headProgress: {
            start() {
                assert.equal(child.paused, true);
            },
        },
        async eventually(predicate, label) {
            if (await predicate()) return;
            const { head } = world.providerView("default");
            if (
                child.paused &&
                head === event.blockNumber &&
                !state.headers.length
            ) {
                state.headers = acquired.headers;
                state.coverage = acquired.coverage;
            } else if (
                !child.paused &&
                head === event.blockNumber - 1 &&
                !state.makerRuns.length
            ) {
                await world.handleRpc("default", {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "eth_blockNumber",
                });
                const response = world.trace.at(-1);
                world.recordExternal({
                    type: RPC_RESPONSE_EVENT.Finished,
                    requestIndex: response.requestIndex,
                    provider: response.provider,
                    method: response.method,
                    outcome: "response",
                });
                state.makerRuns.push({
                    run_id: "lagged-maker",
                    payload_json: JSON.stringify({
                        ...event,
                        chainId: ledger.chainId,
                        collectionId: state.collectionId,
                        scope: MAKER_TRIGGER_SCOPE.Collection,
                        reason: COLLECTION_SCOPED_MAKER_TRIGGER_REASON.NftApprovalForAll,
                    }),
                    last_error:
                        "OrderValidationSnapshotUnavailable: RPC head precedes maker trigger",
                    failures: 1,
                    step: 0,
                    after_id: "",
                });
            } else if (child.paused && head === event.blockNumber) {
                now += cacheTime - 1;
                assert.equal(
                    await predicate(),
                    false,
                    "Domain stays paused for the entire SDK cache lifetime",
                );
                now++;
            }
            assert.equal(await predicate(), true, label);
        },
    };
    return { world, context, signals, cacheTime };
}

test("a second refusal can finish before Domain pauses through the cache lifetime", async () => {
    const f = laggedMakerFixture((run) => {
        run.failures++;
    });
    try {
        const cut = await prepareEventHeight(f.context, { maintenance: false });
        const reached =
            cut.prepared.reached[EVENT_HEIGHT_PROPERTY.CacheExpired];
        assert.equal(
            cut.prepared.reached[EVENT_HEIGHT_PROPERTY.Lagged].run.failures,
            1,
        );
        assert.equal(reached.lagFailures, 2);
        assert.equal(reached.cacheTime, f.cacheTime);
        assert.equal(reached.providerView.head, event.blockNumber);
        assert.deepEqual(
            f.signals.map(({ signal }) => signal),
            ["SIGSTOP", "SIGCONT", "SIGSTOP", "SIGCONT"],
        );
        assert.equal(f.signals[2].head, event.blockNumber - 1);
        assert.equal(f.signals[3].head, event.blockNumber);
        assert.equal(f.signals[3].now - f.signals[2].now, f.cacheTime);
    } finally {
        f.world.close();
    }
});

test("a replacement maker run cannot stand in for the retained obligation at healing", async () => {
    const f = laggedMakerFixture((run) => {
        run.run_id = "replacement-maker";
    });
    try {
        await assert.rejects(
            prepareEventHeight(f.context, { maintenance: false }),
            { failureProperty: EVENT_HEIGHT_PROPERTY.CacheExpired },
        );
        assert.equal(
            f.world.providerView("default").head,
            event.blockNumber - 1,
        );
        assert.equal(f.signals.at(-1).signal, "SIGCONT");
    } finally {
        f.world.close();
    }
});
