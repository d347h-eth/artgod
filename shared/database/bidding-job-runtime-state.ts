import { db } from "./db.js";
import type { BiddingJobRuntimeStateSnapshot } from "../types/trading.js";

type PersistRuntimeStateParams = BiddingJobRuntimeStateSnapshot & {
    bidConstraintsJson: string;
    policyDeferralReason: string | null;
    policyDeferralUntil: string | null;
    policyDeferralBlockedPriceWei: string | null;
    updatedAt: string;
};

/** The bot's normal feedback and the first confirmed submission use the
 * same row. Build the statement on the connection owning the transaction. */
export function createBiddingJobRuntimeStateWriter() {
    const upsert = db.prepare<PersistRuntimeStateParams>(
        "INSERT INTO trading_bidding_job_runtime_state " +
            "(job_id, job_revision, current_price_wei, active_order_id, active_protocol_address, active_order_placed_at, active_order_verified_at, active_expiration_time_ms, bid_position, bid_constraints_json, competitor_price_wei, last_run_at, last_error, policy_deferral_reason, policy_deferral_until, policy_deferral_blocked_price_wei, updated_at) " +
            "VALUES (@jobId, @jobRevision, @currentPriceWei, @activeOrderId, @activeProtocolAddress, @activeOrderPlacedAt, @activeOrderVerifiedAt, @activeExpirationTimeMs, @bidPosition, @bidConstraintsJson, @competitorPriceWei, @lastRunAt, @lastError, @policyDeferralReason, @policyDeferralUntil, @policyDeferralBlockedPriceWei, @updatedAt) " +
            "ON CONFLICT(job_id) DO UPDATE SET " +
            "job_revision = excluded.job_revision, " +
            "current_price_wei = excluded.current_price_wei, " +
            "active_order_id = excluded.active_order_id, " +
            "active_protocol_address = excluded.active_protocol_address, " +
            "active_order_placed_at = excluded.active_order_placed_at, " +
            "active_order_verified_at = excluded.active_order_verified_at, " +
            "active_expiration_time_ms = excluded.active_expiration_time_ms, " +
            "bid_position = excluded.bid_position, " +
            "bid_constraints_json = excluded.bid_constraints_json, " +
            "competitor_price_wei = excluded.competitor_price_wei, " +
            "last_run_at = excluded.last_run_at, " +
            "last_error = excluded.last_error, " +
            "policy_deferral_reason = excluded.policy_deferral_reason, " +
            "policy_deferral_until = excluded.policy_deferral_until, " +
            "policy_deferral_blocked_price_wei = excluded.policy_deferral_blocked_price_wei, " +
            "updated_at = excluded.updated_at",
    );

    return (snapshot: BiddingJobRuntimeStateSnapshot): void => {
        const updatedAt = new Date().toISOString();
        const deferral = snapshot.policyDeferral ?? null;
        upsert.run({
            ...snapshot,
            bidConstraintsJson: JSON.stringify(snapshot.bidConstraints),
            policyDeferralReason: deferral?.reason ?? null,
            policyDeferralUntil: deferral?.until ?? null,
            policyDeferralBlockedPriceWei: deferral?.blockedPriceWei ?? null,
            updatedAt,
        });
    };
}
