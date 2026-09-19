import { parseAbi, type Hex, type PublicClient } from "viem";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import type { SigningLeaseChainEvidence } from "@artgod/shared/security/bidding-policy";
import type { BiddingOrderFinalityPort } from "../../application/use-cases/bidding/synchronize-bidding-policy.js";

// Pinned Seaport interface: https://docs.opensea.io/docs/seaport-interface
const ORDER_STATUS_ABI = parseAbi([
    "function getOrderStatus(bytes32 orderHash) view returns (bool isValidated, bool isCancelled, uint256 totalFilled, uint256 totalSize)",
]);

/** Reads only; resolving uncertainty never signs a cancellation or sends a transaction. */
export class ViemBiddingOrderFinality implements BiddingOrderFinalityPort {
    constructor(
        private readonly client: PublicClient,
        private readonly chainId: number,
    ) {}

    async read(orderHash: string): Promise<SigningLeaseChainEvidence> {
        if (!/^0x[a-fA-F0-9]{64}$/.test(orderHash))
            throw new Error("Invalid Seaport order hash");
        const actualChainId = await this.client.getChainId();
        if (
            actualChainId !== this.chainId ||
            actualChainId !== OPENSEA_MAINNET_SECURITY_POLICY.chainId
        )
            throw new Error("Order reconciliation RPC has the wrong chain");
        const block = await this.client.getBlock({ blockTag: "finalized" });
        if (block.number === null || !block.hash)
            throw new Error("Finalized block identity is unavailable");
        const [, isCancelled, totalFilled, totalSize] =
            await this.client.readContract({
                address: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                abi: ORDER_STATUS_ABI,
                functionName: "getOrderStatus",
                args: [orderHash as Hex],
                // EIP-1898 binds the call itself to the finalized hash, even
                // when the weighted transport selects a different endpoint.
                // Unsupported endpoints fail closed; never fall back to height.
                blockHash: block.hash,
                requireCanonical: true,
            });
        // Weighted RPC endpoints must agree on the finalized block used for the status read.
        const confirmed = await this.client.getBlock({
            blockNumber: block.number,
        });
        if (confirmed.hash !== block.hash)
            throw new Error("RPC endpoints disagree on the finalized block");
        const blockTimestamp = Number(block.timestamp);
        if (!Number.isSafeInteger(blockTimestamp) || blockTimestamp <= 0)
            throw new Error("Invalid finalized block timestamp");
        return {
            chainId: actualChainId,
            blockNumber: block.number.toString(),
            blockHash: block.hash,
            blockTimestamp,
            isCancelled,
            totalFilled: totalFilled.toString(),
            totalSize: totalSize.toString(),
        };
    }
}
