import type {
    BOOTSTRAP_STEP_KEY,
    BootstrapStepKey,
    BootstrapStepStatus,
} from "@artgod/shared/bootstrap/pipeline";

import type { BootstrapRunDefinition } from "./bootstrap-runs.js";
import type { Hex } from "./rpc.js";

export type BootstrapSnapshotAnchor = {
    anchorBlock: number;
    anchorHash: Hex;
    anchorTimestamp: number;
};
export type BootstrapSnapshotClaim = {
    run: BootstrapRunDefinition;
    anchor: BootstrapSnapshotAnchor;
    leaseOwner: string;
};
export function bootstrapSnapshotClaim(
    run: BootstrapRunDefinition,
    leaseOwner: string,
): BootstrapSnapshotClaim | null {
    if (
        run.anchorBlock === null ||
        !run.anchorBlockHash ||
        run.anchorBlockTimestamp === null
    )
        return null;
    return {
        run,
        leaseOwner,
        anchor: {
            anchorBlock: run.anchorBlock,
            anchorHash: run.anchorBlockHash as Hex,
            anchorTimestamp: run.anchorBlockTimestamp,
        },
    };
}
export type BootstrapSnapshotStep =
    | typeof BOOTSTRAP_STEP_KEY.Enumeration
    | typeof BOOTSTRAP_STEP_KEY.Metadata
    | typeof BOOTSTRAP_STEP_KEY.Ownership;
export interface BootstrapSnapshotLeasePort {
    ownsSnapshotLease(
        claim: BootstrapSnapshotClaim,
        stepKey: BootstrapSnapshotStep,
    ): boolean;
    /** Check run, anchor, current lease owner and expiry inside the writer that performs these synchronous effects. */
    writeSnapshotStep(
        claim: BootstrapSnapshotClaim,
        stepKey: BootstrapSnapshotStep,
        write: () => void,
    ): boolean;
}

// Durable bootstrap step row exposed to the runtime orchestrator.
export type BootstrapStepRecord = {
    runId: number;
    stepKey: BootstrapStepKey;
    status: BootstrapStepStatus;
    blocking: boolean;
    dependsOn: BootstrapStepKey[];
    nextAttemptAt: number;
    leaseOwner: string | null;
    leaseUntil: number | null;
    progressCompleted: number;
    progressTotal: number | null;
    resultJson: string | null;
    attempts: number;
    lastError: string | null;
};

// Progress summary persisted on bootstrap_run_steps for run detail polling.
export type BootstrapStepProgress = {
    completed: number;
    total: number | null;
};

// Enumeration's retained output for dependent optional work. It stays with the
// run after successful task rows are cleaned and belongs to exactly one anchor.
export type BootstrapEnumerationConfirmation = {
    firstTokenId: string;
    anchorBlock: number;
    anchorHash: string;
};

// Find lane work by oldest due deadline, then run ID. Each run occupies one
// slot even when several steps are due; rescheduling yields to older due work.
export type BootstrapDueStepRunQuery = {
    chainId: number;
    stepKeys: readonly BootstrapStepKey[];
    nowMs: number;
    limit: number;
};

// Query shape for calculating the next scheduler wake deadline for a lane.
export type BootstrapNextDueStepQuery = {
    chainId: number;
    stepKeys: readonly BootstrapStepKey[];
};

// Port for mutating durable bootstrap step state without coupling executors to SQLite.
export interface BootstrapStepsPort extends BootstrapSnapshotLeasePort {
    getStep(
        runId: number,
        stepKey: BootstrapStepKey,
    ): BootstrapStepRecord | null;
    listRunSteps(runId: number): BootstrapStepRecord[];
    listDueStepRunIds(input: BootstrapDueStepRunQuery): number[];
    getNextDueStepAt(input: BootstrapNextDueStepQuery): number | null;
    claimReadySteps(input: {
        runId: number;
        stepKeys: readonly BootstrapStepKey[];
        leaseOwner: string;
        leaseUntil: number;
        nowMs: number;
        limit: number;
    }): BootstrapStepRecord[];
    releaseStepLease(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        leaseOwner: string;
        nextAttemptAt: number;
    }): void;
    releaseStepLeaseAsRunning(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        leaseOwner: string;
        nextAttemptAt: number;
    }): void;
    renewStepLease(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        leaseOwner: string;
        leaseUntil: number;
    }): void;
    markStepReady(runId: number, stepKey: BootstrapStepKey): void;
    markStepRunning(runId: number, stepKey: BootstrapStepKey): void;
    markStepDelegatedRunning(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        healthCheckAt: number;
    }): void;
    markStepSucceeded(
        runId: number,
        stepKey: BootstrapStepKey,
        progress?: BootstrapStepProgress,
    ): void;
    markStepSkipped(
        runId: number,
        stepKey: BootstrapStepKey,
        reason: string,
    ): void;
    markStepFailedRetry(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        attempts: number;
        nextAttemptAt: number;
        error: string;
    }): void;
    markStepFailedTerminal(input: {
        runId: number;
        stepKey: BootstrapStepKey;
        attempts: number;
        error: string;
    }): void;
    updateStepProgress(
        runId: number,
        stepKey: BootstrapStepKey,
        progress: BootstrapStepProgress,
    ): void;
    updateStepResult(
        runId: number,
        stepKey: BootstrapStepKey,
        result: Record<string, unknown>,
    ): void;
    isStepPaused(runId: number, stepKey: BootstrapStepKey): boolean;
}
