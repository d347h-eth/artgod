import assert from "node:assert/strict";
import test from "node:test";
import { OFFCHAIN_OBSERVATION_CHANNEL } from "../../../indexer/src/domain/offchain-jobs.ts";
import { ORDER_SEAPORT_DATA_SOURCE_KIND } from "../../../indexer/src/domain/orders.ts";
import {
    ORDERBOOK_VENUE,
    ORDER_SOURCE_STATUS,
    ORDER_STATUS,
} from "../../../shared/market-data/orders.ts";
import {
    CHECK_COVERAGE_STATUS,
    QUALIFICATION_STATUS,
} from "../qualification-protocol.mjs";
import {
    RESPONSE_GATE_EVENT,
    RESPONSE_GATE_FUNCTION,
    RPC_RESPONSE_EVENT,
} from "../world/contract.mjs";
import { createBaselineLedger } from "../world/ledger.mjs";
import {
    executeNewerSourceRace,
    NEWER_SOURCE_RACE_PROPERTY as PROPERTY,
} from "./newer-source-race.mjs";

// Controlled observer and wire receipts exercise the driver guards. They do
// not establish that a production actor has reached the authored history.
function fixture({
    changeOldCapture,
    changeAdmission,
    changeCut,
    changeSettled,
    omitOldFinish = false,
    expireOriginal = false,
} = {}) {
    const ledger = createBaselineLedger({ epochSeconds: 1_800_000_000 });
    const orderId = ledger.orders.listing.orderHash;
    const block = ledger.blockAt("A", ledger.initialHead);
    const state = {
        revision: 2,
        activities: [],
        markets: [
            {
                venue: ORDERBOOK_VENUE.OpenSea,
                cutoff: 1,
                successful_at: ledger.epochSeconds * 1000,
                listing_baseline_at: ledger.epochSeconds - 3,
            },
        ],
        recovery: [],
        headers: [{ block_number: block.number, block_hash: block.hash }],
        coverage: [{ block_number: block.number }],
        orders: [],
        observations: [],
        placements: [],
        validationProofs: [],
    };
    let time = ledger.epochSeconds * 1000 + 100;
    const floor = (value) => Math.floor(value / 1000) * 1000;
    const requestTimeoutMs = 10_000;
    const gates = [];
    const trace = [];
    const actions = [];
    let sequence = 0;
    let requestIndex = 0;
    let producersStopped = false;
    let oldProofAt;
    const observation = () => ({
        order_id: orderId,
        channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
        run_id: state.observations.length + 1,
        received_at: time,
    });
    const capture = (gate) => {
        gate.captures.push({
            requestIndex: ++requestIndex,
            provider: "default",
            capturedAt: ++sequence,
            blockNumber: block.number,
            blockHash: block.hash,
            selector: { blockHash: block.hash, requireCanonical: true },
            matchingCalls: [
                {
                    functionName: RESPONSE_GATE_FUNCTION.OrderStatus,
                    args: [orderId],
                    success: true,
                },
            ],
            pending: true,
            delivered: false,
        });
        gate.pending = 1;
    };
    const world = {
        market: { listings: [] },
        trace,
        snapshot: () => ({ responseGates: structuredClone(gates) }),
        armResponseGate({ name, functionName, argument }) {
            assert.equal(functionName, RESPONSE_GATE_FUNCTION.OrderStatus);
            assert.equal(argument, orderId);
            gates.push({ name, captures: [], events: [], pending: 0 });
        },
        setMarket({ listings }) {
            this.market.listings = listings;
            if (state.orders.length) return;
            state.orders.push({
                id: orderId,
                execution_hash: null,
                state_revision: 3,
                source_status: ORDER_SOURCE_STATUS.Active,
                fillability_status: ORDER_STATUS.Fillable,
                seaport_data_source_kind: ORDER_SEAPORT_DATA_SOURCE_KIND.Rest,
                validated_at: 0,
            });
            time += 10;
            state.observations.push(observation());
            state.placements.push({
                venue: ORDERBOOK_VENUE.OpenSea,
                order_id: orderId,
                native_id: orderId,
                present: 1,
                change_id: 1,
                listing_posted_at: listings[0].order_created_at,
                confirmed_at: time,
            });
            oldProofAt = time + 1;
            state.validationProofs.push({
                order_id: orderId,
                pending: 1,
                generation: 1,
                revision: 3,
                required_at: floor(time),
                minimum_block: null,
                lease_owner: "original-owner",
                lease_version: 1,
                lease_until: time + 120_000,
                proof_at: null,
                failures: 0,
                last_error: null,
            });
            time += 20;
            capture(gates[0]);
            changeOldCapture?.(gates[0].captures[0]);
            actions.push(() => {
                time = floor(time) + 1020;
                state.observations.push(observation());
                Object.assign(state.placements[0], {
                    change_id: 2,
                    confirmed_at: time,
                });
                Object.assign(state.validationProofs[0], {
                    generation: 2,
                    required_at: floor(time),
                });
                if (expireOriginal) time += requestTimeoutMs;
                changeAdmission?.(state);
            });
        },
        releaseResponseGate(name) {
            assert.ok(producersStopped);
            const gate = gates.find((entry) => entry.name === name);
            assert.equal(gate.pending, 1);
            const [reply] = gate.captures;
            gate.released = true;
            gate.pending = 0;
            reply.pending = false;
            reply.delivered = true;
            gate.events.push({
                type: RESPONSE_GATE_EVENT.Released,
                sequence: ++sequence,
                requestIndexes: [reply.requestIndex],
            });
            if (gate !== gates[0] || !omitOldFinish)
                trace.push({
                    type: RPC_RESPONSE_EVENT.Finished,
                    sequence: ++sequence,
                    requestIndex: reply.requestIndex,
                    provider: reply.provider,
                    method: "eth_call",
                    outcome: "response",
                });
            const proof = state.validationProofs[0];
            if (gate === gates[0]) {
                state.orders[0].validated_at = Math.floor(time / 1000);
                Object.assign(proof, {
                    proof_revision: state.orders[0].state_revision,
                    proof_chain_revision: state.revision,
                    proof_block: block.number,
                    proof_at: oldProofAt,
                    lease_owner: "fresh-owner",
                    lease_version: 2,
                    lease_until: time + 120_000,
                });
                capture(gates[1]);
                changeCut?.(state);
            } else {
                Object.assign(proof, {
                    pending: 0,
                    proof_at: time,
                    lease_owner: null,
                    lease_until: 0,
                });
                changeSettled?.(state);
            }
        },
        abortResponseGate(name) {
            const gate = gates.find((entry) => entry.name === name);
            assert.equal(gate.released, undefined);
            gate.aborted = true;
        },
    };
    return {
        gates,
        run: () =>
            executeNewerSourceRace({
                world,
                ledger,
                observe: () => structuredClone(state),
                assertAlive() {},
                now: () => time,
                requestTimeoutMs,
                async eventually(check, label) {
                    while (!(await check())) {
                        const action = actions.shift();
                        if (!action)
                            throw new Error(`Fixture did not reach ${label}`);
                        action();
                    }
                },
                async stopRestInput(assertOriginalLive) {
                    assertOriginalLive();
                    producersStopped = true;
                },
            }),
    };
}

