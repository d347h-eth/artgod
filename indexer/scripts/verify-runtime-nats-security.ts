import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
    connect,
    consumerOpts,
    createInbox,
    JSONCodec,
    RetentionPolicy,
    StorageType,
    AckPolicy,
    Events,
    type NatsConnection,
} from "nats";
import {
    parseRuntimeBootstrap,
    installRuntimeBootstrap,
    initializeRuntimeSecurity,
} from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "@artgod/shared/queue/nats-trading-signals";
import { NatsJetStreamQueue } from "../src/infra/queue/nats.js";
import { NatsRpcBudget } from "../src/infra/rpc/nats-budget.js";
import { runWorker } from "../src/runtime/worker-runner.js";
import { resolveNatsConsumerDelivery } from "@artgod/shared/queue/nats-push-consumer";
import { provisionInstalledConsumers } from "../src/infra/queue/nats-job-stream-maintenance.js";
import {
    NATS_JOB_CONSUMERS,
    natsJobConsumerName,
} from "../src/domain/nats-consumers.js";
import {
    resolveNatsConnectionOptions,
    runtimeNatsInboxPrefix,
} from "@artgod/shared/security/nats-runtime";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
    resolveNatsJobStreamSubjectFilter,
    resolveNatsOutboxWakeSubject,
    NATS_JOB_STREAM_MAX_AGE_NANOS,
} from "@artgod/shared/queue/nats-job-stream";
import {
    TRADING_JOB_SIGNAL_KIND,
    tradingJobSignalStreamName,
    tradingBiddingJobsChangedSubject,
    type TradingBiddingJobsChangedSignal,
} from "@artgod/shared/types";
import { QUEUE_NAMES, type QueueName } from "../src/domain/queues.js";
import { DEFAULT_DESKTOP_NATS_VERSION } from "../../scripts/build/native-runtime-dependencies.mjs";
import {
    NATS_RPC_BUDGET,
    natsRpcBudgetSubject,
} from "@artgod/shared/queue/nats-rpc-budget";
import {
    SYNC_WORK_CLASS,
    decodeSyncWorkClass,
} from "@artgod/shared/types/sync-work-class";
import {
    GAP_FILL_MODE,
    rpcEndpointBudgetKey,
} from "@artgod/shared/evm/rpc-budget";
import { RPC_RATE_LIMIT_MODE } from "@artgod/shared/evm/rpc-resilience";
import { SETTINGS_KEY } from "@artgod/shared/config/generated-settings-defaults";
import { verifyDomainOutboxPublication } from "./helpers/runtime-outbox-probe.js";

const PROBE_ARGUMENT = {
    BiddingSignal: "--bidding-signal-probe",
    DomainRecovery: "--domain-recovery-probe",
    RpcBudget: "--rpc-budget-probe",
    RpcBudgetClient: "--rpc-budget-client",
} as const;

// A separate process keeps the production bootstrap immutable while the main
// gate exercises the sync role's worker adapter in its own process.
if (process.argv[2] === PROBE_ARGUMENT.BiddingSignal) {
    await verifyPendingBiddingSignal(process.argv.slice(3));
    process.exit(0);
}
if (process.argv[2] === PROBE_ARGUMENT.DomainRecovery) {
    await verifyDomainPublicationRecovery(process.argv.slice(3));
    process.exit(0);
}
if (process.argv[2] === PROBE_ARGUMENT.RpcBudget) {
    await verifyRpcBudgetTransport(process.argv.slice(3));
    process.exit(0);
}
if (process.argv[2] === PROBE_ARGUMENT.RpcBudgetClient) {
    await verifyRpcBudgetClient(process.argv.slice(3));
    process.exit(0);
}

const [binary, manifestPath, prefix, chain, priorManifestPath] =
    process.argv.slice(2);
if (
    !binary ||
    !manifestPath ||
    !prefix ||
    !chain ||
    !priorManifestPath ||
    !Number.isSafeInteger(Number(chain))
)
    throw new Error(
        "Supply isolated NATS binary, fresh native fixture manifest, stream prefix, chain ID, and prior-generation manifest",
    );
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    config: string;
    roles: Record<string, string>;
    epoch: string;
};
const boot = (role: string) =>
    parseRuntimeBootstrap(
        JSON.parse(readFileSync(manifest.roles[role], "utf8")),
        role,
    );
