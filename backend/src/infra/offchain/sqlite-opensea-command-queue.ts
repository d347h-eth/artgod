import { enqueueBackendQueueEnvelope } from "../queue/sqlite-backend-command-outbox.js";
import {
    OPENSEA_JOB_ID_SCOPE,
    OPENSEA_JOB_KIND,
    OPENSEA_QUEUE_NAME,
    type OpenSeaBootstrapCollectionPayload,
} from "@artgod/shared/offchain/opensea-jobs";

type JobEnvelope<TPayload> = {
    jobId: string;
    kind: string;
    queue: string;
    payload: TPayload;
    attempt: number;
    scheduledAt: number;
    chainId: number;
    collectionId?: number;
    traceId?: string;
};

export class SqliteOpenSeaCommandQueue {
    publishOpenSeaBootstrap(input: {
        chainId: number;
        collectionId: number;
    }): void {
        const payload: OpenSeaBootstrapCollectionPayload = {
            chainId: input.chainId,
            collectionId: input.collectionId,
            bootstrap: null,
        };
        this.publishJob(
            OPENSEA_QUEUE_NAME.Bootstrap,
            payload,
            OPENSEA_JOB_KIND.BootstrapCollection,
            [
                OPENSEA_JOB_ID_SCOPE.BootstrapCollection,
                input.chainId,
                input.collectionId,
                Date.now(),
            ].join(":"),
            input.chainId,
            input.collectionId,
        );
    }

    private publishJob<TPayload>(
        queueName: string,
        payload: TPayload,
        kind: string,
        jobId: string,
        chainId: number,
        collectionId: number,
    ): void {
        const envelope: JobEnvelope<TPayload> = {
            jobId,
            kind,
            queue: queueName,
            payload,
            attempt: 0,
            scheduledAt: Date.now(),
            chainId,
            collectionId,
        };
        enqueueBackendQueueEnvelope(envelope);
    }
}
