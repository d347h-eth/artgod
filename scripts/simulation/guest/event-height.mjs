import assert from "node:assert/strict";
import { createPublicClient, custom } from "viem";
import {
    ORDER_SOURCE_STATUS,
    ORDER_STATUS,
} from "../../../shared/market-data/orders.ts";
import { COLLECTION_SCOPED_MAKER_TRIGGER_REASON } from "../../../indexer/src/domain/maker-triggers.ts";
import { MAKER_TRIGGER_SCOPE } from "../../../indexer/src/domain/order-jobs.ts";
import { RPC_RESPONSE_EVENT } from "../world/contract.mjs";
import { readRuntimeProcessState } from "./process-faults.mjs";
import { RUNTIME_PROCESS } from "./runtime-manifest.mjs";

const PHASE = Object.freeze({
    Acquiring: "event-height-acquiring",
    Lagged: "event-height-lagged",
    Isolating: "event-height-isolating",
    Healed: "event-height-healed",
});

export const EVENT_HEIGHT_PROPERTY = Object.freeze({
    Acquisition: "event-height-approval-acquired",
    Lagged: "event-height-retained-under-lag",
    CacheExpired: "event-height-cache-expired-after-healing",
    Handoff: "event-height-pending-order-handoff",
    Retention: "event-height-pending-validation-retained",
    Completion: "event-height-adequate-proof",
});

// Deliberate SQLite serialization assertions. The snapshot factory and maker
// release own these exact reasons. A different error cannot prove either cut.
const HEAD_BELOW_TRIGGER =
    "OrderValidationSnapshotUnavailable: RPC head precedes maker trigger";
const ISOLATED_READ_UNAVAILABLE =
    "OrderValidationReadUnavailable: Order-scoped validation read failed";
const OWNER_UNAVAILABLE = Object.freeze({
    code: -32000,
    message: "Scripted event-height ownership read unavailable",
});
const OWNER_FAULT_ID = "event-height-owner-unavailable";

/** Only the maintenance variant needs an order-local failure and handoff. */
export function eventHeightWorldOptions({ maintenance }) {
    return {
        eventHeightApproval: true,
        ...(maintenance
            ? {
                  scripts: [
                      {
                          id: OWNER_FAULT_ID,
                          when: {
                              phase: PHASE.Isolating,
                              method: "eth_call",
                              functionName: "ownerOf",
                          },
                          uses: 64,
                          fault: OWNER_UNAVAILABLE,
                      },
                  ],
              }
            : {}),
    };
}

const orderAt = (state, orderId) =>
    state.orders.find((order) => order.id === orderId);
const proofAt = (state, orderId) =>
    state.validationProofs.find((row) => row.order_id === orderId);

function eventAcquired(state, event) {
    return (
        state.headers.some(
            (row) =>
                row.block_number === event.blockNumber &&
                row.block_hash === event.blockHash,
        ) &&
        state.coverage.some((row) => row.block_number === event.blockNumber)
    );
}

function makerForEvent(state, ledger, event) {
    const matches = state.makerRuns.filter((row) => {
        const payload = JSON.parse(row.payload_json);
        return (
            payload.scope === MAKER_TRIGGER_SCOPE.Collection &&
            payload.reason ===
                COLLECTION_SCOPED_MAKER_TRIGGER_REASON.NftApprovalForAll &&
            payload.chainId === ledger.chainId &&
            payload.collectionId === state.collectionId &&
            payload.maker === event.maker &&
            payload.contract === event.contract &&
            payload.blockNumber === event.blockNumber &&
            payload.blockHash === event.blockHash &&
            payload.txHash === event.txHash &&
            payload.logIndex === event.logIndex
        );
    });
    assert.ok(matches.length <= 1, "An approval event must own one maker run");
    return matches[0];
}

function completedRpc(trace, afterSequence, matches) {
    for (const request of trace) {
        if (
            request.type !== "request" ||
            request.sequence <= afterSequence ||
            !matches(request)
        )
            continue;
        const finished = trace.find(
            (entry) =>
                entry.type === RPC_RESPONSE_EVENT.Finished &&
                entry.sequence > request.sequence &&
                entry.requestIndex === request.requestIndex &&
                entry.method === request.method &&
                entry.provider === request.provider,
        );
        if (finished) return { request, finished };
    }
    return undefined;
}

