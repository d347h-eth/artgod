import { describe, expect, it } from "vitest";
import { getAddress, hashStruct, parseEther } from "viem";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "../trading/open-sea-mainnet-security-policy.js";
import {
    SEAPORT_ORDER_TYPES,
    extractSeaportOrderComponentsFromRawOrder,
    hashSeaportOrderComponents,
    normalizeSeaportOrderComponents,
    requireSeaportBytes32,
    type SeaportOrderComponents,
} from "./seaport-order-components.js";

const MAKER = "0x1111111111111111111111111111111111111111" as const;
const COLLECTION = "0x3333333333333333333333333333333333333333" as const;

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
    it("computes the canonical EIP-712 OrderComponents struct hash", () => {
        const components = sampleComponents();
        expect(hashSeaportOrderComponents(components)).toBe(
            hashStruct({
                data: components,
                primaryType: "OrderComponents",
                types: SEAPORT_ORDER_TYPES,
            }),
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
                protocol_data: { parameters: { ...rawParameters, salt: "-1" } },
            }),
        ).toBeNull();
    });

    it("normalizes valid components and rejects out-of-range integers or malformed bytes32 values", () => {
        const components = sampleComponents();
        expect(
            normalizeSeaportOrderComponents({
                ...components,
                offerer: components.offerer.toLowerCase() as `0x${string}`,
            }),
        ).toEqual(components);

        expect(() =>
            normalizeSeaportOrderComponents({
                ...components,
                orderType: 256,
            }),
        ).toThrow("Invalid uint8 orderType");

        expect(() => requireSeaportBytes32("0x1234", "orderHash")).toThrow(
            "Invalid bytes32 orderHash",
        );
    });
});
