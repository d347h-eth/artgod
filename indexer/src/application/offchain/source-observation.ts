import { createHash } from "node:crypto";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import {
    getOpenSeaPayload,
    getOpenSeaProtocolData,
    getOpenSeaProtocolParameters,
    OPENSEA_STREAM_EVENT_TYPE as STREAM,
} from "@artgod/shared/opensea/payload";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    offchainObservationSeconds,
    isReceivedSnapshotSecond,
    LISTING_DATE_ISSUE,
    type SnapshotListing,
    OPENSEA_REST_EVENT_TYPE,
    type OffchainOrderRawPayload,
    VVV_ORDER_SIDE,
} from "../../domain/offchain-jobs.js";
import { admitsOrderObservation } from "../../domain/order-retention.js";
import { ORDERBOOK_VENUE } from "../../domain/orderbook.js";

const positiveStreamEvents = new Set<string>([
    STREAM.ItemListed,
    STREAM.ItemReceivedBid,
    STREAM.ItemReceivedOffer,
    STREAM.CollectionOffer,
    STREAM.TraitOffer,
]);
export function isPlacementSighting(raw: OffchainOrderRawPayload): boolean {
    return (
        !!raw.orderId &&
        (raw.channel !== OFFCHAIN_OBSERVATION_CHANNEL.Stream ||
            positiveStreamEvents.has(raw.eventType))
    );
}

const withdrawals = new Set<string>([
    STREAM.ItemCancelled,
    STREAM.OrderInvalidate,
    STREAM.OrderInvalidation,
    STREAM.ItemSold,
]);
export function isPlacementWithdrawal(raw: OffchainOrderRawPayload) {
    return (
        !!raw.orderId &&
        raw.channel === OFFCHAIN_OBSERVATION_CHANNEL.Stream &&
        withdrawals.has(raw.eventType)
    );
}
export function isPlacementRevalidation(raw: OffchainOrderRawPayload) {
    return (
        !!raw.orderId &&
        (raw.eventType === STREAM.OrderRevalidate ||
            raw.eventType === STREAM.OrderRevalidation)
    );
}

export function hasOpenSeaCashTerms(raw: OffchainOrderRawPayload) {
    const body = getOpenSeaPayload(raw.payload),
        params = getOpenSeaProtocolParameters(body);
    const sell =
        raw.eventType === OPENSEA_REST_EVENT_TYPE.Listing ||
        raw.eventType === STREAM.ItemListed;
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

/** A stream frame known to fail price admission cannot replace the
 * only pending listing evidence. Preparation still verifies the full order. */
export function canReviseSnapshotListing(raw: OffchainOrderRawPayload) {
    return (
        raw.eventType === STREAM.ItemListed &&
        hasOpenSeaCashTerms(raw) &&
        admitsOrderObservation(
            null,
            offchainObservationSeconds(raw),
            Math.floor(raw.receivedAt / 1000),
        )
    );
}

/** Called only for a new identity after its market has completed a read.
 * Seaport startTime controls validity, not when the listing was posted. */
export function snapshotListing(
    raw: OffchainOrderRawPayload,
    baseline: number,
): SnapshotListing | undefined {
    const body = asRecord(raw.payload);
    let posted: unknown;
    if (
        raw.source === ORDERBOOK_VENUE.OpenSea &&
        raw.eventType === OPENSEA_REST_EVENT_TYPE.Listing
    )
        posted = body.order_created_at;
    else if (
        raw.source === ORDERBOOK_VENUE.Vvv &&
        raw.eventType === VVV_ORDER_SIDE.Listing &&
        body.orderHash
    )
        posted = body.listedAt;
    else return;
    if (posted == null) return LISTING_DATE_ISSUE.Missing;
    if (!isReceivedSnapshotSecond(posted, raw.receivedAt))
        return LISTING_DATE_ISSUE.Invalid;
    // Returning baseline identities can outlive both receipts and placements.
    return posted <= baseline ? undefined : posted;
}

// Compare source terms before allocating a durable job. Transport times and debug fields
// can change on every request. Signed data and source fillability can change independently.
export function describeSighting(raw: OffchainOrderRawPayload) {
    const vvv = raw.source === ORDERBOOK_VENUE.Vvv;
    const body = vvv ? asRecord(raw.payload) : getOpenSeaPayload(raw.payload);
    const protocol = asRecord(vvv ? body.order : getOpenSeaProtocolData(body));
    const parameters = asRecord(protocol.parameters);
    const vvvListingsApi = vvv && typeof body.orderHash === "string";
    const listing = vvv
        ? body.side === VVV_ORDER_SIDE.Listing
        : raw.eventType === OPENSEA_REST_EVENT_TYPE.Listing ||
          raw.eventType === STREAM.ItemListed;
    const nft = Array.isArray(parameters.offer)
        ? asRecord(parameters.offer[0])
        : {};
    const seller = vvvListingsApi ? body.seller : parameters.offerer;
    const tokenId = vvvListingsApi ? body.tokenId : nft.identifierOrCriteria;
    const sellerTarget =
        listing && typeof seller === "string" && tokenId != null
            ? JSON.stringify([seller.toLowerCase(), String(tokenId)])
            : null;
    const fingerprint = createHash("sha256")
        .update(
            JSON.stringify([
                listing ? "listing" : "offer",
                protocol,
                body.protocol_address ?? body.protocolAddress,
                body.status,
                body.fillable,
                body.price,
                body.priceWei,
                body.current_price,
                body.base_price,
                body.payment_token,
                body.quantity,
                body.criteria,
                body.item,
                body.maker,
                body.taker,
                body.orderHash,
                body.seller,
                body.tokenId,
                body.buyerPaysWei,
                body.listedAt,
                body.expiresAt,
            ]),
        )
        .digest("hex");
    return { fingerprint, sellerTarget };
}
