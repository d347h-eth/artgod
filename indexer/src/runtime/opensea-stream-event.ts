import { logger } from "@artgod/shared/utils";
import {
    getOpenSeaEventContract,
    getOpenSeaEventIdentifiers,
    getOpenSeaEventType,
    getOpenSeaOrderId,
    getOpenSeaSourceEventAt,
} from "@artgod/shared/opensea/payload";
import {
    dispatchOffchainActivity,
    dispatchOffchainMakerUpdate,
} from "../application/offchain/dispatch.js";
import { openSeaBinding } from "../application/offchain/opensea-orderbook-sync.js";
import { getOpenSeaStreamDedupeKey } from "../application/offchain/opensea-stream-identity.js";
import {
    isPlacementSighting,
    isPlacementWithdrawal,
    isPlacementRevalidation,
} from "../application/offchain/source-observation.js";
import type { CollectionRecord } from "../domain/collections.js";
import type { JobEnvelope } from "../domain/jobs.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OFFCHAIN_JOB_KIND,
    OFFCHAIN_ORDER_SOURCE,
    type OffchainOrderRawPayload,
} from "../domain/offchain-jobs.js";
import { MarketIntakePaused } from "../domain/orderbook.js";
import { QUEUE_NAMES, type QueueName } from "../domain/queues.js";
import type { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import type { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import type { QueuePort } from "../ports/queue.js";

type StreamOrderbook = Pick<
    SqliteOrderbook,
    "observeStream" | "bind" | "refreshWhenReady"
>;
const DOMAIN_WORKER = "indexer-domain-worker";
const receivers: Partial<Record<QueueName, string>> = {
    [QUEUE_NAMES.ActivityUpsert]: DOMAIN_WORKER,
    [QUEUE_NAMES.OrdersUpdateByToken]: DOMAIN_WORKER,
    [QUEUE_NAMES.OffchainOrdersRaw]: "indexer-offchain-ingest-worker",
};

export async function handleOpenSeaEvent(
    broker: Pick<QueuePort, "publish">,
    book: StreamOrderbook,
    collections: Pick<SqliteCollectionRegistry, "touchOpenSeaStreamEvent">,
    slug: string,
    scopedCollections: readonly CollectionRecord[],
    rawEvent: unknown,
): Promise<void> {
    let observation: OffchainOrderRawPayload | undefined;
    let failedPublication:
        | {
              destinationQueue: QueueName;
              destinationWorker?: string;
              jobKind: string;
              jobId: string;
          }
        | undefined;
    const publisher: Pick<QueuePort, "publish"> = {
        async publish(queue, job) {
            try {
                return await broker.publish(queue, job);
            } catch (error) {
                failedPublication = {
                    destinationQueue: queue,
                    destinationWorker: receivers[queue],
                    jobKind: job.kind,
                    jobId: job.jobId,
                };
                throw error;
            }
        },
    };
    try {
        const eventType = getOpenSeaEventType(rawEvent);
        if (!eventType) return;

        const contract = getOpenSeaEventContract(rawEvent);

        for (const collection of scopedCollections) {
            observation = undefined;
            if (contract && collection.address.toLowerCase() !== contract) {
                continue;
            }
            const receivedAt = Date.now();
            const orderId = getOpenSeaOrderId(rawEvent);
            observation = {
                source: OFFCHAIN_ORDER_SOURCE.OpenSea,
                chainId: collection.chainId,
                collectionId: collection.id,
                receivedAt,
                channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                dedupeKey: getOpenSeaStreamDedupeKey(rawEvent, receivedAt),
                eventType,
                orderId,
                runId: null,
                sourceEventAt: getOpenSeaSourceEventAt(rawEvent),
                payload: rawEvent,
            };
            await dispatchStreamObservation(
                publisher,
                book,
                collection,
                observation,
            );
            collections.touchOpenSeaStreamEvent(
                collection.chainId,
                collection.id,
            );
        }
    } catch (error) {
        const ids = getOpenSeaEventIdentifiers(rawEvent);
        logger.warn("OpenSea stream event handling failed", {
            component: "OpenSeaStreamWorker",
            action: "handleEvent",
            source: OFFCHAIN_ORDER_SOURCE.OpenSea,
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
            sourceWorker: "indexer-opensea-stream-worker",
            slug,
            chainId: observation?.chainId ?? scopedCollections[0]?.chainId,
            collectionId: observation?.collectionId,
            eventType: getOpenSeaEventType(rawEvent),
            sourceEventKey: observation?.dedupeKey,
            sourceEventAt: observation?.sourceEventAt,
            ...ids,
            contract: ids.contract ?? getOpenSeaEventContract(rawEvent),
            ...failedPublication,
            error: String(error),
        });
    }
}

async function dispatchStreamObservation(
    publisher: Pick<QueuePort, "publish">,
    book: StreamOrderbook,
    collection: CollectionRecord,
    rawPayload: OffchainOrderRawPayload,
) {
    if (isPlacementSighting(rawPayload) || isPlacementWithdrawal(rawPayload)) {
        // Activities receives each stream event independently of price deduplication
        // and backpressure. An overflowed live quote is recoverable from the next crawl.
        try {
            book.observeStream(openSeaBinding(collection), rawPayload);
        } catch (error) {
            if (!(error instanceof MarketIntakePaused)) throw error;
            book.refreshWhenReady(error.marketId);
        } finally {
            await dispatchOffchainActivity(publisher, rawPayload);
            if (isPlacementWithdrawal(rawPayload))
                await dispatchOffchainMakerUpdate(publisher, rawPayload, true);
        }
    } else if (isPlacementRevalidation(rawPayload)) {
        const market = book.bind(openSeaBinding(collection));
        if (market) book.refreshWhenReady(market.marketId);
    } else {
        const job: JobEnvelope<OffchainOrderRawPayload> = {
            jobId: `offchain:raw:${rawPayload.chainId}:${rawPayload.collectionId}:${rawPayload.dedupeKey}`,
            kind: OFFCHAIN_JOB_KIND.OrderRaw,
            queue: QUEUE_NAMES.OffchainOrdersRaw,
            payload: rawPayload,
            attempt: 0,
            scheduledAt: rawPayload.receivedAt,
            traceId: rawPayload.orderId ?? rawPayload.dedupeKey,
            chainId: rawPayload.chainId,
            collectionId: rawPayload.collectionId,
        };
        await publisher.publish(QUEUE_NAMES.OffchainOrdersRaw, job);
    }
}