const broker = spawn(binary, ["-c", manifest.config], {
    stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
broker.stderr.on("data", (chunk) => {
    log += String(chunk);
});
const connections: NatsConnection[] = [];
const assertions: string[] = [];
const check = (name: string) => assertions.push(name);
async function role(name: string, reconnect = false): Promise<NatsConnection> {
    const b = boot(name);
    const nc = await connect({
        ...resolveNatsConnectionOptions(b.nats.url, b),
        timeout: 1000,
        reconnect,
        maxReconnectAttempts: 2,
        reconnectTimeWait: 100,
    });
    connections.push(nc);
    return nc;
}
async function denied(operation: Promise<unknown>, name: string, acl = true) {
    if (acl) await assert.rejects(operation, /permissions violation/i);
    else await assert.rejects(operation);
    check(name);
}
async function deniedSubscription(
    nc: NatsConnection,
    subject: string,
    name: string,
) {
    const failed = new Promise<Error>((resolve) => {
        nc.subscribe(subject, {
            callback: (error) => {
                if (error) resolve(error);
            },
        });
    });
    const error = await Promise.race([
        failed,
        delay(3000).then(() => {
            throw new Error(`Missing subscription denial for ${subject}`);
        }),
    ]);
    assert.match(error.message, /permissions violation/i);
    check(name);
}
const jobs = resolveNatsJobStreamName(prefix),
    signals = tradingJobSignalStreamName(prefix),
    signal = tradingBiddingJobsChangedSubject(prefix);
try {
    let supervisor: NatsConnection | undefined;
    for (let attempt = 0; attempt < 50 && !supervisor; attempt++) {
        if (broker.exitCode !== null)
            throw new Error(`Isolated broker exited: ${log}`);
        try {
            supervisor = await role(RUNTIME_SECURITY.roles.supervisor);
        } catch {
            await delay(100);
        }
    }
    assert(supervisor, "Authenticated broker readiness");
    check("supervisor TLS identity reaches broker");
    assert.equal(supervisor.info!.version, DEFAULT_DESKTOP_NATS_VERSION);
    check(`verified pinned NATS ${DEFAULT_DESKTOP_NATS_VERSION}`);
    const maintenance = await role(RUNTIME_SECURITY.roles.maintenance);
    const manager = await maintenance.jetstreamManager();
    await manager.streams.add({
        name: jobs,
        subjects: [resolveNatsJobStreamSubjectFilter(prefix)],
        retention: RetentionPolicy.Workqueue,
        storage: StorageType.File,
        max_age: NATS_JOB_STREAM_MAX_AGE_NANOS,
    });
    await manager.streams.add({
        name: signals,
        subjects: [signal],
        retention: RetentionPolicy.Limits,
        storage: StorageType.File,
    });
    check("maintenance provisions only owned streams");
    const backend = await role(RUNTIME_SECURITY.roles.backend),
        sync = await role(RUNTIME_SECURITY.roles.indexerSync, true),
        domain = await role(RUNTIME_SECURITY.roles.indexerDomain),
        ingest = await role(RUNTIME_SECURITY.roles.indexerOffchainIngest),
        bootstrap = await role(RUNTIME_SECURITY.roles.indexerBootstrap),
        extension = await role(
            RUNTIME_SECURITY.roles.indexerCollectionExtension,
        ),
        stream = await role(RUNTIME_SECURITY.roles.indexerOpenSeaStream),
        fetchScheduler = await role(
            RUNTIME_SECURITY.roles.indexerOpenSeaReconcileScheduler,
        ),
        reader = await role(RUNTIME_SECURITY.roles.indexerOpenSeaReconcile),
        bidder = await role(RUNTIME_SECURITY.roles.tradingBidding);
    const syncBoot = boot(RUNTIME_SECURITY.roles.indexerSync);
    const syncConsumer = natsJobConsumerName(QUEUE_NAMES.BackfillSync, chain);
    // Exercise the broker permissions directly with disposable role clients.
    // No production RPC handler can mask a broker-side dynamic publish grant.
    const scheduler = await role(NATS_RPC_BUDGET.ownerRole);
    const selfProbe = natsRpcBudgetSubject(
        prefix,
        chain,
        NATS_RPC_BUDGET.actions.Probe,
        NATS_RPC_BUDGET.ownerRole,
    );
    const crossed = createInbox(runtimeNatsInboxPrefix(syncBoot));
    for (const destination of [
        `$JS.API.STREAM.INFO.${signals}`,
        `$JS.API.STREAM.UPDATE.${jobs}`,
        signal,
        crossed,
        resolveNatsJobSubject(prefix, QUEUE_NAMES.MetadataDomain),
    ]) {
        const reflected = scheduler.subscribe(selfProbe, { max: 1 });
        await scheduler.flush();
        scheduler.publish(selfProbe, Buffer.alloc(0), { reply: destination });
        const seen = await Promise.race([
            reflected[Symbol.asyncIterator]().next(),
            delay(1500).then(() => {
                throw Error("Scheduler probe was not delivered");
            }),
        ]);
        assert(!seen.done && seen.value.reply === destination);
        reflected.unsubscribe();
        await denied(
            scheduler.request(destination, Buffer.alloc(0), { timeout: 500 }),
            `scheduler cannot reflect a probe into ${destination === crossed ? "another role's inbox" : destination}`,
        );
    }
    await scheduler.close();
    const roles = RUNTIME_SECURITY.roles;
    // On a fresh broker even a correct name and filter cannot authorize
    // worker-managed delivery. Repeat after maintenance creates the durables.
    const specs = [
        ...NATS_JOB_CONSUMERS.map(({ role, queue, workClass }) => ({
            owner: role,
            stream: jobs,
            name: natsJobConsumerName(queue, chain, workClass),
            filter: resolveNatsJobSubject(prefix, queue, workClass),
        })),
        {
            owner: roles.tradingBidding,
            stream: signals,
            name: NATS_BIDDING_SIGNAL_CONSUMER,
            filter: signal,
        },
    ];
    const owners = new Map<string, NatsConnection>();
    const provision = () =>
        provisionInstalledConsumers(
            manager,
            prefix,
            manifest.epoch,
            Number(chain),
            { [SETTINGS_KEY.BACKFILL_WORKER_COUNT]: "2" },
        );
    for (const { owner, stream, name, filter } of specs) {
        if (!owners.has(owner)) owners.set(owner, await role(owner));
        const client = owners.get(owner)!;
        const delivery = createInbox(
            runtimeNatsInboxPrefix(
                boot(
                    owner === roles.indexerSync
                        ? roles.indexerDomain
                        : roles.indexerSync,
                ),
            ),
        );
        await denied(
            client.request(
                `$JS.API.CONSUMER.CREATE.${stream}.${name}.${filter}`,
                JSONCodec().encode({
                    stream_name: stream,
                    config: {
                        name,
                        durable_name: name,
                        ack_policy: AckPolicy.Explicit,
                        filter_subject: filter,
                        deliver_subject: delivery,
                    },
                }),
                { timeout: 1000 },
            ),
            `${owner} cannot create ${name} with another role's inbox`,
        );
    }
    await provision();
    for (const { owner, stream, name, filter } of specs) {
        const client = owners.get(owner)!;
        const api = (await client.jetstreamManager()).consumers;
        const initial = await api.info(stream, name);
        assert.equal(
            initial.config.deliver_subject,
            resolveNatsConsumerDelivery(boot(owner), name),
        );
        assert.equal(initial.config.filter_subject, filter);
        await denied(
            client.request(
                `$JS.API.CONSUMER.CREATE.${stream}.${name}.${filter}`,
                JSONCodec().encode({
                    stream_name: stream,
                    action: "update",
                    config: {
                        ...initial.config,
                        deliver_subject:
                            stream === jobs
                                ? signal
                                : resolveNatsJobSubject(
                                      prefix,
                                      QUEUE_NAMES.BackfillSync,
                                  ),
                        max_deliver: 1,
                        rate_limit_bps: 1,
                    },
                }),
                { timeout: 1000 },
            ),
            `${owner} cannot redirect or reconfigure ${name}`,
        );
        assert.deepEqual((await api.info(stream, name)).config, initial.config);
    }
    for (const client of owners.values()) await client.close();
    check(
        `maintenance provisions ${specs.length} exact durable filters for ${owners.size} bind-only roles`,
    );
    const opts = consumerOpts();
    opts.bind(jobs, syncConsumer);
    opts.manualAck();
    opts.ackExplicit();
    const sub = await sync
        .jetstream()
        .subscribe(
            resolveNatsJobSubject(prefix, QUEUE_NAMES.BackfillSync),
            opts,
        );
    const codec = JSONCodec<{ test: string }>();
    await backend
        .jetstream()
        .publish(
            resolveNatsJobSubject(prefix, QUEUE_NAMES.BackfillSync),
            codec.encode({ test: "authorized" }),
        );
    const deliveries = sub[Symbol.asyncIterator]();
    const message = await Promise.race([
        deliveries.next(),
        delay(3000).then(() => {
            throw new Error("Authorized delivery timed out");
        }),
    ]);
    assert(!message.done);
    assert.equal(codec.decode(message.value.data).test, "authorized");
    await message.value.ackAck();
    check("backend publishes and correct worker consumes/acks owned queue");
    const wakeSubject = resolveNatsOutboxWakeSubject(prefix);
    const wakes = domain.subscribe(wakeSubject);
    const hints = wakes[Symbol.asyncIterator]();
    await domain.flush();
    for (const writer of [sync, domain, bootstrap, extension, stream, ingest]) {
        const hint = randomUUID();
        writer.publish(wakeSubject, codec.encode({ test: hint }));
        const next = await Promise.race([
            hints.next(),
            delay(3000).then(() => {
                throw new Error("Outbox publication wake timed out");
            }),
        ]);
        assert(!next.done);
        assert.equal(codec.decode(next.value.data).test, hint);
    }
    check("all six outbox writers can wake the domain drainer");
    wakes.unsubscribe();
    await deniedSubscription(
        sync,
        wakeSubject,
        "outbox writer cannot listen to drainer wakes",
    );
    await denied(
        backend.request(wakeSubject, Buffer.alloc(0), { timeout: 500 }),
        "backend cannot wake the worker outbox",
    );
    await denied(
        sync.request(
            resolveNatsOutboxWakeSubject(`${prefix}-other`),
            Buffer.alloc(0),
            { timeout: 500 },
        ),
        "outbox writer cannot wake a different namespace",
    );
    await denied(
        (await backend.jetstreamManager()).streams.add({
            name: "unrelated",
            subjects: ["unrelated.>"],
        }),
        "backend cannot provision streams",
    );
    await denied(
        domain
            .jetstream()
            .publish(signal, codec.encode({ test: "forbidden" }), {
                timeout: 500,
            }),
        "indexer cannot issue trading wakeups",
    );
    for (const queue of [QUEUE_NAMES.RealtimeSync, QUEUE_NAMES.VvvReconcile]) {
        for (const workClass of [
            SYNC_WORK_CLASS.Main,
            SYNC_WORK_CLASS.GapRepair,
        ]) {
            await denied(
                domain
                    .jetstream()
                    .publish(
                        resolveNatsJobSubject(prefix, queue, workClass),
                        codec.encode({ test: "forbidden" }),
                        { timeout: 500 },
                    ),
                `domain outbox publisher cannot publish unrelated ${queue} ${workClass} jobs`,
            );
        }
    }
    for (const queue of [
        QUEUE_NAMES.OffchainOrdersRaw,
        QUEUE_NAMES.ActivityUpsert,
        QUEUE_NAMES.OrdersUpsert,
        QUEUE_NAMES.DeadLetter,
    ])
        await denied(
            domain
                .jetstream()
                .publish(
                    resolveNatsJobSubject(
                        prefix,
                        queue,
                        SYNC_WORK_CLASS.GapRepair,
                    ),
                    codec.encode({ test: "forbidden" }),
                    { timeout: 500 },
                ),
            `domain drainer cannot send ${queue} through a gap subject`,
        );
    for (const [connection, queue, reason] of [
        [
            sync,
            QUEUE_NAMES.OrdersUpdateByToken,
            "sync cannot bypass the outbox for token updates",
        ],
        [
            reader,
            QUEUE_NAMES.OffchainOrdersRaw,
            "orderbook readers cannot publish raw events",
        ],
        [
            bootstrap,
            QUEUE_NAMES.OpenSeaReconcile,
            "collection activation cannot schedule OpenSea reconciliations",
        ],
    ] as const)
        await denied(
            connection
                .jetstream()
                .publish(
                    resolveNatsJobSubject(prefix, queue),
                    codec.encode({ test: "forbidden" }),
                    { timeout: 500 },
                ),
            reason,
        );
    await denied(
        bidder
            .jetstream()
            .publish(
                resolveNatsJobSubject(prefix, QUEUE_NAMES.BackfillSync),
                codec.encode({ test: "forbidden" }),
                { timeout: 500 },
            ),
        "bidder cannot publish indexer jobs",
    );
    const backendManager = await backend.jetstreamManager();
    await denied(
        backendManager.consumers.add(jobs, {
            durable_name: "stolen",
            ack_policy: AckPolicy.Explicit,
            filter_subject: resolveNatsJobSubject(
                prefix,
                QUEUE_NAMES.BackfillSync,
            ),
        }),
        "backend cannot create consumers",
    );
    await denied(
        domain.request(
            `$JS.API.CONSUMER.CREATE.${jobs}.${natsJobConsumerName(QUEUE_NAMES.MetadataDomain, chain)}`,
            codec.encode({ test: "forbidden" }),
            { timeout: 500 },
        ),
        "worker cannot use unfiltered consumer API",
    );
    const domainManager = await domain.jetstreamManager();
    const domainName = natsJobConsumerName(QUEUE_NAMES.MetadataDomain, chain);
    const domainFilter = resolveNatsJobSubject(
        prefix,
        QUEUE_NAMES.MetadataDomain,
    );
    for (const filter of [
        resolveNatsJobSubject(prefix, QUEUE_NAMES.BackfillSync),
        ">",
    ]) {
        await denied(
            domain.request(
                `$JS.API.CONSUMER.CREATE.${jobs}.${domainName}.${domainFilter}`,
                JSONCodec().encode({
                    stream_name: jobs,
                    action: "update",
                    config: {
                        name: domainName,
                        durable_name: domainName,
                        ack_policy: AckPolicy.Explicit,
                        filter_subject: filter,
                    },
                }),
                { timeout: 1000 },
            ),
            `domain worker cannot change filter to ${filter}`,
        );
    }
    async function expectDelivery(
        queue: QueueName,
        receiver: NatsConnection,
        receiverRole: string,
        writers: NatsConnection[],
    ) {
        const subject = resolveNatsJobSubject(prefix, queue);
        const opts = consumerOpts();
        opts.bind(jobs, natsJobConsumerName(queue, chain));
        opts.manualAck();
        opts.ackExplicit();
        const updates = await receiver.jetstream().subscribe(subject, opts);
        const messages = updates[Symbol.asyncIterator]();
        for (const writer of writers) {
            const test = randomUUID();
            const publication = await writer
                .jetstream()
                .publish(subject, codec.encode({ test }));
            const delivery = await Promise.race([
                messages.next(),
                delay(3000).then(() => {
                    throw new Error(`Delivery timed out on ${subject}`);
                }),
            ]);
            assert(!delivery.done);
            assert.equal(codec.decode(delivery.value.data).test, test);
            if (queue === QUEUE_NAMES.OffchainOrdersRaw) {
                // Failure custody needs the original message before the consumer ACK.
                const original = await (
                    await receiver.jetstreamManager()
                ).streams.getMessage(jobs, { seq: publication.seq });
                assert.equal(codec.decode(original.data).test, test);
            }
            await delivery.value.ackAck();
        }
        updates.unsubscribe();
        check(
            `${receiverRole} consumes and acknowledges ${queue} from ${writers.length} authorized publishers`,
        );
    }
    for (const queue of [
        QUEUE_NAMES.OrdersUpdateByToken,
        QUEUE_NAMES.OrderLifecycle,
        QUEUE_NAMES.ActivityUpsert,
        QUEUE_NAMES.OrdersUpsert,
    ])
        await expectDelivery(queue, domain, roles.indexerDomain, [
            domain,
            ingest,
        ]);
    await expectDelivery(
        QUEUE_NAMES.MetadataStats,
        domain,
        roles.indexerDomain,
        [domain, extension],
    );
    await expectDelivery(
        QUEUE_NAMES.TokenImageCache,
        domain,
        roles.indexerDomain,
        [domain, backend],
    );
    await expectDelivery(
        QUEUE_NAMES.CollectionExtensionArtifacts,
        extension,
        roles.indexerCollectionExtension,
        [domain, bootstrap, extension],
    );
    await expectDelivery(
        QUEUE_NAMES.DeadLetter,
        await role(roles.indexerDeadLetter),
        roles.indexerDeadLetter,
        [domain, reader],
    );
    await expectDelivery(
        QUEUE_NAMES.OpenSeaReconcile,
        reader,
        roles.indexerOpenSeaReconcile,
        [fetchScheduler],
    );
    await expectDelivery(
        QUEUE_NAMES.VvvReconcile,
        reader,
        roles.indexerOpenSeaReconcile,
        [fetchScheduler, bootstrap],
    );
    await expectDelivery(
        QUEUE_NAMES.OffchainOrdersRaw,
        ingest,
        roles.indexerOffchainIngest,
        [stream, domain],
    );
    check(
        "offchain ingest can retrieve unacknowledged raw messages for archiving",
    );
    const ingestManager = await ingest.jetstreamManager();
    await denied(
        ingestManager.streams.purge(jobs),
        "offchain recovery cannot purge jobs",
    );
    await denied(
        ingestManager.streams.getMessage(signals, { seq: 1 }),
        "offchain recovery cannot read trading signals",
    );
    for (const name of [
        RUNTIME_SECURITY.roles.sqliteMaintenance,
        RUNTIME_SECURITY.roles.sqliteCompaction,
        RUNTIME_SECURITY.roles.supervisor,
        RUNTIME_SECURITY.roles.tradingSniping,
    ]) {
        const sqlite = await role(name);
        await denied(
            sqlite.request("$JS.API.INFO", Buffer.alloc(0), { timeout: 500 }),
            `${name} has no broker API rights`,
        );
        await deniedSubscription(
            sqlite,
            createInbox(runtimeNatsInboxPrefix(boot(name))),
            `${name} has no broker subscription rights`,
        );
    }
    await runRoleProbe(
        PROBE_ARGUMENT.DomainRecovery,
        [manifestPath, prefix, chain],
        30_000,
    );
    check(
        "production domain adapter detects pending and removed maker-refresh publications",
    );
    check(
        "production worker receives and acknowledges isolated main and gap queue deliveries",
    );
    check(
        "production SQLite sync commits drain as the domain role to main and gap range consumers",
    );
    check(
        "production SQLite main/gap maker hints and main collection/global continuations drain as the domain role",
    );
    check(
        "accepted publication acknowledgement loss retries after database and connection reopen without duplicate delivery",
    );
    check(
        "production activity projections and empty-order maker completion persist before consumer acknowledgement",
    );
    await runRoleProbe(
        PROBE_ARGUMENT.RpcBudget,
        [manifestPath, prefix, chain],
        45_000,
    );
    check(
        "all six runtime roles acquire RPC permits through authenticated protocol-scoped connections",
    );
    check("RPC allocation admits gap work after its normal restart fence");
    check(
        "RPC coordinator rejects injected reply destinations before changing allocation state",
    );
    check("RPC request replies cannot publish jobs or broker API commands");
    check(
        "RPC requests and reply destinations are bound to each participant role",
    );
    check(
        "nonparticipants cannot request allocation and clients cannot impersonate its owner",
    );
    await denied(
        domainManager.streams.purge(jobs),
        "domain recovery cannot purge job stream",
    );
    await denied(
        domainManager.streams.getMessage(signals, { seq: 1 }),
        "domain recovery cannot read bidding signal stream",
    );
    const ownInbox = runtimeNatsInboxPrefix(
        boot(RUNTIME_SECURITY.roles.backend),
    )!;
    await denied(
        backend.request(
            `${runtimeNatsInboxPrefix(syncBoot)}.probe`,
            codec.encode({ test: "forbidden" }),
            { timeout: 500 },
        ),
        "backend cannot publish to another role inbox",
    );
    const options = resolveNatsConnectionOptions(syncBoot.nats.url, syncBoot);
    assert(options.tls);
    await denied(
        connect({
            ...options,
            tls: { ...options.tls, cert: undefined, key: undefined },
            timeout: 800,
            reconnect: false,
        }),
        "missing client certificate is rejected",
        false,
    );
    const wrongServerOptions = {
        ...options,
        tls: {
            ...options.tls,
            servername: "wrong.artgod.internal",
            checkServerIdentity: undefined,
        },
        timeout: 800,
        reconnect: false,
    };
    await denied(
        connect(wrongServerOptions),
        "wrong server identity is rejected",
        false,
    );
    await denied(
        connect({
            servers: syncBoot.nats.url.replace("tls:", "nats:"),
            timeout: 800,
            reconnect: false,
            inboxPrefix: ownInbox,
        }),
        "plaintext client is rejected",
        false,
    );
    const bidOpts = consumerOpts();
    bidOpts.bind(signals, NATS_BIDDING_SIGNAL_CONSUMER);
    bidOpts.manualAck();
    bidOpts.ackExplicit();
    const bidSub = await bidder.jetstream().subscribe(signal, bidOpts);
    await backend
        .jetstream()
        .publish(signal, codec.encode({ test: "wake-up" }));
    const bidMessage = await Promise.race([
        bidSub[Symbol.asyncIterator]().next(),
        delay(3000).then(() => {
            throw new Error("Authorized bidding wakeup timed out");
        }),
    ]);
    assert(!bidMessage.done);
    assert.equal(codec.decode(bidMessage.value.data).test, "wake-up");
    await bidMessage.value.ackAck();
    check("backend publishes and bidder consumes/acks only bidding wakeups");
    bidSub.unsubscribe();
    await bidder.flush();
    const bidderConsumers = (await bidder.jetstreamManager()).consumers;
    const previousInbox = createInbox(
        runtimeNatsInboxPrefix(
            readProbeBootstrap(
                priorManifestPath,
                RUNTIME_SECURITY.roles.tradingBidding,
            ),
        ),
    );
    await manager.consumers.update(signals, NATS_BIDDING_SIGNAL_CONSUMER, {
        deliver_subject: previousInbox,
    });
    const previousBidder = await bidderConsumers.info(
        signals,
        NATS_BIDDING_SIGNAL_CONSUMER,
    );
    assert.equal(previousBidder.config.deliver_subject, previousInbox);
    await deniedSubscription(
        bidder,
        previousInbox,
        "bidder cannot use its previous generation's inbox",
    );
    const pendingSignal = await backend.jetstream().publish(
        signal,
        JSONCodec<TradingBiddingJobsChangedSignal>().encode({
            kind: TRADING_JOB_SIGNAL_KIND.BiddingJobsChanged,
            commandIds: [1],
            jobIds: ["pending"],
            publishedAt: new Date().toISOString(),
        }),
    );
    await deniedSubscription(
        backend,
        `${runtimeNatsInboxPrefix(syncBoot)}.stolen`,
        "backend cannot subscribe to another role inbox",
    );
    const priorManifest = JSON.parse(
        readFileSync(priorManifestPath, "utf8"),
    ) as typeof manifest;
    assert.notEqual(priorManifest.epoch, manifest.epoch);
    const prior = JSON.parse(
        readFileSync(
            priorManifest.roles[RUNTIME_SECURITY.roles.indexerSync],
            "utf8",
        ),
    );
    await denied(
        connect({
            ...options,
            tls: {
                ...options.tls,
                cert: prior.tls.client.certificatePem,
                key: prior.tls.client.privateKeyPem,
            },
            timeout: 800,
            reconnect: false,
        }),
        "prior-generation client certificate is rejected",
        false,
    );
    // Leave one delivery unacknowledged and one still waiting on the broker.
    const publishJob = (jobId: string) =>
        backend.jetstream().publish(
            resolveNatsJobSubject(prefix, QUEUE_NAMES.BackfillSync),
            JSONCodec().encode({
                jobId,
                kind: "fixture",
                queue: QUEUE_NAMES.BackfillSync,
                payload: {},
                attempt: 0,
                scheduledAt: Date.now(),
                chainId: Number(chain),
            }),
        );
    const reconnect = (async () => {
        for await (const event of sync.status())
            if (event.type === Events.Reconnect) return;
        throw Error("Sync disconnected without reconnecting");
    })();
    await sync.reconnect();
    await Promise.race([
        reconnect,
        delay(5000).then(() => {
            throw Error("Sync did not reconnect in the current epoch");
        }),
    ]);
    await sync.flush();
    const afterReconnect = await publishJob("after-reconnect");
    const resumed = await Promise.race([
        deliveries.next(),
        delay(3000).then(() => {
            throw Error("Missing delivery after reconnect");
        }),
    ]);
    assert(!resumed.done);
    assert.equal(resumed.value.info.streamSequence, afterReconnect.seq);
    assert(await resumed.value.ackAck());
    assert.equal(
        (await manager.consumers.info(jobs, syncConsumer)).ack_floor.stream_seq,
        afterReconnect.seq,
    );
    check(
        "worker reconnects and acknowledges on the same durable within the epoch",
    );
    const inflight = await publishJob("interrupted");
    const interrupted = await Promise.race([
        deliveries.next(),
        delay(3000).then(() => {
            throw new Error("Missing interrupted delivery");
        }),
    ]);
    assert(!interrupted.done);
    assert.equal(interrupted.value.info.streamSequence, inflight.seq);
    sub.unsubscribe();
    await sync.flush();
    // Simulate the bare inbox persisted by installations before role scoping.
    const legacyInbox = createInbox();
    const syncConsumers = (await sync.jetstreamManager()).consumers;
    await manager.consumers.update(jobs, syncConsumer, {
        deliver_subject: legacyInbox,
        max_deliver: 4,
        inactive_threshold: 600_000_000_000,
    });
    const pending = await publishJob("queued");
    const previousSync = await syncConsumers.info(jobs, syncConsumer);
    assert.equal(previousSync.config.deliver_subject, legacyInbox);
    assert.equal(previousSync.config.max_deliver, 4);
    assert.equal(previousSync.config.inactive_threshold, 600_000_000_000);
    assert.equal(previousSync.num_ack_pending, 1);
    assert.equal(previousSync.num_pending, 1);
    await deniedSubscription(
        sync,
        legacyInbox,
        "worker cannot use an unscoped legacy inbox",
    );
    await sync.close();
    // All clients are now detached. Maintenance repairs both original
    // cursors before either production subscriber connects again.
    await provision();
    await runRoleProbe(PROBE_ARGUMENT.BiddingSignal, [
        manifestPath,
        prefix,
        chain,
        RUNTIME_SECURITY.roles.tradingBidding,
    ]);
    const resumedBidder = await bidderConsumers.info(
        signals,
        NATS_BIDDING_SIGNAL_CONSUMER,
    );
    assert.equal(resumedBidder.created, previousBidder.created);
    assert.equal(resumedBidder.config.max_ack_pending, 1);
    assert.equal(resumedBidder.ack_floor.stream_seq, pendingSignal.seq);
    assert(
        resumedBidder.config.deliver_subject?.startsWith(
            `${runtimeNatsInboxPrefix(boot(RUNTIME_SECURITY.roles.tradingBidding))}.`,
        ),
    );
    check("bidder resumes a pending wake-up after runtime identity rotation");
    process.env[RUNTIME_SECURITY.env.runtimeMode] =
        RUNTIME_SECURITY.modes.installed;
    installRuntimeBootstrap(syncBoot, RUNTIME_SECURITY.roles.indexerSync);
    const productionQueue = await NatsJetStreamQueue.connect({
        natsUrl: syncBoot.nats.url,
        streamPrefix: prefix,
    });
    try {
        const received: number[] = [];
        const delivered = Promise.withResolvers<void>();
        const stop = await productionQueue.subscribe(
            QUEUE_NAMES.BackfillSync,
            async (message) => {
                received.push(message.origin!.sequence);
                await message.ack();
                if (received.length === 2) delivered.resolve();
            },
            { consumerName: syncConsumer, maxInFlight: 2, ackWaitMs: 30_000 },
        );
        await Promise.race([
            delivered.promise,
            delay(3000).then(() => {
                throw new Error("Production queue delivery timed out");
            }),
        ]);
        await stop();
        assert.deepEqual(
            received.sort((a, b) => a - b),
            [inflight.seq, pending.seq],
        );
        const current = await manager.consumers.info(jobs, syncConsumer);
        assert.equal(current.created, previousSync.created);
        assert.equal(current.ack_floor.stream_seq, pending.seq);
        assert.equal(current.num_ack_pending, 0);
        assert.equal(current.num_pending, 0);
        assert(
            current.config.deliver_subject?.startsWith(
                `${runtimeNatsInboxPrefix(syncBoot)}.`,
            ),
        );
        assert.equal(current.config.max_deliver, -1);
        assert(!current.config.inactive_threshold);
        check(
            "maintenance removes stale delivery limits without replacing the durable",
        );
        assert.equal(current.config.max_ack_pending, 2);
        assert.equal(current.config.ack_wait, 30_000_000_000);
        check(
            "worker resumes interrupted and queued work on the original durable after upgrading a legacy inbox",
        );
    } finally {
        await productionQueue.close();
    }
    const root = path.resolve(import.meta.dirname, "../..");
    const sources = [
        "indexer/scripts/verify-runtime-nats-security.ts",
        "indexer/scripts/helpers/runtime-outbox-probe.ts",
        "indexer/src/domain/jobs.ts",
        "indexer/src/ports/queue.ts",
        "indexer/src/domain/queue-outbox.ts",
        "indexer/src/infra/queue/sqlite-queue-outbox.ts",
        "indexer/src/application/queue-outbox/drainer.ts",
        "indexer/src/application/worker-runner.ts",
        "indexer/src/runtime/worker-runner.ts",
        "indexer/src/application/sync-range-processing.ts",
        "indexer/src/infra/storage/sqlite-sync-range-commit.ts",
        "indexer/src/domain/maker-revalidation.ts",
        "indexer/src/infra/orders/sqlite-maker-revalidations.ts",
        "indexer/src/application/orders/revalidate-maker.ts",
        "indexer/src/infra/domain/activities.ts",
        "indexer/tests/helpers/chain-fixture.ts",
        "indexer/tests/helpers/ownership-fixture.ts",
        "indexer/src/infra/queue/nats.ts",
        "indexer/src/infra/queue/nats-job-stream-maintenance.ts",
        "indexer/src/infra/queue/sqlite-failure-reports.ts",
        "indexer/src/application/queue-outbox/wake.ts",
        "indexer/src/runtime/opensea-reconcile-worker.ts",
        "shared/queue/nats-job-stream.ts",
        "shared/queue/nats-push-consumer.ts",
        "shared/queue/nats-trading-signals.ts",
        "trading/src/adapters/jobs/nats-bidding-job-command-signal-listener.ts",
        "shared/security/nats-runtime.ts",
        "shared/queue/nats-rpc-budget.ts",
        "indexer/src/infra/rpc/nats-budget.ts",
        "indexer/src/domain/nats-consumers.ts",
        "indexer/src/config/queue-consumers.ts",
        "shared/evm/rpc-budget.ts",
        "shared/security/nats-role-permissions.json",
        "scripts/security/generate-nats-role-permissions.ts",
        "scripts/build/native-runtime-dependencies.mjs",
        "src-tauri/crates/artgod-runtime-authority/src/nats.rs",
    ];
    const evidence = {
        natsVersion: supervisor.info!.version,
        epoch: manifest.epoch,
        assertions,
        sourceHashes: Object.fromEntries(
            sources.map((file) => [
                file,
                createHash("sha256")
                    .update(readFileSync(path.join(root, file)))
                    .digest("hex"),
            ]),
        ),
        brokerSha256: createHash("sha256")
            .update(readFileSync(binary))
            .digest("hex"),
    };
    writeFileSync(
        path.join(path.dirname(manifestPath), "nats-security-evidence.json"),
        JSON.stringify(evidence, null, 2) + "\n",
    );
    console.log(
        JSON.stringify({
            passed: assertions.length,
            natsVersion: evidence.natsVersion,
        }),
    );
} finally {
    await Promise.allSettled(connections.map((nc) => nc.close()));
    if (broker.exitCode === null) {
        broker.kill("SIGTERM");
        await Promise.race([once(broker, "exit"), delay(5000)]);
        if (broker.exitCode === null) broker.kill("SIGKILL");
    }
    writeFileSync(
        path.join(path.dirname(manifestPath), "nats-test-server.log"),
        log,
    );
}

async function verifyPendingBiddingSignal(args: string[]): Promise<void> {
    const [, prefix] = args;
    const bootstrap = await initializeProbeRuntime(
        RUNTIME_SECURITY.roles.tradingBidding,
    );
    const { NatsBiddingJobCommandSignalListener } =
        await import("../../trading/src/adapters/jobs/nats-bidding-job-command-signal-listener.js");
    const listener = new NatsBiddingJobCommandSignalListener({
        natsUrl: bootstrap.nats.url,
        streamPrefix: prefix,
        consumerName: NATS_BIDDING_SIGNAL_CONSUMER,
    });
    const received = Promise.withResolvers<TradingBiddingJobsChangedSignal>();
    const handle = await listener.start(async (signal) =>
        received.resolve(signal),
    );
    try {
        const signal = await Promise.race([
            received.promise,
            delay(3000).then(() => {
                throw new Error("Pending bidding wake-up timed out");
            }),
        ]);
        assert.deepEqual(signal.jobIds, ["pending"]);
    } finally {
        await handle.shutdown();
    }
}

async function verifyDomainPublicationRecovery(args: string[]): Promise<void> {
    const [manifestPath, prefix, chain] = args;
    if (!manifestPath || !prefix || !chain)
        throw new Error(
            "Domain recovery probe requires manifest, prefix and chain",
        );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        roles: Record<string, string>;
    };
    const bootstrap = (role: string) =>
        parseRuntimeBootstrap(
            JSON.parse(readFileSync(manifest.roles[role], "utf8")),
            role,
        );
    const domain = await initializeProbeRuntime(
        RUNTIME_SECURITY.roles.indexerDomain,
    );
    const queue = await NatsJetStreamQueue.connect({
        natsUrl: domain.nats.url,
        streamPrefix: prefix,
    });
    const maintenanceBootstrap = bootstrap(RUNTIME_SECURITY.roles.maintenance);
    const maintenance = await connect(
        resolveNatsConnectionOptions(
            maintenanceBootstrap.nats.url,
            maintenanceBootstrap,
        ),
    );
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
        release = resolve;
    });
    let markDelivered!: () => void;
    const delivered = new Promise<void>((resolve) => {
        markDelivered = resolve;
    });
    let markAcknowledged!: () => void;
    const acknowledged = new Promise<void>((resolve) => {
        markAcknowledged = resolve;
    });
    let stop: (() => Promise<void>) | undefined;
    try {
        const name = natsJobConsumerName(
            QUEUE_NAMES.OrdersUpdateByMaker,
            chain,
        );
        stop = await queue.subscribe(
            QUEUE_NAMES.OrdersUpdateByMaker,
            async (message) => {
                markDelivered();
                await hold;
                await message.ack();
                markAcknowledged();
            },
            { consumerName: name, maxInFlight: 1, ackWaitMs: 30_000 },
        );
        const info = await (
            await maintenance.jetstreamManager()
        ).streams.info(resolveNatsJobStreamName(prefix));
        const publication = await queue.publish(
            QUEUE_NAMES.OrdersUpdateByMaker,
            {
                jobId: "domain-recovery-fixture",
                kind: "fixture",
                queue: QUEUE_NAMES.OrdersUpdateByMaker,
                payload: {},
                attempt: 0,
                scheduledAt: Date.now(),
                chainId: Number(chain),
            },
        );
        await delivered;
        const receipt = {
            streamId: `${info.config.name}:${info.created}`,
            sequence: publication.sequence,
        };
        assert.equal(await queue.isPublicationPending(receipt, name), true);
        await (
            await maintenance.jetstreamManager()
        ).streams.deleteMessage(info.config.name, publication.sequence);
        assert.equal(await queue.isPublicationPending(receipt, name), false);
        release();
        await acknowledged;
        await stop();
        stop = undefined;

        // The maintained worker owner creates distinct main and gap consumers.
        const deliveredClasses = new Set<string>();
        let markBoth!: () => void;
        const bothClasses = new Promise<void>((resolve) => {
            markBoth = resolve;
        });
        const gapQueue = QUEUE_NAMES.ActivityDomain;
        stop = await runWorker(
            queue,
            {
                queue: gapQueue,
                consumerName: natsJobConsumerName(gapQueue, chain),
                acceptGapWork: true,
                maxInFlight: 1,
                ackWaitMs: 30_000,
            },
            async (job) => {
                deliveredClasses.add(job.workClass ?? SYNC_WORK_CLASS.Main);
                if (deliveredClasses.size === 2) markBoth();
            },
        );
        for (const workClass of [
            SYNC_WORK_CLASS.Main,
            SYNC_WORK_CLASS.GapRepair,
        ]) {
            await queue.publish(gapQueue, {
                jobId: `domain-work-class-${workClass}`,
                kind: "fixture",
                queue: gapQueue,
                workClass,
                payload: {},
                attempt: 0,
                scheduledAt: Date.now(),
                chainId: Number(chain),
            });
        }
        await Promise.race([
            bothClasses,
            delay(3000).then(() => {
                throw new Error("Production gap queue delivery timed out");
            }),
        ]);
        await stop();
        stop = undefined;
        for (const workClass of [
            SYNC_WORK_CLASS.Main,
            SYNC_WORK_CLASS.GapRepair,
        ]) {
            const consumer = await (
                await maintenance.jetstreamManager()
            ).consumers.info(
                info.config.name,
                natsJobConsumerName(gapQueue, chain, workClass),
            );
            assert.equal(
                consumer.config.filter_subject,
                resolveNatsJobSubject(prefix, gapQueue, workClass),
            );
            assert.equal(consumer.num_ack_pending, 0);
        }
        await verifyDomainOutboxPublication({
            fixtureDirectory: path.dirname(manifestPath),
            natsUrl: domain.nats.url,
            prefix,
            chain,
            manager: await maintenance.jetstreamManager(),
        });
    } finally {
        release();
        await stop?.();
        await queue.close();
        await maintenance.close();
    }
}

