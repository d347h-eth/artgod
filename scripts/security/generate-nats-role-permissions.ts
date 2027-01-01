import { readFileSync, writeFileSync } from "node:fs";
import { format, resolveConfig } from "prettier";
import {
    NATS_JOB_CONSUMERS,
    natsJobConsumerName,
} from "../../indexer/src/domain/nats-consumers.js";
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
};
const roles: Record<string, Permissions> = {};
function role(
    name: string,
    publish: readonly QueueName[],
    publishGap: readonly QueueName[] = [],
): void {
    const pub = [
        "$JS.API.INFO",
        `$JS.API.STREAM.INFO.${jobs}`,
        ...publish.map((queue) => resolveNatsJobSubject(prefix, queue)),
        ...publishGap.map((queue) =>
            resolveNatsJobSubject(prefix, queue, SYNC_WORK_CLASS.GapRepair),
        ),
    ];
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
role(RUNTIME_SECURITY.roles.indexerSync, [Q.DeadLetter]);
// Canonical checks and rollback no longer consume or publish broker jobs.
roles[RUNTIME_SECURITY.roles.indexerReorg] = { publish: [], subscribe: [] };
role(
    RUNTIME_SECURITY.roles.indexerDomain,
    QUEUE_OUTBOX_PUBLICATION_QUEUES,
    QUEUE_OUTBOX_GAP_PUBLICATION_QUEUES,
);
role(RUNTIME_SECURITY.roles.indexerOffchainIngest, [
    Q.ActivityUpsert,
    Q.OrdersUpsert,
    Q.OrdersUpdateByToken,
    Q.OrderLifecycle,
    Q.MetadataRefresh,
]);
// Both archive oversized or malformed failures by rereading the original
// sequence. Domain also checks maker recovery. MSG.GET is stream-wide, with
// no mutation privileges or access to the separate trading signal stream.
for (const reader of [
    RUNTIME_SECURITY.roles.indexerDomain,
    RUNTIME_SECURITY.roles.indexerOffchainIngest,
])
    roles[reader].publish.push(`$JS.API.STREAM.MSG.GET.${jobs}`);

role(RUNTIME_SECURITY.roles.indexerOpenSeaStream, [Q.OffchainOrdersRaw]);
role(RUNTIME_SECURITY.roles.indexerOpenSeaBootstrap, [Q.OpenSeaBootstrap]);
const fetchQueues = [Q.OpenSeaReconcile, Q.VvvReconcile];
role(RUNTIME_SECURITY.roles.indexerOpenSeaReconcile, [Q.DeadLetter]);
role(RUNTIME_SECURITY.roles.indexerOpenSeaReconcileScheduler, fetchQueues);
role(RUNTIME_SECURITY.roles.indexerBootstrap, [
    Q.CollectionBootstrap,
    Q.CollectionBootstrapImageCache,
    Q.BackfillSync,
    Q.OpenSeaBootstrap,
    Q.VvvReconcile,
    Q.CollectionExtensionArtifacts,
    Q.DeadLetter,
]);
role(RUNTIME_SECURITY.roles.indexerCollectionExtension, [
    Q.CollectionExtensionArtifacts,
    Q.MetadataStats,
    Q.DeadLetter,
]);
role(RUNTIME_SECURITY.roles.indexerDeadLetter, []);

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
roles[biddingRole] = {
    publish: ["$JS.API.INFO", `$JS.API.STREAM.INFO.${signals}`],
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
        `$JS.API.STREAM.PURGE.${jobs}`,
        `$JS.API.STREAM.MSG.GET.${jobs}`,
        `$JS.API.STREAM.MSG.DELETE.${jobs}`,
        resolveNatsJobStreamMaintenanceProbeSubject(prefix),
    ],
    subscribe: [`_INBOX.{epoch}.${maintenance}.>`],
};
// Only startup maintenance can create or change a consumer. Its exact
// filtered API also selects updates for previously provisioned durables.
function grantConsumer(
    owner: string,
    stream: string,
    name: string,
    filter: string,
): void {
    const info = `$JS.API.CONSUMER.INFO.${stream}.${name}`;
    roles[maintenance].publish.push(
        info,
        `$JS.API.CONSUMER.CREATE.${stream}.${name}.${filter}`,
    );
    roles[owner].publish.push(info, `$JS.ACK.${stream}.${name}.>`);
}
for (const { role: owner, queue, workClass } of NATS_JOB_CONSUMERS) {
    grantConsumer(
        owner,
        jobs,
        natsJobConsumerName(queue, "{chainId}", workClass),
        resolveNatsJobSubject(prefix, queue, workClass),
    );
}
grantConsumer(biddingRole, signals, NATS_BIDDING_SIGNAL_CONSUMER, signal);

// A request's reply field must never expand broker permissions. Scope each
// caller's actions by role and allow the owner to answer only budget inboxes.
const budgetOwner = roles[NATS_RPC_BUDGET.ownerRole];
for (const participant of NATS_RPC_BUDGET.participantRoles) {
    const actions =
        participant === NATS_RPC_BUDGET.ownerRole
            ? [NATS_RPC_BUDGET.actions.Probe]
            : Object.values(NATS_RPC_BUDGET.actions);
    const subjects = actions.map((action) =>
        natsRpcBudgetSubject(prefix, "{chainId}", action, participant),
    );
    roles[participant].publish.push(...subjects);
    budgetOwner.subscribe.push(...subjects);
    const inbox = `${runtimeNatsInboxPrefix({ epoch: "{epoch}", role: participant }, NATS_RPC_BUDGET.scope)}.>`;
    budgetOwner.publish.push(inbox);
    // Reorg has no queue connection. Its scoped allocation inbox is its only read right.
    if (!roles[participant].subscribe.length)
        roles[participant].subscribe.push(inbox);
}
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
