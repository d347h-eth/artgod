import { decodeSyncWorkClass } from "@artgod/shared/types/sync-work-class";
import { randomUUID } from "node:crypto";
import { db } from "@artgod/shared/database";
import { makerWorkClass } from "../../domain/maker-revalidation.js";
import {
    MAKER_TRIGGER_SCOPE,
    TOKEN_SCOPED_MAKER_TRIGGER_REASON,
} from "../../domain/maker-triggers.js";
import {
    MAKER_REVALIDATION_POLICY as POLICY,
    MAKER_REVALIDATION_STATUS as STATUS,
    MakerRevalidationConflict,
    UntrackedSaleCollection,
    canonicalMakerRequest,
    makerContinuationJob,
    makerValidationScopeKey,
    advancesMakerDemand,
    mergeMakerRequirements,
    type MakerRevalidationRun,
    type MakerValidationCheckpointEntry,
    type MakerWakeup,
} from "../../domain/maker-revalidation.js";
import type {
    MakerOrderProjectionPort,
    MakerRevalidationStore,
} from "../../ports/maker-revalidation.js";
import type {
    QueueReplayBoundary,
    QueueDeliveryOrigin,
} from "../../ports/queue.js";
import { SqliteQueueOutbox } from "../queue/sqlite-queue-outbox.js";
import type { OrderValidationDemandPort } from "../../ports/order-validation-demand.js";
import {
    ORDER_VALIDATION_DEMAND_OUTCOME,
    eventValidationRequest,
    observedOrderValidationRequest,
    type OrderValidationEvidence,
} from "../../domain/order-validation-demand.js";
import {
    captureChainSyncCheckpoint,
    assertChainSyncCheckpoint,
} from "../storage/sqlite-chain-revisions.js";
import { OrderValidationReadUnavailable } from "../../domain/order-validation-failure.js";

type RunRow = Omit<
    MakerRevalidationRun,
    "payload" | "origin" | "requestedPayload"
> & {
    payloadJson: string;
    sourcePayloadJson: string | null;
    requestedPayloadJson: string | null;
    originStreamId: string | null;
    originConsumer: string | null;
    originSequence: number | null;
};
const SELECT_RUN =
    "SELECT run_id AS runId,chain_id AS chainId,source_job_id AS sourceJobId,payload_json AS payloadJson,source_payload_json AS sourcePayloadJson,requested_payload_json AS requestedPayloadJson,scope_key AS scopeKey,generation,pass_generation AS passGeneration,pass_started_at AS passStartedAt,requested_at AS requestedAt,status,after_id AS afterId,upper_order_id AS upperOrderId,upper_rowid AS upperRowId,lease_owner AS leaseOwner,lease_version AS leaseVersion,lease_until AS leaseUntil,step,resolved_orders AS resolvedOrders,deferred_orders AS deferredOrders,isolate_order_id AS isolateOrderId,failures,wakeup_outbox_id AS wakeupOutboxId,wakeup_generation AS wakeupGeneration,origin_stream_id AS originStreamId,origin_consumer AS originConsumer,origin_sequence AS originSequence FROM maker_order_revalidation_runs ";

/** Shares the projection's connection so order effects and progress have one commit boundary. */
export class SqliteMakerRevalidations implements MakerRevalidationStore {
    private readonly outbox = new SqliteQueueOutbox();
    constructor(
        private readonly orders: MakerOrderProjectionPort,
        private readonly validation: Pick<
            OrderValidationDemandPort,
            "defer" | "isCovered" | "recordValidation"
        >,
    ) {}

    captureSyncCheckpoint = captureChainSyncCheckpoint;

    scheduleWakeup(run: MakerRevalidationRun, now: number): void {
        db.writeTransaction(() => {
            const current = this.get(run.runId);
            if (
                current?.status === STATUS.Pending &&
                current.wakeupOutboxId === null
            )
                this.replaceWakeup(current, now);
        })();
    }

    private validationRequest(run: MakerRevalidationRun, orderId: string) {
        return run.payload.blockNumber == null
            ? observedOrderValidationRequest(
                  run.chainId,
                  orderId,
                  Math.max(run.passStartedAt, run.requestedAt),
              )
            : eventValidationRequest(
                  run.chainId,
                  orderId,
                  run.payload.blockNumber,
              );
    }

