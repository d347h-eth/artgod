import { OPENSEA_MAINNET_SECURITY_POLICY as publicZone } from "../trading/open-sea-mainnet-security-policy.js";
import { ORDERBOOK_VENUE } from "./orders.js";

type SignedZoneTerms = {
    orderType: string | number;
    protocolAddress: string;
    zone: string;
    zoneHash: string;
};

/** Restricted Seaport orders require zone authorization. OpenSea's pinned
 * public mainnet zone is the supported exception for passive seller quotes. */
export function isSellerRestricted(
    venue: string,
    chainId: number,
    terms: SignedZoneTerms | null | undefined,
): boolean {
    if (!terms) return false;
    const type = String(terms.orderType);
    if (type !== "2" && type !== "3") return false;
    return !(
        venue === ORDERBOOK_VENUE.OpenSea &&
        chainId === publicZone.chainId &&
        terms.protocolAddress?.toLowerCase() ===
            publicZone.seaportAddress.toLowerCase() &&
        terms.zone?.toLowerCase() === publicZone.signedZoneAddress &&
        terms.zoneHash?.toLowerCase() === publicZone.zeroBytes32
    );
}
