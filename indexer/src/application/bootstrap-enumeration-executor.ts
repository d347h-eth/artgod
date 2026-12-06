import { logger } from "@artgod/shared/utils";
import { getRpcBudgetDeferral } from "@artgod/shared/evm/rpc-budget";
import {
    BOOTSTRAP_RUN_STATUS,
    BOOTSTRAP_STEP_KEY,
    type BootstrapStepKey,
} from "@artgod/shared/bootstrap/pipeline";
import {
    BOOTSTRAP_RUN_EVENT_CODE,
    serializeBootstrapEnumerationProgressEventPayload,
} from "@artgod/shared/bootstrap/run-events";
import type { BootstrapRunDefinition } from "../ports/bootstrap-runs.js";
import type {
    BootstrapSnapshotClaim,
    BootstrapSnapshotLeasePort,
} from "../ports/bootstrap-steps.js";
import {
    EMPTY_BOOTSTRAP_INVENTORY_MESSAGE,
    BootstrapInventoryMismatch,
    type BootstrapInventoryPages,
    type BootstrapInventoryPosition,
    type BootstrapInventoryStore,
} from "./bootstrap-inventory.js";

export const BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP = 1_000;
export const BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME = {
    MetadataQueued: "metadata_queued",
    LeaseLost: "lease_lost",
} as const;
export const BOOTSTRAP_ENUMERATION_FAILURE_CODE = {
    BootstrapStartFailed: "bootstrap_start_failed",
} as const;
export const BOOTSTRAP_ENUMERATION_EXECUTOR_LOG = {
    Component: "BootstrapEnumerationExecutor",
    Action: "execute",
} as const;
export type BootstrapEnumerationInput = BootstrapSnapshotClaim & {
    metadataBatchSize: number;
    traceId: string;
};
export type BootstrapEnumerationExecutorResult = {
    outcome: (typeof BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME)[keyof typeof BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME];
    tokenCount: number;
    elapsedMs: number;
};

