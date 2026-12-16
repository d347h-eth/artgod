import { db } from "@artgod/shared/database";
import { createBiddingJobRuntimeStateWriter } from "@artgod/shared/database/bidding-job-runtime-state";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import {
    BiddingPolicyConflictError,
    signingLeaseResolution,
    type BiddingPolicySummary,
    type BiddingPolicyJob,
    type BiddingPolicyPageInput,
    type BiddingLeasePageInput,
    type BiddingPolicyPage,
    type UnresolvedSigningLease,
    type CanonicalBiddingJob,
    type CanonicalBiddingCollection,
    type AcquireSigningLeaseInput,
    type SigningLease,
    type CompletedSigningLease,
    type CompleteSigningLeaseInput,
    type AcknowledgeBiddingPolicyInput,
    type ReconcileSigningLeaseInput,
} from "@artgod/shared/security/bidding-policy";
import type { CanonicalBiddingPolicyPort } from "../../application/use-cases/trading/canonical-bidding-policy.js";
import {
    biddingDeclaration,
    readCanonicalJob,
    readEnabledJobs,
    readEnabledCollections,
    boundedPage,
    checkPolicyResponseSize,
    type PolicyDeclaration,
} from "./sqlite-bidding-policy-reads.js";

const outcome = RUNTIME_SECURITY.signingLeaseOutcomes;
// Match the partial cursor indexes in migration 077, including after the lease at
// the cursor has already been reconciled and dropped from the pending set.
const UNRESOLVED = `chain_id=? AND outcome IN ('${outcome.active}','${outcome.uncertain}')`;
// Bind the two outcomes for exact-job reads so SQLite can seek the existing
// (outcome, job_id) index even before the first ANALYZE on an upgraded store.
const UNRESOLVED_JOB = "chain_id=? AND outcome IN (?,?) AND job_id=?";

type LeaseRow = {
    lease_id: string;
    epoch: string;
    job_id: string;
    job_revision: number;
    policy_revision: number;
    order_digest: string;
    content_digest: string;
    outcome: string;
    completed_at: string | null;
    chain_id: number;
    maker_address: string;
    order_hash: string;
    expires_at: number;
};

/** Called inside the same transaction as each accepted desired revision and outbox row. */
export function bindJobToAcceptedPolicy(
    jobId: string,
    jobRevision: number,
    acceptedOperationId: string | null,
): void {
    if (!acceptedOperationId) return;
    if (!db.raw.inTransaction)
        throw new Error(
            "Bidding policy must commit with its desired job revision",
        );
    db.prepare<[string]>(
        "INSERT INTO bidding_policy_revisions(accepted_operation_id) VALUES (?) ON CONFLICT(accepted_operation_id) DO NOTHING",
    ).run(acceptedOperationId);
    const { revision } = db
        .prepare<
            [string]
        >("SELECT revision FROM bidding_policy_revisions WHERE accepted_operation_id = ?")
        .get(acceptedOperationId) as { revision: number };
    const identity = db
        .prepare<
            [string]
        >("SELECT j.chain_id,j.status,c.address,c.opensea_slug FROM trading_jobs j JOIN collections c ON c.collection_id=j.collection_id WHERE j.job_id=?")
        .get(jobId) as {
        chain_id: number;
        status: string;
        address: string;
        opensea_slug: string | null;
    };
    if (!identity?.opensea_slug)
        throw new BiddingPolicyConflictError(
            "Bidding requires a canonical marketplace collection identity",
        );
    db.prepare<[string, number, number, string, string, string]>(
        "INSERT INTO bidding_job_authorizations(job_id,job_revision,policy_revision,accepted_operation_id,contract_address,opensea_slug) VALUES (?,?,?,?,?,?) ON CONFLICT(job_id,job_revision) DO NOTHING",
    ).run(
        jobId,
        jobRevision,
        revision,
        acceptedOperationId,
        identity.address.toLowerCase(),
        identity.opensea_slug,
    );
    const existing = db
        .prepare<
            [string, number]
        >("SELECT accepted_operation_id FROM bidding_job_authorizations WHERE job_id=? AND job_revision=?")
        .get(jobId, jobRevision) as { accepted_operation_id: string };
    if (existing.accepted_operation_id !== acceptedOperationId)
        throw new BiddingPolicyConflictError(
            "Job revision already belongs to another accepted operation",
        );
    if (
        identity.status === TRADING_JOB_STATUS.Enabled &&
        readCanonicalJob(identity.chain_id, jobId, true)?.revision !==
            jobRevision
    )
        throw new BiddingPolicyConflictError(
            "Cannot authorize an incomplete bidding job",
        );
}

