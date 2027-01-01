import {
    ApplicationOperationConflictError,
    OPERATION_REPLAY_MS,
    operationIssuedAt,
    type AcceptedOperation,
} from "@artgod/shared/security/application-authority";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    currentAcceptedOperation,
    isOperationRecovery,
    recordOperationOutcome,
} from "./authorized-application.js";
import {
    BIDDING_MUTATION_RESOURCE,
    type CommandTarget,
    type CommandTargetResolver,
} from "./command-targets.js";
import type { MutationUnitOfWorkPort } from "./mutation-unit-of-work.js";

const outcomes = RUNTIME_SECURITY.operationOutcomes;

export class CommandInProgressError extends Error {
    constructor() {
        super("A change is already in progress. Wait for it to finish.");
        this.name = "CommandInProgressError";
    }
}

export class CommandResultUnavailableError extends Error {
    constructor(expired = false) {
        super(
            expired
                ? "The previous result is unavailable. Check the current state before submitting again."
                : "The change could not be confirmed. Check its current status.",
        );
        this.name = "CommandResultUnavailableError";
    }
}

type PendingCommand = { receipt: AcceptedOperation; targets: CommandTarget[] };
type ReadResult = (
    receipt: AcceptedOperation,
) => { result: unknown } | typeof outcomes.expired | null;

/**
 * Per installed Backend instance. Admission precedes all receipt and resource
 * reads. No transaction or request queue spans an asynchronous domain probe.
 */
export class InstalledCommandExecutor {
    private readonly pending = new Set<PendingCommand>();

    constructor(
        private readonly targets: Pick<CommandTargetResolver, "resolve">,
        private readonly readResult: ReadResult,
        private readonly transaction: MutationUnitOfWorkPort,
    ) {}

    private recover(
        receipt: AcceptedOperation,
        resource: string,
    ): { result: unknown } | null {
        const stored = this.readResult(receipt);
        if (stored === outcomes.expired) {
            recordOperationOutcome(outcomes.expired);
            throw new CommandResultUnavailableError(true);
        }
        if (!stored) return null;
        // Older token handlers could persist a repository result (including
        // command rows) after the outer async HTTP operation failed. Never
        // disclose that payload or treat this ID as available for a new write.
        const result = stored.result;
        if (
            resource === BIDDING_MUTATION_RESOURCE.token ||
            resource === BIDDING_MUTATION_RESOURCE.archiveToken
        ) {
            if (
                !result ||
                typeof result !== "object" ||
                "commands" in result ||
                !(
                    "chain" in result &&
                    "collection" in result &&
                    "tokenId" in result &&
                    "job" in result
                )
            )
                throw new CommandResultUnavailableError();
        }
        return stored;
    }

    async execute(
        operation: () => unknown,
        resource: string,
        input: unknown,
        atomic: boolean,
    ): Promise<unknown> {
        const receipt = currentAcceptedOperation();
        if (!receipt) throw new Error("Missing command admission");
        const lookup = isOperationRecovery();
        // Never infer rejection from an unreadable receipt or conflicting ID.
        recordOperationOutcome(outcomes.unknown);
        const stored = this.recover(receipt, resource);
        if (stored) {
            recordOperationOutcome(outcomes.committed);
            return stored.result;
        }
        for (const active of this.pending) {
            if (
                active.receipt.principalId !== receipt.principalId ||
                active.receipt.operationId !== receipt.operationId
            )
                continue;
            if (
                active.receipt.action !== receipt.action ||
                active.receipt.resource !== receipt.resource ||
                active.receipt.payloadDigest !== receipt.payloadDigest
            )
                throw new ApplicationOperationConflictError();
            recordOperationOutcome(outcomes.pending);
            throw new CommandInProgressError();
        }
        // Undated IDs from older tabs may recover existing receipts only.
        // Never start a fresh command with an expired or future-dated ID.
        const issued = operationIssuedAt(receipt.operationId);
        const now = Date.now();
        if (issued === null || now - issued >= OPERATION_REPLAY_MS) {
            recordOperationOutcome(outcomes.expired);
            throw new CommandResultUnavailableError(true);
        }
        if (lookup || issued > now) throw new CommandResultUnavailableError();

        // This attempt has yet to enter the mutation. A conflict on another
        // operation ID can be rejected immediately without retaining this ID.
        recordOperationOutcome(outcomes.rejected);
        const targets = this.targets.resolve(resource, input);
        for (const active of this.pending) {
            if (
                active.targets.some((held) =>
                    targets.some((next) => overlaps(held, next)),
                )
            )
                throw new CommandInProgressError();
        }
        const pending = { receipt, targets };
        this.pending.add(pending);
        recordOperationOutcome(outcomes.pending);
        try {
            const result = atomic
                ? this.transaction.run(operation)
                : await operation();
            recordOperationOutcome(outcomes.committed);
            return result;
        } catch (error) {
            // Domain transactions are synchronous. Once execution settles a
            // missing receipt proves this attempt rolled back. A failure after
            // commit (e.g. a wake-up hook) must return the durable result.
            recordOperationOutcome(outcomes.unknown);
            const committed = this.recover(receipt, resource);
            if (committed) {
                recordOperationOutcome(outcomes.committed);
                return committed.result;
            }
            recordOperationOutcome(outcomes.rejected);
            throw error;
        } finally {
            this.pending.delete(pending);
        }
    }
}

function overlaps(left: CommandTarget, right: CommandTarget): boolean {
    if (left.scope !== right.scope) return false;
    if (!left.keys || !right.keys) return true;
    for (const id of left.keys) if (right.keys.has(id)) return true;
    return false;
}