    get(runId: string): MakerRevalidationRun | undefined {
        const row = db.prepare(SELECT_RUN + "WHERE run_id=?").get(runId) as
            | RunRow
            | undefined;
        return row ? mapRun(row) : undefined;
    }

    admit(
        input: Parameters<MakerRevalidationStore["admit"]>[0],
    ): MakerRevalidationRun {
        if (input.requiredAt !== undefined && input.payload.blockNumber != null)
            input = { ...input, requiredAt: 0 };
        return db.writeTransaction(() => {
            // JetStream may deliver an OpenSea sale after its original local
            // collection was purged. Fence it in the transaction that creates work.
            if (
                input.payload.scope === MAKER_TRIGGER_SCOPE.Token &&
                input.payload.reason ===
                    TOKEN_SCOPED_MAKER_TRIGGER_REASON.ItemSold &&
                !db.raw
                    .prepare(
                        "SELECT 1 FROM collections WHERE collection_id=? AND chain_id=?",
                    )
                    .get(input.payload.collectionId, input.payload.chainId)
            )
                throw new UntrackedSaleCollection(
                    "The sold NFT collection is no longer tracked",
                );
            if (
                input.requiredAt !== undefined &&
                (!Number.isSafeInteger(input.requiredAt) ||
                    input.requiredAt < 0)
            )
                throw new Error("Invalid maker demand time");
            let row = db
                .prepare(SELECT_RUN + "WHERE chain_id=? AND source_job_id=?")
                .get(input.payload.chainId, input.jobId) as RunRow | undefined;
            const payload = canonicalMakerRequest(input.payload);
            const payloadJson = JSON.stringify(payload);
            if (
                row &&
                (row.sourcePayloadJson ?? row.payloadJson) !== payloadJson
            )
                throw new MakerRevalidationConflict(
                    "Maker request identity reused with different payload",
                );
            const scopeKey =
                input.requiredAt === undefined
                    ? null
                    : makerValidationScopeKey(
                          payload,
                          captureChainSyncCheckpoint(payload.chainId).revision,
                      );
            if (!row && scopeKey !== null) {
                row = db
                    .prepare(SELECT_RUN + "WHERE chain_id=? AND scope_key=?")
                    .get(payload.chainId, scopeKey) as RunRow | undefined;
                if (
                    row &&
                    advancesMakerDemand(mapRun(row), payload, input.requiredAt!)
                ) {
                    const requested = mergeMakerRequirements(
                        mapRun(row),
                        payload,
                        input.requiredAt!,
                    );
                    db.prepare(
                        "UPDATE maker_order_revalidation_runs SET generation=generation+1,requested_payload_json=?,requested_at=MAX(requested_at,?) WHERE run_id=?",
                    ).run(
                        JSON.stringify(requested),
                        input.requiredAt,
                        row.runId,
                    );
                    if (row.status === STATUS.Completed) {
                        const boundary = this.orders.captureMakerPass();
                        db.prepare(
                            "UPDATE maker_order_revalidation_runs SET status=?,after_id='',isolate_order_id=NULL,payload_json=requested_payload_json,pass_generation=generation,pass_started_at=?,upper_order_id=?,upper_rowid=?,step=step+1,updated_at=? WHERE run_id=?",
                        ).run(
                            STATUS.Pending,
                            input.now,
                            boundary.upperOrderId,
                            boundary.upperRowId,
                            input.now,
                            row.runId,
                        );
                        this.replaceWakeup(this.get(row.runId)!, input.now);
                    }
                }
            }
            const runId = row?.runId ?? randomUUID();
            if (!row) {
                const boundary = this.orders.captureMakerPass();
                db.prepare<Record<string, unknown>>(
                    "INSERT INTO maker_order_revalidation_runs (run_id,chain_id,source_job_id,payload_json,source_payload_json,requested_payload_json,scope_key,requested_at,pass_started_at,status,upper_order_id,upper_rowid,created_at,updated_at) VALUES (@runId,@chainId,@jobId,@payloadJson,@payloadJson,@payloadJson,@scopeKey,@requiredAt,@now,@status,@upperOrderId,@upperRowId,@now,@now)",
                ).run({
                    runId,
                    chainId: input.payload.chainId,
                    jobId: input.jobId,
                    payloadJson,
                    scopeKey,
                    requiredAt: input.requiredAt ?? input.now,
                    status: STATUS.Pending,
                    ...boundary,
                    now: input.now,
                });
            }
            this.recordOrigin(runId, input.origin);
            return this.get(runId)!;
        })();
    }

