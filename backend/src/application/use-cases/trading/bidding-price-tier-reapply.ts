import { formatEther } from "viem";
import type {
    PersistedBiddingJobRecord,
    PersistedBiddingPriceTierRecord,
    TradingBiddingJobPricingSource,
} from "@artgod/shared/types";
import { resolveTierJobPricing } from "./bidding-job-pricing.js";
import {
    mapResolvedBiddingPriceTierToView,
    resolveBiddingPriceTierGraph,
    type BiddingPriceTierView,
} from "./bidding-price-tiers.js";
import { mapPersistedBiddingJobToView, type BiddingJobView } from "./types.js";

export type BiddingPriceTierReapplyPricePreview = {
    floorEth: string;
    ceilingEth: string;
    deltaEth: string;
    pricingSource: TradingBiddingJobPricingSource | null;
};

export type BiddingPriceTierReapplyJobPreview = {
    job: BiddingJobView;
    before: BiddingPriceTierReapplyPricePreview;
    after: BiddingPriceTierReapplyPricePreview;
    changed: boolean;
};

export type BiddingPriceTierReapplyJobPlan =
    BiddingPriceTierReapplyJobPreview & {
        persistedJob: PersistedBiddingJobRecord;
        afterWei: ReturnType<typeof resolveTierJobPricing>;
    };

export type BiddingPriceTierReapplyPlan = {
    tier: BiddingPriceTierView;
    jobs: BiddingPriceTierReapplyJobPlan[];
};

// Builds the backend-owned staged tier reapply diff for all active jobs linked to one tier.
export function buildBiddingPriceTierReapplyPlan(params: {
    tierId: string;
    jobs: PersistedBiddingJobRecord[];
    tiers: PersistedBiddingPriceTierRecord[];
}): BiddingPriceTierReapplyPlan {
    const resolvedTier = resolveBiddingPriceTierGraph(params.tiers).find(
        (tier) => tier.tierId === params.tierId,
    );
    if (!resolvedTier) {
        throw new Error(`price tier ${params.tierId} was not found`);
    }

    const pricing = resolveTierJobPricing(resolvedTier);
    const tierView = mapResolvedBiddingPriceTierToView(resolvedTier);
    const jobs = params.jobs
        .filter((job) => job.priceTierId === resolvedTier.tierId)
        .map((job) => {
            const before = {
                floorEth: formatWeiAsEth(job.floorWei),
                ceilingEth: formatWeiAsEth(job.ceilingWei),
                deltaEth: formatWeiAsEth(job.deltaWei),
                pricingSource: job.pricingSource,
            };
            const after = {
                floorEth: formatWeiAsEth(resolvedTier.resolvedFloorWei),
                ceilingEth: formatWeiAsEth(resolvedTier.resolvedCeilingWei),
                deltaEth: formatWeiAsEth(resolvedTier.deltaWei),
                pricingSource: pricing.pricingSource,
            };
            return {
                job: mapPersistedBiddingJobToView(job),
                persistedJob: job,
                before,
                after,
                afterWei: pricing,
                changed: isPricePreviewChanged(before, after),
            };
        });

    return {
        tier: tierView,
        jobs,
    };
}

export function toPublicBiddingPriceTierReapplyJobPreview(
    plan: BiddingPriceTierReapplyJobPlan,
): BiddingPriceTierReapplyJobPreview {
    return {
        job: plan.job,
        before: plan.before,
        after: plan.after,
        changed: plan.changed,
    };
}

function isPricePreviewChanged(
    before: BiddingPriceTierReapplyPricePreview,
    after: BiddingPriceTierReapplyPricePreview,
): boolean {
    return (
        before.floorEth !== after.floorEth ||
        before.ceilingEth !== after.ceilingEth ||
        before.deltaEth !== after.deltaEth ||
        JSON.stringify(before.pricingSource) !== JSON.stringify(after.pricingSource)
    );
}

function formatWeiAsEth(value: string): string {
    return formatEther(BigInt(value));
}
