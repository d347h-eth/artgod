import {
    BiddingPolicyConflictError,
    type BiddingPolicySummary,
    type BiddingPolicyJob,
    type BiddingPolicyPage,
    type BiddingPolicyPageInput,
    type BiddingLeasePageInput,
    type CanonicalBiddingJob,
    type CanonicalBiddingCollection,
    type UnresolvedSigningLease,
    type AcquireSigningLeaseInput,
    type SigningLease,
    type CompletedSigningLease,
    type CompleteSigningLeaseInput,
    type AcknowledgeBiddingPolicyInput,
    type ReconcileSigningLeaseInput,
} from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";

export interface CanonicalBiddingPolicyPort {
    summary(
        chainId: number,
        epoch: string,
        jobId?: string,
    ): BiddingPolicySummary;
    job(chainId: number, epoch: string, jobId: string): BiddingPolicyJob;
    /** Check the pin and read the page in the same database snapshot. */
    jobs(
        chainId: number,
        epoch: string,
        input: BiddingPolicyPageInput,
    ): BiddingPolicyPage<CanonicalBiddingJob>;
    collections(
        chainId: number,
        epoch: string,
        input: BiddingPolicyPageInput,
    ): BiddingPolicyPage<CanonicalBiddingCollection>;
    leases(
        chainId: number,
        epoch: string,
        input: BiddingLeasePageInput,
    ): BiddingPolicyPage<UnresolvedSigningLease>;
    acquire(
        chainId: number,
        epoch: string,
        input: AcquireSigningLeaseInput,
    ): SigningLease;
    complete(
        epoch: string,
        input: CompleteSigningLeaseInput,
    ): CompletedSigningLease;
    reconcile(
        chainId: number,
        input: ReconcileSigningLeaseInput,
    ): CompletedSigningLease;
    acknowledge(
        chainId: number,
        epoch: string,
        input: AcknowledgeBiddingPolicyInput,
    ): void;
}

