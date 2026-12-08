import { logger } from "@artgod/shared/utils";
import {
    getOpenSeaEventContract,
    getOpenSeaEventIdentifiers,
    getOpenSeaEventType,
} from "@artgod/shared/opensea/payload";
import type { JobEnvelope } from "../../domain/jobs.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OFFCHAIN_ORDER_SOURCE,
    OFFCHAIN_JOB_KIND,
    type OffchainOrderRawPayload,
} from "../../domain/offchain-jobs.js";
import { QUEUE_NAMES, type QueueName } from "../../domain/queues.js";

const DOMAIN_WORKER = "indexer-domain-worker";
const STREAM_WORKER = "indexer-opensea-stream-worker";
const STREAM_FAILURE = "OpenSea stream event handling failed";
const receivers: Partial<Record<QueueName, string>> = {
    [QUEUE_NAMES.ActivityUpsert]: DOMAIN_WORKER,
    [QUEUE_NAMES.OrdersUpdateByToken]: DOMAIN_WORKER,
    [QUEUE_NAMES.OffchainOrdersRaw]: "indexer-offchain-ingest-worker",
};

// Keep only identifiers with the two compact jobs so the publisher can report
// the original observation after a restart, without retaining its raw payload.
function streamEventContext(
    slug: string | undefined,
    rawEvent: unknown,
    observation?: OffchainOrderRawPayload,
) {
    const ids = getOpenSeaEventIdentifiers(rawEvent);
    return {
        source: OFFCHAIN_ORDER_SOURCE.OpenSea,
        channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
        sourceWorker: STREAM_WORKER,
        slug,
        eventType: getOpenSeaEventType(rawEvent),
        sourceEventKey: observation?.dedupeKey,
        sourceEventAt: observation?.sourceEventAt,
        ...ids,
        contract: ids.contract ?? getOpenSeaEventContract(rawEvent),
    };
}

type StreamPublication = JobEnvelope & {
    openSeaStream: ReturnType<typeof streamEventContext>;
};

export function warnStreamOutboxFailure(
    job: JobEnvelope,
    error: unknown,
    attempt: number,
) {
    if (attempt !== 1) return;
    let source = (job as Partial<StreamPublication>).openSeaStream;
    if (
        !source &&
        job.queue === QUEUE_NAMES.OffchainOrdersRaw &&
        job.kind === OFFCHAIN_JOB_KIND.OrderRaw
    ) {
        const raw = job.payload as OffchainOrderRawPayload | null;
        if (
            raw?.source === OFFCHAIN_ORDER_SOURCE.OpenSea &&
            raw.channel === OFFCHAIN_OBSERVATION_CHANNEL.Stream
        )
            source = streamEventContext(undefined, raw.payload, raw);
    }
    // A disconnected broker can affect many jobs. Emit the first rejection for each
    // event; the ordinary outbox metrics count every subsequent retry.
    if (!source) return;
    logger.warn(STREAM_FAILURE, {
        ...source,
        component: "IndexerDomainWorker",
        action: "publish",
        publishingWorker: DOMAIN_WORKER,
        chainId: job.chainId,
        collectionId: job.collectionId,
        destinationQueue: job.queue,
        destinationWorker: receivers[job.queue],
        jobKind: job.kind,
        jobId: job.jobId,
        attempt,
        error: String(error),
    });
}

export function identifyStreamPublication(
    job: JobEnvelope,
    slug: string,
    observation: OffchainOrderRawPayload,
): StreamPublication {
    return {
        ...job,
        openSeaStream: streamEventContext(
            slug,
            observation.payload,
            observation,
        ),
    };
}

export function warnStreamIntakeFailure(
    slug: string,
    rawEvent: unknown,
    chainId: number | undefined,
    observation: OffchainOrderRawPayload | undefined,
    rawJob: JobEnvelope | undefined,
    error: unknown,
) {
    logger.warn(STREAM_FAILURE, {
        ...streamEventContext(slug, rawEvent, observation),
        component: "OpenSeaStreamWorker",
        action: "handleEvent",
        chainId,
        collectionId: observation?.collectionId,
        ...(rawJob && {
            publishingWorker: STREAM_WORKER,
            destinationQueue: rawJob.queue,
            destinationWorker: receivers[rawJob.queue],
            jobKind: rawJob.kind,
            jobId: rawJob.jobId,
        }),
        error: String(error),
    });
}
