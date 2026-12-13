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

/** Both markets supply ten-digit Unix seconds. Reject sentinels and
 * milliseconds without consulting a later worker's wall clock. */
export function isSnapshotSecond(value: unknown): value is number {
    return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 1_000_000_000 &&
        value < 10_000_000_000
    );
}

/** Compare new source metadata with local receipt only at intake. */
export function isReceivedSnapshotSecond(
    value: unknown,
    receivedAtMs: number,
): value is number {
    return isSnapshotSecond(value) && value <= Math.floor(receivedAtMs / 1000);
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
