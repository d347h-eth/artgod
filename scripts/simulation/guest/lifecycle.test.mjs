import assert from "node:assert/strict";
import test from "node:test";
import {
    executeStartupMaintenance,
    STARTUP_LIFECYCLE_PROPERTY,
} from "./lifecycle.mjs";
import {
    PRODUCTION_RUNTIME_PROCESSES,
    PRODUCTION_STARTUP_MAINTENANCE,
    RUNTIME_PROCESS,
} from "./runtime-manifest.mjs";
import { processFixture } from "./fixtures/process-control-fixture.mjs";
import { assertPendingEventHeight } from "./event-height.mjs";
import { ORDER_SOURCE_STATUS } from "../../../shared/market-data/orders.ts";

// Guard/ordering tests only; execution of real maintenance belongs to the VM.
function fixture(options = {}) {
    const f = processFixture(options);
    const originals = PRODUCTION_RUNTIME_PROCESSES.map((spec, index) => ({
        ...spec,
        filename: `/workbench/runtime/${spec.artifact}`,
        child:
            spec.id === RUNTIME_PROCESS.OffchainIngest
                ? f.original.child
                : f.createChild(10100 + index),
    }));
    f.context.processes.splice(0, 1, ...originals);
    let nextPid = 30000;
    let maintenanceCalls = 0;
    let restartCalls = 0;
    const proof = {
        order_id: f.input.orderId,
        generation: 4,
        pending: 0,
        proof_revision: 2,
        proof_at: 1_800_000_000,
        proof_block: 103,
        proof_chain_revision: 0,
    };
    f.state.orders[0].state_revision = proof.proof_revision;
    f.state.validationProofs = options.emptyCoverage ? [] : [proof];
    if (options.pendingCoverage) proof.pending = 1;
    if (options.incompleteCoverage) proof.proof_block = null;
    if (options.removeOrder) {
        f.state.orders.push({ id: "expired-order", state_revision: 2 });
        f.state.validationProofs.push({ ...proof, order_id: "expired-order" });
    }
    const coverageReads = [];
    const observe = f.context.observe;
    f.context.observe = async () => {
        if (originals.every((entry) => entry.child.signalCode !== null))
            coverageReads.push({ maintenanceCalls, restartCalls });
        return observe();
    };
    const declarations = {
        collections: [{ collection_id: 1, slug: "simulation-two-tokens" }],
        tradingJobs: [
            {
                job_id: "operator-job",
                status: "paused",
                floor_wei: "120000000000000000",
            },
        ],
        priceTiers: [
            {
                tier_id: "operator-tier",
                name: "simulation-intent",
                floor_config_json: '{"kind":"fixed","valueEth":"0.12"}',
            },
        ],
        tradingCommands: [
            {
                command_id: 1,
                job_id: "operator-job",
                status: "pending",
                requested_revision: 1,
            },
        ],
    };
    if (options.emptyIntent) declarations.priceTiers = [];
    f.context.inspectMaintenance = () => ({
        stage: "complete",
        leftovers: [],
        integrity: ["ok"],
        foreignKeys: [],
    });
    f.context.observeDeclarations = async () => declarations;
    f.context.startupMaintenance = PRODUCTION_STARTUP_MAINTENANCE.map(
        (spec) => ({
            ...spec,
            filename: `/workbench/runtime/${spec.artifact}`,
        }),
    );
    f.context.restartProcess = async (id) => {
        restartCalls++;
        const index = f.context.processes.findIndex((entry) => entry.id === id);
        const before = f.context.processes[index];
        const replacement = {
            ...before,
            intentionallyStopped: false,
            child: f.createChild(++nextPid),
        };
        if (options.wrongRestart && id === RUNTIME_PROCESS.Sync)
            replacement.artifact = "wrong-runtime.mjs";
        f.context.processes.splice(index, 1, replacement);
        if (id === RUNTIME_PROCESS.OffchainIngest) f.finishInput();
        if (
            id === RUNTIME_PROCESS.OpenSeaReconcileScheduler &&
            options.laterRest
        )
            f.state.placements[1].change_id = 27;
        return replacement;
    };
    f.context.runOneShot = async (spec) => {
        assert.ok(
            originals.every((entry) => entry.child.signalCode !== null),
            "Maintenance must run after every original actor exits",
        );
        maintenanceCalls++;
        f.actions.push(["maintenance", spec.id]);
        if (maintenanceCalls === 2 && options.dropChange)
            f.state.pendingChanges = [];
        if (maintenanceCalls === 2 && options.dropLink)
            f.state.placements[1].order_id = null;
        if (maintenanceCalls === 2 && options.rewriteIntent)
            declarations.tradingJobs[0].floor_wei = "1";
        if (maintenanceCalls === 2 && options.dropCoverage)
            f.state.validationProofs = [];
        if (maintenanceCalls === 2 && options.changeCoverage)
            proof.proof_block++;
        if (maintenanceCalls === 2 && options.removeOrder) {
            f.state.orders = f.state.orders.filter(
                (order) => order.id !== "expired-order",
            );
            f.state.validationProofs = f.state.validationProofs.filter(
                (item) => item.order_id !== "expired-order",
            );
        }
        return {
            artifact: spec.artifact,
            filename: spec.filename,
            code: options.failedMaintenance ? 1 : 0,
            signal: null,
            timedOut: false,
            outputLimit: false,
            stdoutPath: `/workbench/output/${options.duplicateLogs ? "duplicate" : spec.id}.stdout.log`,
            stderrPath: `/workbench/output/${options.duplicateLogs ? "duplicate" : spec.id}.stderr.log`,
        };
    };
    if (options.lostPending) {
        const read = f.context.queueState;
        f.context.queueState = async (input) => ({
            ...(await read(input)),
            ...(maintenanceCalls === 2 ? { matchingInputRetained: false } : {}),
        });
    }
    return { ...f, originals, declarations, coverageReads };
}

