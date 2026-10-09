import { createHash } from "node:crypto";
import { db } from "@artgod/shared/database";
import { mapCollectionTokenScope } from "@artgod/shared/read-models/collections";
import {
    BIDDING_COMPETITION_PRESET_SQL,
    mapBiddingCompetitionPresetRow,
    type BiddingCompetitionPresetRow,
} from "@artgod/shared/database/bidding-competition-presets";
import {
    TRADING_BOT_KIND,
    TRADING_JOB_STATUS,
    type TradingJobStatus,
    type TradingJobTargetKind,
    type TradingTraitCriterion,
} from "@artgod/shared/types";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    BiddingPolicyConflictError,
    signingLeaseResolution,
    type CanonicalBiddingPolicy,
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

const outcome = RUNTIME_SECURITY.signingLeaseOutcomes;
type JobRow = BiddingCompetitionPresetRow & {
    job_id: string;
    revision: number;
    status: TradingJobStatus;
    collection_id: number;
    address: string;
    slug: string;
    opensea_slug: string | null;
    token_scope_kind: string;
    scope_start_token_id: string | null;
    scope_total_supply: number | null;
    scope_token_count: number | null;
    target_kind: TradingJobTargetKind;
    token_id: string | null;
    quantity: number | null;
    target_traits_json: string | null;
    competitor_traits_json: string | null;
    floor_wei: string;
    ceiling_wei: string;
    delta_wei: string;
    accepted_operation_id: string | null;
    accepted_contract_address: string | null;
    accepted_opensea_slug: string | null;
};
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

const CANONICAL_JOBS_SELECT =
    "SELECT " +
    BIDDING_COMPETITION_PRESET_SQL.fields +
    "j.job_id,j.revision,j.status,j.collection_id,j.target_kind,j.token_id," +
    "c.address,c.slug,c.opensea_slug,c.token_scope_kind,c.scope_start_token_id,c.scope_total_supply,scope_counts.scope_token_count," +
    "s.quantity,s.target_traits_json,s.competitor_traits_json,s.floor_wei,s.ceiling_wei,s.delta_wei," +
    "a.accepted_operation_id,a.contract_address AS accepted_contract_address,a.opensea_slug AS accepted_opensea_slug " +
    "FROM trading_jobs j JOIN trading_bidding_job_specs s ON s.job_id=j.job_id " +
    BIDDING_COMPETITION_PRESET_SQL.joins +
    "JOIN collections c ON c.collection_id=j.collection_id " +
    "LEFT JOIN (SELECT chain_id,collection_id,COUNT(*) AS scope_token_count " +
    "FROM collection_scope_tokens GROUP BY chain_id,collection_id) scope_counts " +
    "ON scope_counts.chain_id=c.chain_id AND scope_counts.collection_id=c.collection_id " +
    "LEFT JOIN bidding_job_authorizations a ON a.job_id=j.job_id AND a.job_revision=j.revision " +
    "WHERE j.chain_id=? AND j.bot_kind=? ORDER BY j.job_id";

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
        >("SELECT c.address,c.opensea_slug FROM trading_jobs j JOIN collections c ON c.collection_id=j.collection_id WHERE j.job_id=?")
        .get(jobId) as { address: string; opensea_slug: string | null };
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
}

