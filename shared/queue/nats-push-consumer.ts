import {
    AckPolicy,
    consumerOpts,
    createInbox,
    DeliverPolicy,
    nanos,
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

/**
 * nats.js replaces deliverTo with the stored address when attaching a durable.
 * Reconcile it before binding so the broker keeps the cursor and pending ACKs.
 */
export async function subscribeNatsPushConsumer(
    js: Pick<JetStreamClient, "subscribe">,
    consumers: Pick<ConsumerAPI, "info" | "update">,
    desired: PushConsumer,
): Promise<JetStreamSubscription> {
    const { stream, consumerName, subject, deliverPolicy } = desired;
    const prefix = runtimeNatsInboxPrefix();
    let existing: ConsumerInfo | undefined;
    try {
        existing = await consumers.info(stream, consumerName);
    } catch (error) {
        const code = (error as { code?: string | number })?.code;
        if (code !== "404" && code !== 404) throw error;
    }

    const opts = consumerOpts();
    opts.manualAck();
    opts.ackExplicit();
    if (existing) {
        const inbox = unboundDeliverySubject(existing, desired);
        const update = resolveNatsConsumerConfigUpdate(
            existing.config,
            desired,
        );
        // Keep a valid same-epoch inbox to avoid forcing redelivery on reattach.
        if (prefix && !hasDeliveryInbox(inbox, prefix)) {
            update.deliver_subject = createInbox(prefix);
        }
        if (Object.keys(update).length) {
            // An explicit name and single filter select the exact API allowed
            // by this role, including for legacy consumers without config.name.
            const filteredUpdate = {
                ...update,
                name: consumerName,
                filter_subject: subject,
                filter_subjects: undefined,
            };
            const updated = await consumers.update(
                stream,
                consumerName,
                filteredUpdate,
            );
            // NATS 2.14.9 can return the previous inbox on a successful update
            // of a restored consumer. Check what a new bind will read.
            if (
                update.deliver_subject &&
                updated.config.deliver_subject !== update.deliver_subject &&
                (await consumers.info(stream, consumerName)).config
                    .deliver_subject !== update.deliver_subject
            ) {
                throw new Error(
                    `Delivery address did not update for ${consumerName}`,
                );
            }
        }
        // A concurrent removal must not silently create a new delivery cursor.
        opts.bind(stream, consumerName);
    } else {
        opts.bindStream(stream);
        opts.durable(consumerName);
        opts.consumerName(consumerName);
        opts.filterSubject(subject);
        opts.deliverTo(createInbox(prefix));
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

function hasDeliveryInbox(subject: string, prefix: string): boolean {
    return (
        subject.startsWith(`${prefix}.`) &&
        /^[A-Za-z0-9_-]+$/.test(subject.slice(prefix.length + 1))
    );
}