    private recordOrigin(runId: string, origin?: QueueDeliveryOrigin): void {
        if (!origin) return;
        this.retainLegacyOrigin(runId);
        db.prepare(
            "INSERT INTO maker_validation_delivery_origins (run_id,consumer_name,stream_id,maximum_sequence) VALUES (?,?,?,?) ON CONFLICT(run_id,consumer_name) DO UPDATE SET acknowledged=CASE WHEN stream_id=excluded.stream_id AND maximum_sequence>=excluded.maximum_sequence THEN acknowledged ELSE 0 END,maximum_sequence=CASE WHEN stream_id=excluded.stream_id THEN MAX(maximum_sequence,excluded.maximum_sequence) ELSE excluded.maximum_sequence END,stream_id=excluded.stream_id",
        ).run(runId, origin.consumerName, origin.streamId, origin.sequence);
        db.prepare(
            "UPDATE maker_order_revalidation_runs SET origin_sequence=CASE WHEN origin_stream_id=? AND origin_consumer=? THEN MAX(COALESCE(origin_sequence,0),?) ELSE ? END,origin_stream_id=?,origin_consumer=? WHERE run_id=?",
        ).run(
            origin.streamId,
            origin.consumerName,
            origin.sequence,
            origin.sequence,
            origin.streamId,
            origin.consumerName,
            runId,
        );
    }

    private retainLegacyOrigin(runId: string): void {
        db.prepare(
            "INSERT INTO maker_validation_delivery_origins (run_id,consumer_name,stream_id,maximum_sequence) SELECT run_id,origin_consumer,origin_stream_id,origin_sequence FROM maker_order_revalidation_runs WHERE run_id=? AND origin_consumer IS NOT NULL AND origin_stream_id IS NOT NULL AND origin_sequence IS NOT NULL ON CONFLICT(run_id,consumer_name) DO NOTHING",
        ).run(runId);
    }

    claim(
        runId: string,
        owner: string,
        now: number,
    ): MakerRevalidationRun | null {
        return db.writeTransaction(() => {
            const changed = db
                .prepare(
                    "UPDATE maker_order_revalidation_runs SET lease_owner=?,lease_version=lease_version+1,lease_until=?,updated_at=? WHERE run_id=? AND status=? AND (lease_owner IS NULL OR lease_until<=?)",
                )
                .run(
                    owner,
                    now + POLICY.leaseMs,
                    now,
                    runId,
                    STATUS.Pending,
                    now,
                );
            return changed.changes ? this.get(runId)! : null;
        })();
    }

    resume(
        input: Parameters<MakerRevalidationStore["resume"]>[0],
    ): MakerRevalidationRun | null {
        return db.writeTransaction(() => {
            const run = this.get(input.runId);
            if (!run) return null; // An old continuation never recreates an already cleaned run.
            if (input.chainId !== run.chainId || input.step > run.step)
                throw new MakerRevalidationConflict(
                    "Invalid maker continuation identity",
                );
            if (run.status === STATUS.Completed || input.step < run.step)
                return null;
            this.recordOrigin(run.runId, input.origin);
            return this.get(run.runId)!;
        })();
    }

    next(run: MakerRevalidationRun, limit: number) {
        return this.orders
            .selectMakerCandidates(run.payload, run.afterId, run, limit)
            .map((candidate) => ({
                ...candidate,
                validationCovered:
                    candidate.currentAtTrigger &&
                    this.validation.isCovered(
                        this.validationRequest(run, candidate.order.id),
                        candidate.revision,
                    ),
            }));
    }

