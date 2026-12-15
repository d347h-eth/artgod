import assert from "node:assert/strict";
import { OPENSEA_STREAM_EVENT_TYPE } from "../../../../shared/opensea/payload.ts";
import { OFFCHAIN_OBSERVATION_CHANNEL } from "../../../../indexer/src/domain/offchain-jobs.ts";
import {
    ORDERBOOK_VENUE,
    ORDER_SOURCE_STATUS,
} from "../../../../shared/market-data/orders.ts";
import {
    PRODUCTION_RUNTIME_PROCESSES,
    RUNTIME_PROCESS,
} from "../runtime-manifest.mjs";

// These doubles verify the fault driver's guards and evidence accounting only.
// Real process, broker and SQLite behavior require the separate VM scenarios.
export function processFixture(options = {}) {
    const actions = [];
    const input = {
        orderId: `0x${"1".repeat(64)}`,
        sourceEventAt: 1_800_000_001,
        expectedSourceStatus: ORDER_SOURCE_STATUS.Inactive,
        listingId: `0x${"3".repeat(64)}`,
        eventType: OPENSEA_STREAM_EVENT_TYPE.ItemMetadataUpdated,
        tokenId: "2",
        collectionId: 1,
        nftId: "ethereum/fixture/2",
        metadataName: "Recovered metadata",
    };
    const state = {
        observations: [],
        metadata: [],
        pendingChanges: [],
        pendingFetches: [],
        placements: [input.orderId, input.listingId].map((id) => ({
            venue: ORDERBOOK_VENUE.OpenSea,
            native_id: id,
            order_id: id,
            market_id: 1,
            position: 1,
            change_id: 1,
            present: 1,
            settled_at: 100,
        })),
        orders: [
            { id: input.orderId, source_status: ORDER_SOURCE_STATUS.Active },
        ],
        pendingDemand: [],
        pendingOutbox: [],
        unfinishedMaker: [],
        recovery: [],
    };
    let pending = false;
    let restartedBroker = false;
    const finishInput = () => {
        pending = false;
        if (!options.missingObservation)
            state.observations.push(
                {
                    nft_id: input.nftId,
                    event_type: input.eventType,
                    source_event_at: input.sourceEventAt,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                },
                {
                    order_id: input.listingId,
                    source_event_at: input.sourceEventAt,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                },
            );
        if (!options.missingMetadata)
            state.metadata.push({
                token_id: input.tokenId,
                name: input.metadataName,
            });
        if (!options.missingCanonicalChange)
            Object.assign(state.placements[1], {
                change_id: options.replacedChange ? 66 : 2,
                position: 2,
                market_id: 1,
            });
        if (!options.pendingChange) state.pendingChanges = [];
        if (options.pendingDemand)
            state.pendingDemand.push({ order_id: input.orderId });
    };
    const child = (pid) => ({
        pid,
        exitCode: null,
        signalCode: null,
        paused: false,
        kill(signal) {
            actions.push(["signal", pid, signal]);
            if (signal === "SIGSTOP") this.paused = true;
            else if (signal === "SIGCONT") {
                this.paused = false;
                if (restartedBroker) finishInput();
            }
            return true;
        },
    });
    const spec = PRODUCTION_RUNTIME_PROCESSES.find(
        (entry) => entry.id === RUNTIME_PROCESS.OffchainIngest,
    );
    const original = {
        ...spec,
        filename: `/workbench/runtime/${spec.artifact}`,
        child: child(10001),
    };
    const processes = [original];
    const broker = { child: child(20001), url: "nats://127.0.0.1:4222" };
    const context = {
        processes,
        broker,
        async readProcessState(target) {
            assert.equal(target, original.child);
            return options.notPaused ? "R" : target.paused ? "T" : "R";
        },
        async stopProcess(target, signal) {
            actions.push(["stop", target.pid, signal]);
            target.signalCode = signal;
        },
        async restartProcess(id) {
            assert.equal(id, original.id);
            const replacement = {
                ...original,
                child: child(options.samePid ? 10001 : 10002),
                intentionallyStopped: false,
            };
            if (options.wrongArtifact) replacement.artifact = "other.mjs";
            processes.splice(0, 1, replacement);
            finishInput();
            return replacement;
        },
        async restartBroker() {
            actions.push(["broker-restart"]);
            broker.child = child(20002);
            restartedBroker = true;
            return broker;
        },
        async emitExternalInput() {
            actions.push(["external-input"]);
            pending = true;
            if (!options.missingChange)
                state.pendingChanges.push({
                    venue: ORDERBOOK_VENUE.OpenSea,
                    native_id: input.listingId,
                    change_id: 2,
                    market_id: 1,
                    position: 2,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                    source_event_at: input.sourceEventAt,
                    present: 1,
                    prepared: 0,
                    quarantined_at: null,
                });
            if (!options.missingWithdrawal) {
                Object.assign(state.placements[0], {
                    change_id: 3,
                    present: 0,
                });
                state.orders[0].source_status = ORDER_SOURCE_STATUS.Inactive;
            }
            return input;
        },
        async closeSources() {
            actions.push(["sources-closed"]);
        },
        async queueState(actualInput) {
            assert.deepEqual(actualInput, input);
            return {
                stream: "SIMULATION",
                consumer: "offchain-ingest-1",
                pending: pending ? 1 : 0,
                ackPending: 0,
                streamMessages: pending ? 1 : 0,
                matchingInputRetained:
                    pending &&
                    !options.noRetainedInput &&
                    !(options.lostOnRestart && restartedBroker),
                retainedSequence:
                    options.changedSequence && restartedBroker ? 43 : 42,
            };
        },
        async observe() {
            return structuredClone(state);
        },
        async eventually(check, label) {
            if (!(await check()))
                throw new Error(`Unreached test boundary: ${label}`);
        },
    };
    return {
        context,
        actions,
        state,
        input,
        original,
        broker,
        createChild: child,
        finishInput,
    };
}