export interface BootstrapEnumerationResolverPort {
    enumerate(input: {
        run: BootstrapRunDefinition;
        anchorBlock: number;
        pages: BootstrapInventoryPages;
    }): Promise<void>;
}
export interface BootstrapEnumerationRunsPort {
    updateRunStatus(
        runId: number,
        status: typeof BOOTSTRAP_RUN_STATUS.Failed,
        error: { code: string; message: string },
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
export interface BootstrapEnumerationStepsPort extends BootstrapSnapshotLeasePort {
    completeEnumeration(
        input: BootstrapSnapshotClaim & {
            tokenCount: number;
            elapsedMs: number;
            firstTokenId?: string;
        },
    ): boolean;
    markStepFailedTerminal(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        attempts: number;
        error: string;
    }): void;
    updateStepProgress(
        runId: number,
        stepKey: BootstrapStepKey,
        progress: { completed: number; total: number | null },
    ): void;
    updateStepResult(
        runId: number,
        stepKey: BootstrapStepKey,
        result: Record<string, unknown>,
    ): void;
}

class EnumerationLeaseLost extends Error {}

// RPC runs outside a writer. Only an entire confirmed page can advance the restart cursor.
export class BootstrapEnumerationExecutor {
    constructor(
        private readonly resolver: BootstrapEnumerationResolverPort,
        private readonly inventory: BootstrapInventoryStore,
        private readonly runs: BootstrapEnumerationRunsPort,
        private readonly steps: BootstrapEnumerationStepsPort,
        private readonly heartbeatMs: number,
        private readonly concurrency = 1,
    ) {}
    async execute(
        input: BootstrapEnumerationInput,
    ): Promise<BootstrapEnumerationExecutorResult> {
        const { run, anchor } = input;
        const startedAt = Date.now();
        const logContext = {
            component: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Component,
            action: BOOTSTRAP_ENUMERATION_EXECUTOR_LOG.Action,
            traceId: input.traceId,
            runId: run.runId,
            chainId: run.chainId,
            collectionId: run.collectionId,
            anchorBlock: anchor.anchorBlock,
        };
        const write = (operation: () => void) => {
            if (
                !this.steps.writeSnapshotStep(
                    input,
                    BOOTSTRAP_STEP_KEY.Enumeration,
                    operation,
                )
            )
                throw new EnumerationLeaseLost();
        };
        const event = (
            eventCode: string,
            message: string,
            payload: Record<string, unknown> | string,
            eventLevel: "info" | "error" = "info",
        ) =>
            this.runs.appendRunEvent({
                runId: run.runId,
                chainId: run.chainId,
                collectionId: run.collectionId,
                eventCode,
                eventLevel,
                message,
                payloadJson:
                    typeof payload === "string"
                        ? payload
                        : JSON.stringify(payload),
            });
        const leaseLost = () => ({
            outcome: BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME.LeaseLost,
            tokenCount: 0,
            elapsedMs: Date.now() - startedAt,
        });
        let position: BootstrapInventoryPosition;
        let timer: ReturnType<typeof setInterval> | undefined;
        try {
            write(() => {
                position = this.inventory.open(input);
                if (position.revision === 0) {
                    this.steps.updateStepProgress(
                        run.runId,
                        BOOTSTRAP_STEP_KEY.Enumeration,
                        { completed: 0, total: null },
                    );
                    event(
                        BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationStarted,
                        "Token enumeration started",
                        {
                            enumerationMode: run.enumerationMode,
                            anchorBlock: anchor.anchorBlock,
                        },
                    );
                }
            });
            const pages: BootstrapInventoryPages = {
                get position() {
                    return position;
                },
                assertActive: () => {
                    if (
                        !this.steps.ownsSnapshotLease(
                            input,
                            BOOTSTRAP_STEP_KEY.Enumeration,
                        )
                    )
                        throw new EnumerationLeaseLost();
                },
                pageSize: Math.max(1, input.metadataBatchSize),
                concurrency: this.concurrency,
                saveTokens: (page) => {
                    let next!: BootstrapInventoryPosition;
                    write(() => {
                        next = this.inventory.saveTokens(input, position, page);
                        this.steps.updateStepProgress(
                            run.runId,
                            BOOTSTRAP_STEP_KEY.Enumeration,
                            { completed: next.checked, total: next.total },
                        );
                        const interval =
                            BOOTSTRAP_ENUMERATION_PROGRESS_EVENT_STEP;
                        for (
                            let checkpoint =
                                position.checked -
                                (position.checked % interval) +
                                interval;
                            checkpoint <= next.checked &&
                            checkpoint < page.total;
                            checkpoint += interval
                        )
                            event(
                                BOOTSTRAP_RUN_EVENT_CODE.MetadataEnumerationProgress,
                                "Token enumeration progress",
                                serializeBootstrapEnumerationProgressEventPayload(
                                    { resolved: checkpoint, total: page.total },
                                ),
                            );
                    });
                    position = next;
                },
                saveCandidates: (nextBlock, ids) => {
                    let next!: BootstrapInventoryPosition;
                    write(() => {
                        next = this.inventory.saveCandidates(
                            run.runId,
                            position,
                            nextBlock,
                            ids,
                        );
                        // Empty discovery pages are real progress for the lease watchdog.
                        this.steps.updateStepResult(
                            run.runId,
                            BOOTSTRAP_STEP_KEY.Enumeration,
                            { nextBlock },
                        );
                    });
                    position = next;
                },
                listCandidates: (after, limit) =>
                    this.inventory.listCandidates(run.runId, after, limit),
                candidateCount: () => this.inventory.candidateCount(run.runId),
            };
            timer = setInterval(
                () =>
                    logger.info("Bootstrap token enumeration in progress", {
                        ...logContext,
                        resolvedTokenIds: pages.position.checked,
                        totalTokenIds: pages.position.total,
                        elapsedMs: Date.now() - startedAt,
                    }),
                this.heartbeatMs,
            );
            await this.resolver.enumerate({
                run,
                anchorBlock: anchor.anchorBlock,
                pages,
            });
            const { present: tokenCount, firstTokenId } = pages.position;
            if (!tokenCount || firstTokenId === null)
                throw new Error(EMPTY_BOOTSTRAP_INVENTORY_MESSAGE);
            const elapsedMs = Date.now() - startedAt;
            write(() => {
                this.inventory.verifyComplete(input, pages.position);
                if (
                    !this.steps.completeEnumeration({
                        ...input,
                        tokenCount,
                        firstTokenId,
                        elapsedMs,
                    })
                )
                    throw new EnumerationLeaseLost();
                this.steps.updateStepProgress(
                    run.runId,
                    BOOTSTRAP_STEP_KEY.Metadata,
                    { completed: 0, total: tokenCount },
                );
                event(
                    BOOTSTRAP_RUN_EVENT_CODE.MetadataTasksSeeded,
                    "Metadata tasks seeded",
                    {
                        tokenCount,
                        writeBatchSize: pages.pageSize,
                        insertedCount: tokenCount,
                    },
                );
                event(
                    BOOTSTRAP_RUN_EVENT_CODE.MetadataQueued,
                    "Bootstrap metadata phase queued",
                    {
                        anchorBlock: anchor.anchorBlock,
                        metadataMode: run.metadataMode,
                        tokenCount,
                    },
                );
            });
            logger.info("Bootstrap token enumeration completed", {
                ...logContext,
                tokenCount,
                elapsedMs,
            });
            return {
                outcome: BOOTSTRAP_ENUMERATION_EXECUTOR_OUTCOME.MetadataQueued,
                tokenCount,
                elapsedMs,
            };
        } catch (error) {
            if (error instanceof EnumerationLeaseLost) return leaseLost();
            if (getRpcBudgetDeferral(error)) throw error;
            const message = String(error);
            const failed = this.steps.writeSnapshotStep(
                input,
                BOOTSTRAP_STEP_KEY.Enumeration,
                () => {
                    if (error instanceof BootstrapInventoryMismatch)
                        this.inventory.discard(run.runId);
                    this.steps.markStepFailedTerminal({
                        runId: run.runId,
                        stepKey: BOOTSTRAP_STEP_KEY.Enumeration,
                        attempts: 1,
                        error: message,
                    });
                    this.runs.updateRunStatus(
                        run.runId,
                        BOOTSTRAP_RUN_STATUS.Failed,
                        {
                            code: BOOTSTRAP_ENUMERATION_FAILURE_CODE.BootstrapStartFailed,
                            message,
                        },
                    );
                    event(
                        BOOTSTRAP_RUN_EVENT_CODE.RunFailed,
                        "Bootstrap start failed",
                        { error: message },
                        "error",
                    );
                },
            );
            if (!failed) return leaseLost();
            logger.error("Bootstrap enumeration failed", {
                ...logContext,
                error: message,
            });
            throw error;
        } finally {
            clearInterval(timer);
        }
    }
}
