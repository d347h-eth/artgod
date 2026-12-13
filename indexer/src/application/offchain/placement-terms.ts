import { MarketAttemptTimeout } from "../market-work-deadline.js";
import { getSqliteErrorCode } from "@artgod/shared/database/sqlite-errors";
import type { OrderbookChangePort } from "../../ports/orderbook-changes.js";
import { sellerProceeds } from "@artgod/shared/market-data/seller-proceeds";
import { ceilWeiPerUnit } from "@artgod/shared/trading/open-sea-bidding-offers";
import { isSellerRestricted } from "@artgod/shared/market-data/seller-eligibility";
import {
    getOpenSeaPayload,
    getOpenSeaProtocolParameters,
    OPENSEA_STREAM_EVENT_TYPE,
} from "@artgod/shared/opensea/payload";
import {
    OPENSEA_REST_EVENT_TYPE,
    VVV_ORDER_SIDE,
} from "../../domain/offchain-jobs.js";
import { zeroAddress } from "viem";
import {
    asRecord,
    tryParseAddress,
    tryParseHash,
} from "@artgod/shared/offchain/normalizer-utils";
import {
    type MarketWork,
    UNPRICED_PLACEMENT,
    InvalidMarketEvidence,
    ORDERBOOK_VENUE,
    type MarketChange,
    type PlacementTerms,
} from "../../domain/orderbook.js";
import type { OffchainOrderRawPayload } from "../../domain/offchain-jobs.js";
import type { TokenSetRegistryPort } from "../../ports/token-sets.js";
import type { OrderUpsertPayload } from "../../domain/order-jobs.js";
import {
    ORDER_SOURCE_SCOPE_KIND,
    type SeaportOrderData,
} from "../../domain/orders.js";
import { normalizeOrderUpsert } from "./dispatch.js";
import {
    matchingSeaportOrderHash,
    recoverSeaportSigner,
    SEAPORT_V16_ADDRESS,
} from "./seaport-protocol.js";
import {
    extractSeaportSellTerms,
    normalizeSeaportOrderData,
} from "./seaport-order-data.js";

/** The ingest process owns this checkpoint. Orders discovers its committed
 * terms independently; it can also consume a withdrawal without preparation. */
export async function preparePlacement(
    work: MarketWork,
    changes: Pick<OrderbookChangePort, "pendingChange" | "saveTerms">,
    sets: TokenSetRegistryPort,
    weth: string,
    recordRaw?: (raw: OffchainOrderRawPayload) => void,
) {
    const change = changes.pendingChange(work);
    if (!change || !change.present || change.terms_json) return;
    let terms: PlacementTerms;
    try {
        terms = await placementTerms(change, sets, weth, recordRaw);
    } catch (error) {
        if (
            error instanceof MarketAttemptTimeout ||
            getSqliteErrorCode(error) !== undefined
        )
            throw error;
        throw new InvalidMarketEvidence(String(error));
    }
    changes.saveTerms(change, terms);
}
function vvvOrder(
    raw: OffchainOrderRawPayload,
    contract: string,
): OrderUpsertPayload | null {
    const body = asRecord(raw.payload),
        protocol = asRecord(body.order),
        p = asRecord(protocol.parameters);
    if (!Array.isArray(p.consideration) || !Array.isArray(p.offer)) return null;
    const data = normalizeSeaportOrderData({
        protocol_address: SEAPORT_V16_ADDRESS,
        protocol_data: {
            ...protocol,
            parameters: {
                ...p,
                totalOriginalConsiderationItems:
                    p.totalOriginalConsiderationItems ?? p.consideration.length,
            },
        },
    });
    if (!data) return null;
    if (
        body.side !== VVV_ORDER_SIDE.Listing &&
        body.side !== VVV_ORDER_SIDE.Offer
    )
        return null;
    const sell = body.side === VVV_ORDER_SIDE.Listing;
    const incoming = sell ? data.offer : data.consideration;
    const nft = incoming.filter(
        (item) => item.itemType === "2" || item.itemType === "3",
    );
    if (
        nft.length !== 1 ||
        nft[0]!.token.toLowerCase() !== contract ||
        nft[0]!.startAmount !== nft[0]!.endAmount
    )
        return null;
    const pay = sell ? data.consideration : data.offer;
    if (
        !pay.length ||
        pay.some(
            (item) =>
                !["0", "1"].includes(item.itemType) ||
                item.startAmount !== item.endAmount ||
                item.token !== pay[0]!.token,
        )
    )
        return null;
    if (sell && data.offer.length !== 1) return null;
    let price = sell
        ? extractSeaportSellTerms(data)?.price
        : pay
              .reduce((sum, item) => sum + BigInt(item.startAmount), 0n)
              .toString();
    if (!price) return null;
    const quantity = BigInt(nft[0]!.startAmount);
    if (
        !sell &&
        quantity > 1n &&
        (data.orderType === "1" || data.orderType === "3")
    )
        price = ceilWeiPerUnit(BigInt(price), quantity).toString();
    return {
        chainId: raw.chainId,
        collectionId: raw.collectionId,
        orderId: raw.orderId!,
        source: raw.source,
        kind: "seaport",
        side: sell ? "sell" : "buy",
        maker: data.offerer,
        contract,
        tokenId: nft[0]!.identifierOrCriteria,
        quantity: nft[0]!.startAmount,
        sourceScopeKind: ORDER_SOURCE_SCOPE_KIND.Token,
        price,
        currency: pay[0]!.token,
        validFrom: Number(data.startTime),
        validUntil: Number(data.endTime),
        seaportData: data,
        rawSourceKind: "rest",
        observedAt: Math.floor(raw.receivedAt / 1000),
        validateAfterUpsert: true,
    };
}

