import { enqueueBackendQueueEnvelope } from "../queue/sqlite-backend-command-outbox.js";
import {
    TOKEN_IMAGE_CACHE_JOB_KIND,
    TOKEN_IMAGE_CACHE_QUEUE_NAME,
    buildTokenImageCacheRefreshCollectionJobId,
    type TokenImageCacheRefreshCollectionPayload,
} from "@artgod/shared/media/token-image-cache-jobs";
import type { ImageCacheMode } from "@artgod/shared/media/token-image-cache";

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

export class SqliteTokenImageCacheCommandQueue {
    publishCollectionImageCacheRefresh(input: {
        chainId: number;
        collectionId: number;
        requestedMaxDimension: number | null;
        imageCacheMode: ImageCacheMode;
        reason: TokenImageCacheRefreshCollectionPayload["reason"];
    }): void {
        this.publishJob(
            {
                chainId: input.chainId,
                collectionId: input.collectionId,
                cursorTokenId: null,
                requestedMaxDimension: input.requestedMaxDimension,
                imageCacheMode: input.imageCacheMode,
                reason: input.reason,
            },
            buildTokenImageCacheRefreshCollectionJobId(input),
        );
    }

    private publishJob(
        payload: TokenImageCacheRefreshCollectionPayload,
        jobId: string,
    ): void {
        const envelope: JobEnvelope<TokenImageCacheRefreshCollectionPayload> = {
            jobId,
            kind: TOKEN_IMAGE_CACHE_JOB_KIND.RefreshCollection,
            queue: TOKEN_IMAGE_CACHE_QUEUE_NAME,
            payload,
            attempt: 0,
            scheduledAt: Date.now(),
            chainId: payload.chainId,
            collectionId: payload.collectionId,
        };
        enqueueBackendQueueEnvelope(envelope);
    }
}
