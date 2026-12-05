import { AsyncLocalStorage } from "node:async_hooks";
import { ORDERBOOK_POLICY } from "../../domain/orderbook.js";
import { Chain, OpenSeaAPI } from "@opensea/sdk";
import { normalizeOpenSeaOfferTraitCriteria } from "@artgod/shared/trading/open-sea-bidding-offers";
import {
    getOpenSeaOrderHash,
    getOpenSeaProtocolParameters,
} from "@artgod/shared/opensea/payload";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import type { OpenSeaHttpConfig } from "@artgod/shared/config/opensea-http";
import {
    OpenSeaApiRateLimiter,
    retryOpenSeaApiCall,
} from "@artgod/shared/network/opensea-api-resilience";
import {
    OpenSeaContractLookupClient,
    type OpenSeaContractLookupPort,
    type OpenSeaResolvedContractCollection,
} from "@artgod/shared/network/opensea-contract-lookup";
import {
    OPENSEA_REST_EVENT_TYPE,
    type OpenSeaRestEventType,
} from "../../domain/offchain-jobs.js";

export type OpenSeaApiConfig = {
    apiKey: string;
    snapshotPageSize: number;
} & OpenSeaHttpConfig;

export type OpenSeaResolvedCollection = OpenSeaResolvedContractCollection;

export type OpenSeaRestRecord = {
    eventType: OpenSeaRestEventType;
    orderId: string;
    sourceEventAt: number | null;
    payload: Record<string, unknown>;
};

type ListingRecord = Record<string, unknown>;
type OfferRecord = Record<string, unknown>;

// Logger component label emitted by the indexer OpenSea REST adapter.
const OPENSEA_API_ADAPTER_LOG_COMPONENT = "OpenSeaApiAdapter";
const NFT_ITEM_TYPES = new Set([2, 3, 4, 5]);

// SDK collection methods delegate each page to get(). Keep SDK route/field
// mapping and bound the fetch itself, including the last open cursor.
class TimedOpenSeaApi extends OpenSeaAPI {
    readonly requestSignal = new AsyncLocalStorage<AbortSignal>();
    override get<T>(
        path: string,
        query?: object,
        options?: Parameters<OpenSeaAPI["get"]>[2],
    ) {
        const signal = this.requestSignal.getStore();
        signal?.throwIfAborted();
        return super.get<T>(path, query, {
            ...options,
            timeout: ORDERBOOK_POLICY.attemptMs,
            ...(signal ? { signal } : {}),
        });
    }
}
export class OpenSeaApiAdapter {
    private readonly api: TimedOpenSeaApi;
    private readonly contractLookup: OpenSeaContractLookupPort;
    private readonly rateLimiter: OpenSeaApiRateLimiter;
    private readonly pageSize: number;
    private readonly retryPolicy: OpenSeaHttpConfig["retryPolicy"];

    constructor(
        config: OpenSeaApiConfig,
        contractLookup?: OpenSeaContractLookupPort,
    ) {
        this.api = new TimedOpenSeaApi({
            apiKey: config.apiKey,
            chain: Chain.Mainnet,
        });
        this.rateLimiter = new OpenSeaApiRateLimiter(config.rateLimiter);
        this.contractLookup =
            contractLookup ??
            new OpenSeaContractLookupClient(config, {
                rateLimiter: this.rateLimiter,
            });
        this.pageSize = Math.max(1, config.snapshotPageSize);
        this.retryPolicy = config.retryPolicy;
    }

    async resolveCollectionByContract(
        contractAddress: string,
    ): Promise<OpenSeaResolvedCollection | null> {
        // Resolve collection identity through the shared OpenSea REST client.
        return this.contractLookup.resolveCollectionByContract({
            address: contractAddress,
        });
    }