export class SqliteBiddingPolicy implements CanonicalBiddingPolicyPort {
    summary(
        chainId: number,
        epoch: string,
        jobId?: string,
    ): BiddingPolicySummary {
        return db.raw.transaction(() => {
            const declaration = biddingDeclaration(chainId);
            const countQuery =
                "SELECT COUNT(*) AS count FROM bidding_signature_leases WHERE ";
            const { count } = (
                jobId === undefined
                    ? db.prepare<[number]>(countQuery + UNRESOLVED).get(chainId)
                    : db
                          .prepare<
                              [number, string, string, string]
                          >(countQuery + UNRESOLVED_JOB)
                          .get(
                              chainId,
                              outcome.active,
                              outcome.uncertain,
                              jobId,
                          )
            ) as { count: number };
            return checkPolicyResponseSize({
                ...declaration,
                chain: { ...declaration.chain },
                effectiveRevision: effectiveRevision(declaration, epoch),
                unresolvedLeaseCount: count,
            });
        })();
    }

    job(chainId: number, _epoch: string, jobId: string): BiddingPolicyJob {
        return db.raw.transaction(() => {
            const { chain, requestedRevision, contentDigest } =
                biddingDeclaration(chainId);
            return checkPolicyResponseSize({
                chain: { ...chain },
                requestedRevision,
                contentDigest,
                job: readCanonicalJob(chainId, jobId),
            });
        })();
    }

    jobs(
        chainId: number,
        _epoch: string,
        input: BiddingPolicyPageInput,
    ): BiddingPolicyPage<CanonicalBiddingJob> {
        return db.raw.transaction(() =>
            boundedPage(
                biddingDeclaration(chainId, input),
                readEnabledJobs(chainId, input.cursor),
                (job) => job.jobId,
            ),
        )();
    }

    collections(
        chainId: number,
        _epoch: string,
        input: BiddingPolicyPageInput,
    ): BiddingPolicyPage<CanonicalBiddingCollection> {
        return db.raw.transaction(() =>
            boundedPage(
                biddingDeclaration(chainId, input),
                readEnabledCollections(chainId, Number(input.cursor ?? 0)),
                (collection) => String(collection.collectionId),
            ),
        )();
    }

    /** Read the selected collection and its effective status in one snapshot for bid-book display. */
    collectionAuthorization(
        chainId: number,
        epoch: string,
        collectionId: number,
    ) {
        return db.raw.transaction(() => {
            const declaration = biddingDeclaration(chainId);
            const [collection] = readEnabledCollections(
                chainId,
                collectionId - 1,
                collectionId,
            );
            return {
                collection,
                requestedRevision: declaration.requestedRevision,
                effectiveRevision: effectiveRevision(declaration, epoch),
            };
        })();
    }