/** Every production bootstrap is immutable, so each runtime role gets a child process. */
async function runRoleProbe(
    mode: (typeof PROBE_ARGUMENT)[keyof typeof PROBE_ARGUMENT],
    args: string[],
    timeoutMs = 15_000,
): Promise<void> {
    const role =
        mode === PROBE_ARGUMENT.DomainRecovery
            ? RUNTIME_SECURITY.roles.indexerDomain
            : mode === PROBE_ARGUMENT.RpcBudget
              ? NATS_RPC_BUDGET.ownerRole
              : args[3];
    if (!args[0] || !role)
        throw new Error("Role probe requires a native bootstrap identity");
    const body = Buffer.from(JSON.stringify(readProbeBootstrap(args[0], role)));
    assert(
        body.length > 0 &&
            body.length <= RUNTIME_SECURITY.bootstrap.maxFrameBytes,
    );
    // This harness sends the production bootstrap wire frame through a private
    // pipe, kept open as the production EOF lifetime fence for nested probes.
    const frame = Buffer.alloc(body.length + 4);
    frame.writeUInt32BE(body.length);
    body.copy(frame, 4);
    body.fill(0);
    const child = spawn(
        process.execPath,
        [...process.execArgv, import.meta.filename, mode, ...args],
        {
            stdio: ["pipe", "pipe", "pipe"],
            env: {
                ...process.env,
                [RUNTIME_SECURITY.env.runtimeMode]:
                    RUNTIME_SECURITY.modes.installed,
            },
        },
    );
    let diagnostics = "";
    child.stderr.on("data", (chunk) => {
        diagnostics += chunk;
    });
    const input = child.stdin;
    input.on("error", () => {
        child.kill("SIGKILL");
    });
    input.write(frame, () => frame.fill(0));
    const deadline = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    try {
        const [code] = await once(child, "close");
        assert.equal(code, 0, `${mode} failed: ${diagnostics}`);
    } finally {
        clearTimeout(deadline);
        input.destroy();
    }
}