    async forEachListing(
        collectionSlug: string,
        contractAddress: string,
        handler: (record: OpenSeaRestRecord) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<void> {
        let cursor: string | undefined;
        const cursors = new Set<string>();

        do {
            signal?.throwIfAborted();
            const request = () =>
                this.withGetCost("getAllListings", () =>
                    this.api.getAllListings(
                        collectionSlug,
                        this.pageSize,
                        cursor,
                        false,
                    ),
                );
            const response = signal
                ? await this.api.requestSignal.run(signal, request)
                : await request();
            if (!Array.isArray(response?.listings))
                throw new Error("Incomplete OpenSea listings response");
            const listings = response.listings;
            for (const entry of listings) {
                const listing = asRecord(entry);
                if (!isActiveStatus(listing.status)) continue;
                const record = toRestListingRecord(listing, contractAddress);
                if (!record) continue;
                await handler(record);
            }
            if (response.next != null && typeof response.next !== "string")
                throw new Error("Malformed OpenSea cursor");
            cursor =
                typeof response.next === "string" ? response.next : undefined;
            if (cursor && cursors.has(cursor))
                throw new Error("Repeated OpenSea cursor");
            if (cursor) cursors.add(cursor);
        } while (cursor);
    }

    async forEachOffer(
        collectionSlug: string,
        contractAddress: string,
        handler: (record: OpenSeaRestRecord) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<void> {
        let cursor: string | undefined;
        const cursors = new Set<string>();

        do {
            signal?.throwIfAborted();
            const request = () =>
                this.withGetCost("getAllOffers", () =>
                    this.api.getAllOffers(
                        collectionSlug,
                        this.pageSize,
                        cursor,
                    ),
                );
            const response = signal
                ? await this.api.requestSignal.run(signal, request)
                : await request();
            if (!Array.isArray(response?.offers))
                throw new Error("Incomplete OpenSea offers response");
            const offers = response.offers;
            for (const entry of offers) {
                const offer = asRecord(entry);
                if (!isActiveStatus(offer.status)) continue;
                const record = toRestOfferRecord(offer, contractAddress);
                if (!record) continue;
                await handler(record);
            }
            if (response.next != null && typeof response.next !== "string")
                throw new Error("Malformed OpenSea cursor");
            cursor =
                typeof response.next === "string" ? response.next : undefined;
            if (cursor && cursors.has(cursor))
                throw new Error("Repeated OpenSea cursor");
            if (cursor) cursors.add(cursor);
        } while (cursor);
    }

    private async withGetCost<T>(
        action: string,
        fn: () => Promise<T>,
    ): Promise<T> {
        await this.rateLimiter.wait(1, 0);
        return retryOpenSeaApiCall({
            component: OPENSEA_API_ADAPTER_LOG_COMPONENT,
            action,
            retryPolicy: this.retryPolicy,
            call: fn,
        });
    }
}

function toRestListingRecord(
    listing: ListingRecord,
    contractAddress: string,
): OpenSeaRestRecord | null {
    const parameters = getOpenSeaProtocolParameters(listing);
    const nftItem = findNftItem(asArray(parameters.offer));
    if (!nftItem) return null;

    const contract = String(nftItem.token ?? "").toLowerCase();
    if (contract !== contractAddress.toLowerCase()) return null;

    const tokenId = identifierToString(nftItem.identifierOrCriteria);
    if (!tokenId) return null;

    const orderHash = getOpenSeaOrderHash(listing);
    if (!orderHash) return null;

    const eventTimestamp = unixToIso(parameters.startTime);

    return {
        eventType: OPENSEA_REST_EVENT_TYPE.Listing,
        orderId: orderHash.toLowerCase(),
        sourceEventAt: isoToUnix(eventTimestamp),
        payload: listing,
    };
}

function toRestOfferRecord(
    offer: OfferRecord,
    contractAddress: string,
): OpenSeaRestRecord | null {
    const parameters = getOpenSeaProtocolParameters(offer);
    const orderHash = getOpenSeaOrderHash(offer);
    if (!orderHash) return null;
    const eventTimestamp = unixToIso(parameters.startTime);

    const criteria = asRecord(offer.criteria);
    const criteriaContract = stringOrNull(asRecord(criteria.contract).address);
    if (
        criteriaContract &&
        criteriaContract.toLowerCase() !== contractAddress.toLowerCase()
    ) {
        return null;
    }

    if (criteriaContract) {
        const traits = normalizeOpenSeaOfferTraitCriteria(criteria);
        if (traits.length === 0) {
            return {
                eventType: OPENSEA_REST_EVENT_TYPE.CollectionOffer,
                orderId: orderHash.toLowerCase(),
                sourceEventAt: isoToUnix(eventTimestamp),
                payload: offer,
            };
        }

        return {
            eventType: OPENSEA_REST_EVENT_TYPE.TraitOffer,
            orderId: orderHash.toLowerCase(),
            sourceEventAt: isoToUnix(eventTimestamp),
            payload: offer,
        };
    }

    const nftItem = findNftItem(asArray(parameters.consideration));
    if (!nftItem) return null;
    const contract = String(nftItem.token ?? "").toLowerCase();
    if (contract !== contractAddress.toLowerCase()) return null;

    const tokenId = identifierToString(nftItem.identifierOrCriteria);
    if (!tokenId) return null;

    return {
        eventType: OPENSEA_REST_EVENT_TYPE.ItemOffer,
        orderId: orderHash.toLowerCase(),
        sourceEventAt: isoToUnix(eventTimestamp),
        payload: offer,
    };
}

function findNftItem(
    items: Array<Record<string, unknown>>,
): Record<string, unknown> | null {
    for (const item of items) {
        const itemType = Number(item.itemType);
        if (!Number.isFinite(itemType) || !NFT_ITEM_TYPES.has(itemType)) {
            continue;
        }
        return item;
    }
    return null;
}

function identifierToString(value: unknown): string | null {
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number" && Number.isFinite(value))
        return String(value);
    if (typeof value === "bigint") return value.toString();
    return null;
}

function isoToUnix(value: string | null): number | null {
    if (!value) return null;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return null;
    return Math.floor(ms / 1000);
}

function unixToIso(value: unknown): string | null {
    const text = stringOrNull(value);
    if (!text) return null;
    try {
        const seconds = BigInt(text);
        return new Date(Number(seconds) * 1000).toISOString();
    } catch {
        return null;
    }
}

function stringOrNull(value: unknown): string | null {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function asArray(value: unknown): Array<Record<string, unknown>> {
    if (!Array.isArray(value)) return [];
    return value
        .filter((entry) => !!entry && typeof entry === "object")
        .map((entry) => entry as Record<string, unknown>);
}

function isActiveStatus(value: unknown): boolean {
    return String(value ?? "").toUpperCase() === "ACTIVE";
}