type VvvListingsOrderTerms = {
    order: OrderUpsertPayload;
    buyerPaysWei: string;
};

function vvvListingsApiOrder(
    raw: OffchainOrderRawPayload,
    body: Record<string, unknown>,
    contract: string,
): VvvListingsOrderTerms {
    const orderHash = tryParseHash(body.orderHash);
    const seller = tryParseAddress(body.seller);
    const tokenId =
        typeof body.tokenId === "string" && /^(0|[1-9]\d*)$/.test(body.tokenId)
            ? body.tokenId
            : null;
    const priceWei = parseUnsignedWei(body.priceWei);
    const buyerPaysWei = parseUnsignedWei(body.buyerPaysWei);
    if (
        !orderHash ||
        orderHash !== raw.orderId?.toLowerCase() ||
        !seller ||
        !tokenId ||
        !priceWei ||
        !buyerPaysWei ||
        BigInt(buyerPaysWei) < BigInt(priceWei) ||
        !isUnixSeconds(body.listedAt) ||
        !isUnixSeconds(body.expiresAt) ||
        body.expiresAt <= body.listedAt
    ) {
        throw new Error("Invalid VVV listings API order");
    }
    // Keep VVV's listed amount in Orders and its fee-inclusive buyer cost on the placement.
    return {
        order: {
            chainId: raw.chainId,
            collectionId: raw.collectionId,
            orderId: orderHash,
            kind: "seaport",
            side: "sell",
            maker: seller,
            contract,
            tokenId,
            sourceScopeKind: ORDER_SOURCE_SCOPE_KIND.Token,
            quantity: "1",
            price: priceWei,
            currency: zeroAddress,
            validFrom: body.listedAt,
            validUntil: body.expiresAt,
            source: raw.source,
            rawSourceKind: "rest",
            observedAt: Math.floor(raw.receivedAt / 1000),
            // VVV publishes only orders it currently considers fillable and omits signed Seaport terms.
            validateAfterUpsert: false,
        },
        buyerPaysWei,
    };
}

function parseUnsignedWei(value: unknown): string | null {
    return typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)
        ? value
        : null;
}

function isUnixSeconds(value: unknown): value is number {
    return (
        typeof value === "number" && Number.isSafeInteger(value) && value > 0
    );
}

