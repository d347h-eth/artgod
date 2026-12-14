import {
    identifyStreamPublication,
    warnStreamIntakeFailure,
} from "../infra/observability/opensea-stream-publications.js";
import {
    getOpenSeaEventContract,
    getOpenSeaEventType,
    getOpenSeaOrderId,
    getOpenSeaSourceEventAt,
} from "@artgod/shared/opensea/payload";
import {
    buildOffchainActivityJob,
    buildOffchainMakerUpdateJob,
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
import { QUEUE_NAMES } from "../domain/queues.js";
import type { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import type { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import type { QueuePort } from "../ports/queue.js";

type StreamOrderbook = Pick<
    SqliteOrderbook,
    "observeStream" | "bind" | "refreshWhenReady"
>;
export async function handleOpenSeaEvent(
    broker: Pick<QueuePort, "publish">,
    book: StreamOrderbook,
    collections: Pick<SqliteCollectionRegistry, "touchOpenSeaStreamEvent">,
    slug: string,
    scopedCollections: readonly CollectionRecord[],
    rawEvent: unknown,
): Promise<void> {
    let observation: OffchainOrderRawPayload | undefined;
    let publishingRaw: JobEnvelope<OffchainOrderRawPayload> | undefined;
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
            if (
                !recordPlacementObservation(book, collection, observation, slug)
            ) {
                publishingRaw = {
                    jobId: `offchain:raw:${observation.chainId}:${observation.collectionId}:${observation.dedupeKey}`,
                    kind: OFFCHAIN_JOB_KIND.OrderRaw,
                    queue: QUEUE_NAMES.OffchainOrdersRaw,
                    payload: observation,
                    attempt: 0,
                    scheduledAt: receivedAt,
                    traceId: orderId ?? observation.dedupeKey,
                    chainId: collection.chainId,
                    collectionId: collection.id,
                };
                await broker.publish(publishingRaw.queue, publishingRaw);
                publishingRaw = undefined;
            }
            collections.touchOpenSeaStreamEvent(
                collection.chainId,
                collection.id,
            );
        }
    } catch (error) {
        warnStreamIntakeFailure(
            slug,
            rawEvent,
            observation?.chainId ?? scopedCollections[0]?.chainId,
            observation,
            publishingRaw,
            error,
        );
    }
}

function recordPlacementObservation(
    book: StreamOrderbook,
    collection: CollectionRecord,
    rawPayload: OffchainOrderRawPayload,
    slug: string,
) {
    const withdrawal = isPlacementWithdrawal(rawPayload);
    if (isPlacementSighting(rawPayload) || withdrawal) {
        const binding = openSeaBinding(collection);
        let job: JobEnvelope | null;
        try {
            job = withdrawal
                ? buildOffchainMakerUpdateJob(rawPayload, rawPayload.dedupeKey)
                : buildOffchainActivityJob(rawPayload);
        } catch (error) {
            // A malformed seller hint cannot invalidate an identified withdrawal.
            // A positive that failed normalization must not enter price intake.
            if (withdrawal) book.observeStream(binding, rawPayload);
            throw error;
        }
        const eventJob = job
            ? identifyStreamPublication(job, slug, rawPayload)
            : undefined;
        book.observeStream(binding, rawPayload, eventJob);
    } else if (isPlacementRevalidation(rawPayload)) {
        const market = book.bind(openSeaBinding(collection));
        if (market) book.refreshWhenReady(market.marketId);
    } else return false;
    return true;
}
