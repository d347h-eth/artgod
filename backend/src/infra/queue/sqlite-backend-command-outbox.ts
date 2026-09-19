import { randomUUID } from "node:crypto";
import { db } from "@artgod/shared/database";
import { runtimeSecurityRequired } from "@artgod/shared/security/runtime-bootstrap";
import { persistAcceptedOperation } from "../security/sqlite-accepted-operation.js";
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
        !row.result_json ||
        !payload ||
        typeof payload !== "object"
    )
        return false;
    if (row.action === BACKEND_COMMAND_ACTION.deleteImageCache)
        return (
            cleanupResources.has(row.resource) &&
            Number.isSafeInteger((payload as { chainId?: unknown }).chainId) &&
            Number.isSafeInteger(
                (payload as { collectionId?: unknown }).collectionId,
            )
        );
    const envelope = payload as BackendQueueEnvelope;
    return (
        row.action === BACKEND_COMMAND_ACTION.publish &&
        typeof envelope.jobId === "string" &&
        envelope.jobId.length > 0 &&
        permittedQueues[row.resource]?.includes(envelope.queue) === true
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

/** Retain collections while queued or claimed work can still recreate their state. */
export function hasOutstandingCollectionCommand(input: {
    chainId: number;
    collectionId: number;
}): boolean {
    return Boolean(
        db
            .prepare<
                [number, number]
            >("SELECT 1 FROM backend_command_outbox WHERE state IN ('pending','claimed') AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.chainId')=? AND json_extract(payload_json,'$.collectionId')=? ELSE 1 END LIMIT 1")
            .get(input.chainId, input.collectionId),
    );
}

/** A generation fence prevents an old publisher from completing a reclaimed row. */
export class SqliteBackendCommandOutbox {
    constructor(private readonly owner: string) {}

    recoverPreviousOwner(): void {
        db.prepare<[string]>(
            "UPDATE backend_command_outbox SET state='pending',claim_owner=NULL,claimed_at=NULL WHERE state='claimed' AND claim_owner<>?",
        ).run(this.owner);
    }

    claim(): ClaimedBackendCommand | null {
        return db.writeTransaction(() => {
            for (let checked = 0; checked < 100; checked++) {
                const row = db
                    .prepare<
                        []
                    >("SELECT o.command_id,o.action,o.payload_json,o.claim_generation,o.accepted_operation_id,a.operation_id,a.action AS accepted_action,a.resource,a.result_json FROM backend_command_outbox o LEFT JOIN runtime_accepted_operations a ON a.operation_id=o.accepted_operation_id WHERE o.state='pending' ORDER BY o.enqueue_sequence LIMIT 1")
                    .get() as
                    | {
                          command_id: string;
                          action: CommandAction;
                          payload_json: string;
                          claim_generation: number;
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
                if (
                    !payload ||
                    (runtimeSecurityRequired() &&
                        !validProvenance(row, payload))
                ) {
                    db.prepare<[string, string]>(
                        "UPDATE backend_command_outbox SET state='rejected',last_error=? WHERE command_id=?",
                    ).run(
                        "Backend command has no valid accepted provenance or payload",
                        row.command_id,
                    );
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

    settle(command: ClaimedBackendCommand, error?: unknown): boolean {
        return (
            db
                .prepare<
                    [
                        string,
                        string | null,
                        number | null,
                        string,
                        string,
                        number,
                    ]
                >("UPDATE backend_command_outbox SET state=?,last_error=?,completed_at=?,claim_owner=NULL,claimed_at=NULL WHERE command_id=? AND claim_owner=? AND claim_generation=? AND state='claimed'")
                .run(
                    error ? "pending" : "completed",
                    error ? String(error).slice(0, 1024) : null,
                    error ? null : Date.now(),
                    command.commandId,
                    command.owner,
                    command.generation,
                ).changes === 1
        );
    }
}
