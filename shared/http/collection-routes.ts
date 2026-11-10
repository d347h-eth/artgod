import { encodeTraitQueryPair } from "./trait-query.js";
import type { PriceHistoryRequest } from "../types/price-history.js";
import { TRAIT_FILTER_QUERY_PARAMS } from "../types/browse.js";

// Collection API route templates registered by the backend.
export const COLLECTION_API_ROUTE_TEMPLATE = {
    CollectionViews: "/api/:chain_ref/:collection_ref/collection-views",
    TraitCatalogRebuilds:
        "/api/:chain_ref/:collection_ref/trait-catalog/rebuilds",
    TraitCatalogRebuild:
        "/api/:chain_ref/:collection_ref/trait-catalog/rebuilds/:run_id",
    PriceHistory: "/api/:chain_ref/:collection_ref/price-history",
    PriceChartContext: "/api/:chain_ref/:collection_ref/chart-context",
    TokenCard: "/api/:chain_ref/:collection_ref/:token_ref/card",
    TokenDetail: "/api/:chain_ref/:collection_ref/:token_ref",
    StartBootstrap: "/api/:chain_ref/:collection_ref/bootstrap/start",
    ProbeOpenSeaSlug: "/api/:chain_ref/:collection_ref/opensea/slug-probe",
    StartOpenSeaSync: "/api/:chain_ref/:collection_ref/opensea/sync",
    UpdateOpenSeaStreamIngestion:
        "/api/:chain_ref/:collection_ref/opensea/stream-ingestion",
} as const;

const COLLECTION_API_CHAIN_REF_PARAM = ":chain_ref";
const COLLECTION_API_COLLECTION_REF_PARAM = ":collection_ref";

export const PRICE_HISTORY_QUERY = {
    Bucket: "bucket",
    Range: "range",
    TokenId: "token_id",
} as const;

export function buildPriceHistoryPath(
    chainRef: string,
    collectionRef: string,
    input: PriceHistoryRequest,
): string {
    const query = new URLSearchParams({
        [PRICE_HISTORY_QUERY.Bucket]: input.bucket,
        [PRICE_HISTORY_QUERY.Range]: input.range,
    });
    if (input.tokenId !== undefined)
        query.set(PRICE_HISTORY_QUERY.TokenId, input.tokenId);
    for (const trait of input.traits ?? [])
        query.append(
            TRAIT_FILTER_QUERY_PARAMS.Traits,
            encodeTraitQueryPair(trait.key, trait.value),
        );
    for (const range of input.traitRanges ?? [])
        query.append(
            TRAIT_FILTER_QUERY_PARAMS.TraitRanges,
            encodeTraitQueryPair(
                range.key,
                `${range.fromValue ?? ""}..${range.toValue ?? ""}`,
            ),
        );
    return (
        buildCollectionRoute(COLLECTION_API_ROUTE_TEMPLATE.PriceHistory, {
            chainRef,
            collectionRef,
        }) +
        "?" +
        query
    );
}

export function buildTokenCardPath(input: {
    chainRef: string;
    collectionRef: string;
    tokenRef: string;
}): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.TokenCard,
        input,
    ).replace(":token_ref", encodeURIComponent(input.tokenRef));
}

export function buildTokenDetailPath(input: {
    chainRef: string;
    collectionRef: string;
    tokenRef: string;
}): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.TokenDetail,
        input,
    ).replace(":token_ref", encodeURIComponent(input.tokenRef));
}

export function buildPriceChartContextPath(
    chainRef: string,
    collectionRef: string,
): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.PriceChartContext,
        { chainRef, collectionRef },
    );
}

// Query keys accepted by collection action endpoints.
export const COLLECTION_API_QUERY_PARAM = {
    OpenSeaSlug: "slug",
} as const;

// Builds the backend route used to start bootstrap for a prepared collection.
export function buildStartCollectionBootstrapPath(input: {
    chainRef: string;
    collectionRef: string;
}): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.StartBootstrap,
        input,
    );
}

// Builds the backend route used to start or retry OpenSea sync for a live collection.
export function buildStartCollectionOpenSeaSyncPath(input: {
    chainRef: string;
    collectionRef: string;
}): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.StartOpenSeaSync,
        input,
    );
}

// Builds the backend route used to resolve or verify a live collection's OpenSea slug.
export function buildProbeCollectionOpenSeaSlugPath(input: {
    chainRef: string;
    collectionRef: string;
    slug?: string;
}): string {
    const path = buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.ProbeOpenSeaSlug,
        input,
    );
    const slug = input.slug?.trim();
    if (!slug) return path;
    const query = new URLSearchParams();
    query.set(COLLECTION_API_QUERY_PARAM.OpenSeaSlug, slug);
    return `${path}?${query.toString()}`;
}

// Builds the backend route used to pause or resume OpenSea stream ingestion for a collection.
export function buildUpdateCollectionOpenSeaStreamIngestionPath(input: {
    chainRef: string;
    collectionRef: string;
}): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.UpdateOpenSeaStreamIngestion,
        input,
    );
}

function buildCollectionRoute(
    template: string,
    input: {
        chainRef: string;
        collectionRef: string;
    },
): string {
    return template
        .replace(
            COLLECTION_API_CHAIN_REF_PARAM,
            encodeURIComponent(input.chainRef),
        )
        .replace(
            COLLECTION_API_COLLECTION_REF_PARAM,
            encodeURIComponent(input.collectionRef),
        );
}

export function buildCollectionViewsPath(
    chainRef: string,
    collectionRef: string,
): string {
    return buildCollectionRoute(COLLECTION_API_ROUTE_TEMPLATE.CollectionViews, {
        chainRef,
        collectionRef,
    });
}
export function buildTraitCatalogRebuildsPath(
    chainRef: string,
    collectionRef: string,
): string {
    return buildCollectionRoute(
        COLLECTION_API_ROUTE_TEMPLATE.TraitCatalogRebuilds,
        { chainRef, collectionRef },
    );
}
