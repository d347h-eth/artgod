import assert from "node:assert/strict";
import {
    NFT111K_MAINNET_DEPLOYMENT_BLOCK,
    NFT111K_MAINNET_CONTRACT_ADDRESS,
    NFT111K_EXTENSION_KEY,
} from "../../../shared/extensions/111k.ts";
import { hashIdentity } from "./wire.mjs";

// Keep the real deployment and use the same small two-mint history. The
// scenario's head and ceiling are offsets into this bounded external window.
export function multiVenueWorld(world) {
    const firstBlock = NFT111K_MAINNET_DEPLOYMENT_BLOCK - 100;
    return {
        ...world,
        firstBlock,
        vvv: true,
        bidFeeWei: 10_000_000_000_000_000n,
        addresses: { nft: NFT111K_MAINNET_CONTRACT_ADDRESS },
        providers: Object.fromEntries(
            Object.entries(world.providers).map(([name, view]) => [
                name,
                { ...view, head: firstBlock + view.head },
            ]),
        ),
    };
}

export const VVV_LISTINGS_PATH = `/api/${NFT111K_EXTENSION_KEY}/listings`;

export function vvvSnapshot(ledger, { undercut = false, empty = false } = {}) {
    assert.equal(ledger.addresses.nft, NFT111K_MAINNET_CONTRACT_ADDRESS);
    const time = ledger.epochSeconds;
    // VVV's seller amount undercuts OpenSea, but the buyer pays more.
    const listing = {
        orderHash: hashIdentity(
            undercut ? "111k-vvv-listing-lower" : "111k-vvv-listing-1",
        ),
        tokenId: 1,
        seller: ledger.addresses.seller,
        priceWei: undercut ? "950000000000000000" : "995000000000000000",
        buyerPaysWei: undercut ? "969000000000000000" : "1014900000000000000",
        // The next cached build introduces an ask posted after the VVV
        // baseline but earlier than the already observed OpenSea stream event.
        listedAt: undercut ? time + 1 : time - 3600,
        expiresAt: time + 86400,
    };
    return {
        chainId: ledger.chainId,
        contract: ledger.addresses.nft,
        updatedAt: undercut ? time + (empty ? 3 : 2) : time,
        count: empty ? 0 : 1,
        listings: empty ? [] : [listing],
    };
}
