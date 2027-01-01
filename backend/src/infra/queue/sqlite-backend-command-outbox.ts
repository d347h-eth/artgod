import { randomUUID } from "node:crypto";
import { logger } from "@artgod/shared/utils";
import type { Metrics } from "@artgod/shared/observability/metrics";
import {
    OUTBOX_RETRY,
    outboxRetryDelayMs,
} from "@artgod/shared/queue/outbox-retry";
import { db } from "@artgod/shared/database";
import { runtimeSecurityRequired } from "@artgod/shared/security/runtime-bootstrap";
import {
    persistAcceptedOperation,
    recordRetiredReceipts,
} from "../security/sqlite-accepted-operation.js";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { CATALOG_MUTATION_RESOURCE as RESOURCE } from "../../application/security/catalog-mutation-resources.js";
import { BOOTSTRAP_QUEUE_NAME } from "@artgod/shared/bootstrap/jobs";
import { OPENSEA_QUEUE_NAME } from "@artgod/shared/offchain/opensea-jobs";
import { TOKEN_IMAGE_CACHE_QUEUE_NAME } from "@artgod/shared/media/token-image-cache-jobs";
import { SYNC_BACKFILL_QUEUE_NAME } from "@artgod/shared/queue/sync-backfill-jobs";

export const BACKEND_COMMAND_ACTION = {
    publish: "publish",
    deleteImageCache: "delete-image-cache",
} as const;
type CommandAction =
    (typeof BACKEND_COMMAND_ACTION)[keyof typeof BACKEND_COMMAND_ACTION];
export type BackendQueueEnvelope = {
    jobId: string;
    queue: string;
    [key: string]: unknown;
};
export type ClaimedBackendCommand = {
    commandId: string;
    action: CommandAction;
    payload: unknown;
    owner: string;
    generation: number;
    attempt: number;
    cacheDetached: boolean;
};

const permittedQueues: Record<string, string[]> = {
    [`${RESOURCE.createBootstrap}.createRun`]: [
        BOOTSTRAP_QUEUE_NAME.CollectionBootstrap,
    ],
    [`${RESOURCE.startBootstrap}.startBootstrap`]: [
        BOOTSTRAP_QUEUE_NAME.CollectionBootstrap,
    ],
    [`${RESOURCE.retryBootstrap}.retryFailedTasks`]: [
        BOOTSTRAP_QUEUE_NAME.CollectionBootstrap,
    ],
    [`${RESOURCE.bootstrapStep}.applyStepAction`]: [
        BOOTSTRAP_QUEUE_NAME.CollectionBootstrap,
        BOOTSTRAP_QUEUE_NAME.CollectionBootstrapImageCache,
    ],
    [`${RESOURCE.backfill}.scheduleBackfill`]: [SYNC_BACKFILL_QUEUE_NAME],
    [`${RESOURCE.openSeaSync}.startSync`]: [OPENSEA_QUEUE_NAME.Bootstrap],
    [`${RESOURCE.customization}.updateCollectionCustomization`]: [
        TOKEN_IMAGE_CACHE_QUEUE_NAME,
    ],
};
const cleanupResources = new Set([
    `${RESOURCE.customization}.updateCollectionCustomization`,
    `${RESOURCE.purge}.purgeCollection`,
]);

function validPayload(action: CommandAction, payload: unknown): boolean {
    if (!payload || typeof payload !== "object") return false;
    const p = payload as BackendQueueEnvelope;
    if (
        typeof p.chainId !== "number" ||
        !Number.isSafeInteger(p.chainId) ||
        p.chainId <= 0
    )
        return false;
    if (
        p.collectionId !== undefined &&
        (typeof p.collectionId !== "number" ||
            !Number.isSafeInteger(p.collectionId) ||
            p.collectionId <= 0)
    )
        return false;
    if (action === BACKEND_COMMAND_ACTION.deleteImageCache)
        return p.collectionId !== undefined;
    return (
        action === BACKEND_COMMAND_ACTION.publish &&
        typeof p.kind === "string" &&
        p.kind.length > 0 &&
        !!p.payload &&
        typeof p.payload === "object" &&
        (p.queue === SYNC_BACKFILL_QUEUE_NAME ||
            p.collectionId !== undefined) &&
        typeof p.jobId === "string" &&
        p.jobId.length > 0 &&
        typeof p.queue === "string" &&
        Object.values(permittedQueues).some((queues) =>
            queues.includes(p.queue),
        )
    );
}

