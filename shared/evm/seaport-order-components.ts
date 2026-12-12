import {
    getAddress,
    hashStruct,
    maxUint256,
    type Address,
    type Hash,
    type Hex,
} from "viem";

const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const CANONICAL_UINT_STRING_PATTERN = /^(?:0|[1-9]\d*|0x[0-9a-fA-F]+)$/;

// Canonical EIP-712 type definitions for Seaport 1.6 OrderComponents.
export const SEAPORT_ORDER_TYPES = {
    OrderComponents: [
        { name: "offerer", type: "address" },
        { name: "zone", type: "address" },
        { name: "offer", type: "OfferItem[]" },
        { name: "consideration", type: "ConsiderationItem[]" },
        { name: "orderType", type: "uint8" },
        { name: "startTime", type: "uint256" },
        { name: "endTime", type: "uint256" },
        { name: "zoneHash", type: "bytes32" },
        { name: "salt", type: "uint256" },
        { name: "conduitKey", type: "bytes32" },
        { name: "counter", type: "uint256" },
    ],
    OfferItem: [
        { name: "itemType", type: "uint8" },
        { name: "token", type: "address" },
        { name: "identifierOrCriteria", type: "uint256" },
        { name: "startAmount", type: "uint256" },
        { name: "endAmount", type: "uint256" },
    ],
    ConsiderationItem: [
        { name: "itemType", type: "uint8" },
        { name: "token", type: "address" },
        { name: "identifierOrCriteria", type: "uint256" },
        { name: "startAmount", type: "uint256" },
        { name: "endAmount", type: "uint256" },
        { name: "recipient", type: "address" },
    ],
} as const;

export type SeaportOfferItem = {
    itemType: number;
    token: Address;
    identifierOrCriteria: bigint;
    startAmount: bigint;
    endAmount: bigint;
};

export type SeaportConsiderationItem = SeaportOfferItem & {
    recipient: Address;
};

export type SeaportOrderComponents = {
    offerer: Address;
    zone: Address;
    offer: SeaportOfferItem[];
    consideration: SeaportConsiderationItem[];
    orderType: number;
    startTime: bigint;
    endTime: bigint;
    zoneHash: Hex;
    salt: bigint;
    conduitKey: Hex;
    counter: bigint;
};

// Computes the canonical Seaport EIP-712 OrderComponents struct hash (order hash).
export function hashSeaportOrderComponents(
    orderComponents: SeaportOrderComponents,
): Hash {
    return hashStruct({
        data: orderComponents,
        primaryType: "OrderComponents",
        types: SEAPORT_ORDER_TYPES,
    });
}

// Validates and lowercases a 32-byte hex string (bytes32 / order hash).
export function requireSeaportBytes32(value: unknown, label: string): Hash {
    const text = requireString(value, label);
    if (!BYTES32_PATTERN.test(text)) {
        throw new Error(`Invalid bytes32 ${label}`);
    }
    return text.toLowerCase() as Hash;
}

// Normalizes and validates every address, integer, and bytes32 field of Seaport OrderComponents.
export function normalizeSeaportOrderComponents(
    input: SeaportOrderComponents,
): SeaportOrderComponents {
    return {
        offerer: getAddress(input.offerer),
        zone: getAddress(input.zone),
        offer: input.offer.map((item) => ({
            itemType: parseUint8(item.itemType, "offer.itemType"),
            token: getAddress(item.token),
            identifierOrCriteria: parseUint256(
                item.identifierOrCriteria,
                "offer.identifierOrCriteria",
            ),
            startAmount: parseUint256(item.startAmount, "offer.startAmount"),
            endAmount: parseUint256(item.endAmount, "offer.endAmount"),
        })),
        consideration: input.consideration.map((item) => ({
            itemType: parseUint8(item.itemType, "consideration.itemType"),
            token: getAddress(item.token),
            identifierOrCriteria: parseUint256(
                item.identifierOrCriteria,
                "consideration.identifierOrCriteria",
            ),
            startAmount: parseUint256(
                item.startAmount,
                "consideration.startAmount",
            ),
            endAmount: parseUint256(item.endAmount, "consideration.endAmount"),
            recipient: getAddress(item.recipient),
        })),
        orderType: parseUint8(input.orderType, "orderType"),
        startTime: parseUint256(input.startTime, "startTime"),
        endTime: parseUint256(input.endTime, "endTime"),
        zoneHash: requireSeaportBytes32(input.zoneHash, "zoneHash"),
        salt: parseUint256(input.salt, "salt"),
        conduitKey: requireSeaportBytes32(input.conduitKey, "conduitKey"),
        counter: parseUint256(input.counter, "counter"),
    };
}

