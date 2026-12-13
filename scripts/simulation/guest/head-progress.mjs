import assert from "node:assert/strict";

import { marketWorkDrained } from "./market-state.mjs";

export const HEAD_PROGRESS_EVENT = Object.freeze({
    Start: "head-progress-started",
    Advance: "head-progress",
    Cut: "head-progress-cut",
});
export const HEAD_PROGRESS_PROPERTY = Object.freeze({
    Contract: "bounded-head-progress-contract",
    Exhausted: "bounded-head-progress-exhausted",
});
const POLL_MS = 1_000;

/** Whether publication may stop after admitted business work drains. Acquisition
 * and mature header checks still have to finish against the resulting fixed cut. */
export function publishedBusinessWorkDrained(observation, retainedMessages) {
    return (
        marketWorkDrained(observation) &&
        observation.pendingDemand.length === 0 &&
        observation.pendingOutbox.length === 0 &&
        observation.unfinishedMaker.length === 0 &&
        observation.recovery.length === 0 &&
        retainedMessages === 0
    );
}

/** A finite external chain producer. Every header comes from the immutable ledger. */
export function createHeadProgress({
    world,
    ledger,
    maximumHead,
    providers,
    now = Date.now,
    schedule = setInterval,
    cancel = clearInterval,
}) {
    assert.ok(
        Number.isSafeInteger(maximumHead) && maximumHead <= ledger.maximumBlock,
        "Head progress needs an explicit ceiling inside the external ledger",
    );
    assert.ok(
        providers.length > 0 && new Set(providers).size === providers.length,
    );
    let active = false;
    let started = false;
    let timer;
    let failure;
    let cut;
    let published;
    const events = [];
    const view = () => {
        const first = world.providerView(providers[0]);
        for (const provider of providers)
            assert.deepEqual(
                world.providerView(provider),
                first,
                "Automatic progress requires an explicitly coherent provider view",
            );
        assert.ok(
            first.head <= maximumHead,
            "A head producer cannot publish beyond its declared ceiling",
        );
        if (published)
            assert.ok(
                first.branch === published.branch &&
                    first.head >= published.head,
                "Active head progress cannot rewind its published chain or switch branches",
            );
        published = { ...first };
        return first;
    };
    const record = (event) => {
        events.push(event);
        world.recordExternal(event);
    };
    const advance = () => {
        if (!active) return;
        const current = view();
        let head = current.head;
        let block = ledger.blockAt(current.branch, head);
        const time = Math.floor(now() / 1000);
        assert.ok(
            block.timestamp <= time,
            "The producer cannot start from a future published header",
        );
        if (head === maximumHead) {
            const interval =
                block.timestamp -
                ledger.blockAt(current.branch, head - 1).timestamp;
            if (time >= block.timestamp + interval)
                throw Object.assign(
                    new Error(
                        "The declared finite head-progress history is exhausted",
                    ),
                    { property: HEAD_PROGRESS_PROPERTY.Exhausted },
                );
            return;
        }
        while (head < maximumHead) {
            const next = ledger.blockAt(current.branch, head + 1);
            assert.equal(
                next.parentHash,
                block.hash,
                "Head progress cannot splice a different parent",
            );
            assert.ok(
                next.timestamp > block.timestamp,
                "Head progress requires increasing immutable timestamps",
            );
            if (next.timestamp > time) break;
            head++;
            block = next;
        }
        if (head !== current.head) {
            world.advanceHead(head);
            published = { branch: current.branch, head };
            record({
                type: HEAD_PROGRESS_EVENT.Advance,
                branch: current.branch,
                previousHead: current.head,
                head,
                hash: block.hash,
                timestamp: block.timestamp,
                publishedAt: time,
            });
        }
    };
    const tick = () => {
        try {
            advance();
        } catch (error) {
            error.property ??= HEAD_PROGRESS_PROPERTY.Contract;
            failure = error;
            active = false;
            if (timer !== undefined) cancel(timer);
        }
    };
    return {
        start() {
            assert.equal(
                started,
                false,
                "An external head producer can start only once",
            );
            started = active = true;
            try {
                record({
                    type: HEAD_PROGRESS_EVENT.Start,
                    ...view(),
                    startedAt: Math.floor(now() / 1000),
                });
            } catch (error) {
                error.property ??= HEAD_PROGRESS_PROPERTY.Contract;
                failure = error;
                active = false;
                throw error;
            }
            tick();
            if (failure) throw failure;
            timer = schedule(tick, POLL_MS);
            timer.unref?.();
        },
        assertHealthy() {
            if (failure) throw failure;
        },
        stop() {
            if (timer !== undefined) cancel(timer);
            active = false;
            if (!started) return undefined;
            if (!cut) {
                const current = world.providerView(providers[0]);
                const block = ledger.blockAt(current.branch, current.head);
                cut = {
                    type: HEAD_PROGRESS_EVENT.Cut,
                    ...current,
                    hash: block.hash,
                    timestamp: block.timestamp,
                    stoppedAt: Math.floor(now() / 1000),
                    ...(failure ? { failure: failure.message } : {}),
                };
                record(cut);
            }
            return cut;
        },
        evidence() {
            return { started, active, maximumHead, cut, events: [...events] };
        },
    };
}