    checkpoint(
        run: MakerRevalidationRun,
        resolutions: MakerValidationCheckpointEntry[],
        complete: boolean,
        now: number,
        evidence: OrderValidationEvidence | null,
    ): MakerRevalidationRun {
        return db.writeTransaction(() => {
            const current = this.get(run.runId);
            if (
                !current ||
                current.status !== STATUS.Pending ||
                current.leaseOwner !== run.leaseOwner ||
                current.leaseVersion !== run.leaseVersion ||
                current.leaseUntil <= now ||
                current.afterId !== run.afterId ||
                current.step !== run.step
            )
                throw new MakerRevalidationConflict(
                    "Maker checkpoint lost its lease or cursor fence",
                );
            let afterId = run.afterId;
            if (evidence) {
                if (evidence.checkpoint.chainId !== run.chainId)
                    throw new MakerRevalidationConflict(
                        "Maker evidence chain mismatch",
                    );
                assertChainSyncCheckpoint(evidence.checkpoint);
            }
            let deferred = 0;
            for (const resolution of resolutions) {
                const order = resolution.candidate.order;
                if (
                    order.chainId !== run.chainId ||
                    order.id <= afterId ||
                    order.id > run.upperOrderId
                )
                    throw new MakerRevalidationConflict(
                        "Maker checkpoint candidates are out of order",
                    );
                if ("deferredError" in resolution) {
                    if (
                        resolutions.length !== 1 ||
                        current.isolateOrderId !== order.id ||
                        !resolution.candidate.currentAtTrigger
                    )
                        throw new MakerRevalidationConflict(
                            "Maker handoff requires its isolated candidate",
                        );
                    // The current revision/eligibility is re-read by demand admission under
                    // this same writer transaction. No failed-snapshot result is applied.
                    const outcome = this.validation.defer(
                        {
                            ...this.validationRequest(run, order.id),
                        },
                        resolution.deferredError,
                        now,
                    );
                    if (outcome === ORDER_VALIDATION_DEMAND_OUTCOME.Pending)
                        deferred++;
                } else if ("covered" in resolution) {
                    // Recheck reuse under the same writer as cursor progression.
                    if (
                        !this.validation.isCovered(
                            this.validationRequest(run, order.id),
                            resolution.candidate.revision,
                        )
                    )
                        throw new MakerRevalidationConflict(
                            "Maker validation coverage changed",
                        );
                } else {
                    if (resolution.validation && !evidence)
                        throw new MakerRevalidationConflict(
                            "Maker validation evidence is required",
                        );
                    const revision = this.orders.applyMakerResolution(
                        run.payload,
                        resolution,
                    );
                    if (revision !== null && evidence)
                        this.validation.recordValidation(
                            this.validationRequest(run, order.id),
                            revision,
                            evidence,
                            now,
                        );
                }
                afterId = order.id;
            }
            const followup =
                complete && current.generation > run.passGeneration;
            const finished = complete && !followup;
            db.prepare(
                "UPDATE maker_order_revalidation_runs SET after_id=?,status=?,step=step+1,resolved_orders=resolved_orders+?,deferred_orders=deferred_orders+?,isolate_order_id=CASE WHEN ? OR isolate_order_id<=? THEN NULL ELSE isolate_order_id END,failures=0,last_error=NULL,lease_owner=?,lease_until=?,updated_at=? WHERE run_id=?",
            ).run(
                afterId,
                finished ? STATUS.Completed : STATUS.Pending,
                resolutions.length - deferred,
                deferred,
                complete ? 1 : 0,
                afterId,
                finished ? null : run.leaseOwner,
                finished ? 0 : now + POLICY.leaseMs,
                now,
                run.runId,
            );
            if (followup) {
                const boundary = this.orders.captureMakerPass();
                db.prepare(
                    "UPDATE maker_order_revalidation_runs SET after_id='',payload_json=requested_payload_json,pass_generation=generation,pass_started_at=?,upper_order_id=?,upper_rowid=? WHERE run_id=?",
                ).run(
                    now,
                    boundary.upperOrderId,
                    boundary.upperRowId,
                    run.runId,
                );
            }
            const updated = this.get(run.runId)!;
            this.replaceWakeup(updated, now);
            return this.get(run.runId)!;
        })();
    }

