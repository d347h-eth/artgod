import { describe, expect, it } from "vitest";
import { resolveNatsConsumerConfigUpdate } from "@artgod/shared/queue/nats-push-consumer";
import { OPENSEA_RECONCILE_WORKER_POLICY } from "../src/config/opensea-reconcile-worker.js";
import { natsJobConsumerName } from "../src/domain/nats-consumers.js";
import { ORDERBOOK_VENUE } from "../src/domain/orderbook.js";
import { fetchQueue } from "../src/application/offchain/market-fetch.js";

describe("NATS consumer config reconciliation", () => {
    it.each([ORDERBOOK_VENUE.OpenSea, ORDERBOOK_VENUE.Vvv])(
        "keeps the existing %s fetch durable and its delivery position on upgrade",
        (venue) => {
            expect(natsJobConsumerName(fetchQueue(venue), 1)).toBe(
                `${venue}-reconcile-1`,
            );
        },
    );
    it("applies the reconciliation policy to an existing durable consumer", () => {
        const { maxInFlight, ackWaitMs, extendLeaseMs } =
            OPENSEA_RECONCILE_WORKER_POLICY;
        expect(extendLeaseMs).toBeLessThan(ackWaitMs);
        expect(
            resolveNatsConsumerConfigUpdate(
                { max_ack_pending: 5, ack_wait: 60_000_000_000 },
                { maxAckPending: maxInFlight, ackWaitMs },
            ),
        ).toEqual({ max_ack_pending: 1, ack_wait: 30_000_000_000 });
    });
    it("updates stale max ack pending from runtime max in-flight config", () => {
        expect(
            resolveNatsConsumerConfigUpdate(
                { max_ack_pending: 1, ack_wait: 30_000_000_000 },
                { maxAckPending: 5 },
            ),
        ).toEqual({ max_ack_pending: 5 });
    });

    it("updates stale ack wait using JetStream nanoseconds", () => {
        expect(
            resolveNatsConsumerConfigUpdate(
                { max_ack_pending: 5, ack_wait: 30_000_000_000 },
                { ackWaitMs: 45_000 },
            ),
        ).toEqual({ ack_wait: 45_000_000_000 });
    });

    it("leaves matching consumer config unchanged", () => {
        expect(
            resolveNatsConsumerConfigUpdate(
                { max_ack_pending: 5, ack_wait: 45_000_000_000 },
                { maxAckPending: 5, ackWaitMs: 45_000 },
            ),
        ).toEqual({});
    });
});