export class SqliteBiddingPolicy implements CanonicalBiddingPolicyPort {
    snapshot(chainId: number, epoch: string): CanonicalBiddingPolicy {
        return db.raw.transaction(() =>
            this.snapshotInTransaction(chainId, epoch),
        )();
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
            const policy = this.snapshotInTransaction(chainId, epoch);
            const job = policy.jobs.find(
                (candidate) => candidate.jobId === input.jobId,
            );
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
                policy.unresolvedLeases.some(
                    (lease) => lease.jobId === input.jobId,
                )
            )
                throw new BiddingPolicyConflictError(
                    "Previous signing work for this job is unresolved",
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
            if (lease.outcome === outcome.active || reconciledSubmission)
                db.prepare<[string, string, string]>(
                    "UPDATE bidding_signature_leases SET outcome=?,completed_at=? WHERE lease_id=?",
                ).run(input.outcome, completedAt, input.leaseId);
            return { ...toLease(lease), outcome: input.outcome, completedAt };
        })();
    }

    acknowledge(
        chainId: number,
        epoch: string,
        input: AcknowledgeBiddingPolicyInput,
    ): void {
        db.writeTransaction(() => {
            const policy = this.snapshotInTransaction(chainId, epoch);
            if (
                policy.requestedRevision !== input.policyRevision ||
                policy.contentDigest !== input.contentDigest
            )
                throw new BiddingPolicyConflictError(
                    "Bidding policy changed before acknowledgement",
                );
            const blocked = policy.unresolvedLeases.some(
                (lease) =>
                    lease.outcome === outcome.uncertain ||
                    lease.epoch !== epoch ||
                    lease.policyRevision < input.policyRevision ||
                    lease.contentDigest !== input.contentDigest,
            );
            const effective = blocked
                ? policy.effectiveRevision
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

    private snapshotInTransaction(
        chainId: number,
        epoch: string,
    ): CanonicalBiddingPolicy {
        const chain = db
            .prepare<
                [number]
            >("SELECT name FROM chains WHERE type='evm' AND public_chain_id=?")
            .get(chainId) as { name: string } | undefined;
        if (!chain)
            throw new BiddingPolicyConflictError(
                "Configured bidding chain is unavailable",
            );
        const requestedRevision = (
            db
                .prepare<
                    []
                >("SELECT COALESCE(MAX(revision),0) AS revision FROM bidding_policy_revisions")
                .get() as { revision: number }
        ).revision;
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
        const jobs: CanonicalBiddingJob[] = [];
        const collections = new Map<number, CanonicalBiddingCollection>();
        let legacyJobCount = 0;
        let invalidatedJobCount = 0;
        const rows = db
            .prepare<[number, string]>(CANONICAL_JOBS_SELECT)
            .iterate(
                chainId,
                TRADING_BOT_KIND.Bidding,
            ) as IterableIterator<JobRow>;
        for (const row of rows) {
            if (!row.accepted_operation_id) {
                if (row.status === TRADING_JOB_STATUS.Enabled) legacyJobCount++;
                continue;
            }
            if (
                row.accepted_contract_address !== row.address.toLowerCase() ||
                row.accepted_opensea_slug !== row.opensea_slug
            ) {
                if (row.status === TRADING_JOB_STATUS.Enabled)
                    invalidatedJobCount++;
                continue;
            }
            if (!row.opensea_slug || !/^0x[a-fA-F0-9]{40}$/.test(row.address))
                throw new BiddingPolicyConflictError(
                    "Accepted bidding job has incomplete canonical collection identity",
                );
            const job: CanonicalBiddingJob = {
                jobId: row.job_id,
                revision: row.revision,
                acceptedOperationId: row.accepted_operation_id,
                status: row.status,
                collectionId: row.collection_id,
                contractAddress: row.address.toLowerCase(),
                openseaSlug: row.opensea_slug,
                competitionPreset: mapBiddingCompetitionPresetRow(
                    row,
                    { chainId, collectionId: row.collection_id },
                    parseTraits(row.target_traits_json),
                ),
                target: {
                    targetKind: row.target_kind,
                    tokenId: row.token_id,
                    quantity: row.quantity ?? 1,
                    targetTraits: parseTraits(row.target_traits_json),
                    competitorTraits: parseTraits(row.competitor_traits_json),
                },
                config: {
                    floorWei: row.floor_wei,
                    ceilingWei: row.ceiling_wei,
                    deltaWei: row.delta_wei,
                },
            };
            jobs.push(job);
            if (row.status !== TRADING_JOB_STATUS.Enabled) continue;
            const existing = collections.get(row.collection_id);
            if (existing) {
                if (
                    BigInt(job.config.ceilingWei) >
                    BigInt(existing.maxUnitBidWei)
                )
                    existing.maxUnitBidWei = job.config.ceilingWei;
                existing.maxQuantity = Math.max(
                    existing.maxQuantity,
                    job.target.quantity,
                );
            } else
                collections.set(row.collection_id, {
                    collectionId: row.collection_id,
                    name: row.slug,
                    slug: row.slug,
                    contractAddress: job.contractAddress,
                    openseaSlug: job.openseaSlug,
                    tokenScope: mapCollectionTokenScope(row),
                    maxUnitBidWei: job.config.ceilingWei,
                    maxQuantity: job.target.quantity,
                });
        }
        const desired = {
            chain: { chainId, name: chain.name },
            requestedRevision,
            collections: [...collections.values()].sort(
                (a, b) => a.collectionId - b.collectionId,
            ),
            jobs,
            legacyJobCount,
            invalidatedJobCount,
        };
        const unresolved = db
            .prepare<
                [string, string]
            >("SELECT * FROM bidding_signature_leases WHERE outcome IN (?,?) ORDER BY created_at,lease_id")
            .iterate(
                outcome.active,
                outcome.uncertain,
            ) as IterableIterator<LeaseRow>;
        const unresolvedLeases: CanonicalBiddingPolicy["unresolvedLeases"] = [];
        for (const row of unresolved)
            unresolvedLeases.push({
                ...toLease(row),
                outcome: row.outcome as
                    | typeof outcome.active
                    | typeof outcome.uncertain,
            });
        const contentDigest = createHash("sha256")
            .update(JSON.stringify(desired))
            .digest("hex");
        const blocked = unresolvedLeases.some(
            (lease) =>
                lease.outcome === outcome.uncertain ||
                lease.epoch !== epoch ||
                lease.policyRevision < (ack?.revision ?? 0) ||
                lease.contentDigest !== contentDigest,
        );
        const effectiveRevision = ack
            ? ack.revision === requestedRevision &&
              ack.content_digest !== contentDigest
                ? null
                : blocked
                  ? ack.effective_revision
                  : ack.revision
            : null;
        return {
            ...desired,
            effectiveRevision,
            contentDigest,
            unresolvedLeases,
        };
    }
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
function parseTraits(value: string | null): TradingTraitCriterion[] {
    return value ? (JSON.parse(value) as TradingTraitCriterion[]) : [];
}
