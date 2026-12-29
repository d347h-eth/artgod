import { describe, expect, it, vi } from "vitest";
import { DeliverPolicy, type ConsumerAPI, type ConsumerConfig } from "nats";
import { SETTINGS_KEY } from "@artgod/shared/config/generated-settings-defaults";
import { SYNC_WORK_CLASS } from "@artgod/shared/types/sync-work-class";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "@artgod/shared/queue/nats-trading-signals";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import { provisionInstalledConsumers } from "../src/infra/queue/nats-job-stream-maintenance.js";
import { resolveNatsConsumerConfigUpdate } from "@artgod/shared/queue/nats-push-consumer";
import { OPENSEA_RECONCILE_WORKER_POLICY } from "../src/config/opensea-reconcile-worker.js";
import { natsJobConsumerName } from "../src/domain/nats-consumers.js";
import { ORDERBOOK_VENUE } from "../src/domain/orderbook.js";
import { fetchQueue } from "../src/application/offchain/market-fetch.js";

describe("NATS consumer config reconciliation", () => {
    it("provisions the configured worker capacities while gap work stays serial", async () => {
        const configs = new Map<string, ConsumerConfig>();
        const consumers = {
            async info(stream: string, name: string) {
                if (!configs.has(name)) throw { code: "404" };
                return { name, stream_name: stream, config: configs.get(name) };
            },
            add: vi.fn(async (_stream: string, config: ConsumerConfig) => {
                configs.set(config.name!, config);
            }),
            update: vi.fn(),
        };
        const provision = () =>
            provisionInstalledConsumers(
                { consumers: consumers as unknown as ConsumerAPI },
                "fixture",
                "epoch",
                1,
                {
                    [SETTINGS_KEY.BACKFILL_WORKER_COUNT]: "4",
                    [SETTINGS_KEY.BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY]:
                        "3",
                },
            );
        await provision();
        const backfill = natsJobConsumerName(QUEUE_NAMES.BackfillSync, 1);
        const artifacts = QUEUE_NAMES.CollectionExtensionArtifacts;
        expect(configs.get(backfill)?.max_ack_pending).toBe(4);
        expect(
            configs.get(natsJobConsumerName(artifacts, 1))?.max_ack_pending,
        ).toBe(3);
        expect(
            configs.get(
                natsJobConsumerName(artifacts, 1, SYNC_WORK_CLASS.GapRepair),
            )?.max_ack_pending,
        ).toBe(1);
        expect(configs.get(NATS_BIDDING_SIGNAL_CONSUMER)?.deliver_policy).toBe(
            DeliverPolicy.New,
        );
        expect(configs.get(NATS_BIDDING_SIGNAL_CONSUMER)?.max_ack_pending).toBe(
            1,
        );
        consumers.add.mockClear();
        await provision();
        expect(consumers.add).not.toHaveBeenCalled();
        expect(consumers.update).not.toHaveBeenCalled();
    });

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
