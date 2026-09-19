import { QUEUE_NAMES, type QueueName } from "./queues.js";

/** Durable identity is shared by worker creation and the native broker ACL. */
const CONSUMER_NAMES: Partial<Record<QueueName, string>> = {
    [QUEUE_NAMES.RealtimeSync]: "sync-realtime",
    [QUEUE_NAMES.BackfillSync]: "sync-backfill",
    [QUEUE_NAMES.BlockCheck]: "reorg-check",
    [QUEUE_NAMES.CollectionBootstrap]: "collection-bootstrap",
    [QUEUE_NAMES.CollectionBootstrapImageCache]:
        "collection-bootstrap-image-cache",
    [QUEUE_NAMES.OpenSeaBootstrap]: "opensea-bootstrap",
    [QUEUE_NAMES.OpenSeaReconcile]: "opensea-reconcile",
    [QUEUE_NAMES.OffchainOrdersRaw]: "offchain-ingest",
    [QUEUE_NAMES.OrdersDomain]: "orders-domain",
    [QUEUE_NAMES.OrdersUpsert]: "orders-upsert",
    [QUEUE_NAMES.OrdersUpdateByMaker]: "orders-update-by-maker",
    [QUEUE_NAMES.OrdersUpdateById]: "orders-update-by-id",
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

export function natsJobConsumerName(
    queue: QueueName,
    chainId: number | string,
): string {
    const name = CONSUMER_NAMES[queue];
    if (!name)
        throw new Error(`No durable consumer is registered for queue ${queue}`);
    return `${name}-${chainId}`;
}
