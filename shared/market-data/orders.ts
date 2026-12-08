/** Canonical order vocabulary shared by ingestion and market read models. */
export const ORDER_STATUS = {
    Fillable: "fillable",
    Filled: "filled",
    Cancelled: "cancelled",
    Expired: "expired",
    NoBalance: "no-balance",
    NoApproval: "no-approval",
    Invalid: "invalid",
} as const;
export type OrderStatus = (typeof ORDER_STATUS)[keyof typeof ORDER_STATUS];

export const ORDER_SOURCE_STATUS = {
    Active: "active",
    Inactive: "inactive",
    Cancelled: "cancelled",
    Filled: "filled",
    Invalidated: "invalidated",
    Expired: "expired",
    Unknown: "unknown",
} as const;
export type OrderSourceStatus =
    (typeof ORDER_SOURCE_STATUS)[keyof typeof ORDER_SOURCE_STATUS];

export const ORDER_SOURCE_SCOPE_KIND = {
    Token: "token",
    Collection: "collection",
    Attribute: "attribute",
    TokenSet: "token_set",
} as const;
export type OrderSourceScopeKind =
    (typeof ORDER_SOURCE_SCOPE_KIND)[keyof typeof ORDER_SOURCE_SCOPE_KIND];

export const ORDER_SIDE = { Buy: "buy", Sell: "sell" } as const;
export type OrderSide = (typeof ORDER_SIDE)[keyof typeof ORDER_SIDE];

export const ORDERBOOK_VENUE = { OpenSea: "opensea", Vvv: "vvv" } as const;

export function openseaItemHref(params: {
    chainSlug: string | null;
    collectionAddress: string | null;
    tokenId: string | null;
}): string | null {
    if (!params.chainSlug || !params.collectionAddress || !params.tokenId) {
        return null;
    }
    return `https://opensea.io/item/${params.chainSlug}/${params.collectionAddress}/${encodeURIComponent(params.tokenId)}`;
}

export type PassiveMarketRoute = {
    nativeId?: string;
    venue: string;
    href: string | null;
    confirmedAt: number | null;
};
export function marketRouteLabel(venue: string | undefined) {
    return venue === ORDERBOOK_VENUE.Vvv
        ? "VVV"
        : !venue || venue === ORDERBOOK_VENUE.OpenSea
          ? "OS"
          : venue;
}

export function openseaCollectionHref(slug: string | null): string | null {
    const normalized = slug?.trim();
    return normalized
        ? `https://opensea.io/collection/${encodeURIComponent(normalized)}`
        : null;
}
