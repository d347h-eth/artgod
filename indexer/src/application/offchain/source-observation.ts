import { createHash } from "node:crypto";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import {
    getOpenSeaPayload,
    getOpenSeaProtocolData,
    OPENSEA_STREAM_EVENT_TYPE as STREAM,
} from "@artgod/shared/opensea/payload";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
    type OffchainOrderRawPayload,
    VVV_ORDER_SIDE,
} from "../../domain/offchain-jobs.js";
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
