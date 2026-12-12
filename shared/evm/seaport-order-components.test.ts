import { describe, expect, it } from "vitest";
import { getAddress, maxUint256, parseEther } from "viem";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "../trading/open-sea-mainnet-security-policy.js";
import {
    extractSeaportOrderComponentsFromRawOrder,
    hashSeaportOrderComponents,
    normalizeSeaportOrderComponents,
    requireSeaportBytes32,
    type SeaportOrderComponents,
} from "./seaport-order-components.js";

const MAKER = "0x1111111111111111111111111111111111111111" as const;
const COLLECTION = "0x3333333333333333333333333333333333333333" as const;

// Public mainnet OpenSea Seaport 1.6 listing captured on 2026-09-26 (contains no private keys).
const CAPTURED_OPENSEA_ORDER_HASH =
    "0x4ce76cc50d50f751a90cc1de26fc72bce5f55314ccef73630e30dc7e32e502c1" as const;
const CAPTURED_OPENSEA_ORDER_RAW = {
    order_hash: CAPTURED_OPENSEA_ORDER_HASH,
    protocol_data: {
        parameters: {
            offerer: "0x588115a13c2192ecd555dd7e56dacce137df41bf",
            zone: "0x0000000000000000000000000000000000000000",
            offer: [
                {
                    itemType: "2",
                    token: "0x4e1f41613c9084fdb9e34e11fae9412427480e56",
                    identifierOrCriteria: "7881",
                    startAmount: "1",
                    endAmount: "1",
                },
            ],
            consideration: [
                {
                    itemType: "0",
                    token: "0x0000000000000000000000000000000000000000",
                    identifierOrCriteria: "0",
                    startAmount: "346500000000000000",
                    endAmount: "346500000000000000",
                    recipient: "0x588115a13c2192ecd555dd7e56dacce137df41bf",
                },
                {
                    itemType: "0",
                    token: "0x0000000000000000000000000000000000000000",
                    identifierOrCriteria: "0",
                    startAmount: "3500000000000000",
                    endAmount: "3500000000000000",
                    recipient: "0x0000a26b00c1f0df003000390027140000faa719",
                },
            ],
            orderType: "0",
            startTime: "1787846494",
            endTime: "1793030494",
            zoneHash:
                "0x0000000000000000000000000000000000000000000000000000000000000000",
            salt: "27855337018906766782546881864045825683096516384821792734237756118541991046256",
            conduitKey:
                "0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000",
            counter: "0",
        },
    },
};

function sampleComponents(
    overrides: Partial<SeaportOrderComponents> = {},
): SeaportOrderComponents {
    return {
        offerer: MAKER,
        zone: getAddress(OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress),
        offer: [
            {
                itemType: 1,
                token: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
                identifierOrCriteria: 0n,
                startAmount: parseEther("0.25"),
                endAmount: parseEther("0.25"),
            },
        ],
        consideration: [
            {
                itemType: 2,
                token: COLLECTION,
                identifierOrCriteria: 42n,
                startAmount: 1n,
                endAmount: 1n,
                recipient: MAKER,
            },
        ],
        orderType: 3,
        startTime: 1_700_000_000n,
        endTime: 1_700_010_000n,
        zoneHash: OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32,
        salt: 12345n,
        conduitKey: OPENSEA_MAINNET_SECURITY_POLICY.conduitKey,
        counter: 0n,
        ...overrides,
    };
}

describe("seaport-order-components", () => {
    it("extracts a captured mainnet OpenSea Seaport 1.6 order and reproduces its exact order hash", () => {
        const extracted = extractSeaportOrderComponentsFromRawOrder(
            CAPTURED_OPENSEA_ORDER_RAW,
        );
        expect(extracted).not.toBeNull();
        expect(hashSeaportOrderComponents(extracted!)).toBe(
            CAPTURED_OPENSEA_ORDER_HASH,
        );
    });

    it("extracts canonical Seaport OrderComponents from protocol_data and direct parameter payloads", () => {
        const components = sampleComponents({ salt: 0x1234n });
        const rawParameters = {
            offerer: components.offerer.toLowerCase(),
            zone: components.zone.toLowerCase(),
            offer: components.offer.map((item) => ({
                itemType: item.itemType,
                token: item.token.toLowerCase(),
                identifierOrCriteria: item.identifierOrCriteria.toString(),
                startAmount: item.startAmount.toString(),
                endAmount: item.endAmount.toString(),
            })),
            consideration: components.consideration.map((item) => ({
                itemType: item.itemType,
                token: item.token.toLowerCase(),
                identifierOrCriteria: item.identifierOrCriteria.toString(),
                startAmount: item.startAmount.toString(),
                endAmount: item.endAmount.toString(),
                recipient: item.recipient.toLowerCase(),
            })),
            orderType: components.orderType,
            startTime: components.startTime.toString(),
            endTime: components.endTime.toString(),
            zoneHash: components.zoneHash.toUpperCase().replace("0X", "0x"),
            salt: "0x1234",
            conduitKey: components.conduitKey,
            counter: components.counter.toString(),
        };

        expect(
            extractSeaportOrderComponentsFromRawOrder({
                protocol_data: { parameters: rawParameters },
            }),
        ).toEqual(components);
        expect(
            extractSeaportOrderComponentsFromRawOrder(rawParameters),
        ).toEqual(components);
        expect(extractSeaportOrderComponentsFromRawOrder(null)).toBeNull();
        expect(
            extractSeaportOrderComponentsFromRawOrder({
                protocol_data: {
                    parameters: { ...rawParameters, salt: "-1" },
                },
            }),
        ).toBeNull();
        expect(
            extractSeaportOrderComponentsFromRawOrder({
                protocol_data: {
                    parameters: {
                        ...rawParameters,
                        salt: (maxUint256 + 1n).toString(),
                    },
                },
            }),
        ).toBeNull();
    });

    it("enforces uint256, uint8, and bytes32 boundaries fail-closed during normalization", () => {
        const maxSaltComponents = sampleComponents({ salt: maxUint256 });
        expect(
            normalizeSeaportOrderComponents({
                ...maxSaltComponents,
                offerer:
                    maxSaltComponents.offerer.toLowerCase() as `0x${string}`,
            }),
        ).toEqual(maxSaltComponents);

        expect(() =>
            normalizeSeaportOrderComponents({
                ...maxSaltComponents,
                salt: maxUint256 + 1n,
            }),
        ).toThrow("Invalid uint256 salt");

        expect(() =>
            normalizeSeaportOrderComponents({
                ...maxSaltComponents,
                salt: -1n,
            }),
        ).toThrow("Invalid uint256 salt");

        expect(() =>
            normalizeSeaportOrderComponents({
                ...maxSaltComponents,
                orderType: 256,
            }),
        ).toThrow("Invalid uint8 orderType");

        expect(() => requireSeaportBytes32("", "orderHash")).toThrow(
            "Missing orderHash",
        );
        expect(() => requireSeaportBytes32("0x1234", "orderHash")).toThrow(
            "Invalid bytes32 orderHash",
        );
    });
});
