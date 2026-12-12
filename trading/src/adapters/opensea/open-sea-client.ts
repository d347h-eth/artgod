import type { OpenSeaOfferSigningAuthorization } from "./open-sea-policy-wallet.js";

export interface OpenSeaOffersPage {
    offers?: unknown[];
    next?: string;
}

export interface OpenSeaTraitsResponse {
    counts?: Record<string, Record<string, unknown>>;
}

export type OpenSeaOrderDurationType =
    | "item_offer"
    | "collection_offer"
    | "trait_offer"
    | "listing";

export interface OpenSeaOrderDurationLimits {
    minDurationSeconds: number;
    maxDurationSeconds: number;
    presetDurationsSeconds: number[];
}

// OpenSeaApiClient is the minimal API surface the bidding adapters need from the SDK.
export interface OpenSeaApiClient {
    getOffersByNFT(
        collectionSlug: string,
        tokenId: string,
        limit?: number,
        next?: string,
    ): Promise<OpenSeaOffersPage>;
    getAllOffers(
        collectionSlug: string,
        limit?: number,
        next?: string,
    ): Promise<OpenSeaOffersPage>;
    getOrderByHash(
        orderHash: string,
        protocolAddress: string,
    ): Promise<unknown>;
    getCollectionOffers(
        collectionSlug: string,
        limit?: number,
        next?: string,
    ): Promise<OpenSeaOffersPage>;
    getTraitOffers(
        collectionSlug: string,
        traitType: string,
        traitValue: string,
        limit?: number,
        next?: string,
    ): Promise<OpenSeaOffersPage>;
    getTraits(collectionSlug: string): Promise<OpenSeaTraitsResponse>;
    getBestOffer(collectionSlug: string, tokenId: string): Promise<unknown>;
    getDurationLimits?(
        orderType: OpenSeaOrderDurationType,
    ): Promise<OpenSeaOrderDurationLimits>;
}

export interface OpenSeaCreateOfferResponse {
    orderHash?: string;
    order_hash?: string;
    protocolAddress?: string;
    protocol_address?: string;
    expirationTime?: number | string;
    expiration_time?: number | string;
}

export interface OpenSeaCreateCollectionOfferResponse extends OpenSeaCreateOfferResponse {}

export interface OpenSeaCreateOfferInput {
    asset: {
        tokenAddress: string;
        tokenId: string;
    };
    accountAddress: string;
    amount: string;
    expirationTime: number;
}

export interface OpenSeaCreateCollectionOfferInput {
    collectionSlug: string;
    accountAddress: string;
    amount: string;
    quantity: number;
    traitType?: string;
    traitValue?: string;
    traits?: Array<{ type: string; value: string }>;
    expirationTime: number;
}

// OpenSeaBiddingSdkClient is the minimal mixed API/SDK surface needed for bid placement and cancellation.
export interface OpenSeaBiddingSdkClient {
    api: OpenSeaApiClient;
    createOffer(
        input: OpenSeaCreateOfferInput,
        authorization: OpenSeaOfferSigningAuthorization,
    ): Promise<OpenSeaCreateOfferResponse>;
    createCollectionOffer(
        input: OpenSeaCreateCollectionOfferInput,
        authorization: OpenSeaOfferSigningAuthorization,
    ): Promise<OpenSeaCreateCollectionOfferResponse | null>;
    offchainCancelOrder(
        protocolAddress: string,
        orderHash: string,
        chain?: string,
        offererSignature?: string,
        useSignerToDeriveOffererSignature?: boolean,
        accountAddress?: string,
    ): Promise<unknown>;
}