    private replaceWakeup(run: MakerRevalidationRun, now: number): void {
        if (run.wakeupOutboxId !== null)
            db.prepare("DELETE FROM queue_outbox WHERE outbox_id=?").run(
                run.wakeupOutboxId,
            );
        if (run.status !== STATUS.Pending) return;
        const id = this.outbox.enqueueJob(makerContinuationJob(run, now));
        db.prepare(
            "UPDATE maker_order_revalidation_runs SET wakeup_outbox_id=?,updated_at=? WHERE run_id=?",
        ).run(id, now, run.runId);
    }

    listWakeups(now: number, limit: number): MakerWakeup[] {
        return db.writeTransaction(() => {
            const rows = db
                .prepare(
                    SELECT_RUN +
                        "WHERE status=? AND lease_until<=? AND updated_at<=? ORDER BY recovery_checked_at,updated_at,run_id LIMIT ?",
                )
                .all(
                    STATUS.Pending,
                    now,
                    now - POLICY.recoveryGraceMs,
                    limit,
                ) as RunRow[];
            return rows.map((row) => {
                // Round-robin inspection prevents healthy pending deliveries starving lost ones.
                db.prepare(
                    "UPDATE maker_order_revalidation_runs SET recovery_checked_at=? WHERE run_id=?",
                ).run(now, row.runId);
                const outbox =
                    row.wakeupOutboxId === null
                        ? undefined
                        : (db
                              .prepare(
                                  "SELECT status,job_json AS jobJson,queue_name AS queueName,publication_stream_id AS streamId,publication_sequence AS sequence FROM queue_outbox WHERE outbox_id=?",
                              )
                              .get(row.wakeupOutboxId) as
                              | {
                                    status: MakerWakeup["outboxStatus"];
                                    jobJson: string;
                                    queueName: MakerWakeup["queueName"];
                                    streamId: string | null;
                                    sequence: number | null;
                                }
                              | undefined);
                return {
                    run: mapRun(row),
                    outboxStatus: outbox?.status ?? null,
                    queueName: outbox?.queueName ?? null,
                    workClass: outbox
                        ? decodeSyncWorkClass(
                              JSON.parse(outbox.jobJson).workClass,
                          )
                        : undefined,
                    publication:
                        outbox?.streamId && outbox.sequence !== null
                            ? {
                                  streamId: outbox.streamId,
                                  sequence: outbox.sequence,
                              }
                            : undefined,
                };
            });
        })();
    }

    recoverWakeup(wakeup: MakerWakeup, now: number): boolean {
        return db.writeTransaction(() => {
            const run = this.get(wakeup.run.runId);
            if (
                !run ||
                run.status !== STATUS.Pending ||
                run.leaseUntil > now ||
                run.step !== wakeup.run.step ||
                run.wakeupGeneration !== wakeup.run.wakeupGeneration ||
                run.wakeupOutboxId !== wakeup.run.wakeupOutboxId
            )
                return false;
            db.prepare(
                "UPDATE maker_order_revalidation_runs SET wakeup_generation=wakeup_generation+1,lease_owner=NULL,lease_until=0 WHERE run_id=?",
            ).run(run.runId);
            this.replaceWakeup(this.get(run.runId)!, now);
            return true;
        })();
    }

    renew(run: MakerRevalidationRun, now: number): boolean {
        return (
            db
                .prepare(
                    "UPDATE maker_order_revalidation_runs SET lease_until=? WHERE run_id=? AND lease_owner=? AND lease_version=? AND status=? AND lease_until>?",
                )
                .run(
                    now + POLICY.leaseMs,
                    run.runId,
                    run.leaseOwner,
                    run.leaseVersion,
                    STATUS.Pending,
                    now,
                ).changes > 0
        );
    }

