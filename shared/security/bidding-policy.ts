import type {
    TradingJobStatus,
    TradingJobTargetKind,
    TradingTraitCriterion,
    TradingCompetitionPresetVersion,
} from "../types/trading.js";
import { RUNTIME_SECURITY } from "./runtime-contract.js";
import type { CollectionTokenScopeSummary } from "../types/browse.js";

export type CanonicalBiddingJob = {
    jobId: string;
    revision: number;
    acceptedOperationId: string;
    status: TradingJobStatus;
    collectionId: number;
    contractAddress: string;
    openseaSlug: string;
    /** The immutable version selected by this accepted job; inventory edits do not retarget it. */
    competitionPreset: TradingCompetitionPresetVersion | null;
    target: {
        targetKind: TradingJobTargetKind;
        tokenId: string | null;
        quantity: number;
        targetTraits: TradingTraitCriterion[];
        competitorTraits: TradingTraitCriterion[];
    };
    config: { floorWei: string; ceilingWei: string; deltaWei: string };
};

export type CanonicalBiddingCollection = {
    collectionId: number;
    name: string;
    slug: string;
    contractAddress: string;
    openseaSlug: string;
    tokenScope: CollectionTokenScopeSummary;
    maxUnitBidWei: string;
    maxQuantity: number;
};

export type SigningLeaseOutcome = Exclude<
    (typeof RUNTIME_SECURITY.signingLeaseOutcomes)[keyof typeof RUNTIME_SECURITY.signingLeaseOutcomes],
    typeof RUNTIME_SECURITY.signingLeaseOutcomes.active
>;
export type AcquireSigningLeaseInput = {
    leaseId: string;
    jobId: string;
    jobRevision: number;
    policyRevision: number;
    contentDigest: string;
    orderDigest: string;
    makerAddress: string;
    orderHash: string;
    expiresAt: number;
};
export type SigningLease = AcquireSigningLeaseInput & { epoch: string };
export type CompletedSigningLease = SigningLease & {
    outcome: SigningLeaseOutcome;
    completedAt: string;
};
/** The lease owns job, hash and expiry. The validated SDK receipt adds the
 * actual unit price and the instant the marketplace confirmed placement. */
export type CompleteSigningLeaseInput = { leaseId: string } & (
    | {
          outcome: typeof RUNTIME_SECURITY.signingLeaseOutcomes.submitted;
          unitPriceWei: string;
          placedAt: string;
      }
    | {
          outcome:
              | typeof RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign
              | typeof RUNTIME_SECURITY.signingLeaseOutcomes.uncertain;
      }
);
export type SigningLeaseChainEvidence = {
    chainId: number;
    blockNumber: string;
    blockHash: string;
    blockTimestamp: number;
    isCancelled: boolean;
    totalFilled: string;
    totalSize: string;
};
export function signingLeaseResolution(
    lease: Pick<SigningLease, "expiresAt">,
    evidence: SigningLeaseChainEvidence,
):
    | typeof RUNTIME_SECURITY.signingLeaseOutcomes.expired
    | typeof RUNTIME_SECURITY.signingLeaseOutcomes.cancelled
    | typeof RUNTIME_SECURITY.signingLeaseOutcomes.filled
    | null {
    if (
        !Number.isSafeInteger(lease.expiresAt) ||
        lease.expiresAt <= 0 ||
        !Number.isSafeInteger(evidence.blockTimestamp) ||
        evidence.blockTimestamp <= 0 ||
        !Number.isSafeInteger(evidence.chainId) ||
        evidence.chainId <= 0 ||
        !/^(0|[1-9][0-9]{0,77})$/.test(evidence.blockNumber) ||
        !/^0x[a-fA-F0-9]{64}$/.test(evidence.blockHash) ||
        typeof evidence.isCancelled !== "boolean" ||
        !/^(0|[1-9][0-9]{0,77})$/.test(evidence.totalFilled) ||
        !/^(0|[1-9][0-9]{0,77})$/.test(evidence.totalSize)
    )
        return null;
    const outcomes = RUNTIME_SECURITY.signingLeaseOutcomes;
    if (evidence.blockTimestamp >= lease.expiresAt) return outcomes.expired;
    if (evidence.isCancelled) return outcomes.cancelled;
    return BigInt(evidence.totalSize) > 0n &&
        BigInt(evidence.totalFilled) >= BigInt(evidence.totalSize)
        ? outcomes.filled
        : null;
}
export type ReconcileSigningLeaseInput = {
    leaseId: string;
    makerAddress: string;
    orderHash: string;
    evidence: SigningLeaseChainEvidence;
};
export type AcknowledgeBiddingPolicyInput = {
    policyRevision: number;
    contentDigest: string;
};

export type BiddingPolicyVersion = {
    requestedRevision: number;
    contentDigest: string;
};

export type UnresolvedSigningLease = SigningLease & {
    outcome:
        | typeof RUNTIME_SECURITY.signingLeaseOutcomes.active
        | typeof RUNTIME_SECURITY.signingLeaseOutcomes.uncertain;
};

type BiddingPolicyStatus = BiddingPolicyVersion & {
    chain: { chainId: number; name: string };
    effectiveRevision: number | null;
    legacyJobCount: number;
    invalidatedJobCount: number;
};

/** Native display model, assembled from bounded reads of a single policy version. */
export type CanonicalBiddingPolicy = BiddingPolicyStatus & {
    collections: CanonicalBiddingCollection[];
    jobs: CanonicalBiddingJob[];
    unresolvedLeases: UnresolvedSigningLease[];
};

/** Browser status may scope the outstanding count to the selected job. */
export type BiddingPolicySummary = BiddingPolicyStatus & {
    enabledJobCount: number;
    collectionCount: number;
    unresolvedLeaseCount: number;
};

export type BiddingPolicyJob = BiddingPolicyVersion & {
    chain: BiddingPolicyStatus["chain"];
    job: CanonicalBiddingJob | null;
};

/** Job and collection traversal must restart if any policy input changes. */
export type BiddingPolicyPageInput = BiddingPolicyVersion & { cursor?: string };

/** Pending submissions change independently while the bot reconciles them. */
export type BiddingLeasePageInput = { cursor?: string; makerAddress?: string };

export type BiddingPolicyPage<T> = BiddingPolicyVersion & {
    items: T[];
    nextCursor: string | null;
};

export class BiddingPolicyConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BiddingPolicyConflictError";
    }
}
