import type {
    SeaportConsiderationItem,
    SeaportOrderData,
    SeaportOrderItem,
} from "../../domain/orders.js";
import {
    asObject,
    asRecord,
    assertAddress,
    assertString,
    parseOptionalString,
    toBigInt,
    tryParseAddress,
} from "@artgod/shared/offchain/normalizer-utils";
import { getOpenSeaProtocolData } from "@artgod/shared/opensea/payload";

const NFT_ITEM_TYPES = new Set(["2", "3", "4", "5"]);
const PAYMENT_ITEM_TYPES = new Set(["0", "1"]);

export function normalizeSeaportOrderData(
    payload: Record<string, unknown>,
): SeaportOrderData | null {
    const protocolAddress = payload.protocol_address ?? payload.protocolAddress;
    const protocolData = getOpenSeaProtocolData(payload);
    if (!protocolAddress || !protocolData) {
        return null;
    }

    const normalizedProtocolAddress = assertAddress(
        protocolAddress,
        "protocol_address",
    );
    const protocol = asObject(protocolData, "protocol_data");
    const parameters = asObject(
        protocol.parameters,
        "protocol_data.parameters",
    );

    return {
        protocolAddress: normalizedProtocolAddress,
        signature: parseOptionalString(
            protocol.signature,
            "protocol_data.signature",
        ),
        offerer: assertAddress(parameters.offerer, "offerer"),
        zone: assertAddress(parameters.zone, "zone"),
        offer: parseOfferItems(parameters.offer),
        consideration: parseConsiderationItems(parameters.consideration),
        orderType: normalizeUint(parameters.orderType, "orderType"),
        startTime: normalizeUint(parameters.startTime, "startTime"),
        endTime: normalizeUint(parameters.endTime, "endTime"),
        zoneHash: assertString(parameters.zoneHash, "zoneHash"),
        salt: normalizeUint(parameters.salt, "salt"),
        conduitKey: assertString(parameters.conduitKey, "conduitKey"),
        totalOriginalConsiderationItems: normalizeUint(
            parameters.totalOriginalConsiderationItems,
            "totalOriginalConsiderationItems",
        ),
        counter: normalizeUint(parameters.counter, "counter"),
    };
}

export function extractSeaportSellTerms(
    seaportData: SeaportOrderData | null | undefined,
): {
    maker: string;
    contract: string;
    tokenId: string;
    currency: string;
    price: string;
    validFrom: number;
    validUntil: number;
} | null {
    if (!seaportData) return null;

    const nftItem = findSingleNftItem(seaportData.offer);
    const payment = sumFixedCurrencyItems(
        seaportData.consideration.filter((item) =>
            PAYMENT_ITEM_TYPES.has(item.itemType),
        ),
    );
    if (!nftItem || !payment) {
        return null;
    }

    return {
        maker: seaportData.offerer,
        contract: nftItem.token,
        tokenId: nftItem.identifierOrCriteria,
        currency: payment.currency,
        price: payment.amount,
        validFrom: toUnixSecondsNumber(seaportData.startTime),
        validUntil: toUnixSecondsNumber(seaportData.endTime),
    };
}

function parseOfferItems(value: unknown): SeaportOrderItem[] {
    if (!Array.isArray(value)) {
        throw new Error("Invalid offer: expected array");
    }

    return value.map((entry, index) => normalizeItem(entry, `offer[${index}]`));
}

function parseConsiderationItems(value: unknown): SeaportConsiderationItem[] {
    if (!Array.isArray(value)) {
        throw new Error("Invalid consideration: expected array");
    }

    return value.map((entry, index) => {
        const item = normalizeItem(entry, `consideration[${index}]`);
        const record = asObject(entry, `consideration[${index}]`);
        return {
            ...item,
            recipient: assertAddress(record.recipient, "recipient"),
        };
    });
}

function normalizeItem(value: unknown, name: string): SeaportOrderItem {
    const item = asObject(value, name);
    return {
        itemType: normalizeUint(item.itemType, `${name}.itemType`),
        token: assertAddress(item.token, `${name}.token`),
        identifierOrCriteria: normalizeUint(
            item.identifierOrCriteria,
            `${name}.identifierOrCriteria`,
        ),
        startAmount: normalizeUint(item.startAmount, `${name}.startAmount`),
        endAmount: normalizeUint(item.endAmount, `${name}.endAmount`),
    };
}

function normalizeUint(value: unknown, name: string): string {
    return toBigInt(value, name).toString();
}

function findSingleNftItem(
    items: SeaportOrderItem[] | SeaportConsiderationItem[],
): SeaportOrderItem | SeaportConsiderationItem | null {
    const nftItems = items.filter((item) => NFT_ITEM_TYPES.has(item.itemType));
    if (nftItems.length !== 1) {
        return null;
    }
    return nftItems[0] ?? null;
}

/** Sum every same-currency payment, including fees. When REST declares a count,
 * a shorter list cannot establish the buyer's total. */
export function sumFixedCurrencyItems(
    items: unknown,
    originalItemCount?: unknown,
): { currency: string; amount: string } | null {
    if (!Array.isArray(items) || !items.length) return null;
    if (
        originalItemCount != null &&
        BigInt(items.length) <
            toBigInt(originalItemCount, "totalOriginalConsiderationItems")
    ) {
        return null;
    }
    const currency = tryParseAddress(asRecord(items[0]).token);
    if (!currency) return null;
    let total = 0n;
    for (const entry of items) {
        const item = asRecord(entry);
        if (
            !PAYMENT_ITEM_TYPES.has(String(item.itemType)) ||
            tryParseAddress(item.token) !== currency ||
            item.startAmount == null
        ) {
            return null;
        }
        const start = toBigInt(item.startAmount, "consideration.startAmount");
        if (
            start < 0n ||
            (item.endAmount != null &&
                start !== toBigInt(item.endAmount, "consideration.endAmount"))
        ) {
            return null;
        }
        total += start;
    }

    return {
        currency,
        amount: total.toString(),
    };
}

function toUnixSecondsNumber(value: string): number {
    return Number(BigInt(value));
}