function validProvenance(
    row: {
        operation_id: string | null;
        accepted_operation_id: string | null;
        accepted_action: string | null;
        resource: string | null;
        result_json: string | null;
        action: CommandAction;
    },
    payload: unknown,
): boolean {
    if (
        !row.operation_id ||
        row.operation_id !== row.accepted_operation_id ||
        row.accepted_action !== RUNTIME_SECURITY.scopes.catalogConfigure ||
        !row.resource ||
        !row.result_json
    )
        return false;
    if (row.action === BACKEND_COMMAND_ACTION.deleteImageCache)
        return cleanupResources.has(row.resource);
    return (
        Object.hasOwn(permittedQueues, row.resource) &&
        permittedQueues[row.resource].includes(
            (payload as BackendQueueEnvelope).queue,
        )
    );
}

export function enqueueBackendCommand(
    action: CommandAction,
    payload: unknown,
): void {
    if (!db.raw.inTransaction)
        throw new Error("Backend commands require a mutation transaction");
    const receipt = persistAcceptedOperation();
    const commandId = randomUUID();
    // Separate accepted commands remain distinct even when domain IDs use the
    // same millisecond. Delivery retries reuse this persisted message identity.
    const storedPayload =
        action === BACKEND_COMMAND_ACTION.publish
            ? {
                  ...(payload as BackendQueueEnvelope),
                  jobId: `${(payload as BackendQueueEnvelope).jobId}:${commandId}`,
              }
            : payload;
    db.prepare<[string, string | null, string, string, number]>(
        "INSERT INTO backend_command_outbox(command_id,accepted_operation_id,action,payload_json,state,created_at) VALUES(?,?,?,?,'pending',?)",
    ).run(
        commandId,
        receipt,
        action,
        JSON.stringify(storedPayload),
        Date.now(),
    );
}

export function enqueueBackendQueueEnvelope(
    envelope: BackendQueueEnvelope,
): void {
    enqueueBackendCommand(BACKEND_COMMAND_ACTION.publish, envelope);
}

// Check the oldest due command without skipping a pending or claimed
// predecessor for the same collection. A delayed head cannot stall other scopes.
const NEXT_COMMAND = `SELECT o.enqueue_sequence FROM backend_command_outbox o
    WHERE o.state='pending' AND o.next_attempt_at<=?
    AND NOT EXISTS (
        SELECT 1 FROM backend_command_outbox prior
        WHERE prior.state IN ('pending','claimed')
        AND prior.delivery_scope=o.delivery_scope
        AND prior.enqueue_sequence<o.enqueue_sequence
    ) ORDER BY o.enqueue_sequence LIMIT 1`;

// A claimed, outstanding or rejected command still needs its provenance.
// Results from earlier builds without a replay deadline must survive too.
const UNREFERENCED =
    "NOT EXISTS (SELECT 1 FROM backend_command_outbox o WHERE o.accepted_operation_id=a.operation_id)";
const EXPIRED_RECEIPTS = `SELECT a.rowid FROM runtime_accepted_operations a
    WHERE a.replay_until<=? AND ${UNREFERENCED} ORDER BY a.replay_until LIMIT ?`;

export const BACKEND_DELIVERY_POLICY = {
    ...OUTBOX_RETRY,
    PollMs: 250,
    AttemptTimeoutMs: 15_000,
    BrokerTimeoutMs: 5_000,
    MaxAttempts: 10,
    CompletedRetentionMs: 7 * 86_400_000,
    CleanupBatchRows: 250,
    CleanupIntervalMs: 20 * 60_000,
    CleanupContinuationMs: 1_000,
} as const;

function reportRejection(commandId: string, attempts: number, reason: string) {
    logger.error(
        "Backend delivery stopped. Inspect the rejected command before retrying.",
        {
            component: "BackendCommandPublisher",
            commandId,
            attempts,
            reason,
        },
    );
}

/** octet_length uses SQLite's stored length without loading JSON into Node.
 * The storage sampler also monitors WAL growth and free disk space. */
