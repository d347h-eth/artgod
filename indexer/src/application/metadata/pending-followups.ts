import { SYNC_WORK_CLASS } from "@artgod/shared/types/sync-work-class";
import {
    METADATA_REFRESH_SOURCE,
    METADATA_STATS_RECOMPUTE_REASON,
} from "../../domain/domain-jobs.js";
import { METADATA_REFRESH_RUN_ID_SCOPE } from "../../domain/metadata-refresh-followups.js";
import type { MetadataAttempt } from "../../domain/metadata-pending.js";
import type { MetadataUpdatedToken } from "../../domain/metadata.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import type { CollectionExtensionInstallPort } from "../../ports/collection-extensions.js";
import {
    buildFollowupRun,
    enqueueMetadataRefreshFollowups,
    type MetadataRefreshFollowupStoragePort,
} from "./refresh-followups.js";
import {
    retainMetadataImageRefreshes,
    type MetadataImageCachePolicyPort,
} from "./image-refresh.js";

type BackgroundMetadataEffects = {
    chainId: number;
    followups: MetadataRefreshFollowupStoragePort;
    extensions: Pick<CollectionExtensionInstallPort, "getInstall">;
    imagePolicy: MetadataImageCachePolicyPort;
    outbox: { enqueueJob<T>(job: JobEnvelope<T>): number };
};

/** Pending retries and confirmed extension observations both retain effects inside the canonical write. */
export function createMetadataPendingFollowups(
    input: BackgroundMetadataEffects,
) {
    return (updated: MetadataUpdatedToken, attempt: MetadataAttempt) =>
        retainBackgroundEffects(
            input,
            updated,
            attempt.owner,
            METADATA_REFRESH_RUN_ID_SCOPE.MetadataPending,
            true,
        );
}

export function createMetadataPollFollowups(input: BackgroundMetadataEffects) {
    return (
        updated: MetadataUpdatedToken,
        observationId: string,
        refreshArtifacts: boolean,
    ) =>
        retainBackgroundEffects(
            input,
            updated,
            observationId,
            METADATA_REFRESH_RUN_ID_SCOPE.ExtensionPoll,
            refreshArtifacts,
        );
}

function retainBackgroundEffects(
    input: BackgroundMetadataEffects,
    updated: MetadataUpdatedToken,
    traceId: string,
    runScope:
        | typeof METADATA_REFRESH_RUN_ID_SCOPE.MetadataPending
        | typeof METADATA_REFRESH_RUN_ID_SCOPE.ExtensionPoll,
    refreshArtifacts: boolean,
) {
    const poll = runScope === METADATA_REFRESH_RUN_ID_SCOPE.ExtensionPoll;
    const common = {
        chainId: input.chainId,
        updatedTokens: [updated],
        traceId,
        workClass: SYNC_WORK_CLASS.GapRepair,
        source: poll
            ? METADATA_REFRESH_SOURCE.CollectionExtension
            : METADATA_REFRESH_SOURCE.Onchain,
    };
    const stats = {
        ...common,
        runScope,
        statsReason: METADATA_STATS_RECOMPUTE_REASON.MetadataRefresh,
        sourceJobId: traceId,
    };
    if (refreshArtifacts) {
        enqueueMetadataRefreshFollowups({
            ...stats,
            followups: input.followups,
            collectionExtensions: input.extensions,
            artifactReason: runScope,
        });
    } else {
        input.followups.enqueueFinalStatsOnce({
            run: buildFollowupRun({
                ...stats,
                collectionId: updated.collectionId,
            }),
        });
    }
    retainMetadataImageRefreshes({
        ...common,
        outbox: input.outbox,
        policy: input.imagePolicy,
    });
}
