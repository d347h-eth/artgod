import { readFileSync, writeFileSync } from "node:fs";
import { format, resolveConfig } from "prettier";
import { natsJobConsumerName } from "../../indexer/src/domain/nats-consumers.js";
import {
    QUEUE_OUTBOX_GAP_PUBLICATION_QUEUES,
    QUEUE_OUTBOX_PUBLICATION_QUEUES,
} from "../../indexer/src/domain/queue-outbox.js";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "../../shared/queue/nats-trading-signals.js";
import {
    QUEUE_NAMES as Q,
    type QueueName,
} from "../../indexer/src/domain/queues.js";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
    resolveNatsJobStreamMaintenanceProbeSubject,
    resolveNatsOutboxWakeSubject,
} from "../../shared/queue/nats-job-stream.js";
import { SYNC_WORK_CLASS } from "../../shared/types/sync-work-class.js";
import {
    NATS_RPC_BUDGET,
    natsRpcBudgetSubject,
} from "../../shared/queue/nats-rpc-budget.js";
import { runtimeNatsInboxPrefix } from "../../shared/security/nats-runtime.js";
import {
    tradingJobSignalStreamName,
    tradingBiddingJobsChangedSubject,
} from "../../shared/types/trading.js";
import { RUNTIME_SECURITY } from "../../shared/security/runtime-contract.js";

// Generated wire ACLs consume queue owners; Rust never maintains a second queue vocabulary.
const prefix = "{prefix}";
const jobs = resolveNatsJobStreamName(prefix);
const signals = tradingJobSignalStreamName(prefix);
const signal = tradingBiddingJobsChangedSubject(prefix);
type Permissions = {
    publish: string[];
    subscribe: string[];
    allow_responses?: { max: number; expires: string };
};
const roles: Record<string, Permissions> = {};
function role(
    name: string,
    publish: readonly QueueName[],
    consumers: readonly QueueName[] = [],
    options: { publishGap?: readonly QueueName[]; consumeGap?: boolean } = {},
): void {
    const pub = [
        "$JS.API.INFO",
        `$JS.API.STREAM.INFO.${jobs}`,
        ...publish.map((queue) => resolveNatsJobSubject(prefix, queue)),
        ...(options.publishGap ?? []).map((queue) =>
            resolveNatsJobSubject(prefix, queue, SYNC_WORK_CLASS.GapRepair),
        ),
    ];
    for (const queue of consumers) {
        for (const workClass of options.consumeGap
            ? [SYNC_WORK_CLASS.Main, SYNC_WORK_CLASS.GapRepair]
            : [SYNC_WORK_CLASS.Main]) {
            const id = natsJobConsumerName(queue, "{chainId}", workClass);
            pub.push(
                `$JS.API.CONSUMER.INFO.${jobs}.${id}`,
                `$JS.API.CONSUMER.CREATE.${jobs}.${id}.${resolveNatsJobSubject(prefix, queue, workClass)}`,
                `$JS.ACK.${jobs}.${id}.>`,
            );
        }
    }
    roles[name] = {
        publish: [...new Set(pub)],
        subscribe: [
            `${runtimeNatsInboxPrefix({ epoch: "{epoch}", role: name })}.>`,
        ],
    };
}
role(RUNTIME_SECURITY.roles.backend, [
    Q.BackfillSync,
    Q.CollectionBootstrap,
    Q.CollectionBootstrapImageCache,
    Q.OpenSeaBootstrap,
    Q.TokenImageCache,
]);
roles[RUNTIME_SECURITY.roles.backend].publish.push(
    `$JS.API.STREAM.INFO.${signals}`,
    signal,
);
role(RUNTIME_SECURITY.roles.indexerScheduler, [Q.RealtimeSync]);
// Sync commits follow-ups to SQLite. Only the domain worker publishes them.
role(
    RUNTIME_SECURITY.roles.indexerSync,
    [Q.DeadLetter],
    [Q.RealtimeSync, Q.BackfillSync],
);
// Canonical checks and rollback no longer consume or publish broker jobs.
roles[RUNTIME_SECURITY.roles.indexerReorg] = { publish: [], subscribe: [] };
role(
    RUNTIME_SECURITY.roles.indexerDomain,
    QUEUE_OUTBOX_PUBLICATION_QUEUES,
    [
        Q.OrdersDomain,
        Q.OrdersUpdateByMaker,
        Q.OrdersUpdateByToken,
        Q.OrdersUpdateById,
        Q.OrderLifecycle,
        Q.OrdersUpsert,
        Q.MetadataDomain,
        Q.MetadataRefresh,
        Q.MetadataStats,
        Q.TokenImageCache,
        Q.ActivityDomain,
        Q.ActivityUpsert,
    ],
    { publishGap: QUEUE_OUTBOX_GAP_PUBLICATION_QUEUES, consumeGap: true },
);
role(
    RUNTIME_SECURITY.roles.indexerOffchainIngest,
    [
        Q.ActivityUpsert,
        Q.OrdersUpsert,
        Q.OrdersUpdateByToken,
        Q.OrderLifecycle,
        Q.MetadataRefresh,
    ],
    [Q.OffchainOrdersRaw],
);
// Both archive oversized or malformed failures by rereading the original
// sequence. Domain also checks maker recovery. MSG.GET is stream-wide, with
// no mutation privileges or access to the separate trading signal stream.
for (const reader of [
    RUNTIME_SECURITY.roles.indexerDomain,
    RUNTIME_SECURITY.roles.indexerOffchainIngest,
])
    roles[reader].publish.push(`$JS.API.STREAM.MSG.GET.${jobs}`);

