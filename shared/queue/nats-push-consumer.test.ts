import {
    AckPolicy,
    DeliverPolicy,
    ReplayPolicy,
    type ConsumerInfo,
} from "nats";
import { describe, expect, it, vi } from "vitest";
import { runtimeNatsInboxPrefix } from "../security/nats-runtime.js";
import {
    provisionNatsPushConsumer,
    subscribeNatsPushConsumer,
} from "./nats-push-consumer.js";

vi.mock("../security/nats-runtime.js", () => ({
    runtimeNatsInboxPrefix: vi.fn(),
}));

const owner = { epoch: "current", role: "worker" };
const prefix = "_INBOX.current.worker";
const currentDelivery = `${prefix}.consumer.worker`;
const desired = {
    stream: "fixture",
    consumerName: "worker",
    subject: "fixture.job",
    deliverPolicy: DeliverPolicy.All,
    maxAckPending: 1,
} as const;

function fixture() {
    vi.mocked(runtimeNatsInboxPrefix).mockReturnValue(prefix);
    const existing = {
        name: desired.consumerName,
        stream_name: desired.stream,
        config: {
            durable_name: desired.consumerName,
            filter_subject: desired.subject,
            deliver_policy: desired.deliverPolicy,
            ack_policy: AckPolicy.Explicit,
            deliver_subject: "_INBOX.legacy",
            max_ack_pending: 1,
            ack_wait: 30_000_000_000,
            max_deliver: -1,
            replay_policy: ReplayPolicy.Instant,
        },
    } as ConsumerInfo;
    const info = vi.fn().mockResolvedValue(existing);
    const update = vi.fn().mockResolvedValue(existing);
    const subscribe = vi.fn();
    const add = vi.fn();
    const provision = () =>
        provisionNatsPushConsumer({ info, update, add }, owner, desired);
    const attach = () =>
        subscribeNatsPushConsumer({ subscribe }, { info, update }, desired);
    return { existing, info, update, add, subscribe, attach, provision };
}

describe("durable push delivery", () => {
    it("an installed worker may not redirect a durable", async () => {
        const f = fixture();
        await expect(f.attach()).rejects.toThrow();
        expect(f.update).not.toHaveBeenCalled();
        expect(f.subscribe).not.toHaveBeenCalled();
    });

    it("an installed worker may not implicitly create a missing durable", async () => {
        const f = fixture();
        f.info.mockRejectedValue({ code: "404" });
        await expect(f.attach()).rejects.toThrow();
        expect(f.subscribe).not.toHaveBeenCalled();
    });

    it.each([
        { filter_subject: undefined },
        { filter_subject: "other" },
        { filter_subjects: [desired.subject, "other"] },
        { deliver_subject: undefined },
        { deliver_group: "other" },
        { deliver_policy: DeliverPolicy.New },
        { ack_policy: AckPolicy.None },
    ])("refuses to repurpose an incompatible consumer %o", async (config) => {
        const f = fixture();
        Object.assign(f.existing.config, config);
        await expect(f.attach()).rejects.toThrow(/durable push consumer/);
        expect(f.update).not.toHaveBeenCalled();
        expect(f.subscribe).not.toHaveBeenCalled();
    });

    it("leaves an active subscriber alone", async () => {
        const f = fixture();
        f.existing.push_bound = true;
        await expect(f.attach()).rejects.toThrow(/already bound/);
        expect(f.update).not.toHaveBeenCalled();
    });

    it("keeps the current inbox and preserves unscoped source delivery", async () => {
        const f = fixture();
        f.existing.config.deliver_subject = currentDelivery;
        await f.attach();
        vi.mocked(runtimeNatsInboxPrefix).mockReturnValue(undefined);
        f.existing.config.deliver_subject = "_INBOX.legacy";
        await f.attach();
        expect(f.update).not.toHaveBeenCalled();
        expect(f.subscribe).toHaveBeenCalledTimes(2);
    });

    it("checks the stored inbox when the update response still shows the old one", async () => {
        const f = fixture();
        f.update.mockImplementationOnce(async (_stream, _name, patch) => {
            expect(patch.deliver_subject.startsWith(`${prefix}.`)).toBe(true);
            f.info.mockResolvedValue({
                ...f.existing,
                config: { ...f.existing.config, ...patch },
            });
            return f.existing;
        });
        await f.provision();
        await f.attach();
        expect(f.update).toHaveBeenCalledOnce();
        expect(f.subscribe).toHaveBeenCalledOnce();
    });

    it("creates missing durables only in maintenance, then binds without update", async () => {
        const f = fixture();
        f.info.mockRejectedValueOnce({ code: "404" });
        f.add.mockImplementation(async (_, config) => {
            Object.assign(f.existing.config, config);
        });
        await f.provision();
        expect(f.add).toHaveBeenCalledExactlyOnceWith(
            desired.stream,
            expect.objectContaining({
                durable_name: desired.consumerName,
                name: desired.consumerName,
                deliver_subject: currentDelivery,
                filter_subject: desired.subject,
                deliver_policy: desired.deliverPolicy,
                ack_policy: AckPolicy.Explicit,
            }),
        );
        await f.provision();
        await f.attach();
        expect(f.subscribe.mock.calls[0]?.[1].isBind).toBe(true);
        expect(f.update).not.toHaveBeenCalled();
    });

    it.each([
        { deliver_subject: `${prefix}.consumer.different` },
        { max_deliver: 1 },
        { inactive_threshold: 1 },
        { rate_limit_bps: 1 },
        { max_ack_pending: 500 },
        { headers_only: true },
        { backoff: [10] },
        { pause_until: "2029-01-01T00:00:00Z" },
    ])(
        "maintenance corrects stored delivery drift %o before workers bind",
        async (drift) => {
            const f = fixture();
            Object.assign(
                f.existing.config,
                { deliver_subject: currentDelivery },
                drift,
            );
            await expect(f.attach()).rejects.toThrow(/maintenance-provisioned/);
            expect(f.update).not.toHaveBeenCalled();
            f.update.mockImplementationOnce(async (_, __, patch) =>
                Object.assign(f.existing.config, patch),
            );
            await f.provision();
            await f.attach();
            expect(f.update).toHaveBeenCalledOnce();
            expect(f.add).not.toHaveBeenCalled();
        },
    );

    it("preserves source and public consumer creation and configuration updates", async () => {
        const f = fixture();
        vi.mocked(runtimeNatsInboxPrefix).mockReturnValue(undefined);
        f.info.mockRejectedValueOnce({ code: "404" });
        await f.attach();
        expect(f.subscribe.mock.calls[0]?.[1].isBind).toBeFalsy();
        f.existing.config.max_ack_pending = 2;
        await f.attach();
        expect(f.update).toHaveBeenCalledExactlyOnceWith(
            desired.stream,
            desired.consumerName,
            { max_ack_pending: 1 },
        );
        expect(f.subscribe.mock.calls[1]?.[1].isBind).toBe(true);
    });

    it("never binds when the broker still reports the stale inbox", async () => {
        const f = fixture();
        await expect(f.provision()).rejects.toThrow(/maintenance-provisioned/);
        expect(f.subscribe).not.toHaveBeenCalled();
    });
});