// Extracts and validates canonical Seaport 1.6 OrderComponents from a raw OpenSea order payload.
export function extractSeaportOrderComponentsFromRawOrder(
    rawOrder: unknown,
): SeaportOrderComponents | null {
    const root = asOptionalRecord(rawOrder);
    if (!root) {
        return null;
    }
    const protocolData =
        asOptionalRecord(root.protocol_data) ??
        asOptionalRecord(root.protocolData);
    const parameters =
        asOptionalRecord(protocolData?.parameters) ??
        asOptionalRecord(root.parameters) ??
        (typeof root.offerer === "string" ? root : null);
    if (!parameters) {
        return null;
    }

    try {
        const offerRaw = Array.isArray(parameters.offer)
            ? parameters.offer
            : null;
        const considerationRaw = Array.isArray(parameters.consideration)
            ? parameters.consideration
            : null;
        if (!offerRaw || !considerationRaw) {
            return null;
        }

        const offer = offerRaw.map((item) => parseOfferItem(item));
        const consideration = considerationRaw.map((item) =>
            parseConsiderationItem(item),
        );
        return normalizeSeaportOrderComponents({
            offerer: getAddress(requireString(parameters.offerer, "offerer")),
            zone: getAddress(requireString(parameters.zone, "zone")),
            offer,
            consideration,
            orderType: parseUint8(parameters.orderType, "orderType"),
            startTime: parseUint256(parameters.startTime, "startTime"),
            endTime: parseUint256(parameters.endTime, "endTime"),
            zoneHash: requireSeaportBytes32(parameters.zoneHash, "zoneHash"),
            salt: parseUint256(parameters.salt, "salt"),
            conduitKey: requireSeaportBytes32(
                parameters.conduitKey,
                "conduitKey",
            ),
            counter: parseUint256(parameters.counter, "counter"),
        });
    } catch {
        return null;
    }
}

function parseOfferItem(raw: unknown): SeaportOfferItem {
    const record = asOptionalRecord(raw);
    if (!record) {
        throw new Error("Invalid offer item");
    }
    return {
        itemType: parseUint8(record.itemType, "offer.itemType"),
        token: getAddress(requireString(record.token, "offer.token")),
        identifierOrCriteria: parseUint256(
            record.identifierOrCriteria,
            "offer.identifierOrCriteria",
        ),
        startAmount: parseUint256(record.startAmount, "offer.startAmount"),
        endAmount: parseUint256(record.endAmount, "offer.endAmount"),
    };
}

function parseConsiderationItem(raw: unknown): SeaportConsiderationItem {
    const record = asOptionalRecord(raw);
    if (!record) {
        throw new Error("Invalid consideration item");
    }
    return {
        ...parseOfferItem(record),
        recipient: getAddress(
            requireString(record.recipient, "consideration.recipient"),
        ),
    };
}

function parseUint8(value: unknown, label: string): number {
    const parsed = Number(parseUint256(value, label));
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 255) {
        throw new Error(`Invalid uint8 ${label}`);
    }
    return parsed;
}

function parseUint256(value: unknown, label: string): bigint {
    if (typeof value === "bigint") {
        if (value < 0n || value > maxUint256) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        return value;
    }
    if (typeof value === "number") {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        return BigInt(value);
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (!CANONICAL_UINT_STRING_PATTERN.test(trimmed)) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        const parsed = BigInt(trimmed);
        if (parsed < 0n || parsed > maxUint256) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        return parsed;
    }
    throw new Error(`Invalid uint256 ${label}`);
}

function requireString(value: unknown, label: string): string {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`Missing ${label}`);
    }
    return value.trim();
}

function asOptionalRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}