function assertSameChain(state, before, event) {
    assert.equal(
        state.revision,
        before.revision,
        "The event-height cut stays on the same chain revision",
    );
    assert.ok(
        eventAcquired(state, event),
        "The authored approval must be acquired at its exact block",
    );
    assert.deepEqual(
        state.recovery,
        [],
        "The event-height cut must not enter reorg recovery",
    );
}

function assertOrderUnchanged(state, before, orderId) {
    assert.deepEqual(orderAt(state, orderId), orderAt(before, orderId));
    assert.deepEqual(proofAt(state, orderId), proofAt(before, orderId));
}

function pendingRequirement(row) {
    return {
        order_id: row.order_id,
        revision: row.revision,
        generation: row.generation,
        required_at: row.required_at,
        minimum_block: row.minimum_block,
        anchor_independent: row.anchor_independent,
    };
}

/** Per-order pending evidence is distinct from the maker's retained cursor. */
export function assertPendingEventHeight(
    state,
    orderId,
    blockNumber,
    expected,
) {
    const order = orderAt(state, orderId);
    const row = proofAt(state, orderId);
    assert.ok(
        order && row,
        "The known active order must retain its pending handoff row",
    );
    assert.equal(order.source_status, ORDER_SOURCE_STATUS.Active);
    assert.equal(row.pending, 1);
    assert.equal(row.minimum_block, blockNumber);
    assert.ok(
        Number.isSafeInteger(order.state_revision) && order.state_revision >= 0,
    );
    assert.equal(row.revision, order.state_revision);
    assert.ok(Number.isSafeInteger(row.generation) && row.generation > 0);
    assert.ok(Number.isSafeInteger(row.required_at) && row.required_at >= 0);
    assert.equal(row.anchor_independent, 0);
    if (expected)
        assert.deepEqual(pendingRequirement(row), pendingRequirement(expected));
    return row;
}

/** The event floor applies to completion even when an inline maker never
 * materializes that floor as pending per-order demand. */
export function assertEventHeightCompletion(state, before, orderId, event) {
    assertSameChain(state, before, event);
    const order = orderAt(state, orderId);
    const row = proofAt(state, orderId);
    assert.ok(
        order && row,
        "The target order must retain completed validation coverage",
    );
    assert.equal(order.source_status, ORDER_SOURCE_STATUS.Active);
    assert.equal(order.fillability_status, ORDER_STATUS.Fillable);
    assert.equal(row.pending, 0);
    assert.equal(row.proof_revision, order.state_revision);
    assert.equal(row.proof_chain_revision, state.revision);
    assert.ok(
        Number.isSafeInteger(row.proof_block) &&
            row.proof_block >= event.blockNumber,
    );
    assert.ok(
        row.proof_at >= row.required_at &&
            row.proof_at > proofAt(before, orderId).proof_at,
    );
    return { order, proof: row };
}

/** Author one real approval, retain its obligation against a lagging coherent
 * provider, and optionally carry its isolated per-order handoff into startup. */
