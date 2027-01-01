import {
    AckPolicy,
    consumerOpts,
    createInbox,
    DeliverPolicy,
    nanos,
    ReplayPolicy,
    type ConsumerAPI,
    type ConsumerInfo,
    type ConsumerUpdateConfig,
    type JetStreamClient,
    type JetStreamSubscription,
} from "nats";
import { runtimeNatsInboxPrefix } from "../security/nats-runtime.js";

type DesiredConsumerConfig = {
    maxAckPending?: number;
    ackWaitMs?: number;
};

type PushConsumer = DesiredConsumerConfig & {
    stream: string;
    consumerName: string;
    subject: string;
    deliverPolicy: DeliverPolicy.All | DeliverPolicy.New;
};

type ConsumerConfigSnapshot = Pick<
    ConsumerInfo["config"],
    "max_ack_pending" | "ack_wait"
>;

// Computes mutable durable consumer settings that drifted from runtime config.
export function resolveNatsConsumerConfigUpdate(
    existing: ConsumerConfigSnapshot,
    desired: DesiredConsumerConfig,
): Partial<ConsumerUpdateConfig> {
    const update: Partial<ConsumerUpdateConfig> = {};
    if (
        desired.maxAckPending !== undefined &&
        existing.max_ack_pending !== desired.maxAckPending
    ) {
        update.max_ack_pending = desired.maxAckPending;
    }
    if (desired.ackWaitMs !== undefined) {
        const ackWaitNanos = nanos(desired.ackWaitMs);
        if (existing.ack_wait !== ackWaitNanos) {
            update.ack_wait = ackWaitNanos;
        }
    }
    return update;
}

type ConsumerLookup = Pick<ConsumerAPI, "info">;

function deliverySubject(prefix: string, name: string): string {
    return `${prefix}.consumer.${name}`;
}

export function resolveNatsConsumerDelivery(
    bootstrap: { epoch: string; role: string },
    consumerName: string,
): string {
    return deliverySubject(runtimeNatsInboxPrefix(bootstrap)!, consumerName);
}

async function lookup(
    consumers: ConsumerLookup,
    { stream, consumerName }: PushConsumer,
): Promise<ConsumerInfo | undefined> {
    try {
        return await consumers.info(stream, consumerName);
    } catch (error) {
        const code = (error as { code?: string | number })?.code;
        if (code !== "404" && code !== 404) throw error;
        return undefined;
    }
}

// Only installed startup maintenance may create a durable or change its
// delivery address. Never delete/recreate a cursor, even after an interrupted
// update. A fresh INFO is authoritative on NATS versions returning old data.
export async function provisionNatsPushConsumer(
    consumers: Pick<ConsumerAPI, "info" | "add" | "update">,
    owner: { epoch: string; role: string },
    desired: PushConsumer,
): Promise<void> {
    const { stream, consumerName, subject, deliverPolicy } = desired;
    const destination = resolveNatsConsumerDelivery(owner, consumerName);
    const existing = await lookup(consumers, desired);
    const config = {
        name: consumerName,
        durable_name: consumerName,
        filter_subject: subject,
        deliver_subject: destination,
        deliver_policy: deliverPolicy,
        ack_policy: AckPolicy.Explicit,
        ack_wait: nanos(desired.ackWaitMs ?? DEFAULT_ACK_WAIT_MS),
        max_ack_pending: desired.maxAckPending ?? DEFAULT_MAX_ACK_PENDING,
        max_deliver: -1,
        replay_policy: ReplayPolicy.Instant,
    };
    if (existing) {
        const inbox = unboundDeliverySubject(existing, desired);
        if (inbox === destination && matchesInstalledPolicy(existing, desired))
            return;
        // nats.js merges the server config into updates. Explicitly clear
        // mutable overrides and use the exact single-filter API.
        const patch = {
            ...config,
            filter_subjects: undefined,
            inactive_threshold: 0,
            backoff: undefined,
            rate_limit_bps: 0,
            headers_only: false,
            pause_until: undefined,
        };
        await consumers.update(stream, consumerName, patch);
    } else {
        await consumers.add(stream, config);
    }
    assertInstalledConsumer(
        await consumers.info(stream, consumerName),
        desired,
        destination,
    );
}

