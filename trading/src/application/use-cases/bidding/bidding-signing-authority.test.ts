import { describe, expect, it, vi } from "vitest";
import type { CanonicalBiddingPolicy } from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
} from "@artgod/shared/types";
import { EVM_PENDING_NONCE_POLICY } from "@artgod/shared/evm/transactions";
import { BiddingStartPolicy } from "../../../domain/bidding-mandate.js";
import {
    assertCanonicalBiddingOffer,
    canonicalBiddingWorkloadMatches,
} from "../../../domain/canonical-bidding-policy.js";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../../domain/market/strategy/job.js";
import {
    AuthorizeBiddingSignature,
    type BiddingSigningPolicyPort,
} from "./bidding-signing-authority.js";

const ORDER_IDENTITY = {
    makerAddress: `0x${"56".repeat(20)}`,
    orderHash: `0x${"78".repeat(32)}`,
    expiresAt: 2_000_000_000,
};

function fixture() {
    const job: BidderJob = {
        id: "accepted-job",
        revision: 3,
        network: "eth",
        collectionId: 1,
        collectionAddress: `0x${"12".repeat(20)}`,
        collectionSlug: "test",
        target: { type: BIDDER_TARGET_TYPE.Collection, quantity: 2 },
        config: { floor: 1n, ceiling: 10n, delta: 1n },
        state: {},
    };
    const startPolicy = BiddingStartPolicy.parse({
        wethAllowanceCapWei: "100",
        onchainCancelMaxGasFeeWei: "0",
        trustOpenSeaSignedZoneTraitOffers: true,
        wethApproval: {
            minPriorityFeePerGasWei: "1",
            maxFeePerGasWei: "10",
            maxTotalGasFeeWei: "100",
            pendingNoncePolicy: EVM_PENDING_NONCE_POLICY.Fail,
        },
    });
    const policy: CanonicalBiddingPolicy = {
        chain: { chainId: 1, name: "Ethereum" },
        requestedRevision: 7,
        effectiveRevision: null,
        contentDigest: "policy-digest",
        legacyJobCount: 0,
        invalidatedJobCount: 0,
        unresolvedLeases: [],
        collections: [],
        jobs: [
            {
                jobId: job.id,
                revision: job.revision,
                acceptedOperationId: "accepted-operation",
                competitionPreset: null,
                status: TRADING_JOB_STATUS.Enabled,
                collectionId: job.collectionId,
                contractAddress: job.collectionAddress,
                openseaSlug: job.collectionSlug,
                target: {
                    targetKind: TRADING_JOB_TARGET_KIND.Collection,
                    quantity: 2,
                    tokenId: null,
                    targetTraits: [],
                    competitorTraits: [],
                },
                config: { floorWei: "1", ceilingWei: "10", deltaWei: "1" },
            },
        ],
    };
    const port: BiddingSigningPolicyPort = {
        readSummary: vi.fn(),
        readLeases: vi.fn(),
        readWorkload: vi.fn(),
        readJob: vi.fn(async (jobId: string) => ({
            chain: policy.chain,
            requestedRevision: policy.requestedRevision,
            contentDigest: policy.contentDigest,
            job: policy.jobs.find((item) => item.jobId === jobId) ?? null,
        })),
        acknowledge: vi.fn(async () => true),
        acquire: vi.fn(async (input) => ({ ...input, epoch: "epoch" })),
        complete: vi.fn(async () => undefined),
        reconcile: vi.fn(async () => undefined),
    };
    const report = vi.fn();
    const authority = new AuthorizeBiddingSignature(
        port,
        1,
        startPolicy,
        report,
    );
    return { job, policy, startPolicy, port, authority, report };
}

