import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { db } from "@artgod/shared/database";
import { createHash } from "node:crypto";
import { runtimeSecurityRequired } from "@artgod/shared/security/runtime-bootstrap";
import {
    ApplicationAuthorizationError,
    ApplicationOperationConflictError,
    OPERATION_REPLAY_MS,
    operationIssuedAt,
    type AcceptedOperation,
} from "@artgod/shared/security/application-authority";
import { currentAcceptedOperation } from "../../application/security/authorized-application.js";

const RETIRED_THROUGH = "backend.receipts.retiredThroughMs";

// A clock correction must never make a deleted operation executable again.
// This one scalar advances with actual deletions, not the wall-clock cutoff.
export function recordRetiredReceipts(latestDeadline: number): void {
    db.prepare<[string, number]>(
        "INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<CAST(excluded.value AS INTEGER)",
    ).run(RETIRED_THROUGH, latestDeadline - OPERATION_REPLAY_MS);
}

/** Must be called in the transaction that persists the desired revision and command. */
export function persistAcceptedOperation(): string | null {
    const receipt = currentAcceptedOperation();
    if (!receipt) {
        if (runtimeSecurityRequired())
            throw new ApplicationAuthorizationError();
        return null;
    }
    if (!db.raw.inTransaction)
        throw new Error(
            "Accepted operation must commit with its durable command",
        );
    const operationKey = acceptedOperationKey(receipt);
    const issued = operationIssuedAt(receipt.operationId);
    db.prepare<Record<string, string | number | null>>(
        "INSERT INTO runtime_accepted_operations " +
            "(operation_id, client_operation_id, principal_id, session_handle, epoch, action, resource, payload_digest, accepted_at, replay_until) " +
            "VALUES (@operationKey, @operationId, @principalId, @sessionHandle, @epoch, @action, @resource, @payloadDigest, @acceptedAt, @replayUntil) " +
            "ON CONFLICT(operation_id) DO NOTHING",
    ).run({
        ...receipt,
        operationKey,
        replayUntil:
            issued === null
                ? null
                : Math.max(issued, Date.parse(receipt.acceptedAt)) +
                  OPERATION_REPLAY_MS,
    });
    const stored = db
        .prepare<
            [string]
        >("SELECT payload_digest, action, resource FROM runtime_accepted_operations WHERE operation_id = ?")
        .get(operationKey) as {
        payload_digest: string;
        action: string;
        resource: string;
    };
    if (
        stored.payload_digest !== receipt.payloadDigest ||
        stored.action !== receipt.action ||
        stored.resource !== receipt.resource
    ) {
        throw new ApplicationOperationConflictError();
    }
    return operationKey;
}

function acceptedOperationKey(receipt: AcceptedOperation): string {
    return createHash("sha256")
        .update(JSON.stringify([receipt.principalId, receipt.operationId]))
        .digest("hex");
}

/** Only an admitted principal with the original action, resource and input can recover a result. */
export function readAcceptedResult(
    receipt: AcceptedOperation,
):
    | { result: unknown }
    | typeof RUNTIME_SECURITY.operationOutcomes.expired
    | null {
    const stored = db
        .prepare<
            [string]
        >("SELECT payload_digest, action, resource, result_json FROM runtime_accepted_operations WHERE operation_id = ?")
        .get(acceptedOperationKey(receipt)) as
        | {
              payload_digest: string;
              action: string;
              resource: string;
              result_json: string | null;
          }
        | undefined;
    if (!stored) {
        const issued = operationIssuedAt(receipt.operationId);
        if (
            issued !== null &&
            db
                .prepare<
                    [string, number]
                >("SELECT 1 FROM app_settings WHERE key=? AND CAST(value AS INTEGER)>=?")
                .get(RETIRED_THROUGH, issued)
        )
            return RUNTIME_SECURITY.operationOutcomes.expired;
        return null;
    }
    if (
        stored.payload_digest !== receipt.payloadDigest ||
        stored.action !== receipt.action ||
        stored.resource !== receipt.resource
    )
        throw new ApplicationOperationConflictError();
    // A partial legacy receipt is evidence of an earlier write. Never run it again.
    if (stored.result_json === null)
        throw new Error("Stored command has no confirmed result");
    return JSON.parse(stored.result_json) as { result: unknown };
}

export const ACCEPTED_MUTATION_UNIT = {
    run: <T>(operation: () => T): T => acceptedWriteTransaction(operation)(),
};

// All SQLite mutation callbacks are synchronous. Nested repositories share the
// outer use-case result instead of caching an intermediate persistence result.
let acceptedWriteDepth = 0;

/** Replays a committed mutation result without incrementing revisions or duplicating commands. */
export function acceptedWriteTransaction<Args extends unknown[], Result>(
    operation: (...args: Args) => Result,
): (...args: Args) => Result {
    return db.writeTransaction<Args, unknown>((...args: Args) => {
        const operationKey = persistAcceptedOperation();
        if (acceptedWriteDepth > 0) {
            const nestedResult = operation(...args);
            if (nestedResult instanceof Promise)
                throw new Error(
                    "Accepted write transactions must be synchronous",
                );
            return nestedResult;
        }
        if (operationKey) {
            const row = db
                .prepare<
                    [string]
                >("SELECT result_json FROM runtime_accepted_operations WHERE operation_id = ?")
                .get(operationKey) as { result_json: string | null };
            if (row.result_json !== null)
                return (JSON.parse(row.result_json) as { result: Result })
                    .result;
        }
        let result: Result;
        acceptedWriteDepth++;
        try {
            result = operation(...args);
        } finally {
            acceptedWriteDepth--;
        }
        if (result instanceof Promise)
            throw new Error("Accepted write transactions must be synchronous");
        if (operationKey) {
            db.prepare<[string, string]>(
                "UPDATE runtime_accepted_operations SET result_json = ? WHERE operation_id = ?",
            ).run(JSON.stringify({ result }), operationKey);
        }
        return result;
    }) as (...args: Args) => Result;
}

/** Multi-write use cases own the outer receipt/result; each nested repository write still checks admission. */
export function acceptedSubtransaction<Args extends unknown[], Result>(
    operation: (...args: Args) => Result,
): (...args: Args) => Result {
    return db.writeTransaction<Args, unknown>((...args: Args) => {
        persistAcceptedOperation();
        const result = operation(...args);
        if (result instanceof Promise)
            throw new Error("Accepted write transactions must be synchronous");
        return result;
    }) as (...args: Args) => Result;
}