// Preserve the defaults used by the previous nats.js push subscription.
const DEFAULT_ACK_WAIT_MS = 30_000;
const DEFAULT_MAX_ACK_PENDING = 1_000;

function matchesInstalledPolicy(
    existing: ConsumerInfo,
    desired: PushConsumer,
): boolean {
    const config = existing.config;
    return (
        config.ack_wait === nanos(desired.ackWaitMs ?? DEFAULT_ACK_WAIT_MS) &&
        config.max_ack_pending ===
            (desired.maxAckPending ?? DEFAULT_MAX_ACK_PENDING) &&
        config.max_deliver === -1 &&
        config.replay_policy === ReplayPolicy.Instant &&
        !config.rate_limit_bps &&
        !config.inactive_threshold &&
        !config.backoff?.length &&
        !config.headers_only &&
        !config.pause_until &&
        !config.flow_control &&
        !config.idle_heartbeat
    );
}

function assertInstalledConsumer(
    existing: ConsumerInfo | undefined,
    desired: PushConsumer,
    destination: string,
): void {
    if (
        !existing ||
        unboundDeliverySubject(existing, desired) !== destination ||
        !matchesInstalledPolicy(existing, desired)
    ) {
        throw new Error(
            `Expected a maintenance-provisioned consumer ${desired.consumerName}`,
        );
    }
}

/** Installed callers bind only. Source and hosted runtimes own their unscoped durables. */
export async function subscribeNatsPushConsumer(
    js: Pick<JetStreamClient, "subscribe">,
    consumers: Pick<ConsumerAPI, "info" | "update">,
    desired: PushConsumer,
): Promise<JetStreamSubscription> {
    const { stream, consumerName, subject, deliverPolicy } = desired;
    const prefix = runtimeNatsInboxPrefix();
    const existing = await lookup(consumers, desired);
    const opts = consumerOpts();
    opts.manualAck();
    opts.ackExplicit();
    if (prefix) {
        assertInstalledConsumer(
            existing,
            desired,
            deliverySubject(prefix, consumerName),
        );
        opts.bind(stream, consumerName);
    } else if (existing) {
        unboundDeliverySubject(existing, desired);
        const update = resolveNatsConsumerConfigUpdate(
            existing.config,
            desired,
        );
        if (Object.keys(update).length) {
            await consumers.update(stream, consumerName, update);
        }
        opts.bind(stream, consumerName);
    } else {
        opts.bindStream(stream);
        opts.durable(consumerName);
        opts.consumerName(consumerName);
        opts.filterSubject(subject);
        opts.deliverTo(createInbox());
        if (deliverPolicy === DeliverPolicy.New) opts.deliverNew();
        else opts.deliverAll();
        if (desired.maxAckPending !== undefined)
            opts.maxAckPending(desired.maxAckPending);
        if (desired.ackWaitMs !== undefined) opts.ackWait(desired.ackWaitMs);
    }
    return js.subscribe(subject, opts);
}

function unboundDeliverySubject(
    existing: ConsumerInfo,
    desired: PushConsumer,
): string {
    const { stream, consumerName, subject, deliverPolicy } = desired;
    const config = existing.config;
    const filters = config.filter_subjects ?? [config.filter_subject];
    if (
        existing.stream_name !== stream ||
        existing.name !== consumerName ||
        config.durable_name !== consumerName ||
        !config.deliver_subject ||
        config.deliver_group ||
        config.ack_policy !== AckPolicy.Explicit ||
        config.deliver_policy !== deliverPolicy ||
        filters.length !== 1 ||
        filters[0] !== subject ||
        (config.filter_subject && config.filter_subject !== subject)
    ) {
        throw new Error(
            `Expected a durable push consumer ${consumerName} filtered to ${subject}`,
        );
    }
    if (existing.push_bound) {
        throw new Error(`Durable consumer ${consumerName} is already bound`);
    }
    return config.deliver_subject;
}
