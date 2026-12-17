import { QUEUE_NAMES, type QueueName } from "./queues.js";
import { ORDER_CONSUMER_PREFIX } from "./order-processing.js";
import { gapConsumerName } from "@artgod/shared/queue/nats-job-stream";
import {
    SYNC_WORK_CLASS,
    type SyncWorkClass,
} from "@artgod/shared/types/sync-work-class";

/** Durable identity is shared by worker creation and the native broker ACL. */
const CONSUMER_NAMES: Partial<Record<QueueName, string>> = {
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
