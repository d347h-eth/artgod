import { randomUUID } from "node:crypto";
import type {
    AcknowledgeBiddingPolicyInput,
    AcquireSigningLeaseInput,
    BiddingLeasePageInput,
    BiddingPolicySummary,
    BiddingPolicyPage,
    UnresolvedSigningLease,
    CompleteSigningLeaseInput,
    SigningLease,
    ReconcileSigningLeaseInput,
} from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { assertCanonicalBiddingOffer } from "../../../domain/canonical-bidding-policy.js";
import type { BiddingStartPolicy } from "../../../domain/bidding-mandate.js";
import type { BidderJob } from "../../../domain/market/strategy/job.js";
import type { BiddingJobPolicyReadPort } from "./bidding-job-source.js";

/** Current configuration and durable admission share the backend transaction owner. */
export interface BiddingSigningPolicyPort extends BiddingJobPolicyReadPort {
    readSummary(): Promise<BiddingPolicySummary>;
    readLeases(
        input: BiddingLeasePageInput,
    ): Promise<BiddingPolicyPage<UnresolvedSigningLease>>;
    acquire(input: AcquireSigningLeaseInput): Promise<SigningLease>;
    complete(input: CompleteSigningLeaseInput): Promise<void>;
    /** True only once the acknowledged revision is effective. */
    acknowledge(input: AcknowledgeBiddingPolicyInput): Promise<boolean>;
    reconcile(input: ReconcileSigningLeaseInput): Promise<void>;
}

export type BiddingOfferAuthorityInput = {
    job: BidderJob;
    totalAmountWei: bigint;
    makerAddress: string;
    orderHash: string;
    expiresAt: number;
};

export interface BiddingSigningAuthority {
    acquire(
        input: BiddingOfferAuthorityInput,
        orderDigest: string,
    ): Promise<SigningLease>;
    complete(input: CompleteSigningLeaseInput): Promise<void>;
}

/** Reloads at the final signature boundary; acquisition fences changes after that read. */
export class AuthorizeBiddingSignature implements BiddingSigningAuthority {
    private readonly pendingCompletions = new Map<
        string,
        CompleteSigningLeaseInput
    >();
    constructor(
        private readonly port: BiddingSigningPolicyPort,
        private readonly chainId: number,
        private readonly startPolicy: BiddingStartPolicy,
        private readonly reportUnsettled: (
            leaseId: string,
            error: unknown,
        ) => void,
    ) {}

    async acquire(
        input: BiddingOfferAuthorityInput,
        orderDigest: string,
    ): Promise<SigningLease> {
        // Refuse unlimited ambiguous work during a backend outage.
        await this.flushCompletions();
        if (this.pendingCompletions.size)
            throw new Error(
                "Resolve pending signature receipts before signing again",
            );
        const policy = await this.port.readJob(input.job.id);
        assertCanonicalBiddingOffer(
            policy,
            this.chainId,
            this.startPolicy,
            input.job,
            input.totalAmountWei,
        );
        // Validating one offer does not prove every job in this policy is applied.
        // Whole-policy acknowledgement belongs to runtime synchronization.
        const request: AcquireSigningLeaseInput = {
            leaseId: randomUUID(),
            jobId: input.job.id,
            jobRevision: input.job.revision,
            policyRevision: policy.requestedRevision,
            contentDigest: policy.contentDigest,
            orderDigest,
            makerAddress: input.makerAddress,
            orderHash: input.orderHash,
            expiresAt: input.expiresAt,
        };
        try {
            return await this.port.acquire(request);
        } catch (error) {
            // A response can be lost after durable acquisition. This process has not signed.
            // Failed cleanup leaves a visible unresolved lease, never a false effective revision.
            await this.port
                .complete({
                    leaseId: request.leaseId,
                    outcome:
                        RUNTIME_SECURITY.signingLeaseOutcomes
                            .rejectedBeforeSign,
                })
                .catch(() => undefined);
            throw error;
        }
    }

    async complete(input: CompleteSigningLeaseInput): Promise<void> {
        this.pendingCompletions.set(input.leaseId, input);
        await this.flushCompletions();
    }

    /** Preserve a successful external result if its local receipt response is lost. */
    async flushCompletions(): Promise<void> {
        for (const [id, input] of this.pendingCompletions) {
            try {
                await this.port.complete(input);
                if (this.pendingCompletions.get(id) === input)
                    this.pendingCompletions.delete(id);
            } catch (error) {
                this.reportUnsettled(id, error);
            }
        }
    }
}