    release(run: MakerRevalidationRun, now: number, error?: unknown): void {
        const failedOrderId =
            error instanceof OrderValidationReadUnavailable &&
            error.orderId > run.afterId &&
            error.orderId <= run.upperOrderId
                ? error.orderId
                : null;
        db.prepare(
            "UPDATE maker_order_revalidation_runs SET lease_owner=NULL,lease_until=0,isolate_order_id=CASE WHEN ? IS NOT NULL AND failures+1>=? THEN ? ELSE isolate_order_id END,failures=failures+?,last_error=?,updated_at=? WHERE run_id=? AND lease_owner=? AND lease_version=? AND status=?",
        ).run(
            failedOrderId,
            POLICY.isolateAfterFailures,
            failedOrderId,
            error === undefined ? 0 : 1,
            error === undefined ? null : String(error),
            now,
            run.runId,
            run.leaseOwner,
            run.leaseVersion,
            STATUS.Pending,
        );
    }

    cleanup(boundary: QueueReplayBoundary, limit: number): number {
        // A missing origin or a different broker incarnation is never age-expired.
        return db.writeTransaction(() => {
            // Advance each consumer's proof independently of the rotating scope scan.
            // Otherwise alternating consumers can repeatedly inspect disjoint pages.
            db.prepare(
                "UPDATE maker_validation_delivery_origins SET acknowledged=1 WHERE (run_id,consumer_name) IN (SELECT run_id,consumer_name FROM maker_validation_delivery_origins WHERE consumer_name=? AND stream_id=? AND maximum_sequence<=? AND acknowledged=0 ORDER BY maximum_sequence LIMIT ?)",
            ).run(
                boundary.consumerName,
                boundary.streamId,
                boundary.ackFloor,
                limit,
            );
            const rows = db
                .prepare(
                    SELECT_RUN +
                        "WHERE status=? ORDER BY recovery_checked_at,updated_at,run_id LIMIT ?",
                )
                .all(STATUS.Completed, limit) as RunRow[];
            let removed = 0;
            for (const row of rows) {
                const run = mapRun(row);
                this.retainLegacyOrigin(run.runId);
                db.prepare(
                    "UPDATE maker_validation_delivery_origins SET acknowledged=1 WHERE run_id=? AND consumer_name=? AND stream_id=? AND maximum_sequence<=? AND acknowledged=0",
                ).run(
                    run.runId,
                    boundary.consumerName,
                    boundary.streamId,
                    boundary.ackFloor,
                );
                const origins = db
                    .prepare(
                        "SELECT COUNT(*) AS count,SUM(acknowledged) AS acknowledged FROM maker_validation_delivery_origins WHERE run_id=?",
                    )
                    .get(run.runId) as {
                    count: number;
                    acknowledged: number | null;
                };
                const replaySafe =
                    origins.count > 0 && origins.acknowledged === origins.count;
                if (
                    !replaySafe ||
                    (run.scopeKey !== null &&
                        this.orders.selectMakerCandidates(
                            run.payload,
                            "",
                            this.orders.captureMakerPass(),
                            1,
                        ).length)
                ) {
                    // A live scope's admission record survives delivery ACKs. Deferred
                    // order work belongs to demand independently of this scan receipt.
                    db.prepare(
                        "UPDATE maker_order_revalidation_runs SET recovery_checked_at=? WHERE run_id=?",
                    ).run(Date.now(), run.runId);
                } else
                    removed += db
                        .prepare(
                            "DELETE FROM maker_order_revalidation_runs WHERE run_id=?",
                        )
                        .run(run.runId).changes;
            }
            return removed;
        })();
    }
}

function mapRun(row: RunRow): MakerRevalidationRun {
    const {
        payloadJson,
        sourcePayloadJson: _sourcePayloadJson,
        requestedPayloadJson,
        originStreamId,
        originConsumer,
        originSequence,
        ...run
    } = row;
    return {
        ...run,
        payload: JSON.parse(payloadJson),
        requestedPayload: JSON.parse(requestedPayloadJson ?? payloadJson),
        origin:
            originStreamId && originConsumer && originSequence !== null
                ? {
                      streamId: originStreamId,
                      consumerName: originConsumer,
                      sequence: originSequence,
                  }
                : undefined,
    };
}
