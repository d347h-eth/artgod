import type { BidderJob } from "../../../domain/market/strategy/job.js";
import type { TradingJobStatus } from "@artgod/shared/types";
import type {
    BiddingPolicyJob,
    BiddingPolicySummary,
} from "@artgod/shared/security/bidding-policy";
import type { CanonicalBiddingWorkload } from "../../../domain/canonical-bidding-policy.js";

/** Installed workload reads the same accepted policy used by final signing. */
export interface BiddingJobPolicyReadPort {
    readWorkload(
        summary?: BiddingPolicySummary,
    ): Promise<CanonicalBiddingWorkload>;
    readJob(jobId: string): Promise<BiddingPolicyJob>;
}

export type BiddingJobSourceRecord = {
    job: BidderJob;
    status: TradingJobStatus;
    revision: number;
    // A tracked offer belongs to the spec revision that placed it, independently of later edits.
    activeOrderJobRevision: number | null;
};

// Installed jobs require current accepted policy; development retains its startup mandate.
export interface BiddingJobSource {
    // Startup, watches, snapshots and scans all consume the same authorized job set.
    loadEnabledJobs(): Promise<BidderJob[]>;
    // Explicit cancellation can load any declaration, independently of placement authority.
    loadJobById(jobId: string): Promise<BiddingJobSourceRecord | null>;
    // Create/update commands must use this admission check before market preparation.
    loadEnabledJobById(jobId: string): Promise<BidderJob | null>;
}
