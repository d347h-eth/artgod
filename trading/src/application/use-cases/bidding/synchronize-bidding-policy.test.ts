import { describe, expect, it, vi } from "vitest";
import type {
    CanonicalBiddingPolicy,
    SigningLeaseChainEvidence,
} from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import type { BiddingSigningPolicyPort } from "./bidding-signing-authority.js";
import { SynchronizeBiddingPolicy } from "./synchronize-bidding-policy.js";

function fixture() {
    const makerAddress = `0x${"12".repeat(20)}`;
    const orderHash = `0x${"34".repeat(32)}`;
    const snapshot: CanonicalBiddingPolicy = {
        chain: { chainId: 1, name: "Ethereum" },
        requestedRevision: 8,
        effectiveRevision: 7,
        contentDigest: "digest",
        jobs: [],
        collections: [],
        legacyJobCount: 0,
        invalidatedJobCount: 0,
        unresolvedLeases: [
            {
                leaseId: "old-lease",
                epoch: "old-epoch",
                jobId: "job",
                jobRevision: 1,
                policyRevision: 7,
                contentDigest: "older-digest",
                makerAddress,
                orderHash,
                orderDigest: `0x${"56".repeat(32)}`,
                expiresAt: 2_000_000_000,
                outcome: RUNTIME_SECURITY.signingLeaseOutcomes.uncertain,
            },
        ],
    };
    const evidence: SigningLeaseChainEvidence = {
        chainId: 1,
        blockNumber: "123",
        blockHash: `0x${"78".repeat(32)}`,
        blockTimestamp: 1_900_000_000,
        isCancelled: false,
        totalFilled: "0",
        totalSize: "0",
    };
    const port: BiddingSigningPolicyPort = {
        read: vi.fn(async () => structuredClone(snapshot)),
        acquire: vi.fn(async (input) => ({ ...input, epoch: "new-epoch" })),
        complete: vi.fn(async () => undefined),
        acknowledge: vi.fn(async () => undefined),
        reconcile: vi.fn(async () => undefined),
    };
    const finality = { read: vi.fn(async () => structuredClone(evidence)) };
    return {
        snapshot,
        evidence,
        port,
        finality,
        useCase: new SynchronizeBiddingPolicy(
            port,
            finality,
            1,
            makerAddress,
            () => true,
        ),
    };
}

describe("bidding policy synchronization", () => {
    it("still reconciles interrupted submissions without acknowledging an unapplied workload", async () => {
        const { port, finality, evidence, snapshot } = fixture();
        evidence.isCancelled = true;
        let applied = false;
        const useCase = new SynchronizeBiddingPolicy(
            port,
            finality,
            1,
            snapshot.unresolvedLeases[0].makerAddress,
            () => applied,
        );
        await useCase.execute();
        expect(port.reconcile).toHaveBeenCalledOnce();
        expect(port.acknowledge).not.toHaveBeenCalled();
        applied = true;
        await useCase.execute();
        expect(port.acknowledge).toHaveBeenCalledOnce();
    });
    it("does not clear old-epoch uncertainty while an order could still fill", async () => {
        const { useCase, port, finality } = fixture();
        await useCase.execute();
        expect(finality.read).toHaveBeenCalledOnce();
        expect(port.reconcile).not.toHaveBeenCalled();
        expect(port.acknowledge).toHaveBeenCalledWith({
            policyRevision: 8,
            contentDigest: "digest",
        });
    });

    it.each(["expiry", "cancelled", "filled"])(
        "reconciles an old lease only with finalized %s evidence",
        async (kind) => {
            const { useCase, port, evidence, snapshot } = fixture();
            if (kind === "expiry") evidence.blockTimestamp = 2_000_000_000;
            if (kind === "cancelled") evidence.isCancelled = true;
            if (kind === "filled") {
                evidence.totalFilled = "2";
                evidence.totalSize = "2";
            }
            await useCase.execute();
            expect(port.reconcile).toHaveBeenCalledWith({
                leaseId: "old-lease",
                makerAddress: snapshot.unresolvedLeases[0].makerAddress,
                orderHash: snapshot.unresolvedLeases[0].orderHash,
                evidence,
            });
        },
    );

    it("keeps partial fills unresolved and does not reconcile another wallet's leases", async () => {
        const { useCase, port, evidence, snapshot, finality } = fixture();
        evidence.totalFilled = "1";
        evidence.totalSize = "2";
        await useCase.execute();
        expect(port.reconcile).not.toHaveBeenCalled();
        snapshot.unresolvedLeases[0].makerAddress = `0x${"99".repeat(20)}`;
        finality.read.mockClear();
        await useCase.execute();
        expect(finality.read).not.toHaveBeenCalled();
    });

    it("fails closed on the wrong evidence chain", async () => {
        const { useCase, port, evidence } = fixture();
        evidence.chainId = 2;
        await expect(useCase.execute()).rejects.toThrow(/another chain/);
        expect(port.reconcile).not.toHaveBeenCalled();
        expect(port.acknowledge).not.toHaveBeenCalled();
    });
});