async function initializeProbeRuntime(role: string) {
    const bootstrap = await initializeRuntimeSecurity(role);
    assert(bootstrap, "Role probes require native installed bootstrap");
    return bootstrap;
}

function rpcBudgetFixtureConfig(prefix: string, chain: string) {
    const endpoint = "http://rpc-budget.fixture.invalid";
    return {
        natsUrl:
            "nats://environment-must-not-select-installed-endpoint.invalid:1",
        streamPrefix: prefix,
        chainId: Number(chain),
        endpoints: [{ url: endpoint }],
        endpointLimit: { mode: RPC_RATE_LIMIT_MODE.Unlimited },
        gap: { mode: GAP_FILL_MODE.Unlimited },
        requestTimeoutMs: 100,
    } as const;
}

function readProbeBootstrap(manifestPath: string, role: string) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        roles: Record<string, string>;
    };
    return parseRuntimeBootstrap(
        JSON.parse(readFileSync(manifest.roles[role], "utf8")),
        role,
    );
}

async function verifyRpcBudgetClient(args: string[]): Promise<void> {
    const [
        manifestPath,
        prefix,
        chain,
        role,
        workClass = SYNC_WORK_CLASS.Main,
    ] = args;
    if (!manifestPath || !prefix || !chain || !role)
        throw new Error(
            "RPC allocation client probe requires manifest, prefix, chain and role",
        );
    await initializeProbeRuntime(role);
    const config = rpcBudgetFixtureConfig(prefix, chain);
    const budget = await NatsRpcBudget.connect(config);
    try {
        let executed = 0;
        await budget.run(
            {
                endpointKey: rpcEndpointBudgetKey(config.endpoints[0].url),
                workClass: decodeSyncWorkClass(workClass),
            },
            async () => {
                executed++;
            },
        );
        assert.equal(executed, 1);
        if (role !== NATS_RPC_BUDGET.ownerRole)
            await assert.rejects(budget.serve(), /Only the scheduler/);
    } finally {
        await budget.close();
    }
}

