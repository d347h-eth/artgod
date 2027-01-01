import { expect, it, vi } from "vitest";
import { connect, JSONCodec, type NatsConnection } from "nats";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "@artgod/shared/queue/nats-trading-signals";
import { subscribeNatsPushConsumer } from "@artgod/shared/queue/nats-push-consumer";
import { TRADING_JOB_SIGNAL_KIND } from "@artgod/shared/types";
import { NatsBiddingJobCommandSignalListener } from "./nats-bidding-job-command-signal-listener.js";

vi.mock("nats", async (load) => ({
    ...(await load<typeof import("nats")>()),
    connect: vi.fn(),
}));
vi.mock("@artgod/shared/queue/nats-push-consumer", () => ({
    subscribeNatsPushConsumer: vi.fn(),
}));

it("binds one wake credit and awaits the current handler before reading another wake", async () => {
    const messages = [1, 2].map((id) => ({
        data: JSONCodec().encode({
            kind: TRADING_JOB_SIGNAL_KIND.BiddingJobsChanged,
            commandIds: [id],
            jobIds: [String(id)],
            publishedAt: new Date().toISOString(),
        }),
        ack: vi.fn(),
        nak: vi.fn(),
        term: vi.fn(),
    }));
    const subscription = {
        drain: vi.fn(),
        async *[Symbol.asyncIterator]() {
            yield* messages;
        },
    };
    vi.mocked(subscribeNatsPushConsumer).mockResolvedValueOnce(
        subscription as unknown as Awaited<
            ReturnType<typeof subscribeNatsPushConsumer>
        >,
    );
    vi.mocked(connect).mockResolvedValueOnce({
        jetstreamManager: async () => ({
            streams: { info: vi.fn() },
            consumers: {},
        }),
        jetstream: vi.fn(),
        drain: async () => {},
    } as unknown as NatsConnection);
    const listener = new NatsBiddingJobCommandSignalListener({
        natsUrl: "nats://127.0.0.1:42720",
        streamPrefix: "fixture",
        consumerName: NATS_BIDDING_SIGNAL_CONSUMER,
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const handle = vi.fn(async () => {
        await held;
    });
    const running = await listener.start(handle);
    try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(handle).toHaveBeenCalledOnce();
        expect(messages[0].ack).not.toHaveBeenCalled();
        expect(
            vi.mocked(subscribeNatsPushConsumer).mock.calls[0][2].maxAckPending,
        ).toBe(1);
        release();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(handle).toHaveBeenCalledTimes(2);
        expect(
            messages.every((message) => message.ack.mock.calls.length === 1),
        ).toBe(true);
    } finally {
        release();
        await running.shutdown();
    }
});
