import type { BidderJob } from "../../../domain/market/strategy/job.js";
import type { TradingJobStatus } from "@artgod/shared/types";

export type BiddingJobSourceRecord = {
    job: BidderJob;
    status: TradingJobStatus;
    revision: number;
    // A tracked offer belongs to the spec revision that placed it, independently of later edits.
    activeOrderJobRevision: number | null;
};

// The saved job and its revision are the authority for scheduling.
export interface BiddingJobSource {
    // Startup, watches, snapshots and scans all consume the same enabled job set.
    loadEnabledJobs(): Promise<BidderJob[]>;
    // Fast schedule reconciliation without parsing every strategy and runtime snapshot.
    getEnabledRevisions?(): Map<string, number>;
    // Explicit cancellation can load any declaration, including paused or archived jobs.
    loadJobById(jobId: string): Promise<BiddingJobSourceRecord | null>;
    // Create/update commands must use this admission check before market preparation.
    loadEnabledJobById(jobId: string): Promise<BidderJob | null>;
}