export async function prepareEventHeight(context, { maintenance }) {
    const { world, observe, eventually, headProgress, processes } = context;
    const now = context.now ?? Date.now;
    const { ledger } = world;
    const event = ledger.eventHeightApproval;
    assert.ok(
        event,
        "The event-height scenario needs its authored approval log",
    );
    const orderId = ledger.orders.listing.orderHash;
    const lag = event.blockNumber - 1;
    const evidence = { event, orderId, reached: {} };
    let property = EVENT_HEIGHT_PROPERTY.Acquisition;
    const failed = (error) => {
        error.failureProperty ??= property;
        error.simulation = { ...error.simulation, eventHeight: evidence };
        throw error;
    };
    const mark = (property, detail) => {
        evidence.reached[property] = structuredClone(detail);
    };
    try {
        // Startup maintenance requires every original actor at admission.
        // Its existing retained-input boundary stops the producers itself.
        if (!maintenance) await context.closeRestSources();
        await eventually(
            context.quiet,
            "the pre-approval business work drains",
            120_000,
        );
        const before = observe();
        const oldOrder = orderAt(before, orderId);
        const oldProof = proofAt(before, orderId);
        assert.ok(oldOrder && oldProof && oldProof.pending === 0);
        assert.ok(
            Number.isSafeInteger(oldProof.proof_block) &&
                oldProof.proof_block < event.blockNumber,
        );
        assert.equal(oldOrder.source_status, ORDER_SOURCE_STATUS.Active);
        assert.equal(oldOrder.fillability_status, ORDER_STATUS.Fillable);
        assert.equal(oldProof.proof_revision, oldOrder.state_revision);
        assert.equal(oldProof.proof_chain_revision, before.revision);
        assert.ok(
            oldProof.proof_at > 0 && oldProof.proof_at >= oldProof.required_at,
        );
        assert.deepEqual(world.providerView("default"), {
            branch: event.branch,
            head: lag,
        });
        assert.equal(eventAcquired(before, event), false);
        evidence.before = { order: oldOrder, proof: oldProof };

        // Stop the actual Domain child before the trigger is published. Sync can
        // acquire the event while validation's next head remains controllable.
        const domain = processes.find(
            (entry) => entry.id === RUNTIME_PROCESS.Domain,
        );
        assert.ok(domain?.child && !domain.intentionallyStopped);
        const readProcessState =
            context.readProcessState ?? readRuntimeProcessState;
        const whileDomainPaused = async (label, operation) => {
            assert.equal(domain.child.kill("SIGSTOP"), true);
            try {
                await eventually(
                    async () =>
                        ["T", "t"].includes(
                            await readProcessState(domain.child),
                        ),
                    label,
                    10_000,
                );
                return await operation();
            } finally {
                if (
                    domain.child.exitCode === null &&
                    domain.child.signalCode === null
                )
                    assert.equal(domain.child.kill("SIGCONT"), true);
            }
        };
        const laggedAfter = await whileDomainPaused(
            "the real Domain process is stopped before approval publication",
            async () => {
                world.setPhase(PHASE.Acquiring);
                world.advanceHead(event.blockNumber);
                await eventually(
                    () => eventAcquired(observe(), event),
                    "Sync acquires the authored approval block",
                    120_000,
                );
                assertSameChain(observe(), before, event);
                mark(property, {
                    blockNumber: event.blockNumber,
                    blockHash: event.blockHash,
                    pausedDomainPid: domain.child.pid,
                });
                world.setPhase(PHASE.Lagged);
                world.advanceHead(lag);
                return world.trace.at(-1)?.sequence ?? 0;
            },
        );

        property = EVENT_HEIGHT_PROPERTY.Lagged;
        let laggedRun;
        await eventually(
            () => {
                const state = observe();
                const run = makerForEvent(state, ledger, event);
                const read = completedRpc(
                    world.trace,
                    laggedAfter,
                    (request) =>
                        request.method === "eth_blockNumber" &&
                        request.phase === PHASE.Lagged &&
                        request.view.branch === event.branch &&
                        request.view.head === lag,
                );
                if (
                    run?.last_error !== HEAD_BELOW_TRIGGER ||
                    read?.finished.outcome !== "response"
                )
                    return false;
                assertSameChain(state, before, event);
                assertOrderUnchanged(state, before, orderId);
                assert.equal(run.step, 0);
                assert.equal(run.after_id, "");
                assert.ok(run.failures > 0);
                laggedRun = structuredClone(run);
                mark(property, { run, read });
                return true;
            },
            "the actual maker retains its H requirement after receiving H−1",
            120_000,
        );

        property = EVENT_HEIGHT_PROPERTY.CacheExpired;
        // The production Viem client supplies only its transport. Read the
        // locked SDK's public default without opening any connection.
        const { cacheTime } = createPublicClient({
            transport: custom({
                request() {
                    throw new Error(
                        "Cache policy observation does not issue RPC",
                    );
                },
            }),
        });
        assert.ok(Number.isSafeInteger(cacheTime) && cacheTime >= 0);
        const failureAfter = await whileDomainPaused(
            "the real Domain process is stopped after the witnessed lag refusal",
            async () => {
                const run = makerForEvent(observe(), ledger, event);
                assert.equal(run?.run_id, laggedRun.run_id);
                assert.equal(run.step, laggedRun.step);
                assert.equal(run.after_id, laggedRun.after_id);
                assert.ok(
                    Number.isSafeInteger(run.failures) &&
                        run.failures >= laggedRun.failures,
                    "The same maker obligation must retain its witnessed refusal",
                );
                const pausedAt = now();
                world.setPhase(maintenance ? PHASE.Isolating : PHASE.Healed);
                world.advanceHead(event.blockNumber);
                headProgress.start();
                const healedAfter = world.trace.at(-1)?.sequence ?? 0;
                const cacheExpiresAt = pausedAt + cacheTime;
                await eventually(
                    () => now() >= cacheExpiresAt,
                    "the stopped Domain client's cached low head expires after provider healing",
                    cacheTime + 10_000,
                );
                mark(property, {
                    runId: run.run_id,
                    pausedDomainPid: domain.child.pid,
                    lagFailures: run.failures,
                    cacheTime,
                    pausedAt,
                    cacheExpiresAt,
                    observedAt: now(),
                    healedAfter,
                    providerView: world.providerView("default"),
                });
                return healedAfter;
            },
        );
        let pendingValidation;
        let requirement;
        if (maintenance) {
            property = EVENT_HEIGHT_PROPERTY.Handoff;
            let isolated;
            await eventually(
                () => {
                    const run = makerForEvent(observe(), ledger, event);
                    if (
                        run?.run_id !== laggedRun.run_id ||
                        run.isolate_order_id !== orderId ||
                        run.last_error !== ISOLATED_READ_UNAVAILABLE
                    )
                        return false;
                    isolated = structuredClone(run);
                    return true;
                },
                "the same maker selects the order after actual order-local RPC failures",
                120_000,
            );
            await eventually(
                () => {
                    const state = observe();
                    const row = proofAt(state, orderId);
                    if (
                        row?.pending !== 1 ||
                        row.minimum_block !== event.blockNumber
                    )
                        return false;
                    const unavailable = completedRpc(
                        world.trace,
                        failureAfter,
                        (request) =>
                            request.phase === PHASE.Isolating &&
                            request.functionName === "ownerOf" &&
                            request.params?.[0]?.to?.toLowerCase() ===
                                event.contract,
                    );
                    assert.equal(unavailable?.finished.outcome, "error");
                    assert.equal(
                        unavailable?.finished.code,
                        OWNER_UNAVAILABLE.code,
                    );
                    assert.equal(
                        unavailable?.finished.message,
                        OWNER_UNAVAILABLE.message,
                    );
                    assertSameChain(state, before, event);
                    requirement = structuredClone(
                        assertPendingEventHeight(
                            state,
                            orderId,
                            event.blockNumber,
                        ),
                    );
                    assert.ok(
                        requirement.generation > oldProof.generation,
                        "The handoff must create a new demand generation",
                    );
                    mark(property, { isolated, unavailable, requirement });
                    return true;
                },
                "production hands the isolated H requirement to per-order validation",
                120_000,
            );
            pendingValidation = {
                observePending(state) {
                    try {
                        assertSameChain(state, before, event);
                        return assertPendingEventHeight(
                            state,
                            orderId,
                            event.blockNumber,
                            requirement,
                        );
                    } catch (error) {
                        property = EVENT_HEIGHT_PROPERTY.Retention;
                        failed(error);
                    }
                },
                release() {
                    world.setPhase(PHASE.Healed);
                },
            };
        }

        return {
            prepared: structuredClone(evidence),
            pendingValidation,
            async complete() {
                property = EVENT_HEIGHT_PROPERTY.Completion;
                try {
                    await eventually(
                        () => {
                            const state = observe();
                            const row = proofAt(state, orderId);
                            if (
                                row?.pending !== 0 ||
                                row.proof_block < event.blockNumber ||
                                makerForEvent(state, ledger, event)
                            )
                                return false;
                            assert.ok(
                                row.proof_block <=
                                    world.providerView("default").head,
                            );
                            if (requirement) {
                                assert.ok(
                                    row.generation >= requirement.generation,
                                );
                                assert.ok(
                                    row.required_at >= requirement.required_at,
                                );
                                assert.ok(
                                    row.minimum_block >=
                                        requirement.minimum_block,
                                );
                            }
                            mark(
                                property,
                                assertEventHeightCompletion(
                                    state,
                                    before,
                                    orderId,
                                    event,
                                ),
                            );
                            return true;
                        },
                        "the original H requirement settles with an adequate full proof",
                        120_000,
                    );
                    return evidence;
                } catch (error) {
                    failed(error);
                }
            },
        };
    } catch (error) {
        failed(error);
    }
}
