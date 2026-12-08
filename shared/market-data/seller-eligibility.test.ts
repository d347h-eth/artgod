import { expect, it } from "vitest";
import { OPENSEA_MAINNET_SECURITY_POLICY as policy } from "../trading/open-sea-mainnet-security-policy.js";
import { ORDERBOOK_VENUE } from "./orders.js";
import { isSellerRestricted } from "./seller-eligibility.js";

it.each(["2", 3])(
    "only accepts the pinned public OpenSea zone for restricted Seaport type %s",
    (orderType) => {
        const terms = {
            orderType,
            protocolAddress: policy.seaportAddress,
            zone: policy.signedZoneAddress,
            zoneHash: policy.zeroBytes32,
        };
        const venue = ORDERBOOK_VENUE.OpenSea;
        expect(isSellerRestricted(venue, policy.chainId, terms)).toBe(false);
        expect(
            isSellerRestricted(ORDERBOOK_VENUE.Vvv, policy.chainId, terms),
        ).toBe(true);
        expect(isSellerRestricted(venue, policy.chainId + 1, terms)).toBe(true);
        expect(
            isSellerRestricted(venue, policy.chainId, {
                ...terms,
                protocolAddress: policy.zeroAddress,
            }),
        ).toBe(true);
        expect(
            isSellerRestricted(venue, policy.chainId, {
                ...terms,
                zone: policy.zeroAddress,
            }),
        ).toBe(true);
        expect(
            isSellerRestricted(venue, policy.chainId, {
                ...terms,
                zoneHash: "0x" + "1".repeat(64),
            }),
        ).toBe(true);
        expect(
            isSellerRestricted(venue, policy.chainId, {
                ...terms,
                orderType: "0",
                zone: policy.zeroAddress,
            }),
        ).toBe(false);
    },
);