test("a successful old proof can coexist with newer pending demand until the fresh attempt settles it", async () => {
    const result = await fixture().run();
    assert.equal(result.outcome, QUALIFICATION_STATUS.Passed);
    assert.equal(result.original.chainRevision, result.settled.chainRevision);
    assert.equal(
        result.original.order.state_revision,
        result.settled.order.state_revision,
    );
    assert.equal(result.admitted.proof.generation, 2);
    assert.equal(result.cut.proof.pending, 1);
    assert.ok(result.cut.proof.proof_at < result.cut.proof.required_at);
    assert.equal(result.cut.proof.lease_version, 2);
    assert.equal(result.settled.proof.pending, 0);
    assert.ok(
        result.settled.proof.proof_at >= result.admitted.proof.required_at,
    );
    assert.equal(result.reached.newerProofSettled, true);
});

test("an unrelated hash or expired original transport cannot earn a completed old attempt", async () => {
    for (const [input, property] of [
        [
            {
                changeOldCapture: (reply) => {
                    reply.selector.requireCanonical = false;
                },
            },
            PROPERTY.Held,
        ],
        [{ expireOriginal: true }, PROPERTY.Admission],
    ]) {
        const f = fixture(input);
        await assert.rejects(f.run(), (error) => {
            assert.equal(error.property, property);
            assert.equal(
                error.simulation.newerSourceRace.outcome,
                CHECK_COVERAGE_STATUS.Unreached,
            );
            return true;
        });
        assert.equal(f.gates[0].released, undefined);
        assert.equal(f.gates[0].aborted, true);
    }
});

test("a newer row revision or chain rollback cannot pass as a generation-only observation", async () => {
    for (const changeAdmission of [
        (state) => {
            state.orders[0].state_revision++;
        },
        (state) => {
            state.revision++;
        },
        (state) => {
            state.placements[0].change_id = 1;
        },
        (state) => {
            state.observations[1].run_id = 1;
        },
    ]) {
        const f = fixture({ changeAdmission });
        await assert.rejects(f.run(), { property: PROPERTY.Admission });
        assert.equal(f.gates[0].aborted, true);
    }
});

test("wire handoff or a different request does not replace the original successful completion", async () => {
    for (const input of [
        { omitOldFinish: true },
        {
            changeCut: (state) => {
                state.validationProofs[0].proof_at = null;
            },
        },
        {
            changeCut: (state) => {
                state.validationProofs[0].lease_version++;
            },
        },
    ]) {
        const f = fixture(input);
        await assert.rejects(f.run(), { property: PROPERTY.Retained });
        assert.equal(f.gates[0].released, true);
        assert.equal(f.gates[1].aborted, true);
    }
});

test("the old completion cannot consume a newer requirement or replace its floor", async () => {
    for (const changeCut of [
        (state) => {
            state.validationProofs[0].pending = 0;
        },
        (state) => {
            state.validationProofs[0].required_at -= 1000;
        },
        (state) => {
            state.validationProofs[0].generation--;
        },
    ])
        await assert.rejects(fixture({ changeCut }).run(), {
            property: PROPERTY.Retained,
        });
});

test("closing the new lease without adequate newer proof fails even when pending is zero", async () => {
    const changeSettled = (state) => {
        state.validationProofs[0].proof_at =
            state.validationProofs[0].required_at - 1;
    };
    await assert.rejects(fixture({ changeSettled }).run(), {
        property: PROPERTY.Settled,
    });
});
