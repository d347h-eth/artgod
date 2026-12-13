import {
    MARKET_WORK_STAGE,
    type MarketWorkStage,
} from "../../domain/orderbook.js";

import type { LISTING_MERGE } from "../../domain/activities.js";
import type { LISTING_DATE_ISSUE } from "../../domain/offchain-jobs.js";

export type ListingOutcome =
    | (typeof LISTING_MERGE)[keyof typeof LISTING_MERGE]
    | (typeof LISTING_DATE_ISSUE)[keyof typeof LISTING_DATE_ISSUE];

export const BOOK_OPERATION = {
    Fetch: "orderbook.fetch.attempt",
    Snapshot: "orderbook.snapshot",
    RateLimit: "orderbook.opensea.rateLimit",
    Request: "orderbook.opensea.request",
    RetryWait: "orderbook.opensea.retryWait",
    BrowserReady: "orderbook.vvv.browserReady",
    BrowserRead: "orderbook.vvv.readState",
    BrowserTransfer: "orderbook.vvv.transferPage",
    VvvRateLimit: "orderbook.vvv.rateLimit",
    VvvRequest: "orderbook.vvv.request",
    Intake: "orderbook.intake.page",
    Finalize: "orderbook.snapshot.finalize",
    Stream: "orderbook.stream.price",
    [MARKET_WORK_STAGE.Prepare]: "orderbook.change.prepare",
    [MARKET_WORK_STAGE.Settle]: "orderbook.change.settle",
} as const;
export const BOOK_FEED = {
    Listings: "listings",
    Offers: "offers",
    Orders: "orders",
} as const;
export const BOOK_RESULT = {
    Success: "success",
    Failed: "failed",
    Paused: "intake_paused",
} as const;
export const BOOK_BACKLOG = {
    ...MARKET_WORK_STAGE,
    Quarantined: "quarantined",
} as const;
export type BookFeed = (typeof BOOK_FEED)[keyof typeof BOOK_FEED];
export type BookResult = (typeof BOOK_RESULT)[keyof typeof BOOK_RESULT];
export type BookOperation =
    (typeof BOOK_OPERATION)[keyof typeof BOOK_OPERATION];
export type BookContext = {
    venue: string;
    feed?: BookFeed;
    marketId?: number;
    collectionId?: number;
    fetchId?: number;
    attempt?: number;
    eligibleAt?: number;
    position?: number;
    observedAt?: number;
    changeId?: number;
    generation?: number;
    page?: number;
    rows?: number;
    responseBytes?: number;
    headersMs?: number;
    bodyMs?: number;
    parseMs?: number;
};
export type BookHealth = {
    oldestSuccess: number | null;
    unread: number;
    pending: {
        stage: (typeof BOOK_BACKLOG)[keyof typeof BOOK_BACKLOG];
        count: number;
        oldest: number;
    }[];
};

export interface OrderbookObserver {
    measure<T>(
        operation: BookOperation,
        ctx: BookContext,
        work: () => Promise<T>,
    ): Promise<T>;
    rows(venue: string, feed: BookFeed, count: number): void;
    responseBytes(venue: string, bytes: number): void;
    claimDelay(venue: string, elapsedMs: number): void;
    changeAge(venue: string, stage: MarketWorkStage, elapsedMs: number): void;
    listing(venue: string, outcome: ListingOutcome): void;
    settled(venue: string, deliveredAt: number): void;
    capacityWait(venue: string, elapsedMs: number): void;
    streamPrice(ctx: BookContext, commit: () => boolean): void;
}
export const NOOP_ORDERBOOK_OBSERVER: OrderbookObserver = {
    measure: (_operation, _ctx, work) => work(),
    rows() {},
    responseBytes() {},
    claimDelay() {},
    changeAge() {},
    listing() {},
    settled() {},
    capacityWait() {},
    streamPrice: (_ctx, commit) => {
        commit();
    },
};
