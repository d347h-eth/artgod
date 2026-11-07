import { readFileSync, writeFileSync } from "node:fs";
import { natsJobConsumerName } from "../../indexer/src/domain/nats-consumers.js";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "../../shared/queue/nats-trading-signals.js";
import {
    QUEUE_NAMES as Q,
    type QueueName,
} from "../../indexer/src/domain/queues.js";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
    resolveNatsJobQueueSubjects,
    resolveNatsJobStreamMaintenanceProbeSubject,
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
    publish: string[],
    consumers: QueueName[] = [],
    options: { publishGap?: boolean; consumeGap?: boolean } = {},
): void {
    const pub = [
        "$JS.API.INFO",
        `$JS.API.STREAM.INFO.${jobs}`,
        ...publish.flatMap((queue) =>
            // Legacy queued backfills and dead-letter forwarding stay main work.
            options.publishGap &&
            queue !== Q.BackfillSync &&
            queue !== Q.DeadLetter
                ? resolveNatsJobQueueSubjects(prefix, queue)
                : [resolveNatsJobSubject(prefix, queue)],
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
    Q.OpenSeaReconcile,
    Q.TokenImageCache,
]);
roles[RUNTIME_SECURITY.roles.backend].publish.push(
    `$JS.API.STREAM.INFO.${signals}`,
    signal,
);
role(RUNTIME_SECURITY.roles.indexerScheduler, [Q.RealtimeSync, Q.BackfillSync]);
role(
    RUNTIME_SECURITY.roles.indexerSync,
    [
        Q.BackfillSync,
        Q.ActivityDomain,
        Q.OrdersDomain,
        Q.MetadataDomain,
        Q.MetadataRefresh,
        Q.OrdersUpdateByMaker,
        Q.OrdersUpdateById,
        Q.OrdersUpdateByToken,
        Q.OrderLifecycle,
        Q.CollectionExtensionArtifacts,
        Q.DeadLetter,
    ],
    [Q.RealtimeSync, Q.BackfillSync],
    { publishGap: true },
);
// Canonical checks and rollback no longer consume or publish broker jobs.
roles[RUNTIME_SECURITY.roles.indexerReorg] = { publish: [], subscribe: [] };
role(
    RUNTIME_SECURITY.roles.indexerDomain,
    [
        Q.OrdersUpdateById,
        Q.OrdersUpdateByToken,
        Q.OrderLifecycle,
        Q.MetadataRefresh,
        Q.MetadataStats,
        Q.TokenImageCache,
        Q.CollectionExtensionArtifacts,
        Q.DeadLetter,
    ],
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
    { publishGap: true, consumeGap: true },
);
// Maker-refresh recovery must distinguish an unacknowledged publication from
// a removed one by its sequence. MSG.GET is bounded to this job stream; domain
// receives no stream mutation rights or access to the bidding signal stream.
roles[RUNTIME_SECURITY.roles.indexerDomain].publish.push(
    `$JS.API.STREAM.MSG.GET.${jobs}`,
);
role(
    RUNTIME_SECURITY.roles.indexerOffchainIngest,
    [
        Q.ActivityUpsert,
        Q.OrdersUpsert,
        Q.OrdersUpdateById,
        Q.OrdersUpdateByMaker,
        Q.OrdersUpdateByToken,
        Q.OrderLifecycle,
        Q.MetadataRefresh,
        Q.DeadLetter,
    ],
    [Q.OffchainOrdersRaw],
);
role(RUNTIME_SECURITY.roles.indexerOpenSeaStream, [Q.OffchainOrdersRaw]);
role(
    RUNTIME_SECURITY.roles.indexerOpenSeaBootstrap,
    [Q.OpenSeaBootstrap, Q.OffchainOrdersRaw, Q.DeadLetter],
    [Q.OpenSeaBootstrap],
);
role(
    RUNTIME_SECURITY.roles.indexerOpenSeaReconcile,
    [Q.OpenSeaReconcile, Q.OffchainOrdersRaw, Q.DeadLetter],
    [Q.OpenSeaReconcile],
);
role(RUNTIME_SECURITY.roles.indexerOpenSeaReconcileScheduler, [
    Q.OpenSeaReconcile,
]);
role(
    RUNTIME_SECURITY.roles.indexerBootstrap,
    [
        Q.CollectionBootstrap,
        Q.CollectionBootstrapImageCache,
        Q.BackfillSync,
        Q.OpenSeaBootstrap,
        Q.TokenImageCache,
        Q.MetadataStats,
        Q.CollectionExtensionArtifacts,
        Q.DeadLetter,
    ],
    [Q.CollectionBootstrap, Q.CollectionBootstrapImageCache],
);
role(
    RUNTIME_SECURITY.roles.indexerCollectionExtension,
    [Q.CollectionExtensionArtifacts, Q.DeadLetter],
    [Q.CollectionExtensionArtifacts],
    { publishGap: true, consumeGap: true },
);
role(RUNTIME_SECURITY.roles.indexerDeadLetter, [], [Q.DeadLetter]);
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
const content =
    JSON.stringify(
        {
            formatVersion: 1,
            generatedBy: "scripts/security/generate-nats-role-permissions.ts",
            roles,
        },
        null,
        4,
    ) + "\n";
const file = new URL(
    "../../shared/security/nats-role-permissions.json",
    import.meta.url,
);
if (process.argv.includes("--check")) {
    if (readFileSync(file, "utf8") !== content)
        throw new Error(
            "NATS role permissions are stale; regenerate from their owners",
        );
} else writeFileSync(file, content);
