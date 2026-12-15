import type {
    BiddingPolicyJob,
    BiddingPolicyVersion,
    CanonicalBiddingJob,
} from "@artgod/shared/security/bidding-policy";
import {
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
} from "@artgod/shared/types";
import {
    BiddingMandate,
    BiddingMandateViolationError,
    type BiddingStartPolicy,
} from "./bidding-mandate.js";
import { BIDDER_TARGET_TYPE, type BidderJob } from "./market/strategy/job.js";
import { normalizeExtraCompetitionTraits } from "@artgod/shared/trading/trait-competition";

/** Startup and synchronization need only the identity of each enabled job.
 * The signer separately retrieves the full current job, including its limits. */
export type CanonicalBiddingJobIdentity = Pick<
    CanonicalBiddingJob,
    | "jobId"
    | "revision"
    | "acceptedOperationId"
    | "status"
    | "collectionId"
    | "contractAddress"
    | "openseaSlug"
>;

export type CanonicalBiddingWorkload = BiddingPolicyVersion & {
    chain: BiddingPolicyJob["chain"];
    jobs: ReadonlyMap<string, CanonicalBiddingJobIdentity>;
};

/** Admit work by accepted revision and identity before decoding or fetching market data. */
export function canonicalBiddingJobIdentityMatches(
    canonical: CanonicalBiddingJobIdentity | null | undefined,
    proposed: Pick<
        BidderJob,
        "id" | "revision" | "collectionId" | "collectionAddress"
    > & { collectionSlug: string | null },
): boolean {
    return (
        !!canonical &&
        canonical.status === TRADING_JOB_STATUS.Enabled &&
        !!canonical.acceptedOperationId &&
        canonical.jobId === proposed.id &&
        canonical.revision === proposed.revision &&
        canonical.collectionId === proposed.collectionId &&
        canonical.contractAddress.toLowerCase() ===
            proposed.collectionAddress.toLowerCase() &&
        canonical.openseaSlug === proposed.collectionSlug
    );
}

/** Count and identity equality also catch paused or archived jobs still scheduled. */
export function canonicalBiddingWorkloadMatches(
    policy: CanonicalBiddingWorkload,
    schedule: {
        readonly jobCount: number;
        getJob(jobId: string): BidderJob | undefined;
    },
): boolean {
    if (schedule.jobCount !== policy.jobs.size) return false;
    for (const job of policy.jobs.values()) {
        const applied = schedule.getJob(job.jobId);
        if (!applied || !canonicalBiddingJobIdentityMatches(job, applied))
            return false;
    }
    return true;
}

/** The accepted job, including target and strategy, owns the final offer's authority. */
export function assertCanonicalBiddingOffer(
    policy: BiddingPolicyJob,
    chainId: number,
    startPolicy: BiddingStartPolicy,
    proposed: BidderJob,
    totalAmountWei: bigint,
): void {
    const job = policy.job;
    if (
        policy.chain.chainId !== chainId ||
        !job ||
        !canonicalBiddingJobIdentityMatches(job, proposed)
    ) {
        throw new BiddingMandateViolationError(
            "Offer requires an enabled job accepted from connected Userland",
        );
    }
    if (
        proposed.network !== "eth" ||
        job.config.floorWei !== proposed.config.floor.toString() ||
        job.config.ceilingWei !== proposed.config.ceiling.toString() ||
        job.config.deltaWei !== proposed.config.delta.toString() ||
        !sameTraits(
            normalizeExtraCompetitionTraits(
                job.competitionPreset?.extraCompetitionTraits ?? [],
            ),
            normalizeExtraCompetitionTraits(
                proposed.config.extraCompetitionTraits ?? [],
            ),
        ) ||
        !targetMatches(job, proposed)
    ) {
        throw new BiddingMandateViolationError(
            "Bidding job changed; reload its current revision before signing",
        );
    }
    // Reuse the existing quantity, identity and unit-price checks with the current job's limits.
    // Global allowance, fee, nonce and SignedZone trust remain native startup authority.
    BiddingMandate.parse(
        {
            chainId,
            startPolicy: startPolicy.snapshot(),
            collections: [
                {
                    collectionId: job.collectionId,
                    artgodSlug: job.openseaSlug,
                    contractAddress: job.contractAddress,
                    openseaSlug: job.openseaSlug,
                    maxUnitBidWei: job.config.ceilingWei,
                    maxQuantity:
                        job.target.targetKind === TRADING_JOB_TARGET_KIND.Token
                            ? 1
                            : job.target.quantity,
                },
            ],
        },
        chainId,
    ).assertOfferAuthorized(proposed, totalAmountWei);
}

function targetMatches(
    canonical: CanonicalBiddingJob,
    proposed: BidderJob,
): boolean {
    const target = proposed.target;
    const expected = canonical.target;
    if (target.type === BIDDER_TARGET_TYPE.Token) {
        return (
            expected.targetKind === TRADING_JOB_TARGET_KIND.Token &&
            expected.tokenId === target.tokenId
        );
    }
    if (expected.quantity !== target.quantity) return false;
    if (target.type === BIDDER_TARGET_TYPE.Collection) {
        return (
            expected.targetKind === TRADING_JOB_TARGET_KIND.Collection &&
            sameTraits(expected.targetTraits, target.traits ?? [])
        );
    }
    return (
        expected.targetKind === TRADING_JOB_TARGET_KIND.CompetitiveTrait &&
        sameTraits(expected.targetTraits, [target.targetTrait]) &&
        sameTraits(expected.competitorTraits, target.competitorTraits)
    );
}

function sameTraits(
    left: ReadonlyArray<{ type: string; value?: string }>,
    right: ReadonlyArray<{ type: string; value?: string }>,
): boolean {
    const canonicalize = (
        traits: ReadonlyArray<{ type: string; value?: string }>,
    ) =>
        traits
            .map(({ type, value }) => JSON.stringify([type, value ?? null]))
            .sort();
    return (
        JSON.stringify(canonicalize(left)) ===
        JSON.stringify(canonicalize(right))
    );
}