role(RUNTIME_SECURITY.roles.indexerOpenSeaStream, [Q.OffchainOrdersRaw]);
role(
    RUNTIME_SECURITY.roles.indexerOpenSeaBootstrap,
    [Q.OpenSeaBootstrap],
    [Q.OpenSeaBootstrap],
);
const fetchQueues = [Q.OpenSeaReconcile, Q.VvvReconcile];
role(
    RUNTIME_SECURITY.roles.indexerOpenSeaReconcile,
    [Q.DeadLetter],
    fetchQueues,
);
role(RUNTIME_SECURITY.roles.indexerOpenSeaReconcileScheduler, fetchQueues);
role(
    RUNTIME_SECURITY.roles.indexerBootstrap,
    [
        Q.CollectionBootstrap,
        Q.CollectionBootstrapImageCache,
        Q.BackfillSync,
        Q.OpenSeaBootstrap,
        Q.VvvReconcile,
        Q.CollectionExtensionArtifacts,
        Q.DeadLetter,
    ],
    [Q.CollectionBootstrap, Q.CollectionBootstrapImageCache],
);
role(
    RUNTIME_SECURITY.roles.indexerCollectionExtension,
    [Q.CollectionExtensionArtifacts, Q.MetadataStats, Q.DeadLetter],
    [Q.CollectionExtensionArtifacts],
    { consumeGap: true },
);
role(RUNTIME_SECURITY.roles.indexerDeadLetter, [], [Q.DeadLetter]);

// Only an outbox writer can wake the single drainer. Polling covers missed hints.
const wake = resolveNatsOutboxWakeSubject(prefix);
for (const writer of [
    RUNTIME_SECURITY.roles.indexerSync,
    RUNTIME_SECURITY.roles.indexerDomain,
    RUNTIME_SECURITY.roles.indexerBootstrap,
    RUNTIME_SECURITY.roles.indexerCollectionExtension,
    RUNTIME_SECURITY.roles.indexerOpenSeaStream,
    RUNTIME_SECURITY.roles.indexerOffchainIngest,
])
    roles[writer].publish.push(wake);
roles[RUNTIME_SECURITY.roles.indexerDomain].subscribe.push(wake);

const biddingRole = RUNTIME_SECURITY.roles.tradingBidding;
const biddingConsumer = NATS_BIDDING_SIGNAL_CONSUMER;
roles[biddingRole] = {
    publish: [
        "$JS.API.INFO",
        `$JS.API.STREAM.INFO.${signals}`,
        `$JS.API.CONSUMER.INFO.${signals}.${biddingConsumer}`,
        `$JS.API.CONSUMER.CREATE.${signals}.${biddingConsumer}.${signal}`,
        `$JS.ACK.${signals}.${biddingConsumer}.>`,
    ],
    subscribe: [`_INBOX.{epoch}.${biddingRole}.>`],
};
roles[RUNTIME_SECURITY.roles.tradingSniping] = { publish: [], subscribe: [] };
roles[RUNTIME_SECURITY.roles.supervisor] = { publish: [], subscribe: [] };
roles[RUNTIME_SECURITY.roles.sqliteMaintenance] = {
    publish: [],
    subscribe: [],
};
roles[RUNTIME_SECURITY.roles.sqliteCompaction] = { publish: [], subscribe: [] };
const maintenance = RUNTIME_SECURITY.roles.maintenance;
roles[maintenance] = {
    publish: [
        "$JS.API.INFO",
        ...["INFO", "CREATE", "UPDATE"].flatMap((action) =>
            [jobs, signals].map(
                (stream) => `$JS.API.STREAM.${action}.${stream}`,
            ),
        ),
        `$JS.API.CONSUMER.LIST.${jobs}`,
        `$JS.API.CONSUMER.INFO.${jobs}.*`,
        `$JS.API.STREAM.PURGE.${jobs}`,
        `$JS.API.STREAM.MSG.GET.${jobs}`,
        `$JS.API.STREAM.MSG.DELETE.${jobs}`,
        resolveNatsJobStreamMaintenanceProbeSubject(prefix),
    ],
    subscribe: [`_INBOX.{epoch}.${maintenance}.>`],
};
const budgetSubjects = Object.values(NATS_RPC_BUDGET.actions).map((action) =>
    natsRpcBudgetSubject(prefix, "{chainId}", action),
);
for (const participant of NATS_RPC_BUDGET.participantRoles) {
    roles[participant].publish.push(...budgetSubjects);
    const inbox = `${runtimeNatsInboxPrefix({ epoch: "{epoch}", role: participant }, NATS_RPC_BUDGET.scope)}.>`;
    // Reorg has no queue connection. Its scoped allocation inbox is its only read right.
    if (!roles[participant].subscribe.length)
        roles[participant].subscribe.push(inbox);
}
roles[NATS_RPC_BUDGET.ownerRole].subscribe.push(...budgetSubjects);
roles[NATS_RPC_BUDGET.ownerRole].allow_responses =
    NATS_RPC_BUDGET.responsePermission;
const file = new URL(
    "../../shared/security/nats-role-permissions.json",
    import.meta.url,
);
const content = await format(
    JSON.stringify({
        formatVersion: 1,
        generatedBy: "scripts/security/generate-nats-role-permissions.ts",
        roles,
    }),
    { ...(await resolveConfig(file)), parser: "json" },
);
if (process.argv.includes("--check")) {
    if (readFileSync(file, "utf8") !== content)
        throw new Error(
            "NATS role permissions are stale; regenerate from their owners",
        );
} else writeFileSync(file, content);
