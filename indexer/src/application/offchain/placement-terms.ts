import { ceilWeiPerUnit } from "@artgod/shared/trading/open-sea-bidding-offers";
import { OPENSEA_MAINNET_SECURITY_POLICY as openSeaPolicy } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    getOpenSeaPayload,
    getOpenSeaProtocolParameters,
    OPENSEA_STREAM_EVENT_TYPE,
} from "@artgod/shared/opensea/payload";
import { OPENSEA_REST_EVENT_TYPE } from "../../domain/offchain-jobs.js";
import { checkDeliveryDeadline } from "../market-delivery-deadline.js";
import { zeroAddress } from "viem";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import {
    changeEnvelope,
    ORDERBOOK_VENUE,
    type ChangeRef,
    type MarketChange,
    type PlacementTerms,
} from "../../domain/orderbook.js";
import type { OffchainOrderRawPayload } from "../../domain/offchain-jobs.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import type { QueuePort } from "../../ports/queue.js";
import type { TokenSetRegistryPort } from "../../ports/token-sets.js";
import type { OrderUpsertPayload } from "../../domain/order-jobs.js";
import {
    ORDER_SOURCE_SCOPE_KIND,
    type SeaportOrderData,
} from "../../domain/orders.js";
import { normalizeOrderUpsert } from "./dispatch.js";
import {
    computeSeaportOrderHash,
    recoverSeaportSigner,
    SEAPORT_V16_ADDRESS,
} from "./seaport-protocol.js";
import {
    extractSeaportSellTerms,
    normalizeSeaportOrderData,
} from "./seaport-order-data.js";

export interface OrderbookChangePort {
    delivery(ref: ChangeRef, collectionId: number): MarketChange | undefined;
    change(id: number, collectionId: number): MarketChange | undefined;
    saveTerms(change: MarketChange, terms: PlacementTerms): void;
}
const unpriced = (): PlacementTerms => ({
    order: null,
    price: null,
    restricted: false,
    verifiedHash: null,
});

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
    if (body.side !== "listing" && body.side !== "offer") return null;
    const sell = body.side === "listing";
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

async function verifiedHash(
    data: SeaportOrderData | undefined | null,
    hash: string,
    chainId: number,
) {
    if (!data?.signature) return null;
    try {
        return computeSeaportOrderHash(data).toLowerCase() === hash &&
            (await recoverSeaportSigner(chainId, data)).toLowerCase() ===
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
    if (!change.raw_json) return unpriced();
    const raw = JSON.parse(change.raw_json) as OffchainOrderRawPayload;
    recordRaw?.(raw);
    if (!change.present) return unpriced();
    const vvv = change.venue === ORDERBOOK_VENUE.Vvv;
    if (change.venue === ORDERBOOK_VENUE.OpenSea && !hasCashTerms(raw))
        return unpriced();
    const order = vvv
        ? vvvOrder(raw, change.contract)
        : normalizeOrderUpsert(sets, raw, change.observed_at, weth);
    if (!order || order.contract.toLowerCase() !== change.contract)
        return unpriced();
    const data = order.seaportData;
    const hash = await verifiedHash(data, change.native_id, change.chain_id);
    const currency = order.currency?.toLowerCase();
    let price = order.price ?? null;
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
    const body = asRecord(raw.payload);
    if (vvv && (!hash || body.fillable !== true || body.status !== "active"))
        price = null;
    if (data && order.side === "buy" && price) {
        const quoted = BigInt(price),
            quantity = BigInt(order.quantity ?? "1");
        const gross = data.offer.reduce(
            (sum, item) => sum + BigInt(item.startAmount),
            0n,
        );
        const unit =
            quantity > 1n &&
            quoted !== gross &&
            ceilWeiPerUnit(gross, quantity) === quoted;
        let net = gross;
        for (const item of data.consideration) {
            if (item.itemType !== "0" && item.itemType !== "1") continue;
            if (
                ![zeroAddress, weth.toLowerCase()].includes(
                    item.token.toLowerCase(),
                ) ||
                item.startAmount !== item.endAmount
            ) {
                net = 0n;
                break;
            }
            net -= BigInt(item.startAmount);
        }
        if (
            data.offer.some(
                (item) => item.itemType !== "0" && item.itemType !== "1",
            )
        )
            net = 0n;
        price =
            net > 0n
                ? (unit ? ceilWeiPerUnit(net, quantity) : net).toString()
                : null;
    }
    // The usual public OpenSea signed-zone offer is an optimistic quote.
    // Its order type alone supplies no adverse evidence about this seller.
    const publicOpenSeaZone =
        change.venue === ORDERBOOK_VENUE.OpenSea &&
        change.chain_id === openSeaPolicy.chainId &&
        data?.protocolAddress.toLowerCase() ===
            openSeaPolicy.seaportAddress.toLowerCase() &&
        data.zone.toLowerCase() === openSeaPolicy.signedZoneAddress &&
        data.zoneHash.toLowerCase() === openSeaPolicy.zeroBytes32;
    const restricted =
        !!data &&
        (data.orderType === "2" || data.orderType === "3") &&
        !publicOpenSeaZone;
    return {
        order: { ...order, rawPayload: undefined },
        price,
        restricted,
        verifiedHash: hash,
        unavailable:
            vvv && (body.fillable === false || body.status !== "active"),
    };
}
export async function forwardPlacement(
    job: JobEnvelope<ChangeRef>,
    changes: OrderbookChangePort,
    sets: TokenSetRegistryPort,
    queue: Pick<QueuePort, "publish">,
    weth: string,
    recordRaw?: (raw: OffchainOrderRawPayload) => void,
) {
    const change = changes.delivery(job.payload, job.collectionId!);
    if (!change) return;
    if (change.chain_id !== job.chainId)
        throw new Error("Orderbook reference chain mismatch");
    const normalize = async (part: MarketChange | undefined) => {
        if (part && part.settled_at === null && !part.terms_json) {
            let terms: PlacementTerms;
            try {
                terms = await placementTerms(part, sets, weth, recordRaw);
            } catch (error) {
                if (String(error).includes("SQLITE_")) throw error;
                const invalid = new Error(String(error));
                invalid.name = "InvalidMarketEvidence";
                throw invalid;
            }
            changes.saveTerms(part, terms);
        }
    };
    if (change.replacement_id) {
        const replacement = changes.change(
            change.replacement_id,
            change.collection_id,
        );
        if (replacement && replacement.market_id !== change.market_id)
            throw new Error(
                "Orderbook replacement belongs to a different market",
            );
        await normalize(replacement);
    }
    await normalize(change);
    if (!changes.delivery(job.payload, job.collectionId!)) return;
    const next = changeEnvelope(change, true);
    checkDeliveryDeadline();
    await queue.publish(next.queue, next);
}