async function verifiedHash(
    data: SeaportOrderData | undefined | null,
    hash: string | null,
    chainId: number,
) {
    if (!hash || !data?.signature) return null;
    try {
        return (await recoverSeaportSigner(chainId, data)).toLowerCase() ===
            data.offerer.toLowerCase()
            ? hash
            : null;
    } catch {
        return null;
    }
}

function hasCashTerms(raw: OffchainOrderRawPayload) {
    const body = getOpenSeaPayload(raw.payload),
        params = getOpenSeaProtocolParameters(body);
    const sell =
        raw.eventType === OPENSEA_REST_EVENT_TYPE.Listing ||
        raw.eventType === OPENSEA_STREAM_EVENT_TYPE.ItemListed;
    const pay = sell ? params.consideration : params.offer;
    if (Array.isArray(pay) && pay.length) {
        // A signed NFT leg on the payment side makes this barter even when
        // the venue supplies a convenient numeric display value.
        if (
            pay.some(
                (item) => ![0, 1].includes(Number(asRecord(item).itemType)),
            )
        )
            return false;
        if (pay.some((item) => asRecord(item).startAmount != null)) return true;
    }
    const price = asRecord(body.price);
    return (
        body.base_price != null ||
        body.current_price != null ||
        price.value != null ||
        asRecord(price.current).value != null
    );
}

export async function placementTerms(
    change: MarketChange,
    sets: TokenSetRegistryPort,
    weth: string,
    recordRaw?: (raw: OffchainOrderRawPayload) => void,
): Promise<PlacementTerms> {
    if (!change.raw_json) return UNPRICED_PLACEMENT;
    const raw = JSON.parse(change.raw_json) as OffchainOrderRawPayload;
    recordRaw?.(raw);
    if (!change.present) return UNPRICED_PLACEMENT;
    const vvv = change.venue === ORDERBOOK_VENUE.Vvv;
    const body = asRecord(raw.payload);
    const listingsApi = vvv && body.orderHash !== undefined;
    const listingsApiOrder = listingsApi
        ? vvvListingsApiOrder(raw, body, change.contract)
        : null;
    if (change.venue === ORDERBOOK_VENUE.OpenSea && !hasCashTerms(raw))
        return UNPRICED_PLACEMENT;
    const order = vvv
        ? (listingsApiOrder?.order ?? vvvOrder(raw, change.contract))
        : normalizeOrderUpsert(sets, raw, change.observed_at, weth);
    if (!order || order.contract.toLowerCase() !== change.contract)
        return UNPRICED_PLACEMENT;
    const data = order.seaportData;
    const componentHash = matchingSeaportOrderHash(data, change.native_id);
    const hash = await verifiedHash(data, componentHash, change.chain_id);
    const currency = order.currency?.toLowerCase();
    let price = listingsApiOrder?.buyerPaysWei ?? order.price ?? null;
    if (!currency || ![zeroAddress, weth.toLowerCase()].includes(currency))
        price = null;
    if (
        data &&
        order.side === "sell" &&
        (data.offer.length !== 1 ||
            !["2", "3"].includes(data.offer[0]!.itemType) ||
            data.consideration.some(
                (item) =>
                    !["0", "1"].includes(item.itemType) ||
                    item.startAmount !== item.endAmount ||
                    item.token.toLowerCase() !== currency,
            ))
    )
        price = null;
    if (
        vvv &&
        !listingsApiOrder &&
        (!hash || body.fillable !== true || body.status !== "active")
    )
        price = null;
    if (order.side === "buy")
        price = sellerProceeds(price, order.quantity, data, weth);
    return {
        snapshotListing: raw.snapshotListing,
        order: { ...order, rawPayload: undefined },
        price,
        restricted: isSellerRestricted(change.venue, change.chain_id, data),
        verifiedHash: hash,
        componentHash,
        unavailable:
            vvv &&
            !listingsApiOrder &&
            (body.fillable === false || body.status !== "active"),
    };
}