    leases(
        chainId: number,
        _epoch: string,
        input: BiddingLeasePageInput,
    ): BiddingPolicyPage<UnresolvedSigningLease> {
        return db.raw.transaction(() => {
            const policy = biddingDeclaration(chainId);
            const maker = input.makerAddress?.toLowerCase();
            const rows = db
                .prepare<
                    [number, string, ...string[]]
                >("SELECT * FROM bidding_signature_leases WHERE " + UNRESOLVED + " AND lease_id>?" + (maker === undefined ? "" : " AND maker_address=?") + " ORDER BY lease_id")
                .iterate(
                    chainId,
                    input.cursor ?? "",
                    ...(maker === undefined ? [] : [maker]),
                ) as IterableIterator<LeaseRow>;
            return boundedPage(
                policy,
                unresolvedLeases(rows),
                (lease) => lease.leaseId,
                RUNTIME_SECURITY.limits.biddingLeasePageItems,
            );
        })();
    }

    acquire(
        chainId: number,
        epoch: string,
        input: AcquireSigningLeaseInput,
    ): SigningLease {
        return db.writeTransaction(() => {
            const previous = this.lease(input.leaseId);
            if (previous) {
                if (
                    previous.chain_id !== chainId ||
                    previous.epoch !== epoch ||
                    previous.job_id !== input.jobId ||
                    previous.job_revision !== input.jobRevision ||
                    previous.policy_revision !== input.policyRevision ||
                    previous.content_digest !== input.contentDigest ||
                    previous.order_digest !== input.orderDigest ||
                    previous.maker_address !==
                        input.makerAddress.toLowerCase() ||
                    previous.order_hash !== input.orderHash.toLowerCase() ||
                    previous.expires_at !== input.expiresAt ||
                    previous.outcome !== outcome.active
                )
                    throw new BiddingPolicyConflictError(
                        "Signing lease cannot be reused",
                    );
                return toLease(previous);
            }
            const policy = biddingDeclaration(chainId);
            const job = readCanonicalJob(chainId, input.jobId);
            if (
                policy.requestedRevision !== input.policyRevision ||
                policy.contentDigest !== input.contentDigest ||
                !job ||
                job.revision !== input.jobRevision ||
                job.status !== TRADING_JOB_STATUS.Enabled
            )
                throw new BiddingPolicyConflictError(
                    "Reload the requested bidding policy before signing",
                );
            if (
                db
                    .prepare<
                        [number, string, string, string]
                    >("SELECT 1 FROM bidding_signature_leases WHERE " + UNRESOLVED_JOB + " LIMIT 1")
                    .get(
                        chainId,
                        outcome.active,
                        outcome.uncertain,
                        input.jobId,
                    )
            )
                throw new BiddingPolicyConflictError(
                    "Previous signing work for this job is unresolved",
                );
            // The requested policy fences stale work immediately. An increase
            // can only take effect after schedule acknowledgement and drainage.
            // Check the same snapshot as the insert, even for an unchanged job.
            if (effectiveRevision(policy, epoch) !== policy.requestedRevision)
                throw new BiddingPolicyConflictError(
                    "The current bidding policy is not effective yet",
                );
            db.prepare<Record<string, string | number>>(
                "INSERT INTO bidding_signature_leases(lease_id,epoch,job_id,job_revision,policy_revision,order_digest,content_digest,chain_id,maker_address,order_hash,expires_at,outcome) VALUES (@leaseId,@epoch,@jobId,@jobRevision,@policyRevision,@orderDigest,@contentDigest,@chainId,@makerAddress,@orderHash,@expiresAt,@outcome)",
            ).run({
                ...input,
                makerAddress: input.makerAddress.toLowerCase(),
                orderHash: input.orderHash.toLowerCase(),
                chainId,
                epoch,
                outcome: outcome.active,
            });
            return toLease(this.lease(input.leaseId)!);
        })();
    }

