export const OFFCHAIN_JOB_KIND = {
    OrderRaw: "offchain.order.raw",
} as const;

// Names raw offchain payload producers recognized by normalizers and workers.
export { ORDERBOOK_VENUE as OFFCHAIN_ORDER_SOURCE } from "@artgod/shared/market-data/orders";
import { ORDERBOOK_VENUE as OFFCHAIN_ORDER_SOURCE } from "@artgod/shared/market-data/orders";

export type OffchainOrderSource =
    (typeof OFFCHAIN_ORDER_SOURCE)[keyof typeof OFFCHAIN_ORDER_SOURCE];

// Names raw observation lanes that feed offchain order normalization.
export const OFFCHAIN_OBSERVATION_CHANNEL = {
    Stream: "stream",
    Snapshot: "snapshot",
    Reconcile: "reconcile",
} as const;

export type OffchainObservationChannel =
    (typeof OFFCHAIN_OBSERVATION_CHANNEL)[keyof typeof OFFCHAIN_OBSERVATION_CHANNEL];

export const VVV_ORDER_SIDE = {
    Listing: "listing",
    Offer: "offer",
} as const;

// Event types emitted by OpenSea REST snapshot/reconcile adapters.
export const OPENSEA_REST_EVENT_TYPE = {
    Listing: "rest.listing",
    ItemOffer: "rest.offer.item",
    CollectionOffer: "rest.offer.collection",
    TraitOffer: "rest.offer.trait",
} as const;

export type OpenSeaRestEventType =
    (typeof OPENSEA_REST_EVENT_TYPE)[keyof typeof OPENSEA_REST_EVENT_TYPE];

export const LISTING_DATE_ISSUE = {
    Missing: "missing_date",
    Invalid: "invalid_date",
} as const;
export type SnapshotListing =
    | number
    | (typeof LISTING_DATE_ISSUE)[keyof typeof LISTING_DATE_ISSUE];

/** Snapshot dates must be actual posting seconds already reached at intake.
 * The stream's wider clock tolerance and fallback chain do not apply. */
export function listingPostingTime(
    value: unknown,
    now: number,
): SnapshotListing {
    if (value == null || value === LISTING_DATE_ISSUE.Missing)
        return LISTING_DATE_ISSUE.Missing;
    // Both supported markets post in ten-digit Unix seconds. Shorter
    // values predate even the chain and can be validity sentinels such as
    // 1. An upgraded market may have no baseline date to filter them yet.
    return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 1_000_000_000 &&
        value <= now
        ? value
        : LISTING_DATE_ISSUE.Invalid;
}

export type OffchainOrderRawPayload = {
    /** Set only by local intake for a post-baseline introduction. */
    snapshotListing?: SnapshotListing;
    source: string;
    chainId: number;
    collectionId: number;
    /** Epoch milliseconds at transport receipt. */
    receivedAt: number;
    channel: OffchainObservationChannel;
    dedupeKey: string;
    eventType: string;
    orderId?: string | null;
    runId?: number | null;
    /** Epoch seconds supplied by the marketplace. */
    sourceEventAt?: number | null;
    payload: unknown;
};

export function offchainObservationSeconds(
    raw: Pick<OffchainOrderRawPayload, "sourceEventAt" | "receivedAt">,
): number {
    return raw.sourceEventAt ?? Math.floor(raw.receivedAt / 1000);
}
