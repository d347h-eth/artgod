import type { RawOrderPayload } from "./normalize.js";
import {
    asObject,
    asRecord,
    assertAddress,
    parseOptionalAddress,
    toBigInt,
} from "@artgod/shared/offchain/normalizer-utils";
import { ORDER_SOURCE_SCOPE_KIND } from "../../domain/orders.js";
import { OPENSEA_REST_EVENT_TYPE } from "../../domain/offchain-jobs.js";
import {
    extractSeaportSellTerms,
    normalizeSeaportOrderData,
    sumFixedCurrencyItems,
} from "./seaport-order-data.js";
import { normalizeOpenSeaBuyOrder } from "./opensea-bidding-order-terms.js";
import {
    getOpenSeaProtocolData,
    parseOpenSeaOrderHash,
} from "@artgod/shared/opensea/payload";

const NFT_ITEM_TYPES = new Set([2, 3, 4, 5]);
const PAYMENT_ITEM_TYPES = new Set([0, 1]);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export function normalizeOpenSeaRestOrder(
    recordType: string,
    raw: unknown,
    wethAddress?: string,
): RawOrderPayload | null {
    const payload = asObject(raw, "payload");

    switch (recordType) {
        case OPENSEA_REST_EVENT_TYPE.Listing:
            return normalizeRestListing(payload);
        case OPENSEA_REST_EVENT_TYPE.ItemOffer:
        case OPENSEA_REST_EVENT_TYPE.CollectionOffer:
        case OPENSEA_REST_EVENT_TYPE.TraitOffer:
            return normalizeOpenSeaBuyOrder(
                payload,
                { recordType },
                wethAddress,
            );
        default:
            return null;
    }
}

function normalizeRestListing(
    payload: Record<string, unknown>,
): RawOrderPayload {
    const seaportData = normalizeSeaportOrderData(payload);
    const protocolTerms = extractSeaportSellTerms(seaportData);
    const parameters = parseProtocolParameters(getOpenSeaProtocolData(payload));
    const nftItem = requireNftItem(parameters.offer, "offer");
    const paymentItem = findPaymentItem(parameters.consideration);

    return {
        orderId: parseOpenSeaOrderHash(payload),
        kind: "seaport",
        side: "sell",
        maker:
            protocolTerms?.maker ??
            assertAddress(
                parameters.offerer,
                "protocol_data.parameters.offerer",
            ),
        taker: parseOptionalAddress(payload.taker, "taker"),
        contract:
            protocolTerms?.contract ??
            assertAddress(
                nftItem.token,
                "protocol_data.parameters.offer.token",
            ),
        tokenId:
            protocolTerms?.tokenId ??
            identifierToString(
                nftItem.identifierOrCriteria,
                "protocol_data.parameters.offer.identifierOrCriteria",
            ),
        sourceScopeKind: ORDER_SOURCE_SCOPE_KIND.Token,
        sourceSchema: null,
        sourceCriteriaRoot: null,
        price: protocolTerms?.price ?? extractListingPrice(payload, parameters),
        currency:
            protocolTerms?.currency ??
            (paymentItem
                ? assertAddress(
                      paymentItem.token,
                      "protocol_data.parameters.consideration.token",
                  )
                : ZERO_ADDRESS),
        validFrom:
            protocolTerms?.validFrom ??
            unixSecondsToNumber(parameters.startTime, "startTime"),
        validUntil:
            protocolTerms?.validUntil ??
            unixSecondsToNumber(parameters.endTime, "endTime"),
        seaportData,
    };
}

function parseProtocolParameters(value: unknown): Record<string, unknown> & {
    offer: unknown;
    consideration: unknown;
    offerer: unknown;
    startTime: unknown;
    endTime: unknown;
} {
    const protocolData = asObject(value, "protocol_data");
    return asObject(
        protocolData.parameters,
        "protocol_data.parameters",
    ) as Record<string, unknown> & {
        offer: unknown;
        consideration: unknown;
        offerer: unknown;
        startTime: unknown;
        endTime: unknown;
    };
}

function requireNftItem(items: unknown, name: string): Record<string, unknown> {
    const item = findNftItem(items);
    if (!item) {
        throw new Error(`Missing NFT item in ${name}`);
    }
    return item;
}

function findNftItem(items: unknown): Record<string, unknown> | null {
    if (!Array.isArray(items)) return null;
    for (const entry of items) {
        if (!entry || typeof entry !== "object") continue;
        const item = entry as Record<string, unknown>;
        const itemType = Number(item.itemType);
        if (!Number.isFinite(itemType) || !NFT_ITEM_TYPES.has(itemType)) {
            continue;
        }
        return item;
    }
    return null;
}

function findPaymentItem(items: unknown): Record<string, unknown> | null {
    if (!Array.isArray(items)) return null;
    for (const entry of items) {
        if (!entry || typeof entry !== "object") continue;
        const item = entry as Record<string, unknown>;
        const itemType = Number(item.itemType);
        if (!Number.isFinite(itemType) || !PAYMENT_ITEM_TYPES.has(itemType)) {
            continue;
        }
        return item;
    }
    return null;
}

function identifierToString(value: unknown, name: string): string {
    const identifier = toBigInt(value, name);
    return identifier.toString();
}

function unixSecondsToNumber(value: unknown, name: string): number | null {
    if (value == null) return null;
    return Number(toBigInt(value, name));
}

function extractListingPrice(
    payload: Record<string, unknown>,
    parameters: ReturnType<typeof parseProtocolParameters>,
): string | null {
    const current = asRecord(asRecord(payload.price).current);
    if (current.value !== undefined && current.value !== null) {
        return String(current.value);
    }
    return (
        sumFixedCurrencyItems(
            parameters.consideration,
            parameters.totalOriginalConsiderationItems,
        )?.amount ?? null
    );
}
