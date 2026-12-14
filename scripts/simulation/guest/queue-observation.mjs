import { rpcEndpointBudgetKey } from "../../../shared/evm/rpc-budget.ts";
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

// Observe the actual broker wire, without responding or joining a worker
// queue. The client publishes Release only after matching a grant to its ID.
export async function observeRpcPermits(connection, prefix, chainId, url) {
    const acquired = new Map();
    const released = new Set();
    const endpoint = rpcEndpointBudgetKey(url);
    const sub = connection.subscribe(`${prefix}.rpc-budget.${chainId}.*`, {
        callback: (error, msg) => {
            if (error) return;
            const action = msg.subject.split(".").at(-1);
            if (action !== "acquire" && action !== "release") return;
            const data = JSON.parse(new TextDecoder().decode(msg.data));
            if (
                action === "acquire" &&
                data.endpointKey === endpoint &&
                data.id &&
                data.workClass &&
                msg.reply
            )
                acquired.set(data.id, data.workClass);
            if (action === "release" && acquired.has(data.id))
                released.add(data.id);
        },
    });
    await connection.flush();
    return async () => {
        await connection.flush();
        sub.unsubscribe();
        assert.ok(
            released.size > 0,
            "No successful NATS RPC budget lease observed",
        );
        const [id] = released;
        return {
            acquired: acquired.size,
            released: released.size,
            example: { id, workClass: acquired.get(id), endpoint },
        };
    };
}