async function verifyRpcBudgetTransport(args: string[]): Promise<void> {
    const [manifestPath, prefix, chain] = args;
    if (!manifestPath || !prefix || !chain)
        throw new Error(
            "RPC allocation probe requires manifest, prefix and chain",
        );
    const bootstrap = await initializeProbeRuntime(NATS_RPC_BUDGET.ownerRole);
    const config = rpcBudgetFixtureConfig(prefix, chain);
    const owner = await NatsRpcBudget.connect(config);
    const peers: NatsConnection[] = [];
    try {
        await owner.serve();
        await owner.run(
            {
                endpointKey: rpcEndpointBudgetKey(config.endpoints[0].url),
                workClass: SYNC_WORK_CLASS.Main,
            },
            async () => {},
        );
        const syncBootstrap = readProbeBootstrap(
            manifestPath,
            RUNTIME_SECURITY.roles.indexerSync,
        );
        const client = await connect(
            resolveNatsConnectionOptions(
                syncBootstrap.nats.url,
                syncBootstrap,
                NATS_RPC_BUDGET.scope,
            ),
        );
        peers.push(client);
        const maintenanceBootstrap = readProbeBootstrap(
            manifestPath,
            RUNTIME_SECURITY.roles.maintenance,
        );
        const maintenance = await connect(
            resolveNatsConnectionOptions(
                maintenanceBootstrap.nats.url,
                maintenanceBootstrap,
            ),
        );
        peers.push(maintenance);
        const manager = await maintenance.jetstreamManager();
        const stream = resolveNatsJobStreamName(prefix);
        const countBefore = (await manager.streams.info(stream)).state.messages;
        const codec = JSONCodec<{ id?: string; permitId?: string }>();
        const acquire = natsRpcBudgetSubject(
            prefix,
            chain,
            NATS_RPC_BUDGET.actions.Acquire,
            syncBootstrap.role,
        );
        const probe = natsRpcBudgetSubject(
            prefix,
            chain,
            NATS_RPC_BUDGET.actions.Probe,
            syncBootstrap.role,
        );
        const endpointKey = rpcEndpointBudgetKey(config.endpoints[0].url);
        const foreign = readProbeBootstrap(
            manifestPath,
            RUNTIME_SECURITY.roles.indexerReorg,
        );
        const wrongClient = await connect(
            resolveNatsConnectionOptions(
                foreign.nats.url,
                foreign,
                NATS_RPC_BUDGET.scope,
            ),
        );
        peers.push(wrongClient);
        for (const action of Object.values(NATS_RPC_BUDGET.actions)) {
            await assert.rejects(
                wrongClient.request(
                    natsRpcBudgetSubject(
                        prefix,
                        chain,
                        action,
                        syncBootstrap.role,
                    ),
                    Buffer.alloc(0),
                    { timeout: 1000 },
                ),
                /permissions violation/i,
            );
        }
        const otherReply = createInbox(
            runtimeNatsInboxPrefix(foreign, NATS_RPC_BUDGET.scope),
        );
        const foreignReplies = wrongClient.subscribe(otherReply);
        await wrongClient.flush();
        const invalidReplies = [
            otherReply,
            resolveNatsJobSubject(prefix, QUEUE_NAMES.OrdersDomain),
            "$JS.API.INFO",
            createInbox(runtimeNatsInboxPrefix(syncBootstrap)),
            createInbox(
                runtimeNatsInboxPrefix(
                    {
                        epoch: `old-${bootstrap.epoch}`,
                        role: syncBootstrap.role,
                    },
                    NATS_RPC_BUDGET.scope,
                ),
            ),
            createInbox(
                runtimeNatsInboxPrefix(
                    {
                        epoch: bootstrap.epoch,
                        role: RUNTIME_SECURITY.roles.backend,
                    },
                    NATS_RPC_BUDGET.scope,
                ),
            ),
            runtimeNatsInboxPrefix(syncBootstrap, NATS_RPC_BUDGET.scope)!,
        ];
        for (const reply of invalidReplies) {
            const id = randomUUID();
            const input = { id, endpointKey, workClass: SYNC_WORK_CLASS.Main };
            client.publish(acquire, JSONCodec().encode(input), { reply });
            client.publish(probe, Buffer.alloc(0), { reply });
            // Reusing the same id proves the invalid request did not reserve a permit.
            const valid = await client.request(
                acquire,
                JSONCodec().encode(input),
                { timeout: 1500 },
            );
            assert.equal(codec.decode(valid.data).permitId, id);
            client.publish(
                natsRpcBudgetSubject(
                    prefix,
                    chain,
                    NATS_RPC_BUDGET.actions.Release,
                    syncBootstrap.role,
                ),
                codec.encode({ id }),
            );
        }
        await client.flush();
        assert.equal(
            (await manager.streams.info(stream)).state.messages,
            countBefore,
        );
        // The subsequent valid requests have already completed. No earlier
        // forged request may have caused a reply to this participant.
        await wrongClient.flush();
        assert.equal(foreignReplies.getReceived(), 0);
        foreignReplies.unsubscribe();
        const forbiddenOwner = new Promise<Error>((resolve) => {
            client.subscribe(probe, {
                callback: (error) => {
                    if (error) resolve(error);
                },
            });
        });
        const ownerError = await Promise.race([
            forbiddenOwner,
            delay(1500).then(() => {
                throw new Error(
                    "RPC client owner impersonation was not denied",
                );
            }),
        ]);
        assert.match(ownerError.message, /permissions violation/i);
        for (const role of [
            RUNTIME_SECURITY.roles.backend,
            RUNTIME_SECURITY.roles.indexerOffchainIngest,
            RUNTIME_SECURITY.roles.tradingBidding,
        ]) {
            const otherBootstrap = readProbeBootstrap(manifestPath, role);
            const other = await connect(
                resolveNatsConnectionOptions(
                    otherBootstrap.nats.url,
                    otherBootstrap,
                ),
            );
            peers.push(other);
            await assert.rejects(
                other.request(probe, Buffer.alloc(0), { timeout: 1000 }),
                /permissions violation/i,
            );
        }
        for (const role of NATS_RPC_BUDGET.participantRoles) {
            if (role !== NATS_RPC_BUDGET.ownerRole)
                await runRoleProbe(PROBE_ARGUMENT.RpcBudgetClient, [
                    manifestPath,
                    prefix,
                    chain,
                    role,
                ]);
        }
        await runRoleProbe(PROBE_ARGUMENT.RpcBudgetClient, [
            manifestPath,
            prefix,
            chain,
            RUNTIME_SECURITY.roles.indexerSync,
            SYNC_WORK_CLASS.GapRepair,
        ]);
    } finally {
        await Promise.allSettled(peers.map((peer) => peer.close()));
        await owner.close();
    }
}