    complete(
        epoch: string,
        input: CompleteSigningLeaseInput,
    ): CompletedSigningLease {
        return db.writeTransaction(() => {
            const lease = this.lease(input.leaseId);
            if (!lease || lease.epoch !== epoch)
                throw new BiddingPolicyConflictError(
                    "Signing lease does not belong to this runtime",
                );
            if (
                [outcome.expired, outcome.cancelled, outcome.filled].includes(
                    lease.outcome as typeof outcome.expired,
                )
            ) {
                return {
                    ...toLease(lease),
                    outcome: lease.outcome as CompletedSigningLease["outcome"],
                    completedAt: lease.completed_at!,
                };
            }
            const reconciledSubmission =
                lease.outcome === outcome.uncertain &&
                input.outcome === outcome.submitted;
            if (
                lease.outcome !== outcome.active &&
                lease.outcome !== input.outcome &&
                !reconciledSubmission
            )
                throw new BiddingPolicyConflictError(
                    "Completed signing work cannot change outcome",
                );
            const completedAt =
                lease.outcome === input.outcome
                    ? lease.completed_at!
                    : new Date().toISOString();
            if (lease.outcome === outcome.active || reconciledSubmission) {
                // Commit the exact cancellation identity before releasing the
                // lease. Replayed receipts must never resurrect a retired order.
                if (input.outcome === outcome.submitted) {
                    adoptSubmittedOrder(lease, input);
                }
                db.prepare<[string, string, string]>(
                    "UPDATE bidding_signature_leases SET outcome=?,completed_at=? WHERE lease_id=?",
                ).run(input.outcome, completedAt, input.leaseId);
            }
            return { ...toLease(lease), outcome: input.outcome, completedAt };
        })();
    }

    acknowledge(
        chainId: number,
        epoch: string,
        input: AcknowledgeBiddingPolicyInput,
    ): void {
        db.writeTransaction(() => {
            const policy = biddingDeclaration(chainId);
            if (
                policy.requestedRevision !== input.policyRevision ||
                policy.contentDigest !== input.contentDigest
            )
                throw new BiddingPolicyConflictError(
                    "Bidding policy changed before acknowledgement",
                );
            const effective = hasBlockingLease(
                policy,
                epoch,
                input.policyRevision,
            )
                ? effectiveRevision(policy, epoch)
                : input.policyRevision;
            db.prepare<[string, number, number | null, string]>(
                "INSERT INTO bidding_policy_runtime_ack(epoch,revision,effective_revision,content_digest) VALUES (?,?,?,?) ON CONFLICT(epoch) DO UPDATE SET revision=excluded.revision,effective_revision=excluded.effective_revision,content_digest=excluded.content_digest,acknowledged_at=CURRENT_TIMESTAMP",
            ).run(epoch, input.policyRevision, effective, input.contentDigest);
        })();
    }

    /** Current authenticated trading role attests a read at one finalized chain block. */
    reconcile(
        chainId: number,
        input: ReconcileSigningLeaseInput,
    ): CompletedSigningLease {
        return db.writeTransaction(() => {
            const lease = this.lease(input.leaseId);
            if (
                !lease ||
                lease.chain_id !== chainId ||
                input.evidence.chainId !== chainId ||
                lease.maker_address !== input.makerAddress.toLowerCase() ||
                lease.order_hash !== input.orderHash.toLowerCase()
            )
                throw new BiddingPolicyConflictError(
                    "Reconciliation does not match the signing lease",
                );
            const evidence = input.evidence;
            const resolved = signingLeaseResolution(
                { expiresAt: lease.expires_at },
                evidence,
            );
            if (!resolved)
                throw new BiddingPolicyConflictError(
                    "The finalized order is still unresolved",
                );
            if (
                ![outcome.active, outcome.uncertain, resolved].includes(
                    lease.outcome as typeof outcome.active,
                )
            )
                throw new BiddingPolicyConflictError(
                    "Completed signing work cannot change outcome",
                );
            const completedAt =
                lease.outcome === resolved
                    ? lease.completed_at!
                    : new Date().toISOString();
            if (lease.outcome !== resolved)
                db.prepare<[string, string, string, string]>(
                    "UPDATE bidding_signature_leases SET outcome=?,completed_at=?,reconciliation_evidence_json=? WHERE lease_id=?",
                ).run(
                    resolved,
                    completedAt,
                    JSON.stringify(evidence),
                    input.leaseId,
                );
            return { ...toLease(lease), outcome: resolved, completedAt };
        })();
    }