function pendingValidationFixture() {
    const f = fixture();
    const orderId = `0x${"2".repeat(64)}`;
    const row = {
        order_id: orderId,
        pending: 1,
        revision: 2,
        generation: 5,
        minimum_block: 104,
        required_at: 1_800_000_000,
        anchor_independent: 0,
        lease_version: 1,
    };
    const expected = structuredClone(row);
    f.state.orders.push({
        id: orderId,
        source_status: ORDER_SOURCE_STATUS.Active,
        state_revision: 2,
    });
    f.state.validationProofs.push(row);
    f.state.pendingDemand.push({ order_id: orderId });
    let released = false;
    const pendingValidation = {
        observePending: (state) =>
            assertPendingEventHeight(state, orderId, 104, expected),
        release() {
            assert.ok(
                f.context.processes.every(
                    (process) => process.child.pid >= 30000,
                ),
            );
            released = true;
            row.pending = 0;
            f.state.pendingDemand.length = 0;
        },
    };
    return { ...f, row, expected, pendingValidation, released: () => released };
}

test("startup checks the pending event requirement across stopped maintenance and reopen before healing", async () => {
    const f = pendingValidationFixture();
    const { restartProcess } = f.context;
    f.context.restartProcess = async (id) => {
        const replacement = await restartProcess(id);
        if (id === RUNTIME_PROCESS.Domain) f.row.lease_version++;
        return replacement;
    };
    const evidence = await executeStartupMaintenance(f.context, {
        pendingValidation: f.pendingValidation,
    });
    assert.deepEqual(evidence.pendingValidationRetention, {
        before: f.expected,
        after: f.expected,
        reopened: {
            ...f.expected,
            lease_version: f.expected.lease_version + 1,
        },
    });
    assert.equal(f.released(), true);
});

