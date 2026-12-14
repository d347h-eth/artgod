import assert from "node:assert/strict";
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

import { assertDailyListing } from "./listing-history.mjs";
import { placementFor } from "./market-state.mjs";

export const NEWER_SOURCE_RACE_PROPERTY = Object.freeze({
    Held: "same-chain-old-validation-held",
    Admission: "same-chain-newer-source-admitted",
    Retained: "old-validation-retains-newer-source-demand",
    Settled: "same-chain-newer-source-proof-settled",
});

const GATE = Object.freeze({
    Old: "newer-source-old-status",
    Fresh: "newer-source-fresh-status",
});
const PRELUDE_WAIT_MS = 60_000;

function withoutValidationTime(order) {
    const { validated_at, ...identity } = order;
    return identity;
}

function leaseIsLive(proof, now) {
    return (
        proof?.pending === 1 &&
        typeof proof.lease_owner === "string" &&
        proof.lease_owner.length > 0 &&
        Number.isSafeInteger(proof.lease_version) &&
        proof.lease_version > 0 &&
        proof.lease_until > now
    );
}

/** Exercise a newer requirement for the same order revision. Both observations
 * enter through actual REST reconciliation, and both proofs use the same hash. */
export async function executeNewerSourceRace({
    world,
    ledger,
    observe,
    eventually,
    assertAlive,
    stopRestInput,
    requestTimeoutMs,
    now = Date.now,
}) {
    assert.ok(Number.isSafeInteger(requestTimeoutMs) && requestTimeoutMs > 0);
    const listing = ledger.orders.listing;
    const orderId = listing.orderHash;
    const block = ledger.blockAt("A", ledger.initialHead);
    const evidence = {
        version: 1,
        orderId,
        block: { number: block.number, hash: block.hash },
        outcome: CHECK_COVERAGE_STATUS.Unreached,
        reached: {},
    };
    let property = NEWER_SOURCE_RACE_PROPERTY.Held;
    const armed = new Set();
    const target = () => {
        const state = observe();
        return {
            chainRevision: state.revision,
            header: state.headers.find(
                (row) => row.block_number === block.number,
            ),
            coverage: state.coverage.some(
                (row) => row.block_number === block.number,
            ),
            recovery: state.recovery.length,
            order: state.orders.find((row) => row.id === orderId),
            placement: placementFor(state, orderId),
            proof: state.validationProofs.find(
                (row) => row.order_id === orderId,
            ),
            observations: state.observations.filter(
                (row) => row.order_id === orderId,
            ),
        };
    };
    const gate = (name) =>
        world.snapshot().responseGates.find((entry) => entry.name === name);
    const arm = (name) => {
        world.armResponseGate({
            name,
            functionName: RESPONSE_GATE_FUNCTION.OrderStatus,
            argument: orderId,
        });
        armed.add(name);
    };
    const release = (name) => {
        world.releaseResponseGate(name);
        armed.delete(name);
    };
    const held = (name) => {
        const current = gate(name);
        assert.ok(current && !current.released && !current.aborted);
        assert.ok(
            current.captures.length <= 1,
            "A retry cannot stand in for the held attempt",
        );
        const capture = current.captures[0];
        if (!capture) return undefined;
        assert.equal(current.pending, 1);
        assert.equal(capture.pending, true);
        assert.equal(capture.delivered, false);
        assert.equal(capture.blockNumber, block.number);
        assert.equal(capture.blockHash, block.hash);
        assert.equal(capture.selector?.blockHash, block.hash);
        assert.equal(capture.selector?.requireCanonical, true);
        assert.ok(
            capture.matchingCalls.some(
                (call) =>
                    call.functionName === RESPONSE_GATE_FUNCTION.OrderStatus &&
                    call.args?.[0]?.toLowerCase() === orderId &&
                    call.success === true,
            ),
            "The real held status reply must include the target listing",
        );
        return capture;
    };
    const finish = (name, capture) => {
        const released = gate(name).events.find(
            (event) => event.type === RESPONSE_GATE_EVENT.Released,
        );
        assert.ok(released?.requestIndexes.includes(capture.requestIndex));
        const response = world.trace.find(
            (entry) =>
                entry.type === RPC_RESPONSE_EVENT.Finished &&
                entry.sequence > released.sequence &&
                entry.requestIndex === capture.requestIndex &&
                entry.provider === capture.provider &&
                entry.method === "eth_call" &&
                entry.outcome === "response",
        );
        assert.ok(
            response,
            "The captured reply needs an actual HTTP finish receipt",
        );
        return { released, response };
    };
    let chainRevision;
    const sameChain = (current) => {
        assert.equal(current.chainRevision, chainRevision);
        assert.equal(current.header?.block_hash, block.hash);
        assert.equal(current.coverage, true);
        assert.equal(current.recovery, 0);
    };
    const validateOrder = (original, current) => {
        sameChain(current);
        assert.ok(
            current.order && current.proof,
            "The target order and demand must be retained",
        );
        assert.deepEqual(
            withoutValidationTime(current.order),
            withoutValidationTime(original.order),
        );
        assert.equal(current.proof.revision, original.order.state_revision);
        assert.equal(current.proof.minimum_block, null);
    };

    try {
        assert.deepEqual(
            world.market.listings,
            [],
            "Stage the listing outside initial REST inventory",
        );
        await eventually(
            () => {
                assertAlive();
                const current = target();
                return (
                    current.header?.block_hash === block.hash &&
                    current.coverage
                );
            },
            "actual initial header and coverage before the source race",
            PRELUDE_WAIT_MS,
        );
        // Finish a real empty listings poll before introducing the order.
        // Otherwise a slow first poll would classify this order as baseline.
        const book = () =>
            observe().markets.find((m) => m.venue === ORDERBOOK_VENUE.OpenSea);
        await eventually(
            () => {
                const market = book();
                return market?.cutoff > 0 && market.successful_at > 0;
            },
            "OpenSea establishes the empty listings baseline",
            PRELUDE_WAIT_MS,
        );
        const baseline = book().listing_baseline_at;
        assert.ok(Number.isSafeInteger(baseline) && baseline > 0);
        assertDailyListing({ state: observe(), ledger });
        const postedAt = baseline + 1;
        await eventually(
            () => Math.floor(now() / 1000) > postedAt,
            "posting precedes the next REST receipt",
            PRELUDE_WAIT_MS,
        );
        const before = target();
        chainRevision = before.chainRevision;
        sameChain(before);
        assert.equal(before.order, undefined);
        assert.equal(before.proof, undefined);
        assert.deepEqual(before.observations, []);

        arm(GATE.Old);
        const restoredAt = now();
        // An identical poll advances only the book cutoff. Supply two
        // provisional REST sightings of the same Seaport terms. The second
        // adds a venue price summary without changing the canonical price.
        const complete = {
            ...structuredClone(listing.raw),
            order_created_at: postedAt,
        };
        const { price, ...initial } = complete;
        assert.ok(price);
        world.setMarket({ listings: [initial] });
        let oldCapture;
        await eventually(
            () => {
                assertAlive();
                oldCapture = held(GATE.Old);
                return !!oldCapture;
            },
            "actual first listing validation status reply held",
            PRELUDE_WAIT_MS,
        );
        const original = target();
        const heldAt = now();
        sameChain(original);
        assert.equal(original.order?.source_status, ORDER_SOURCE_STATUS.Active);
        assert.equal(original.order?.fillability_status, ORDER_STATUS.Fillable);
        assert.equal(
            original.order?.seaport_data_source_kind,
            ORDER_SEAPORT_DATA_SOURCE_KIND.Rest,
        );
        assert.equal(original.order?.validated_at, 0);
        assert.ok(leaseIsLive(original.proof, heldAt));
        assert.equal(original.proof.proof_at, null);
        validateOrder(original, original);
        const firstRest = original.observations.find(
            (row) =>
                row.channel === OFFCHAIN_OBSERVATION_CHANNEL.Reconcile &&
                Number.isSafeInteger(row.received_at) &&
                row.received_at >= restoredAt &&
                row.received_at <= heldAt,
        );
        assert.ok(
            firstRest,
            "The held order must come from a real REST reconcile observation",
        );
        // The first input precedes the RPC request, so this is a conservative
        // release deadline even if an attempt's transport started much later.
        const releaseBefore = firstRest.received_at + requestTimeoutMs;
        evidence.original = {
            ...original,
            capture: oldCapture,
            heldAt,
            releaseBefore,
        };
        assert.equal(original.placement.listing_posted_at, postedAt);
        assert.equal(book().listing_baseline_at, baseline);
        assert.ok(postedAt * 1000 < firstRest.received_at);
        evidence.listing = { baseline, postedAt };
        evidence.reached.oldReplyHeld = true;
        const assertOriginalLive = () => {
            assertAlive();
            assert.ok(
                now() < releaseBefore,
                "The original transport window cannot be proved",
            );
            assert.equal(held(GATE.Old)?.requestIndex, oldCapture.requestIndex);
            const current = target();
            validateOrder(original, current);
            assert.equal(current.order.validated_at, 0);
            assert.equal(current.proof.proof_at, null);
            assert.ok(leaseIsLive(current.proof, now()));
            assert.equal(current.proof.lease_owner, original.proof.lease_owner);
            assert.equal(
                current.proof.lease_version,
                original.proof.lease_version,
            );
            return current;
        };
        assert.equal(original.order.execution_hash, null);
        assert.equal(original.placement.order_id, orderId);
        assert.equal(original.placement.present, 1);
        const newerObservation = (current) =>
            current.observations.findLast(
                (row) =>
                    row.channel === OFFCHAIN_OBSERVATION_CHANNEL.Reconcile &&
                    Number.isSafeInteger(row.received_at) &&
                    row.run_id > firstRest.run_id &&
                    row.received_at > heldAt &&
                    current.placement?.order_id === orderId &&
                    current.placement.present === 1 &&
                    current.placement.change_id >
                        original.placement.change_id &&
                    current.placement.confirmed_at <= row.received_at &&
                    Math.floor(current.placement.confirmed_at / 1000) * 1000 ===
                        current.proof.required_at &&
                    current.proof.required_at > heldAt,
            );

        property = NEWER_SOURCE_RACE_PROPERTY.Admission;
        world.setMarket({ listings: [complete] });
        await eventually(
            () => {
                const current = assertOriginalLive();
                return (
                    current.proof.generation > original.proof.generation &&
                    !!newerObservation(current)
                );
            },
            "a newer same-revision REST requirement while the old lease is held",
            requestTimeoutMs,
        );
        await stopRestInput(assertOriginalLive);
        const admitted = assertOriginalLive();
        const source = newerObservation(admitted);
        assert.ok(source);
        assert.ok(admitted.proof.generation > original.proof.generation);
        assert.ok(admitted.proof.required_at > original.proof.required_at);
        evidence.admitted = { ...admitted, source };
        evidence.reached.newerRequirementAdmitted = true;

        property = NEWER_SOURCE_RACE_PROPERTY.Retained;
        arm(GATE.Fresh);
        assertOriginalLive();
        assert.equal(gate(GATE.Fresh).captures.length, 0);
        release(GATE.Old);
        let freshCapture;
        await eventually(
            () => {
                assertAlive();
                freshCapture = held(GATE.Fresh);
                return !!freshCapture;
            },
            "the next actual validation reply held after releasing the old attempt",
            requestTimeoutMs,
        );
        const cut = target();
        evidence.cut = { ...cut, freshCapture };
        evidence.reached.freshReplyHeld = true;
        evidence.outcome = QUALIFICATION_STATUS.Failed;
        const oldFinish = finish(GATE.Old, oldCapture);
        assert.ok(freshCapture.capturedAt > oldFinish.response.sequence);
        assert.notEqual(freshCapture.requestIndex, oldCapture.requestIndex);
        validateOrder(original, cut);
        assert.ok(leaseIsLive(cut.proof, now()));
        assert.equal(cut.proof.lease_version, original.proof.lease_version + 1);
        assert.notEqual(cut.proof.lease_owner, original.proof.lease_owner);
        assert.equal(cut.proof.generation, admitted.proof.generation);
        assert.equal(cut.proof.required_at, admitted.proof.required_at);
        assert.equal(cut.proof.failures, 0);
        assert.equal(cut.proof.last_error, null);
        assert.ok(cut.order.validated_at > 0);
        assert.equal(cut.proof.proof_revision, cut.order.state_revision);
        assert.equal(cut.proof.proof_chain_revision, chainRevision);
        assert.equal(cut.proof.proof_block, block.number);
        assert.ok(
            Number.isSafeInteger(cut.proof.proof_at) &&
                cut.proof.proof_at >= firstRest.received_at &&
                cut.proof.proof_at <= heldAt &&
                cut.proof.proof_at < cut.proof.required_at,
            "The successful old proof must remain below the newer source-time floor",
        );
        evidence.cut.oldFinish = oldFinish;
        evidence.reached.oldCompletionRetainedNewDemand = true;

        property = NEWER_SOURCE_RACE_PROPERTY.Settled;
        release(GATE.Fresh);
        let settled;
        await eventually(
            () => {
                assertAlive();
                settled = target();
                return settled.proof?.pending === 0;
            },
            "completion of the exact newer same-chain source requirement",
            requestTimeoutMs,
        );
        evidence.settled = {
            ...settled,
            freshFinish: finish(GATE.Fresh, freshCapture),
        };
        validateOrder(original, settled);
        assert.equal(settled.proof.generation, admitted.proof.generation);
        assert.equal(settled.proof.required_at, admitted.proof.required_at);
        assert.equal(settled.proof.lease_version, cut.proof.lease_version);
        assert.equal(settled.proof.lease_owner, null);
        assert.equal(settled.proof.lease_until, 0);
        assert.equal(
            settled.proof.proof_revision,
            settled.order.state_revision,
        );
        assert.equal(settled.proof.proof_chain_revision, chainRevision);
        assert.equal(settled.proof.proof_block, block.number);
        assert.ok(Number.isSafeInteger(settled.proof.proof_at));
        assert.ok(settled.proof.proof_at >= settled.proof.required_at);
        assert.ok(settled.proof.proof_at > cut.proof.proof_at);
        assert.equal(settled.placement.listing_posted_at, postedAt);
        assert.equal(book().listing_baseline_at, baseline);
        evidence.reached.newerProofSettled = true;
        evidence.outcome = QUALIFICATION_STATUS.Passed;
        return evidence;
    } catch (error) {
        error.property ??= property;
        error.simulation = { ...error.simulation, newerSourceRace: evidence };
        throw error;
    } finally {
        for (const name of armed) world.abortResponseGate(name);
    }
}
