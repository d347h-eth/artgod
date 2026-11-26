import { getRpcBudgetDeferral } from "@artgod/shared/evm/rpc-budget";
import { logger } from "@artgod/shared/utils";
import {
    BOOTSTRAP_RUN_STATUS,
    BOOTSTRAP_STEP_KEY,
    type BootstrapStepKey,
    type BootstrapTaskCounts,
} from "@artgod/shared/bootstrap/pipeline";
import {
    BOOTSTRAP_RUN_EVENT_CODE,
    serializeBootstrapEnumerationProgressEventPayload,
} from "@artgod/shared/bootstrap/run-events";
import { COLLECTION_STANDARD } from "../domain/collections.js";
import type { BootstrapMetadataTaskSeed } from "../ports/bootstrap.js";
import type { BootstrapRunDefinition } from "../ports/bootstrap-runs.js";
import type { Hex } from "../ports/rpc.js";

// Enumeration progress is persisted every N resolved ids to keep event volume bounded.
export const BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP = 1_000;

// Metadata seed progress logs are bounded so large collections do not spam logs.
export const BOOTSTRAP_METADATA_TASK_SEED_LOG_STEP = 10_000;

// Enumeration executor outcomes are returned to the runtime for diagnostics.
export const BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME = {
    MetadataQueued: "metadata_queued",
    LeaseLost: "lease_lost",
} as const;

// Enumeration failure codes are persisted on bootstrap_runs.error_code.
export const BOOTSTRAP_ENUMERATION_FAILURE_CODE = {
    BootstrapStartFailed: "bootstrap_start_failed",
} as const;

// Log component/action names keep enumeration observability queryable.
export const BOOTSTRAP_ENUMERATION_EXECUTOR_LOG = {
    Component: "BootstrapEnumerationExecutor",
    Action: "execute",
} as const;

export type BootstrapEnumerationExecutorOutcome =
    (typeof BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME)[keyof typeof BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME];

export type BootstrapEnumerationAnchor = {
    anchorBlock: number;
    anchorHash: Hex;
    anchorTimestamp: number;
};

export type BootstrapEnumerationInput = {
    run: BootstrapRunDefinition;
    anchor: BootstrapEnumerationAnchor;
    leaseOwner: string;
    metadataBatchSize: number;
    traceId: string;
};

export type BootstrapEnumerationExecutorResult = {
    outcome: BootstrapEnumerationExecutorOutcome;
    tokenCount: number;
    elapsedMs: number;
};

export interface BootstrapEnumerationResolverPort {
    // Return confirmed present IDs in enumeration order at this run's anchor.
    resolveTokenIds(input: {
        run: BootstrapRunDefinition;
        anchorBlock: number;
        onProgress: (progress: {
            resolved: number;
            total: number | null;
        }) => void;
    }): Promise<string[]>;
}

export interface BootstrapEnumerationStoragePort {
    resetSnapshot(runId: number): void;
    resetMetadataTasks(runId: number): void;
    resetImageCacheTasks(runId: number): void;
    resetOwnershipTasks(runId: number): void;
    insertMetadataTasks(rows: BootstrapMetadataTaskSeed[]): number;
    getMetadataTaskCounts(runId: number): BootstrapTaskCounts;
}

export interface BootstrapEnumerationRunsPort {
    updateRunStatus(
        runId: number,
        status: typeof BOOTSTRAP_RUN_STATUS.Failed,
        error?: { code: string; message: string } | null,
    ): void;
    appendRunEvent(input: {
        runId: number;
        chainId: number;
        collectionId: number;
        eventCode: string;
        eventLevel: "info" | "warn" | "error";
        message: string;
        payloadJson: string | null;
    }): void;
}

export interface BootstrapEnumerationStepsPort {
    writeSnapshotStep(
        claim: BootstrapEnumerationClaim,
        stepKey:
            | typeof BOOTSTRAP_STEP_KEY.Enumeration
            | typeof BOOTSTRAP_STEP_KEY.Ownership,
        write: () => void,
    ): boolean;
    // Atomically retain the confirmed input and settle enumeration. A restart
    // with existing tasks supplies no new token and preserves the retained input.
    completeEnumeration(
        input: BootstrapEnumerationClaim & {
            tokenCount: number;
            elapsedMs: number;
            firstTokenId?: string;
        },
    ): boolean;
    markStepRunning(
        runId: number,
        stepKey:
            | typeof BOOTSTRAP_STEP_KEY.Enumeration
            | typeof BOOTSTRAP_STEP_KEY.Metadata,
    ): void;
    markStepFailedTerminal(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        attempts: number;
        error: string;
    }): void;
    updateStepProgress(
        runId: number,
        stepKey:
            | typeof BOOTSTRAP_STEP_KEY.Enumeration
            | typeof BOOTSTRAP_STEP_KEY.Metadata,
        progress: { completed: number; total: number | null },
    ): void;
}

export type BootstrapEnumerationClaim = Pick<
    BootstrapEnumerationInput,
    "run" | "anchor" | "leaseOwner"