test("startup rejects a mutated pending row before any actor restarts or validation heals", async () => {
    const f = pendingValidationFixture();
    const { runOneShot } = f.context;
    f.context.runOneShot = async (spec) => {
        const result = await runOneShot(spec);
        f.row.lease_version++;
        return result;
    };
    await assert.rejects(
        executeStartupMaintenance(f.context, {
            pendingValidation: f.pendingValidation,
        }),
        {
            failureProperty:
                STARTUP_LIFECYCLE_PROPERTY.PendingValidationRetained,
        },
    );
    assert.equal(f.released(), false);
    assert.ok(
        f.context.processes.every((process) => process.child.pid < 30000),
    );
});

test("complete runtime restart invokes real-artifact maintenance in order and preserves nonempty declared intent", async () => {
    const f = fixture();
    const evidence = await executeStartupMaintenance(f.context);
    assert.equal(
        evidence.restarted.length,
        PRODUCTION_RUNTIME_PROCESSES.length,
    );
    assert.deepEqual(
        evidence.maintenance.map((item) => item.artifact),
        PRODUCTION_STARTUP_MAINTENANCE.map((item) => item.artifact),
    );
    assert.deepEqual(evidence.declarations.before, evidence.declarations.after);
    assert.ok(
        Object.values(evidence.declarations.counts).every((count) => count > 0),
    );
    assert.equal(evidence.finalQueue.streamMessages, 0);
    assert.deepEqual(
        evidence.coverageRetention.before,
        evidence.coverageRetention.after,
    );
    assert.deepEqual(f.coverageReads.slice(0, 2), [
        { maintenanceCalls: 0, restartCalls: 0 },
        { maintenanceCalls: 2, restartCalls: 0 },
    ]);
    assert.ok(
        evidence.restarted.every((actor) => actor.pid !== actor.previousPid),
    );
    assert.equal(
        f.actions.filter((action) => action[0] === "sources-closed").length,
        2,
    );
});

test("empty completed coverage cannot qualify the maintenance retention fixture", async () => {
    for (const options of [
        { emptyCoverage: true },
        { pendingCoverage: true },
        { incompleteCoverage: true },
    ]) {
        const f = fixture(options);
        await assert.rejects(executeStartupMaintenance(f.context), (error) => {
            assert.equal(
                error.failureProperty,
                STARTUP_LIFECYCLE_PROPERTY.CoverageFixture,
            );
            assert.deepEqual(
                error.simulation.lifecycle.coverageRetention.before
                    .validationProofs,
                f.state.validationProofs,
            );
            return /nonempty completed validation coverage/.test(error.message);
        });
        assert.ok(!f.actions.some(([action]) => action === "maintenance"));
    }
});

test("lost or changed saved coverage fails before any actor restarts with both snapshots retained", async () => {
    for (const options of [{ dropCoverage: true }, { changeCoverage: true }]) {
        const f = fixture(options);
        await assert.rejects(executeStartupMaintenance(f.context), (error) => {
            assert.equal(
                error.failureProperty,
                STARTUP_LIFECYCLE_PROPERTY.CoverageRetained,
            );
            const retained = error.simulation.lifecycle.coverageRetention;
            assert.equal(retained.before.validationProofs.length, 1);
            assert.notDeepEqual(
                retained.before.validationProofs,
                retained.after.validationProofs,
            );
            assert.deepEqual(retained.retainedOrderIds, [f.input.orderId]);
            assert.deepEqual(f.coverageReads.at(-1), {
                maintenanceCalls: 2,
                restartCalls: 0,
            });
            assert.ok(
                f.context.processes.every(
                    (entry) => entry.child.signalCode === "SIGKILL",
                ),
            );
            return /preserve saved completed validation coverage unchanged/.test(
                error.message,
            );
        });
    }
});

test("proof removal for a genuinely removed order does not violate retained-order coverage", async () => {
    const f = fixture({ removeOrder: true });
    const evidence = await executeStartupMaintenance(f.context);
    assert.deepEqual(evidence.coverageRetention.removedOrderIds, [
        "expired-order",
    ]);
    assert.deepEqual(evidence.coverageRetention.retainedOrderIds, [
        f.input.orderId,
    ]);
    assert.ok(
        evidence.events.some(
            (item) =>
                item.event === STARTUP_LIFECYCLE_PROPERTY.CoverageRetained,
        ),
    );
});

