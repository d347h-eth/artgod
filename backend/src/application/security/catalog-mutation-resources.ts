/** Stable acceptance resource names shared by inbound composition and durable dispatch. */
export const CATALOG_MUTATION_RESOURCE = {
    createBootstrap: "createBootstrapRunUseCase",
    startBootstrap: "startPreparedCollectionBootstrapUseCase",
    retryBootstrap: "retryBootstrapRunFailedTasksUseCase",
    bootstrapStep: "applyBootstrapRunStepActionUseCase",
    backfill: "scheduleSyncBackfillUseCase",
    openSeaSync: "startOpenSeaCollectionSyncUseCase",
    streamIngestion: "updateOpenSeaStreamIngestionUseCase",
    customization: "updateCollectionCustomizationUseCase",
    collectionViews: "collectionViewsUseCase",
    purge: "purgeCollectionUseCase",
} as const;
