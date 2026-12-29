import {
    SETTINGS_KEY,
    getSettingDefaultNumber,
} from "@artgod/shared/config/generated-settings-defaults";
import { parsePositiveInteger } from "@artgod/shared/utils/env";

// Startup maintenance and subscribing workers must agree on durable capacity.
// Reading these settings must not require RPC, OpenSea or database credentials.
export function loadQueueConcurrency(env: NodeJS.ProcessEnv) {
    const backfill = SETTINGS_KEY.BACKFILL_WORKER_COUNT;
    const artifact =
        SETTINGS_KEY.BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY;
    return {
        backfillWorkerCount: parsePositiveInteger(
            env[backfill],
            backfill,
            getSettingDefaultNumber(backfill),
        ),
        collectionExtensionArtifactConcurrency: parsePositiveInteger(
            env[artifact],
            artifact,
            getSettingDefaultNumber(artifact),
        ),
    };
}

export function loadMaintenanceChainId(env: NodeJS.ProcessEnv): number {
    const key = SETTINGS_KEY.CHAIN_ID;
    return parsePositiveInteger(env[key], key, getSettingDefaultNumber(key));
}
