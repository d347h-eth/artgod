import { AckPolicy, DeliverPolicy, type ConsumerInfo } from "nats";
import { describe, expect, it, vi } from "vitest";
import { runtimeNatsInboxPrefix } from "../security/nats-runtime.js";
import { subscribeNatsPushConsumer } from "./nats-push-consumer.js";

vi.mock("../security/nats-runtime.js", () => ({
    runtimeNatsInboxPrefix: vi.fn(),
}));

const prefix = "_INBOX.current.worker";
const desired = {
    stream: "fixture",
    consumerName: "worker",
    subject: "fixture.job",
    deliverPolicy: DeliverPolicy.All,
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
        },
    } as ConsumerInfo;
    const info = vi.fn().mockResolvedValue(existing);
    const update = vi.fn().mockResolvedValue(existing);
    const subscribe = vi.fn();
    const attach = () =>
        subscribeNatsPushConsumer({ subscribe }, { info, update }, desired);
    return { existing, info, update, subscribe, attach };
}

describe("durable push delivery", () => {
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
        f.existing.config.deliver_subject = `${prefix}.current`;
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
        await f.attach();
        expect(f.subscribe).toHaveBeenCalledOnce();
    });

    it("never binds when the broker still reports the stale inbox", async () => {
        const f = fixture();
        await expect(f.attach()).rejects.toThrow(/address did not update/);
        expect(f.subscribe).not.toHaveBeenCalled();
    });
});