describe("canonical bidding signing authority", () => {
    it("acquires the current job revision without claiming the entire policy is applied", async () => {
        const { authority, port, job } = fixture();
        const lease = await authority.acquire(
            { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
            "order-digest",
        );
        expect(lease).toMatchObject({
            jobId: job.id,
            jobRevision: 3,
            policyRevision: 7,
            contentDigest: "policy-digest",
            orderDigest: "order-digest",
        });
        expect(port.readJob).toHaveBeenCalledWith(job.id);
        expect(port.readWorkload).not.toHaveBeenCalled();
        expect(port.readSummary).not.toHaveBeenCalled();
        expect(port.acknowledge).not.toHaveBeenCalled();
    });

    it("requires exactly the enabled schedule, including removals, before acknowledgement", () => {
        const { policy, job } = fixture();
        const jobs = new Map([[job.id, policy.jobs[0]]]);
        const workload = { ...policy, jobs };
        const applied = new Map<string, BidderJob>();
        const matches = () =>
            canonicalBiddingWorkloadMatches(workload, {
                jobCount: applied.size,
                getJob: (id) => applied.get(id),
            });
        expect(matches()).toBe(false);
        applied.set(job.id, { ...job, revision: job.revision - 1 });
        expect(matches()).toBe(false);
        applied.set(job.id, job);
        expect(matches()).toBe(true);
        jobs.clear();
        expect(matches()).toBe(false);
        applied.clear();
        expect(matches()).toBe(true);
    });

    it("binds strategy extras to the pinned preset while preserving the signed target", async () => {
        const { authority, port, policy, job } = fixture();
        policy.jobs[0].competitionPreset = {
            presetId: "preset",
            versionId: "version",
            revision: 2,
            targetTraits: [{ type: "Mode", value: "Terrain" }],
            extraCompetitionTraits: [
                { type: "Biome" },
                { type: "Zone", value: "Gold" },
            ],
        };
        policy.jobs[0].target.targetTraits = [
            { type: "Mode", value: "Terrain" },
        ];
        job.target = {
            type: BIDDER_TARGET_TYPE.Collection,
            quantity: 2,
            traits: [{ type: "Mode", value: "Terrain" }],
        };
        job.config.extraCompetitionTraits = [
            { type: "Zone", value: "Gold" },
            { type: "Biome" },
        ];
        await authority.acquire(
            { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
            "order-one",
        );
        expect(port.acquire).toHaveBeenCalledOnce();
        job.config.extraCompetitionTraits = [{ type: "Mode" }];
        await expect(
            authority.acquire(
                { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
                "order-two",
            ),
        ).rejects.toThrow("Bidding job changed");
        expect(port.acquire).toHaveBeenCalledOnce();
    });

    it("rejects stale revisions, unadmitted jobs, changed targets, identities, strategy and unit caps", async () => {
        for (const mutate of [
            (p: CanonicalBiddingPolicy) => p.jobs[0].revision++,
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].acceptedOperationId = "";
            },
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].status = TRADING_JOB_STATUS.Paused;
            },
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].target.quantity = 3;
            },
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].target.targetTraits = [
                    { type: "trait", value: "new" },
                ];
            },
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].contractAddress = `0x${"34".repeat(20)}`;
            },
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].config.deltaWei = "2";
            },
            (p: CanonicalBiddingPolicy) => {
                p.jobs[0].config.ceilingWei = "9";
            },
        ]) {
            const { authority, policy, port, job } = fixture();
            mutate(policy);
            await expect(
                authority.acquire(
                    { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
                    "order",
                ),
            ).rejects.toThrow();
            expect(port.acquire).not.toHaveBeenCalled();
        }
        const { policy, startPolicy, job, port } = fixture();
        const current = await port.readJob(job.id);
        expect(() =>
            assertCanonicalBiddingOffer(current, 1, startPolicy, job, 21n),
        ).toThrow(/unit cap/);
        policy.jobs.length = 0;
        const missing = await port.readJob(job.id);
        expect(() =>
            assertCanonicalBiddingOffer(missing, 1, startPolicy, job, 10n),
        ).toThrow(/enabled job/);
    });

    it("cleans up an ambiguously acquired lease when the final admission response is lost", async () => {
        const { authority, port, job } = fixture();
        vi.mocked(port.acquire).mockRejectedValue(new Error("connection lost"));
        await expect(
            authority.acquire(
                { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
                "order",
            ),
        ).rejects.toThrow("connection lost");
        const request = vi.mocked(port.acquire).mock.calls[0][0];
        expect(port.complete).toHaveBeenCalledWith({
            leaseId: request.leaseId,
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.rejectedBeforeSign,
        });
    });

    it("preserves a successful external result but blocks new signing until its receipt settles", async () => {
        const { authority, port, job, report } = fixture();
        vi.mocked(port.complete).mockRejectedValue(
            new Error("connection lost"),
        );
        const completion = {
            leaseId: "issued",
            unitPriceWei: "10",
            placedAt: new Date().toISOString(),
            outcome: RUNTIME_SECURITY.signingLeaseOutcomes.submitted,
        };
        await expect(authority.complete(completion)).resolves.toBeUndefined();
        expect(report).toHaveBeenCalled();
        await expect(
            authority.acquire(
                { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
                "order",
            ),
        ).rejects.toThrow(/pending signature receipts/);
        expect(port.acquire).not.toHaveBeenCalled();
        vi.mocked(port.complete).mockResolvedValue(undefined);
        await authority.acquire(
            { job, totalAmountWei: 20n, ...ORDER_IDENTITY },
            "order",
        );
        expect(port.complete).toHaveBeenLastCalledWith(completion);
        expect(port.acquire).toHaveBeenCalledTimes(1);
    });
});
