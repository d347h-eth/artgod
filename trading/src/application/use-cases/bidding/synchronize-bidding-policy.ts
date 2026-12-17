import {
    signingLeaseResolution,
    type BiddingPolicySummary,
    type SigningLeaseChainEvidence,
} from "@artgod/shared/security/bidding-policy";
import type { CanonicalBiddingWorkload } from "../../../domain/canonical-bidding-policy.js";
import type { BiddingSigningPolicyPort } from "./bidding-signing-authority.js";

/** Chain evidence must refer to a finalized block on the configured signing chain. */
export interface BiddingOrderFinalityPort {
    read(orderHash: string): Promise<SigningLeaseChainEvidence>;
}

/** Recovers interrupted submissions and acknowledges configuration even when no jobs are bidding. */
export class SynchronizeBiddingPolicy {
    private leaseCursor?: string;

    constructor(
        private readonly policy: BiddingSigningPolicyPort,
        private readonly finality: BiddingOrderFinalityPort,
        private readonly chainId: number,
        private readonly makerAddress: string,
        private readonly isApplied: (
            policy: CanonicalBiddingWorkload,
        ) => boolean,
    ) {}

    async execute(): Promise<void> {
        const summary = await this.policy.readSummary();
        if (summary.chain.chainId !== this.chainId)
            throw new Error("Bidding policy chain changed");
        // Recovery advances independently, even if edits invalidate a job page.
        if (summary.unresolvedLeaseCount > 0) await this.recoverLeasePage();
        else this.leaseCursor = undefined;
        await this.acknowledgeSchedule(summary);
    }

    /** Command replay can install a new schedule before the next recovery tick.
     * Never wait for placement or another finality pass to acknowledge it. */
    async acknowledgeSchedule(
        summary?: BiddingPolicySummary,
    ): Promise<boolean> {
        const workload = await this.policy.readWorkload(summary);
        if (workload.chain.chainId !== this.chainId)
            throw new Error("Bidding policy chain changed");
        if (!this.isApplied(workload)) return false;
        // The backend compares this version again in the acknowledgement transaction.
        return this.policy.acknowledge({
            policyRevision: workload.requestedRevision,
            contentDigest: workload.contentDigest,
        });
    }

    private async recoverLeasePage(): Promise<void> {
        const page = await this.policy.readLeases({
            makerAddress: this.makerAddress,
            cursor: this.leaseCursor,
        });
        for (const lease of page.items) {
            // A failed finality read should not permanently starve later leases.
            // Active or uncertain items are revisited when the cursor wraps.
            this.leaseCursor = lease.leaseId;
            if (
                lease.makerAddress.toLowerCase() !==
                this.makerAddress.toLowerCase()
            )
                continue;
            const evidence = await this.finality.read(lease.orderHash);
            if (evidence.chainId !== this.chainId)
                throw new Error("Order evidence belongs to another chain");
            if (signingLeaseResolution(lease, evidence) === null) continue;
            await this.policy.reconcile({
                leaseId: lease.leaseId,
                makerAddress: lease.makerAddress,
                orderHash: lease.orderHash,
                evidence,
            });
        }
        this.leaseCursor = page.nextCursor ?? undefined;
    }
}