    private lease(id: string): LeaseRow | undefined {
        return db
            .prepare<
                [string]
            >("SELECT * FROM bidding_signature_leases WHERE lease_id=?")
            .get(id) as LeaseRow | undefined;
    }
}

function adoptSubmittedOrder(
    lease: LeaseRow,
    receipt: Extract<
        CompleteSigningLeaseInput,
        { outcome: typeof outcome.submitted }
    >,
): void {
    // Trading may have persisted richer state or completed a cancellation
    // during a transport outage. A delayed receipt cannot roll either back.
    if (
        db
            .prepare<
                [string, string, string]
            >("SELECT 1 FROM trading_bidding_job_runtime_state WHERE job_id=? AND active_order_id=? COLLATE NOCASE " + "UNION ALL SELECT 1 FROM trading_bidding_order_cancellations WHERE order_id=? LIMIT 1")
            .get(lease.job_id, lease.order_hash, lease.order_hash)
    )
        return;
    const persist = createBiddingJobRuntimeStateWriter();
    persist({
        jobId: lease.job_id,
        jobRevision: lease.job_revision,
        activeOrderId: lease.order_hash,
        activeProtocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        activeOrderPlacedAt: receipt.placedAt,
        activeOrderVerifiedAt: receipt.placedAt,
        activeExpirationTimeMs: lease.expires_at * 1000,
        currentPriceWei: receipt.unitPriceWei,
        bidPosition: null,
        bidConstraints: [],
        competitorPriceWei: null,
        lastRunAt: receipt.placedAt,
        lastError: null,
    });
}

function* unresolvedLeases(
    rows: Iterable<LeaseRow>,
): Generator<UnresolvedSigningLease> {
    for (const row of rows) {
        if (row.outcome !== outcome.active && row.outcome !== outcome.uncertain)
            throw new BiddingPolicyConflictError(
                "Unexpected signing lease outcome",
            );
        yield { ...toLease(row), outcome: row.outcome };
    }
}

function effectiveRevision(
    policy: PolicyDeclaration,
    epoch: string,
): number | null {
    const ack = db
        .prepare<
            [string]
        >("SELECT revision,effective_revision,content_digest FROM bidding_policy_runtime_ack WHERE epoch=?")
        .get(epoch) as
        | {
              revision: number;
              effective_revision: number | null;
              content_digest: string;
          }
        | undefined;
    if (
        !ack ||
        (ack.revision === policy.requestedRevision &&
            ack.content_digest !== policy.contentDigest)
    )
        return null;
    return hasBlockingLease(policy, epoch, ack.revision)
        ? ack.effective_revision
        : ack.revision;
}

function hasBlockingLease(
    policy: PolicyDeclaration,
    epoch: string,
    revision: number,
): boolean {
    return Boolean(
        db
            .prepare<
                [number, string, string, number, string]
            >("SELECT 1 FROM bidding_signature_leases WHERE " + UNRESOLVED + " AND (outcome=? OR epoch<>? OR policy_revision<? OR content_digest<>?) LIMIT 1")
            .get(
                policy.chain.chainId,
                outcome.uncertain,
                epoch,
                revision,
                policy.contentDigest,
            ),
    );
}

function toLease(row: LeaseRow): SigningLease {
    return {
        leaseId: row.lease_id,
        epoch: row.epoch,
        jobId: row.job_id,
        jobRevision: row.job_revision,
        policyRevision: row.policy_revision,
        contentDigest: row.content_digest,
        orderDigest: row.order_digest,
        makerAddress: row.maker_address,
        orderHash: row.order_hash,
        expiresAt: row.expires_at,
    };
}