export function observeBackendDelivery(
    metrics: Metrics,
    now = Date.now(),
): void {
    const backlog = db
        .prepare<[]>(
            `SELECT count(*) AS pending, min(created_at) AS oldest,
        (SELECT count(*) FROM backend_command_outbox WHERE state='rejected') AS rejected
        FROM backend_command_outbox WHERE state IN ('pending','claimed')`,
        )
        .get() as {
        pending: number;
        rejected: number;
        oldest: number | null;
    };
    metrics.gauge("backend_command_outstanding", backlog.pending);
    metrics.gauge("backend_command_rejected", backlog.rejected);
    const retained = db
        .prepare<[]>(
            `SELECT count(*) AS rows, coalesce(sum(octet_length(payload_json)),0) AS bytes,
         (SELECT min(completed_at) FROM backend_command_outbox WHERE state='completed') AS oldest
         FROM backend_command_outbox`,
        )
        .get() as { rows: number; bytes: number; oldest: number | null };
    const receipts = db
        .prepare<[]>(
            `SELECT count(*) AS rows, coalesce(sum(octet_length(result_json)),0) AS bytes,
        (SELECT min(a.replay_until) FROM runtime_accepted_operations a WHERE a.replay_until IS NOT NULL AND ${UNREFERENCED}) AS oldest
        FROM runtime_accepted_operations`,
        )
        .get() as { rows: number; bytes: number; oldest: number | null };
    metrics.gauge("backend_command_retained_rows", retained.rows);
    metrics.gauge("backend_command_payload_bytes", retained.bytes);
    metrics.gauge("backend_receipt_retained_rows", receipts.rows);
    metrics.gauge("backend_receipt_result_bytes", receipts.bytes);
    const receiptLag = Math.max(0, now - (receipts.oldest ?? now));
    const deliveryLag = Math.max(
        0,
        now -
            (retained.oldest ?? now) -
            BACKEND_DELIVERY_POLICY.CompletedRetentionMs,
    );
    metrics.gauge("backend_receipt_cleanup_lag_seconds", receiptLag / 1000);
    metrics.gauge("backend_command_cleanup_lag_seconds", deliveryLag / 1000);
    if (
        Math.max(receiptLag, deliveryLag) >
        2 * BACKEND_DELIVERY_POLICY.CleanupIntervalMs
    )
        logger.warn(
            "Backend cleanup overdue. Check available disk space and publisher errors.",
            {
                component: "BackendCommandPublisher",
                receiptLagMs: receiptLag,
                deliveryLagMs: deliveryLag,
            },
        );
    metrics.gauge(
        "backend_command_oldest_seconds",
        backlog.oldest === null ? 0 : Math.max(0, now - backlog.oldest) / 1000,
    );
}

/** A generation fence prevents an old publisher from completing a reclaimed row. */
export class SqliteBackendCommandOutbox {
    constructor(private readonly owner: string) {}

    /** One indexed batch per pass. Idle polls never acquire the writer. */
    prune(now: number): boolean {
        const { CompletedRetentionMs, CleanupBatchRows } =
            BACKEND_DELIVERY_POLICY;
        const expired =
            "SELECT enqueue_sequence FROM backend_command_outbox WHERE state='completed' AND completed_at<=? ORDER BY completed_at LIMIT ?";
        const cutoff = now - CompletedRetentionMs;
        let completed = 0;
        if (db.prepare<[number, number]>(expired).get(cutoff, 1))
            completed = db
                .prepare<
                    [number, number]
                >(`DELETE FROM backend_command_outbox WHERE enqueue_sequence IN (${expired})`)
                .run(cutoff, CleanupBatchRows).changes;
        let receipts = 0;
        if (db.prepare<[number, number]>(EXPIRED_RECEIPTS).get(now, 1))
            receipts = db.writeTransaction(() => {
                const retired = db
                    .prepare<
                        [number, number]
                    >(`DELETE FROM runtime_accepted_operations WHERE rowid IN (${EXPIRED_RECEIPTS}) RETURNING replay_until`)
                    .pluck()
                    .all(now, CleanupBatchRows) as number[];
                if (retired.length) recordRetiredReceipts(Math.max(...retired));
                return retired.length;
            })();
        return completed === CleanupBatchRows || receipts === CleanupBatchRows;
    }

    recoverPreviousOwner(): void {
        if (
            db
                .prepare<
                    [string]
                >("SELECT 1 FROM backend_command_outbox WHERE state='claimed' AND claim_owner<>? LIMIT 1")
                .get(this.owner)
        )
            db.prepare<[string]>(
                "UPDATE backend_command_outbox SET state='pending',claim_owner=NULL,claimed_at=NULL WHERE state='claimed' AND claim_owner<>?",
            ).run(this.owner);
    }

