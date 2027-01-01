import { QUEUE_NAMES, type QueueName } from "./queues.js";
import { ORDER_CONSUMER_PREFIX } from "./order-processing.js";
import { gapConsumerName } from "@artgod/shared/queue/nats-job-stream";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    SYNC_WORK_CLASS,
    type SyncWorkClass,
} from "@artgod/shared/types/sync-work-class";

/** Durable identities are shared by maintenance, worker binds and the broker ACL. */
const CONSUMER_NAMES: Record<QueueName, string> = {
    ...ORDER_CONSUMER_PREFIX,
    [QUEUE_NAMES.RealtimeSync]: "sync-realtime",
    [QUEUE_NAMES.BackfillSync]: "sync-backfill",
    [QUEUE_NAMES.CollectionBootstrap]: "collection-bootstrap",
    [QUEUE_NAMES.CollectionBootstrapImageCache]:
        "collection-bootstrap-image-cache",
    [QUEUE_NAMES.OpenSeaBootstrap]: "opensea-bootstrap",
    [QUEUE_NAMES.OpenSeaReconcile]: QUEUE_NAMES.OpenSeaReconcile,
    [QUEUE_NAMES.VvvReconcile]: QUEUE_NAMES.VvvReconcile,
    [QUEUE_NAMES.OffchainOrdersRaw]: "offchain-ingest",
    [QUEUE_NAMES.OrdersDomain]: "orders-domain",
    [QUEUE_NAMES.OrdersUpsert]: "orders-upsert",
    [QUEUE_NAMES.ActivityUpsert]: "activity-upsert",
    [QUEUE_NAMES.CollectionExtensionArtifacts]:
        "collection-extension-artifacts",
    [QUEUE_NAMES.TokenImageCache]: "token-image-cache",
    [QUEUE_NAMES.MetadataDomain]: "metadata-domain",
    [QUEUE_NAMES.MetadataRefresh]: "metadata-refresh",
    [QUEUE_NAMES.MetadataStats]: "metadata-stats",
    [QUEUE_NAMES.ActivityDomain]: "activity-domain",
    [QUEUE_NAMES.DeadLetter]: "dead-letter",
};

const roles = RUNTIME_SECURITY.roles;
const owners: Record<QueueName, string> = {
    [QUEUE_NAMES.RealtimeSync]: roles.indexerSync,
    [QUEUE_NAMES.BackfillSync]: roles.indexerSync,
    [QUEUE_NAMES.CollectionBootstrap]: roles.indexerBootstrap,
    [QUEUE_NAMES.CollectionBootstrapImageCache]: roles.indexerBootstrap,
    [QUEUE_NAMES.OpenSeaBootstrap]: roles.indexerOpenSeaBootstrap,
    [QUEUE_NAMES.OpenSeaReconcile]: roles.indexerOpenSeaReconcile,
    [QUEUE_NAMES.VvvReconcile]: roles.indexerOpenSeaReconcile,
    [QUEUE_NAMES.OffchainOrdersRaw]: roles.indexerOffchainIngest,
    [QUEUE_NAMES.OrdersDomain]: roles.indexerDomain,
    [QUEUE_NAMES.OrdersUpsert]: roles.indexerDomain,
    [QUEUE_NAMES.OrdersUpdateByMaker]: roles.indexerDomain,
    [QUEUE_NAMES.OrdersUpdateById]: roles.indexerDomain,
    [QUEUE_NAMES.OrdersUpdateByToken]: roles.indexerDomain,
    [QUEUE_NAMES.OrderLifecycle]: roles.indexerDomain,
    [QUEUE_NAMES.ActivityUpsert]: roles.indexerDomain,
    [QUEUE_NAMES.TokenImageCache]: roles.indexerDomain,
    [QUEUE_NAMES.MetadataDomain]: roles.indexerDomain,
    [QUEUE_NAMES.MetadataRefresh]: roles.indexerDomain,
    [QUEUE_NAMES.MetadataStats]: roles.indexerDomain,
    [QUEUE_NAMES.ActivityDomain]: roles.indexerDomain,
    [QUEUE_NAMES.CollectionExtensionArtifacts]:
        roles.indexerCollectionExtension,
    [QUEUE_NAMES.DeadLetter]: roles.indexerDeadLetter,
};

// The two roles that request acceptGapWork own a second, independent cursor.
export const NATS_JOB_CONSUMERS = Object.values(QUEUE_NAMES).flatMap(
    (queue) => {
        const role = owners[queue];
        const classes =
            role === roles.indexerDomain ||
            role === roles.indexerCollectionExtension
                ? [SYNC_WORK_CLASS.Main, SYNC_WORK_CLASS.GapRepair]
                : [SYNC_WORK_CLASS.Main];
        return classes.map((workClass) => ({ role, queue, workClass }));
    },
);

export function natsJobConsumerName(
    queue: QueueName,
    chainId: number | string,
    workClass: SyncWorkClass = SYNC_WORK_CLASS.Main,
): string {
    const name = CONSUMER_NAMES[queue];
    if (!name)
        throw new Error(`No durable consumer is registered for queue ${queue}`);
    const main = `${name}-${chainId}`;
    return workClass === SYNC_WORK_CLASS.GapRepair
        ? gapConsumerName(main)
        : main;
}