>;

// Executes token enumeration and durable metadata task seeding for a bootstrap run.
export class BootstrapEnumerationExecutor {
    constructor(
        private readonly resolverPort: BootstrapEnumerationResolverPort,
        private readonly storagePort: BootstrapEnumerationStoragePort,
        private readonly runsPort: BootstrapEnumerationRunsPort,
        private readonly stepsPort: BootstrapEnumerationStepsPort,
        private readonly heartbeatMs: number,
    ) {}

    async execute(
        input: BootstrapEnumerationInput,
    ): Promise<BootstrapEnumerationExecutorResult> {
        const { run, anchor } = input;
        const leaseLost: BootstrapEnumerationExecutorResult = {
            outcome: BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME.LeaseLost,
            tokenCount: 0,
            elapsedMs: 0,
        };
        const write = (operation: () => void) =>
            this.stepsPort.writeSnapshotStep(
                input,
                BOOTSTRAP_STEP_KEY.Enumeration,
                operation,
            );
        const startedAt = Date.now();
        try {
            if (
                !write(() => {
                    this.resetTemporaryWork(run.runId);
                    this.runsPort.appendRunEvent({
                        runId: run.runId,
                        chainId: run.chainId,
                        collectionId: run.collectionId,
                        eventCode:
                            BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationStarted,
                        eventLevel: "info",
                        message: "Token enumeration started",
                        payloadJson: JSON.stringify({
                            enumerationMode: run.enumerationMode,
                            anchorBlock: anchor.anchorBlock,
                        }),
                    });
                })
            )
                return leaseLost;
            const tokenIds = await this.enumerateTokenIds(input, startedAt);
            if (!tokenIds.length)
                throw new Error(
                    "No tokens exist in the collection scope at the bootstrap anchor",
                );

            const batchSize = Math.max(1, input.metadataBatchSize);
            for (
                let offset = 0;
                offset < tokenIds.length;
                offset += batchSize
            ) {
                const rows = tokenIds
                    .slice(offset, offset + batchSize)
                    .map((tokenId) => ({
                        runId: run.runId,
                        chainId: run.chainId,
                        collectionId: run.collectionId,
                        contract: run.requestAddress.toLowerCase(),
                        standard: COLLECTION_STANDARD.Erc721,
                        tokenId,
                        ...anchor,
                    }));
                if (
                    !write(() => {
                        if (
                            this.storagePort.insertMetadataTasks(rows) !==
                            rows.length
                        )
                            throw new Error(
                                "Duplicate token in anchored enumeration",
                            );
                    })
                )
                    return leaseLost;
            }
            const seededTokenCount = tokenIds.length;
            const elapsedMs = Date.now() - startedAt;
            if (
                !write(() => {
                    if (
                        this.storagePort.getMetadataTaskCounts(run.runId)
                            .total !== seededTokenCount
                    )
                        throw new Error(
                            "Incomplete bootstrap metadata task set",
                        );
                    if (
                        !this.completeEnumeration(
                            input,
                            seededTokenCount,
                            elapsedMs,
                            tokenIds[0],
                        )
                    )
                        throw new Error("Bootstrap enumeration lease expired");
                    this.stepsPort.updateStepProgress(
                        run.runId,
                        BOOTSTRAP_STEP_KEY.Metadata,
                        { completed: 0, total: seededTokenCount },
                    );
                    this.runsPort.appendRunEvent({
                        runId: run.runId,
                        chainId: run.chainId,
                        collectionId: run.collectionId,
                        eventCode: BOOTSTRAP_RUN_EVENT_CODE.MetadataTasksSeeded,
                        eventLevel: "info",
                        message: "Metadata tasks seeded",
                        payloadJson: JSON.stringify({
                            tokenCount: seededTokenCount,
                            writeBatchSize: batchSize,
                            insertedCount: seededTokenCount,
                        }),
                    });
                    this.runsPort.appendRunEvent({
                        runId: run.runId,
                        chainId: run.chainId,
                        collectionId: run.collectionId,
                        eventCode: BOOTSTRAP_RUN_EVENT_CODE.MetadataQueued,
                        eventLevel: "info",
                        message: "Bootstrap metadata phase queued",
                        payloadJson: JSON.stringify({
                            anchorBlock: anchor.anchorBlock,
                            metadataMode: run.metadataMode,
                            tokenCount: seededTokenCount,
                        }),
                    });
                })
            )
                return leaseLost;
            logger.info("Bootstrap metadata phase queued", {
                component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
                action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
                runId: run.runId,
                chainId: run.chainId,
                collectionId: run.collectionId,
                address: run.requestAddress,
                standard: run.requestStandard,
                anchorBlock: anchor.anchorBlock,
                metadataMode: run.metadataMode,
                tokenCount: seededTokenCount,
            });

            return {
                outcome: BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME.MetadataQueued,
                tokenCount: seededTokenCount,
                elapsedMs,
            };
        } catch (error) {
            if (getRpcBudgetDeferral(error)) throw error;
            const message = String(error);
            if (
                !write(() => {
                    logger.error("Bootstrap enumeration failed", {
                        component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
                        action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
                        runId: run.runId,
                        chainId: run.chainId,
                        collectionId: run.collectionId,
                        address: run.requestAddress,
                        standard: run.requestStandard,
                        anchorBlock: anchor.anchorBlock,
                        error: message,
                    });
                    this.stepsPort.markStepFailedTerminal({
                        runId: run.runId,
                        stepKey: BOOTSTRAP_STEP_KEY.Enumeration,
                        attempts: 1,
                        error: message,
                    });
                    this.runsPort.updateRunStatus(
                        run.runId,
                        BOOTSTRAP_RUN_STATUS.Failed,
                        {
                            code: BOOTSTRAP_ENUMERATION_FAILURE_CODE.BootstrapStartFailed,
                            message,
                        },
                    );
                    this.runsPort.appendRunEvent({
                        runId: run.runId,
                        chainId: run.chainId,
                        collectionId: run.collectionId,
                        eventCode: BOOTSTRAP_RUN_EVENT_CODE.RunFailed,
                        eventLevel: "error",
                        message: "Bootstrap start failed",
                        payloadJson: JSON.stringify({ error: message }),
                    });
                })
            )
                return leaseLost;
            throw error;
        }
    }