test("an empty declaration fixture cannot qualify startup preservation", async () => {
    const f = fixture({ emptyIntent: true });
    await assert.rejects(executeStartupMaintenance(f.context), (error) => {
        assert.equal(error.failureProperty, STARTUP_LIFECYCLE_PROPERTY.Fixture);
        return /nonempty priceTiers/.test(error.message);
    });
    assert.equal(f.actions.length, 0);
});

test("startup failure and overwritten one-shot logs retain their failed property", async () => {
    for (const options of [
        { failedMaintenance: true },
        { duplicateLogs: true },
    ]) {
        const f = fixture(options);
        await assert.rejects(executeStartupMaintenance(f.context), (error) => {
            assert.equal(
                error.failureProperty,
                STARTUP_LIFECYCLE_PROPERTY.Maintenance,
            );
            assert.equal(error.simulation.reachedFaultBoundary, true);
            return true;
        });
    }
});

test("startup cleanup cannot silently discard retained raw input", async () => {
    const f = fixture({ lostPending: true });
    await assert.rejects(executeStartupMaintenance(f.context), (error) => {
        assert.equal(
            error.failureProperty,
            STARTUP_LIFECYCLE_PROPERTY.Retained,
        );
        return /preserve the pending external input/.test(error.message);
    });
});

test("a materially changed job remains a failure even when a probe reuses its object", async () => {
    const f = fixture({ rewriteIntent: true });
    await assert.rejects(executeStartupMaintenance(f.context), (error) => {
        assert.equal(
            error.failureProperty,
            STARTUP_LIFECYCLE_PROPERTY.Preserved,
        );
        return /preserve declared/.test(error.message);
    });
});

test("missing actors, wrong runtime and reordered maintenance cannot qualify a complete startup", async () => {
    const missing = fixture();
    missing.context.processes.pop();
    await assert.rejects(
        executeStartupMaintenance(missing.context),
        /complete declared runtime/,
    );
    const wrong = fixture({ wrongRestart: true });
    await assert.rejects(executeStartupMaintenance(wrong.context), (error) => {
        assert.equal(
            error.failureProperty,
            STARTUP_LIFECYCLE_PROPERTY.Restarted,
        );
        return true;
    });
    const reordered = fixture();
    reordered.context.startupMaintenance.reverse();
    await assert.rejects(
        executeStartupMaintenance(reordered.context),
        /SQLite then NATS/,
    );
});

test("startup cannot substitute a new price read for retained work or lose an applied link", async () => {
    for (const options of [{ dropChange: true }, { dropLink: true }]) {
        const f = fixture(options);
        await assert.rejects(executeStartupMaintenance(f.context), {
            failureProperty: STARTUP_LIFECYCLE_PROPERTY.Retained,
        });
        assert.ok(
            f.context.processes.every((actor) => actor.child.pid < 30000),
        );
    }
});

test("a later REST refresh can replace the witnessed stream placement only after reopen", async () => {
    const f = fixture({ laterRest: true });
    const evidence = await executeStartupMaintenance(f.context);
    assert.equal(evidence.reopenedListing.change_id, 2);
    assert.equal(evidence.finalState.placements[1].change_id, 27);
    await assert.rejects(
        executeStartupMaintenance(fixture({ replacedChange: true }).context),
        /retained stream listing/,
    );
});

test("offline maintenance cannot restart over an unfinished or broken database", async () => {
    for (const change of [
        { stage: "orders" },
        { leftovers: ["market_rebuild_orders"] },
        { integrity: ["corrupt"] },
        { foreignKeys: [{ table: "orders" }] },
    ]) {
        const f = fixture();
        const inspect = f.context.inspectMaintenance;
        f.context.inspectMaintenance = () => ({ ...inspect(), ...change });
        await assert.rejects(executeStartupMaintenance(f.context));
        assert.ok(
            f.context.processes.every((entry) => entry.child.pid < 30000),
        );
    }
});