/** Runtime service policy is separate from human sessions and contains no wallet secrets. */
export class CanonicalBiddingPolicyUseCase {
    constructor(
        private readonly policy: CanonicalBiddingPolicyPort,
        private readonly chainId: number,
        private readonly epoch: string,
    ) {}
    summary(jobId?: string): BiddingPolicySummary {
        if (jobId !== undefined && !validId(jobId))
            throw new BiddingPolicyConflictError(
                "Invalid bidding job identifier",
            );
        return this.policy.summary(this.chainId, this.epoch, jobId);
    }
    job(jobId: string): BiddingPolicyJob {
        if (!validId(jobId))
            throw new BiddingPolicyConflictError(
                "Invalid bidding job identifier",
            );
        return this.policy.job(this.chainId, this.epoch, jobId);
    }
    jobs(
        input: BiddingPolicyPageInput,
    ): BiddingPolicyPage<CanonicalBiddingJob> {
        validatePolicyPage(input);
        return this.policy.jobs(this.chainId, this.epoch, input);
    }
    collections(
        input: BiddingPolicyPageInput,
    ): BiddingPolicyPage<CanonicalBiddingCollection> {
        validatePolicyPage(input);
        if (
            input.cursor !== undefined &&
            (!positive(Number(input.cursor)) ||
                String(Number(input.cursor)) !== input.cursor)
        )
            throw new BiddingPolicyConflictError("Invalid collection cursor");
        return this.policy.collections(this.chainId, this.epoch, input);
    }
    leases(
        input: BiddingLeasePageInput,
    ): BiddingPolicyPage<UnresolvedSigningLease> {
        if (
            (input.cursor !== undefined && !validId(input.cursor)) ||
            (input.makerAddress !== undefined &&
                !/^0x[a-fA-F0-9]{40}$/.test(input.makerAddress))
        )
            throw new BiddingPolicyConflictError("Invalid signing lease query");
        return this.policy.leases(this.chainId, this.epoch, input);
    }
    acquire(input: AcquireSigningLeaseInput): SigningLease {
        if (
            !input ||
            !validId(input.leaseId) ||
            !validId(input.jobId) ||
            !positive(input.jobRevision) ||
            !positive(input.policyRevision) ||
            !/^[a-f0-9]{64}$/.test(input.contentDigest) ||
            !/^(0x)?[a-fA-F0-9]{64}$/.test(input.orderDigest) ||
            !/^0x[a-fA-F0-9]{40}$/.test(input.makerAddress) ||
            !/^0x[a-fA-F0-9]{64}$/.test(input.orderHash) ||
            !positive(input.expiresAt) ||
            !Number.isSafeInteger(input.expiresAt * 1000)
        )
            throw new BiddingPolicyConflictError(
                "Invalid signing admission request",
            );
        return this.policy.acquire(this.chainId, this.epoch, input);
    }
    complete(input: CompleteSigningLeaseInput): CompletedSigningLease {
        const outcomes = RUNTIME_SECURITY.signingLeaseOutcomes;
        if (
            !input ||
            !validId(input.leaseId) ||
            ![
                outcomes.submitted,
                outcomes.rejectedBeforeSign,
                outcomes.uncertain,
            ].includes(input.outcome)
        )
            throw new BiddingPolicyConflictError("Invalid signing completion");
        if (
            input.outcome === outcomes.submitted &&
            (typeof input.unitPriceWei !== "string" ||
                !/^[1-9][0-9]{0,77}$/.test(input.unitPriceWei) ||
                typeof input.placedAt !== "string" ||
                !Number.isFinite(Date.parse(input.placedAt)) ||
                new Date(input.placedAt).toISOString() !== input.placedAt)
        )
            throw new BiddingPolicyConflictError(
                "Invalid submitted order details",
            );
        return this.policy.complete(this.epoch, input);
    }
    acknowledge(input: AcknowledgeBiddingPolicyInput): void {
        if (
            !input ||
            !Number.isSafeInteger(input.policyRevision) ||
            input.policyRevision < 0 ||
            !/^[a-f0-9]{64}$/.test(input.contentDigest)
        )
            throw new BiddingPolicyConflictError(
                "Invalid policy acknowledgement",
            );
        this.policy.acknowledge(this.chainId, this.epoch, input);
    }
    reconcile(input: ReconcileSigningLeaseInput): CompletedSigningLease {
        const evidence = input?.evidence;
        if (
            !input ||
            !validId(input.leaseId) ||
            !/^0x[a-fA-F0-9]{40}$/.test(input.makerAddress) ||
            !/^0x[a-fA-F0-9]{64}$/.test(input.orderHash) ||
            !evidence ||
            evidence.chainId !== this.chainId ||
            !/^(0|[1-9][0-9]*)$/.test(evidence.blockNumber) ||
            !/^0x[a-fA-F0-9]{64}$/.test(evidence.blockHash) ||
            !positive(evidence.blockTimestamp) ||
            typeof evidence.isCancelled !== "boolean" ||
            !/^(0|[1-9][0-9]*)$/.test(evidence.totalFilled) ||
            !/^(0|[1-9][0-9]*)$/.test(evidence.totalSize)
        )
            throw new BiddingPolicyConflictError(
                "Invalid finalized signing reconciliation evidence",
            );
        return this.policy.reconcile(this.chainId, input);
    }
}

function validatePolicyPage(input: BiddingPolicyPageInput): void {
    if (
        !Number.isSafeInteger(input.requestedRevision) ||
        input.requestedRevision < 0 ||
        !/^[a-f0-9]{64}$/.test(input.contentDigest) ||
        (input.cursor !== undefined && !validId(input.cursor))
    )
        throw new BiddingPolicyConflictError("Invalid bidding policy page");
}

function validId(value: unknown): value is string {
    return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
function positive(value: unknown): value is number {
    return (
        typeof value === "number" && Number.isSafeInteger(value) && value > 0
    );
}
