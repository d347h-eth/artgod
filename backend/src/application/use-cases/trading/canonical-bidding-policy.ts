import {
    BiddingPolicyConflictError,
    type CanonicalBiddingPolicy,
    type AcquireSigningLeaseInput,
    type SigningLease,
    type CompletedSigningLease,
    type CompleteSigningLeaseInput,
    type AcknowledgeBiddingPolicyInput,
    type ReconcileSigningLeaseInput,
} from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";

export interface CanonicalBiddingPolicyPort {
    snapshot(chainId: number, epoch: string): CanonicalBiddingPolicy;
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
    snapshot(): CanonicalBiddingPolicy {
        return this.policy.snapshot(this.chainId, this.epoch);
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
            !positive(input.expiresAt)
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

function validId(value: unknown): value is string {
    return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
function positive(value: unknown): value is number {
    return (
        typeof value === "number" && Number.isSafeInteger(value) && value > 0
    );
}
