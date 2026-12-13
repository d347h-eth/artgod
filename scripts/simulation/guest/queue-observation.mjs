import assert from "node:assert/strict";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
} from "../../../shared/queue/nats-job-stream.ts";
import {
    OFFCHAIN_JOB_KIND,
    OFFCHAIN_OBSERVATION_CHANNEL,
} from "../../../indexer/src/domain/offchain-jobs.ts";
import { QUEUE_NAMES } from "../../../indexer/src/domain/queues.ts";

/** Bounded read-only proof of one externally emitted raw input in the real broker. */
export async function observeRetainedRawInput(connection, streamPrefix, input) {
    const manager = await connection.jetstreamManager();
    const stream = resolveNatsJobStreamName(streamPrefix);
    const subject = resolveNatsJobSubject(
        streamPrefix,
        QUEUE_NAMES.OffchainOrdersRaw,
    );
    const streamInfo = await manager.streams.info(stream);
    const consumers = await manager.consumers.list(stream).next();
    const consumer = consumers.find(
        (entry) => entry.config.filter_subject === subject,
    );
    assert.ok(consumer, "Production raw-ingestion durable consumer must exist");
    let sequence = Math.max(1, streamInfo.state.first_seq);
    let retainedSequence;
    for (
        let scanned = 0;
        scanned < 256 && sequence <= streamInfo.state.last_seq;
        scanned++
    ) {
        let message;
        try {
            message = await manager.streams.getMessage(stream, {
                seq: sequence,
                next_by_subj: subject,
            });
        } catch (error) {
            // JetStream's API serializes missing retained messages as 404.
            if (error.code === "404") break;
            throw error;
        }
        sequence = message.seq + 1;
        const job = message.json();
        if (
            job.queue === QUEUE_NAMES.OffchainOrdersRaw &&
            job.kind === OFFCHAIN_JOB_KIND.OrderRaw &&
            job.payload?.channel === OFFCHAIN_OBSERVATION_CHANNEL.Stream &&
            job.payload.collectionId === input.collectionId &&
            job.payload.eventType === input.eventType &&
            job.payload.payload?.payload?.item?.nft_id === input.nftId &&
            job.payload.sourceEventAt === input.sourceEventAt
        ) {
            retainedSequence = message.seq;
            break;
        }
    }
    return {
        stream,
        consumer: consumer.name,
        pending: consumer.num_pending,
        ackPending: consumer.num_ack_pending,
        streamMessages: streamInfo.state.messages,
        matchingInputRetained: retainedSequence !== undefined,
        retainedSequence: retainedSequence ?? null,
    };
}
