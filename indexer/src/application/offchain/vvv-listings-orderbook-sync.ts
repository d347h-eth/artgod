import type {
    BookContext,
    OrderbookObserver,
} from "./orderbook-observability.js";
import {
    BOOK_FEED,
    BOOK_OPERATION,
    NOOP_ORDERBOOK_OBSERVER,
} from "./orderbook-observability.js";
import {
    type MarketBinding,
    type SourceIntake,
    ORDERBOOK_POLICY,
} from "../../domain/orderbook.js";
import type { FetchClaim, MarketReader } from "./market-fetch.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    VVV_ORDER_SIDE,
} from "../../domain/offchain-jobs.js";
import { collectMarketSnapshot } from "./market-snapshot.js";

export type VvvListing = {
    orderHash: string;
    tokenId: string;
    seller: string;
    priceWei: string;
    buyerPaysWei: string;
    listedAt: number;
    expiresAt: number;
};

export type VvvListingsSnapshot = {
    chainId: number;
    contract: string;
    count: number;
    /** Optional build time for the first history boundary. Membership is independent. */
    updatedAt?: number;
    listings: VvvListing[];
    responseBytes: number;
    headersMs: number;
    bodyMs: number;
    parseMs: number;
};

export interface VvvListingsApiPort {
    getListings(
        slug: string,
        context: BookContext,
        signal: AbortSignal,
    ): Promise<VvvListingsSnapshot>;
}

/** Reconcile the complete VVV listings response through the shared market intake. */
export class VvvListingsOrderbookSync {
    constructor(
        private readonly api: VvvListingsApiPort,
        private readonly intake: SourceIntake,
        private readonly observer: OrderbookObserver = NOOP_ORDERBOOK_OBSERVER,
    ) {}

    readonly read: MarketReader = async (claim, current, signal, finish) => {
        const { market, fetchId } = claim;
        const baseContext = {
            venue: market.venue,
            marketId: market.marketId,
            collectionId: market.collectionId,
            fetchId,
            attempt: claim.attempt,
        };
        await collectMarketSnapshot(
            this.intake,
            market,
            fetchId,
            current,
            signal,
            finish,
            this.observer,
            async (observe) => {
                const snapshot = await collectVvvListings(
                    this.api,
                    market,
                    baseContext,
                    signal,
                    this.observer,
                );
                for (
                    let offset = 0, page = 0;
                    offset < snapshot.listings.length;
                    offset += ORDERBOOK_POLICY.pageRows
                ) {
                    signal.throwIfAborted();
                    if (!current()) {
                        throw new Error("Orderbook fetch claim expired");
                    }
                    const listings = snapshot.listings.slice(
                        offset,
                        offset + ORDERBOOK_POLICY.pageRows,
                    );
                    const pageContext = {
                        ...baseContext,
                        feed: BOOK_FEED.Listings,
                        page: ++page,
                        rows: listings.length,
                        ...(page === 1
                            ? {
                                  responseBytes: snapshot.responseBytes,
                                  headersMs: snapshot.headersMs,
                                  bodyMs: snapshot.bodyMs,
                                  parseMs: snapshot.parseMs,
                              }
                            : {}),
                    };
                    await this.observer.measure(
                        BOOK_OPERATION.Intake,
                        pageContext,
                        async () => {
                            for (const listing of listings) {
                                signal.throwIfAborted();
                                if (!current()) {
                                    throw new Error(
                                        "Orderbook fetch claim expired",
                                    );
                                }
                                await observe({
                                    source: market.venue,
                                    chainId: market.chainId,
                                    collectionId: market.collectionId,
                                    receivedAt: Date.now(),
                                    sourceEventAt: listing.listedAt,
                                    channel:
                                        OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                                    orderId: listing.orderHash,
                                    dedupeKey: `${fetchId}:${listing.orderHash}`,
                                    eventType: VVV_ORDER_SIDE.Listing,
                                    runId: fetchId,
                                    payload: {
                                        orderHash: listing.orderHash,
                                        side: VVV_ORDER_SIDE.Listing,
                                        seller: listing.seller,
                                        tokenId: listing.tokenId,
                                        priceWei: listing.priceWei,
                                        buyerPaysWei: listing.buyerPaysWei,
                                        listedAt: listing.listedAt,
                                        expiresAt: listing.expiresAt,
                                    },
                                });
                            }
                        },
                    );
                }
                return snapshot.updatedAt;
            },
        );
    };
}

async function collectVvvListings(
    api: VvvListingsApiPort,
    market: MarketBinding,
    context: BookContext,
    signal: AbortSignal,
    observer: OrderbookObserver,
): Promise<VvvListingsSnapshot> {
    const snapshot = await api.getListings(market.slug, context, signal);
    if (
        snapshot.chainId !== market.chainId ||
        snapshot.contract.toLowerCase() !== market.contract.toLowerCase() ||
        snapshot.count !== snapshot.listings.length
    ) {
        throw new Error(
            "VVV returned a mismatched or incomplete listings response",
        );
    }
    observer.rows(market.venue, BOOK_FEED.Listings, snapshot.listings.length);
    observer.responseBytes(market.venue, snapshot.responseBytes);
    return snapshot;
}
