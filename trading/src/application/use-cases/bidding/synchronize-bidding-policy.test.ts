import { describe, expect, it, vi } from "vitest";
import {
    BiddingPolicyConflictError,
    type BiddingPolicySummary,
    type SigningLeaseChainEvidence,
    type UnresolvedSigningLease,
} from "@artgod/shared/security/bidding-policy";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import type { BiddingSigningPolicyPort } from "./bidding-signing-authority.js";
import { SynchronizeBiddingPolicy } from "./synchronize-bidding-policy.js";

function fixture() {
    const makerAddress = `0x${"12".repeat(20)}`;
    const orderHash = `0x${"34".repeat(32)}`;
    const summary: BiddingPolicySummary = {
        chain: { chainId: 1, name: "Ethereum" },
        requestedRevision: 8,
        effectiveRevision: 7,
        contentDigest: "digest",
        enabledJobCount: 0,
        collectionCount: 0,
        legacyJobCount: 0,
        invalidatedJobCount: 0,
        unresolvedLeaseCount: 1,
    };
    const lease: UnresolvedSigningLease = {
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
        readSummary: vi.fn(async () => structuredClone(summary)),
        readJob: vi.fn(),
        readLeases: vi.fn(async () => ({
            ...summary,
            items: [lease],
            nextCursor: null,
        })),
        readWorkload: vi.fn(async () => ({ ...summary, jobs: new Map() })),
        acquire: vi.fn(async (input) => ({ ...input, epoch: "new-epoch" })),
        complete: vi.fn(async () => undefined),
        acknowledge: vi.fn(async () => true),
        reconcile: vi.fn(async () => undefined),
    };
    const finality = { read: vi.fn(async () => structuredClone(evidence)) };
    return {
        summary,
        lease,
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
    it("checks an installed schedule independently of finality and waits for effectiveness", async () => {
        const { port, finality, useCase } = fixture();
        vi.mocked(port.acknowledge).mockResolvedValueOnce(false);
        expect(await useCase.acknowledgeSchedule()).toBe(false);
        expect(await useCase.acknowledgeSchedule()).toBe(true);
        expect(port.readLeases).not.toHaveBeenCalled();
        expect(finality.read).not.toHaveBeenCalled();
    });

    it("still reconciles interrupted submissions without acknowledging an unapplied workload", async () => {
        const { port, finality, evidence, lease } = fixture();
        evidence.isCancelled = true;
        let applied = false;
        const useCase = new SynchronizeBiddingPolicy(
            port,
            finality,
            1,
            lease.makerAddress,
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
            const { useCase, port, evidence, lease } = fixture();
            if (kind === "expiry") evidence.blockTimestamp = 2_000_000_000;
            if (kind === "cancelled") evidence.isCancelled = true;
            if (kind === "filled") {
                evidence.totalFilled = "2";
                evidence.totalSize = "2";
            }
            await useCase.execute();
            expect(port.reconcile).toHaveBeenCalledWith({
                leaseId: "old-lease",
                makerAddress: lease.makerAddress,
                orderHash: lease.orderHash,
                evidence,
            });
        },
    );

    it("keeps partial fills unresolved and does not reconcile another wallet's leases", async () => {
        const { useCase, port, evidence, lease, finality } = fixture();
        evidence.totalFilled = "1";
        evidence.totalSize = "2";
        await useCase.execute();
        expect(port.reconcile).not.toHaveBeenCalled();
        lease.makerAddress = `0x${"99".repeat(20)}`;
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

    it("checks the summary chain before recovering or acknowledging", async () => {
        const { useCase, port, summary } = fixture();
        summary.chain.chainId = 2;
        await expect(useCase.execute()).rejects.toThrow(/chain changed/);
        expect(port.readLeases).not.toHaveBeenCalled();
        expect(port.readWorkload).not.toHaveBeenCalled();
        expect(port.acknowledge).not.toHaveBeenCalled();
    });

    it("continues from the last lease through changing pages and job conflicts, then wraps", async () => {
        const { useCase, port, summary, evidence, lease, finality } = fixture();
        const next = {
            ...lease,
            leaseId: "second",
            orderHash: `0x${"AB".repeat(32)}`,
        };
        const page = vi.mocked(port.readLeases);
        page.mockResolvedValueOnce({
            ...summary,
            items: [lease],
            nextCursor: lease.leaseId,
        });
        page.mockResolvedValueOnce({
            ...summary,
            items: [next],
            nextCursor: null,
        });
        evidence.isCancelled = true;
        vi.mocked(port.readWorkload).mockRejectedValueOnce(
            new BiddingPolicyConflictError("changed"),
        );
        await expect(useCase.execute()).rejects.toThrow("changed");
        expect(port.reconcile).toHaveBeenCalledOnce();
        expect(port.acknowledge).not.toHaveBeenCalled();
        evidence.isCancelled = false;
        await useCase.execute();
        await useCase.execute();
        expect(page.mock.calls.map(([input]) => input)).toEqual([
            { makerAddress: lease.makerAddress, cursor: undefined },
            { makerAddress: lease.makerAddress, cursor: lease.leaseId },
            { makerAddress: lease.makerAddress, cursor: undefined },
        ]);
        expect(finality.read).toHaveBeenNthCalledWith(2, next.orderHash);
    });

    it("lets later leases progress after finality lookup failure and skips an empty queue", async () => {
        const { useCase, port, lease, summary, finality } = fixture();
        finality.read.mockRejectedValueOnce(new Error("RPC unavailable"));
        await expect(useCase.execute()).rejects.toThrow("RPC unavailable");
        expect(port.acknowledge).not.toHaveBeenCalled();
        vi.mocked(port.readLeases).mockResolvedValueOnce({
            ...summary,
            items: [],
            nextCursor: null,
        });
        await useCase.execute();
        expect(port.readLeases).toHaveBeenLastCalledWith({
            makerAddress: lease.makerAddress,
            cursor: lease.leaseId,
        });
        summary.unresolvedLeaseCount = 0;
        await useCase.execute();
        expect(port.readLeases).toHaveBeenCalledTimes(2);
    });
});