    private resetTemporaryWork(runId: number): void {
        this.storagePort.resetSnapshot(runId);
        this.storagePort.resetMetadataTasks(runId);
        this.storagePort.resetImageCacheTasks(runId);
        this.storagePort.resetOwnershipTasks(runId);
    }

    private async enumerateTokenIds(
        input: BootstrapEnumerationInput,
        startedAt: number,
    ): Promise<string[]> {
        const {
            run,
            anchor: { anchorBlock },
        } = input;
        logger.info("Bootstrap token enumeration starting", {
            component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
            action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            enumerationMode: run.enumerationMode,
            anchorBlock,
        });

        let resolvedCount = 0;
        let totalCount: number | null = null;
        const heartbeat = setInterval(
            () => {
                logger.info("Bootstrap token enumeration in progress", {
                    component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
                    action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
                    runId: run.runId,
                    chainId: run.chainId,
                    collectionId: run.collectionId,
                    enumerationMode: run.enumerationMode,
                    resolvedTokenIds: resolvedCount,
                    totalTokenIds: totalCount,
                    elapsedMs: Date.now() - startedAt,
                });
            },
            Math.max(1, this.heartbeatMs),
        );

        try {
            return await this.resolverPort.resolveTokenIds({
                run,
                anchorBlock,
                onProgress: (progress) => {
                    resolvedCount = progress.resolved;
                    totalCount = progress.total;
                    if (
                        !this.stepsPort.writeSnapshotStep(
                            input,
                            BOOTSTRAP_STEP_KEY.Enumeration,
                            () =>
                                this.recordEnumerationProgress(
                                    run,
                                    progress,
                                    startedAt,
                                ),
                        )
                    )
                        throw new Error("Bootstrap enumeration lease expired");
                },
            });
        } finally {
            clearInterval(heartbeat);
        }
    }

    private recordEnumerationProgress(
        run: BootstrapRunDefinition,
        progress: { resolved: number; total: number | null },
        startedAt: number,
    ): void {
        this.stepsPort.updateStepProgress(
            run.runId,
            BOOTSTRAP_STEP_KEY.Enumeration,
            {
                completed: progress.resolved,
                total: progress.total,
            },
        );
        if (
            progress.resolved !== progress.total &&
            progress.resolved % BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP !== 0
        ) {
            return;
        }

        logger.info("Bootstrap token enumeration progress", {
            component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
            action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            enumerationMode: run.enumerationMode,
            resolvedTokenIds: progress.resolved,
            totalTokenIds: progress.total,
            elapsedMs: Date.now() - startedAt,
        });
        if (
            progress.total !== null &&
            progress.resolved > 0 &&
            progress.resolved < progress.total
        ) {
            this.runsPort.appendRunEvent({
                runId: run.runId,
                chainId: run.chainId,
                collectionId: run.collectionId,
                eventCode: BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationProgress,
                eventLevel: "info",
                message: "Token enumeration progress",
                payloadJson: serializeBootstrapEnumerationProgressEventPayload({
                    resolved: progress.resolved,
                    total: progress.total,
                }),
            });
        }
    }

    private completeEnumeration(
        input: BootstrapEnumerationClaim,
        tokenCount: number,
        elapsedMs: number,
        firstTokenId?: string,
    ): boolean {
        const { run } = input;
        if (
            !this.stepsPort.completeEnumeration({
                ...input,
                tokenCount,
                elapsedMs,
                firstTokenId,
            })
        )
            return false;
        logger.info("Bootstrap token enumeration completed", {
            component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
            action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            enumerationMode: run.enumerationMode,
            tokenCount,
            elapsedMs,
        });
        return true;
    }
}
