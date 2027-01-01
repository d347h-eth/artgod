import { enqueueBackendQueueEnvelope } from "../queue/sqlite-backend-command-outbox.js";
import {
    BOOTSTRAP_JOB_ID_SCOPE,
    BOOTSTRAP_JOB_KIND,
    BOOTSTRAP_QUEUE_NAME,
} from "@artgod/shared/bootstrap/jobs";
import type { BootstrapCommandQueuePort } from "../../application/use-cases/bootstrap/ports.js";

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

export class SqliteBootstrapCommandQueue implements BootstrapCommandQueuePort {
    publishBootstrapStart(input: {
        chainId: number;
        runId: number;
        collectionId: number;
    }): void {
        this.publishJob(
            BOOTSTRAP_QUEUE_NAME.CollectionBootstrap,
            {
                chainId: input.chainId,
                runId: input.runId,
                collectionId: input.collectionId,
            },
            BOOTSTRAP_JOB_KIND.Start,
            `${BOOTSTRAP_JOB_ID_SCOPE.Start}:${input.chainId}:${input.runId}:${Date.now()}`,
            input.chainId,
            input.collectionId,
        );
    }

    publishBootstrapMetadataProcess(input: {
        chainId: number;
        runId: number;
        collectionId: number;
        address: string;
        standard: "erc721" | "erc1155";
        metadataMode: "strict" | "best_effort";
        anchorBlock: number;
        anchorHash: string;
        anchorTimestamp: number;
    }): void {
        this.publishJob(
            BOOTSTRAP_QUEUE_NAME.CollectionBootstrap,
            {
                chainId: input.chainId,
                runId: input.runId,
                collectionId: input.collectionId,
                address: input.address,
                standard: input.standard,
                metadataSnapshotMode: input.metadataMode,
                anchorBlock: input.anchorBlock,
                anchorHash: input.anchorHash,
                anchorTimestamp: input.anchorTimestamp,
            },
            BOOTSTRAP_JOB_KIND.MetadataProcess,
            `${BOOTSTRAP_JOB_ID_SCOPE.Metadata}:${input.chainId}:${input.runId}:${Date.now()}`,
            input.chainId,
            input.collectionId,
        );
    }

    publishBootstrapImageCacheProcess(input: {
        chainId: number;
        runId: number;
        collectionId: number;
        address: string;
        standard: "erc721" | "erc1155";
        anchorBlock: number;
        anchorHash: string;
        anchorTimestamp: number;
    }): void {
        this.publishJob(
            BOOTSTRAP_QUEUE_NAME.CollectionBootstrapImageCache,
            {
                chainId: input.chainId,
                runId: input.runId,
                collectionId: input.collectionId,
                address: input.address,
                standard: input.standard,
                anchorBlock: input.anchorBlock,
                anchorHash: input.anchorHash,
                anchorTimestamp: input.anchorTimestamp,
            },
            BOOTSTRAP_JOB_KIND.ImageCacheProcess,
            `${BOOTSTRAP_JOB_ID_SCOPE.ImageCache}:${input.chainId}:${input.runId}:${Date.now()}`,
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
