import {
    signingLeaseResolution,
    type CanonicalBiddingPolicy,
    type SigningLeaseChainEvidence,
} from "@artgod/shared/security/bidding-policy";
import type { BiddingSigningPolicyPort } from "./bidding-signing-authority.js";

/** Chain evidence must refer to a finalized block on the configured signing chain. */
export interface BiddingOrderFinalityPort {
    read(orderHash: string): Promise<SigningLeaseChainEvidence>;
}

const MAX_RECONCILIATIONS_PER_PASS = 32;

/** Recovers interrupted submissions and acknowledges configuration even when no jobs are bidding. */
export class SynchronizeBiddingPolicy {
    private nextLeaseOffset = 0;

    constructor(
        private readonly policy: BiddingSigningPolicyPort,
        private readonly finality: BiddingOrderFinalityPort,
        private readonly chainId: number,
        private readonly makerAddress: string,
        private readonly isApplied: (policy: CanonicalBiddingPolicy) => boolean,
    ) {}

    async execute(): Promise<void> {
        const snapshot = await this.policy.read();
        if (snapshot.chain.chainId !== this.chainId)
            throw new Error("Bidding policy chain changed");
        const leases = snapshot.unresolvedLeases.filter(
            (lease) =>
                lease.makerAddress.toLowerCase() ===
                this.makerAddress.toLowerCase(),
        );
        const count = Math.min(leases.length, MAX_RECONCILIATIONS_PER_PASS);
        for (let index = 0; index < count; index++) {
            const lease =
                leases[(this.nextLeaseOffset + index) % leases.length];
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
        this.nextLeaseOffset = leases.length
            ? (this.nextLeaseOffset + count) % leases.length
            : 0;
        // Compare-and-set acknowledgement handles configuration changes during network reads.
        // Admission authority alone does not prove the workload has applied it.
        if (!this.isApplied(snapshot)) return;
        await this.policy.acknowledge({
            policyRevision: snapshot.requestedRevision,
            contentDigest: snapshot.contentDigest,
        });
    }
}