    claim(): ClaimedBackendCommand | null {
        const now = Date.now();
        const next = db.prepare<[number]>(NEXT_COMMAND);
        // Empty polling should never compete for the global SQLite writer.
        if (!next.get(now)) return null;
        return db.writeTransaction(() => {
            for (let checked = 0; checked < 100; checked++) {
                const candidate = next.get(now) as
                    | { enqueue_sequence: number }
                    | undefined;
                if (!candidate) return null;
                const row = db
                    .prepare<
                        [number]
                    >("SELECT o.command_id,o.action,o.payload_json,o.claim_generation,o.attempts,o.cache_detached,o.accepted_operation_id,a.operation_id,a.action AS accepted_action,a.resource,a.result_json FROM backend_command_outbox o LEFT JOIN runtime_accepted_operations a ON a.operation_id=o.accepted_operation_id WHERE o.enqueue_sequence=?")
                    .get(candidate.enqueue_sequence) as
                    | {
                          command_id: string;
                          action: CommandAction;
                          payload_json: string;
                          claim_generation: number;
                          attempts: number;
                          cache_detached: number;
                          accepted_operation_id: string | null;
                          operation_id: string | null;
                          accepted_action: string | null;
                          resource: string | null;
                          result_json: string | null;
                      }
                    | undefined;
                if (!row) return null;
                let payload: unknown;
                try {
                    payload = JSON.parse(row.payload_json);
                } catch {
                    payload = null;
                }
                const invalid =
                    !validPayload(row.action, payload) ||
                    (runtimeSecurityRequired() &&
                        !validProvenance(row, payload));
                if (
                    invalid ||
                    row.attempts >= BACKEND_DELIVERY_POLICY.MaxAttempts
                ) {
                    const reason = invalid
                        ? "Backend command has no valid accepted provenance or payload"
                        : "Delivery budget exhausted after interruption";
                    db.prepare<[string, number, string]>(
                        "UPDATE backend_command_outbox SET state='rejected',last_error=?,completed_at=? WHERE command_id=?",
                    ).run(reason, now, row.command_id);
                    reportRejection(row.command_id, row.attempts, reason);
                    continue;
                }
                const generation = row.claim_generation + 1;
                db.prepare<[string, number, number, string]>(
                    "UPDATE backend_command_outbox SET state='claimed',claim_owner=?,claim_generation=?,claimed_at=?,attempts=attempts+1 WHERE command_id=? AND state='pending'",
                ).run(this.owner, generation, Date.now(), row.command_id);
                return {
                    commandId: row.command_id,
                    action: row.action,
                    payload,
                    owner: this.owner,
                    generation,
                    attempt: row.attempts + 1,
                    cacheDetached: row.cache_detached === 1,
                };
            }
            return null;
        })();
    }

    isCurrent(command: ClaimedBackendCommand): boolean {
        return Boolean(
            db
                .prepare<
                    [string, string, number]
                >("SELECT 1 FROM backend_command_outbox WHERE command_id=? AND claim_owner=? AND claim_generation=? AND state='claimed'")
                .get(command.commandId, command.owner, command.generation),
        );
    }

    /** Record the move before recursive deletion. A retry after lost settlement
     * must never detach an already regenerated live directory. */
    markCacheDetached(command: ClaimedBackendCommand): void {
        const changed = db
            .prepare<
                [string, string, number]
            >("UPDATE backend_command_outbox SET cache_detached=1 WHERE command_id=? AND claim_owner=? AND claim_generation=? AND state='claimed'")
            .run(command.commandId, command.owner, command.generation).changes;
        if (changed !== 1)
            throw new Error("Cache cleanup no longer owns the command");
    }

    /** Refund only the current interrupted claim. Keep the generation fence,
     * original broker message ID and any completed cache detachment. */
    release(command: ClaimedBackendCommand): boolean {
        return (
            db
                .prepare<
                    [string, string, number]
                >("UPDATE backend_command_outbox SET state='pending', attempts=attempts-1, next_attempt_at=0, claim_owner=NULL, claimed_at=NULL " + "WHERE command_id=? AND claim_owner=? AND claim_generation=? AND state='claimed'")
                .run(command.commandId, command.owner, command.generation)
                .changes === 1
        );
    }

    settle(command: ClaimedBackendCommand, error?: unknown): boolean {
        const now = Date.now();
        const failed = error !== undefined;
        const terminal =
            failed && command.attempt >= BACKEND_DELIVERY_POLICY.MaxAttempts;
        const state = terminal ? "rejected" : failed ? "pending" : "completed";
        const reason = failed ? String(error).slice(0, 1024) : null;
        const changed =
            db
                .prepare<
                    [
                        string,
                        string | null,
                        number | null,
                        number,
                        string,
                        string,
                        number,
                    ]
                >("UPDATE backend_command_outbox SET state=?,last_error=?,completed_at=?,next_attempt_at=?,claim_owner=NULL,claimed_at=NULL WHERE command_id=? AND claim_owner=? AND claim_generation=? AND state='claimed'")
                .run(
                    state,
                    reason,
                    state === "pending" ? null : now,
                    state === "pending"
                        ? now + outboxRetryDelayMs(command.attempt)
                        : 0,
                    command.commandId,
                    command.owner,
                    command.generation,
                ).changes === 1;
        if (changed && terminal)
            reportRejection(command.commandId, command.attempt, reason!);
        return changed;
    }
}
