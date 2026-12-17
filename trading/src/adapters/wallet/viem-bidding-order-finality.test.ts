import { describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { ViemBiddingOrderFinality } from "./viem-bidding-order-finality.js";

function fixture() {
    const block = {
        number: 123n,
        hash: `0x${"12".repeat(32)}`,
        timestamp: 1_900_000_000n,
    };
    const client = {
        getChainId: vi.fn(async () => OPENSEA_MAINNET_SECURITY_POLICY.chainId),
        getBlock: vi.fn(async () => block),
        readContract: vi.fn(async () => [false, true, 0n, 0n]),
    };
    const adapter = new ViemBiddingOrderFinality(
        client as unknown as PublicClient,
        OPENSEA_MAINNET_SECURITY_POLICY.chainId,
    );
    return { adapter, client, block, orderHash: `0x${"34".repeat(32)}` };
}

describe("finalized Seaport order evidence", () => {
    it("pins the contract status to the same finalized block across RPC reads", async () => {
        const { adapter, client, block, orderHash } = fixture();
        expect(await adapter.read(orderHash)).toEqual({
            chainId: OPENSEA_MAINNET_SECURITY_POLICY.chainId,
            blockNumber: "123",
            blockHash: block.hash,
            blockTimestamp: 1_900_000_000,
            isCancelled: true,
            totalFilled: "0",
            totalSize: "0",
        });
        expect(client.getBlock).toHaveBeenNthCalledWith(1, {
            blockTag: "finalized",
        });
        expect(client.readContract).toHaveBeenCalledWith(
            expect.objectContaining({
                address: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                functionName: "getOrderStatus",
                args: [orderHash],
                blockHash: block.hash,
                requireCanonical: true,
            }),
        );
        expect(client.getBlock).toHaveBeenNthCalledWith(2, {
            blockNumber: 123n,
        });
    });

    it("leaves uncertainty intact if the RPC cannot serve canonical hash-bound calls", async () => {
        const { adapter, client, orderHash } = fixture();
        client.readContract.mockRejectedValueOnce(
            new Error("EIP-1898 unsupported"),
        );
        await expect(adapter.read(orderHash)).rejects.toThrow(
            "EIP-1898 unsupported",
        );
        expect(client.readContract).toHaveBeenCalledTimes(1);
    });

    it("rejects disagreement about finality and wrong-chain RPC", async () => {
        const { adapter, client, block, orderHash } = fixture();
        client.getBlock
            .mockResolvedValueOnce(block)
            .mockResolvedValueOnce({ ...block, hash: `0x${"56".repeat(32)}` });
        await expect(adapter.read(orderHash)).rejects.toThrow(/disagree/);
        client.getChainId.mockResolvedValue(2 as 1);
        client.readContract.mockClear();
        await expect(adapter.read(orderHash)).rejects.toThrow(/wrong chain/);
        expect(client.readContract).not.toHaveBeenCalled();
    });
});
