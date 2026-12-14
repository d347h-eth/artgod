import { snapshotListing } from "../src/application/offchain/source-observation.js";
import {
    LISTING_DATE_ISSUE,
    OFFCHAIN_OBSERVATION_CHANNEL,
    OFFCHAIN_ORDER_SOURCE,
} from "../src/domain/offchain-jobs.js";
import { describe, expect, it } from "vitest";
import type { OpenSeaContractLookupPort } from "@artgod/shared/network/opensea-contract-lookup";
import { getOpenSeaProtocolParameters } from "@artgod/shared/opensea/payload";
import {
    OpenSeaApiAdapter,
    type OpenSeaRestRecord,
} from "../src/infra/offchain/opensea-api.js";
import { normalizeOpenSeaRestOrder } from "../src/application/offchain/opensea-rest-normalize.js";
import { OPENSEA_REST_EVENT_TYPE } from "../src/domain/offchain-jobs.js";
import {
    BOOK_FEED,
    BOOK_OPERATION,
    BOOK_RESULT,
    type OrderbookObserver,
} from "../src/application/offchain/orderbook-observability.js";
import {
    BOOK_METRIC,
    OrderbookTelemetry,
} from "../src/infra/observability/orderbook-telemetry.js";
import { processingTelemetry } from "./helpers/processing-observability.js";

const CONTRACT = "0x5af0d9827e0c53e4799bb226655a1de152a425a5";
const SEAPORT = "0x0000000000000068f116a894984e2db1123eb395";
const MAKER = "0xcdbef8775bba8578b8c7e89071b9d2ee3c336296";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO_BYTES32 =
    "0x0000000000000000000000000000000000000000000000000000000000000000";

describe("OpenSeaApiAdapter", () => {
    it("separates GET credits, each remote attempt, retry sleep and page intake without exporting cursor or error details", async () => {
        const telemetry = await processingTelemetry();
        const adapter = createAdapter({
            observer: new OrderbookTelemetry(telemetry.apm, telemetry.metrics),
            attempts: 2,
        });
        let calls = 0;
        const cursor = "private-test-cursor";
        adapter.api = {
            listings: {
                getAllListings: async () => {
                    if (++calls === 2) throw Error(cursor);
                    return {
                        listings: [
                            buildListingRecord(),
                            { status: "INACTIVE" },
                        ],
                        next: calls === 1 ? cursor : null,
                    };
                },
            },
        };
        const accepted: string[] = [];
        await adapter.instance.forEachListing(
            "sample",
            CONTRACT,
            async (record) => {
                accepted.push(record.orderId);
            },
        );
        expect(accepted).toHaveLength(2);
        expect(
            await telemetry.value(BOOK_METRIC.Rows, {
                feed: BOOK_FEED.Listings,
            }),
        ).toBe(4);
        for (const [operation, result, count] of [
            [BOOK_OPERATION.RateLimit, BOOK_RESULT.Success, 2],
            [BOOK_OPERATION.Request, BOOK_RESULT.Success, 2],
            [BOOK_OPERATION.Request, BOOK_RESULT.Failed, 1],
            [BOOK_OPERATION.RetryWait, BOOK_RESULT.Success, 1],
            [BOOK_OPERATION.Intake, BOOK_RESULT.Success, 2],
        ] as const)
            expect(
                await telemetry.value(BOOK_METRIC.Duration + "_count", {
                    operation,
                    result,
                }),
            ).toBe(count);
        expect(
            telemetry.apm.spans.every(
                (s) =>
                    s.finished &&
                    !JSON.stringify(s.attributes).includes(cursor) &&
                    !String(s.error).includes(cursor),
            ),
        ).toBe(true);
    });
    it("resolves collections through the shared contract lookup client", async () => {
        const requests: string[] = [];
        const adapter = createAdapter({
            contractLookup: {
                async resolveCollectionByContract(input) {
                    requests.push(input.address);
                    return { slug: "milady-maker", contractAddresses: [] };
                },
                async resolveCollectionBySlug() {
                    return null;
                },
                async resolveCollectionByToken() {
                    return null;
                },
            },
        });

        await expect(
            adapter.instance.resolveCollectionByContract(CONTRACT),
        ).resolves.toEqual({
            slug: "milady-maker",
            contractAddresses: [],
        });
        expect(requests).toEqual([CONTRACT]);
    });

    it("emits raw listing records with the REST listing type", async () => {
        const posted = 1797181788;
        const listing = { ...buildListingRecord(), order_created_at: posted };
        const adapter = createAdapter();
        adapter.api = {
            listings: {
                getAllListings: async () => ({
                    listings: [listing],
                    next: undefined,
                }),
            },
        };

        const events: OpenSeaRestRecord[] = [];
        await adapter.instance.forEachListing(
            "test-collection",
            CONTRACT,
            async (event) => {
                events.push(event);
            },
        );

        expect(events).toHaveLength(1);
        expect(events[0]?.eventType).toBe(OPENSEA_REST_EVENT_TYPE.Listing);
        expect(events[0]?.payload).toEqual(listing);
        const record = events[0]!;
        const raw = {
            ...record,
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
            source: OFFCHAIN_ORDER_SOURCE.OpenSea,
            chainId: 1,
            collectionId: 1,
            dedupeKey: record.orderId,
            receivedAt: posted * 1000,
        };
        expect(record.sourceEventAt).not.toBe(posted);
        expect(snapshotListing(raw, posted - 1)).toBe(posted);
        expect(snapshotListing(raw, posted)).toBeUndefined();
        for (const date of [
            null,
            undefined,
            0,
            -1,
            1,
            1.5,
            String(posted),
            posted + 1,
            posted * 1000,
        ]) {
            expect(
                snapshotListing(
                    { ...raw, payload: { ...listing, order_created_at: date } },
                    0,
                ),
            ).toBe(
                date == null
                    ? LISTING_DATE_ISSUE.Missing
                    : LISTING_DATE_ISSUE.Invalid,
            );
        }
    });

    it("emits raw offer records with rest offer types", async () => {
        const itemOffer = buildItemOfferRecord();
        const collectionOffer = buildCollectionOfferRecord();
        const numericTraitOffer = buildNumericTraitOfferRecord();
        const adapter = createAdapter();
        adapter.api = {
            offers: {
                getAllOffers: async () => ({
                    offers: [itemOffer, collectionOffer, numericTraitOffer],
                    next: undefined,
                }),
            },
        };

        const events: OpenSeaRestRecord[] = [];
        await adapter.instance.forEachOffer(
            "test-collection",
            CONTRACT,
            async (event) => {
                events.push(event);
            },
        );

        expect(events).toHaveLength(3);
        expect(events[0]?.eventType).toBe(OPENSEA_REST_EVENT_TYPE.ItemOffer);
        expect(events[1]?.eventType).toBe(
            OPENSEA_REST_EVENT_TYPE.CollectionOffer,
        );
        expect(events[2]?.eventType).toBe(OPENSEA_REST_EVENT_TYPE.TraitOffer);
        for (const [index, source] of [
            itemOffer,
            collectionOffer,
            numericTraitOffer,
        ].entries()) {
            expect(events[index]?.payload).toEqual(source);
        }
    });

    it("reconciles all cash recipients when OpenSea omits the exchange address and price", async () => {
        const seller = {
            itemType: 0,
            token: ZERO_ADDRESS,
            startAmount: "1000000000000000000",
            endAmount: "1000000000000000000",
        };
        const fee = { ...seller, startAmount: "1", endAmount: "1" };
        const source = buildListingRecord();
        const listings = [
            [fee, seller],
            [seller],
            [seller, { ...fee, token: WETH, itemType: 1 }],
            [seller, { ...fee, endAmount: "2" }],
        ].map((consideration) => ({
            status: source.status,
            order_hash: source.order_hash,
            protocol_data: {
                parameters: {
                    ...getOpenSeaProtocolParameters(source),
                    consideration,
                    totalOriginalConsiderationItems: "2",
                },
            },
        }));
        const adapter = createAdapter();
        adapter.api = {
            listings: { getAllListings: async () => ({ listings }) },
        };
        const prices: (string | null | undefined)[] = [];
        await adapter.instance.forEachListing(
            "sample",
            CONTRACT,
            async ({ eventType, payload }) => {
                prices.push(
                    normalizeOpenSeaRestOrder(eventType, payload)?.price,
                );
            },
        );
        expect(prices).toEqual(["1000000000000000001", null, null, null]);
    });

    it("uses the same protocol alias for classification and canonical normalization", async () => {
        const offer = {
            ...buildItemOfferRecord(),
            orderHash: "",
            // The shared reader consistently prefers the supplied SDK envelope.
            protocolData: buildItemOfferProtocolData(),
            protocol_data: { parameters: { consideration: [] } },
        };
        const adapter = createAdapter();
        adapter.api = {
            offers: { getAllOffers: async () => ({ offers: [offer] }) },
        };
        const events: OpenSeaRestRecord[] = [];
        await adapter.instance.forEachOffer(
            "test-collection",
            CONTRACT,
            async (event) => {
                events.push(event);
            },
        );
        expect(events).toHaveLength(1);
        const normalized = normalizeOpenSeaRestOrder(
            events[0].eventType,
            events[0].payload,
        );
        expect(normalized?.orderId).toBe(offer.order_hash);
        expect(normalized?.tokenId).toBe("5788");
        expect(normalized?.seaportData?.offerer).toBe(MAKER);
    });

    it("accepts SDK v11 camelized listing and offer envelopes", async () => {
        const listing = buildSdkV11ListingRecord();
        const traitOffer = buildSdkV11NumericTraitOfferRecord();
        const adapter = createAdapter();
        adapter.api = {
            listings: {
                getAllListings: async () => ({
                    listings: [listing],
                    next: undefined,
                }),
            },
            offers: {
                getAllOffers: async () => ({
                    offers: [traitOffer],
                    next: undefined,
                }),
            },
        };

        const listings: OpenSeaRestRecord[] = [];
        await adapter.instance.forEachListing(
            "test-collection",
            CONTRACT,
            async (event) => {
                listings.push(event);
            },
        );

        const offers: OpenSeaRestRecord[] = [];
        await adapter.instance.forEachOffer(
            "test-collection",
            CONTRACT,
            async (event) => {
                offers.push(event);
            },
        );

        expect(listings).toHaveLength(1);
        expect(listings[0]?.eventType).toBe(OPENSEA_REST_EVENT_TYPE.Listing);
        expect(listings[0]?.payload).toEqual(listing);
        expect(
            normalizeOpenSeaRestOrder(
                OPENSEA_REST_EVENT_TYPE.Listing,
                listings[0]?.payload,
            )?.orderId,
        ).toBe(listing.orderHash);
        expect(offers).toHaveLength(1);
        expect(offers[0]?.eventType).toBe(OPENSEA_REST_EVENT_TYPE.TraitOffer);
        expect(offers[0]?.payload).toEqual(traitOffer);
        expect(
            normalizeOpenSeaRestOrder(
                OPENSEA_REST_EVENT_TYPE.TraitOffer,
                offers[0]?.payload,
            )?.orderId,
        ).toBe(traitOffer.orderHash);
    });
});

type CreateAdapterOptions = {
    contractLookup?: OpenSeaContractLookupPort;
    observer?: OrderbookObserver;
    attempts?: number;
};

function createAdapter(options: CreateAdapterOptions = {}): {
    instance: OpenSeaApiAdapter;
    api: Record<string, unknown>;
} {
    const instance = new OpenSeaApiAdapter(
        {
            apiKey: "test-api-key",
            snapshotPageSize: 50,
            retryPolicy: {
                maxAttempts: options.attempts ?? 1,
                baseDelayMs: 1,
                maxDelayMs: 1,
                jitterRatio: 0,
            },
            rateLimiter: {
                getMax: 100,
                getRefillPerSecond: 100,
                postMax: 1,
                postRefillPerSecond: 1,
            },
        },
        options.contractLookup,
        options.observer,
    ) as OpenSeaApiAdapter & { api: Record<string, unknown> };

    return {
        instance,
        get api() {
            return instance.api;
        },
        set api(value: Record<string, unknown>) {
            instance.api = value;
        },
    };
}

function buildListingRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        order_hash:
            "0x27c086e5028d11931d7fa0bc47762dbf22d3cee845d2cc9191d7686f0a2bcc9b",
        protocol_address: SEAPORT,
        protocol_data: buildListingProtocolData(),
        price: {
            current: {
                value: "989199990000000000",
            },
        },
        remaining_quantity: 1,
        type: "basic",
    };
}

function buildItemOfferRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        order_hash:
            "0xca2f030878888d975a62f94f5abcceda4b7b075e836eb112d1b9008ac0d22eaa",
        protocol_address: SEAPORT,
        protocol_data: buildItemOfferProtocolData(),
        price: {
            value: "3310000000000000000",
        },
        criteria: {},
    };
}

function buildCollectionOfferRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        order_hash:
            "0xde046c3273a8811e32a52de3b2c705366e67e27115793382c84ef865fc36d941",
        protocol_address: SEAPORT,
        protocol_data: buildCollectionOfferProtocolData(),
        price: {
            value: "1200000000000000000",
        },
        criteria: {
            contract: {
                address: CONTRACT,
            },
        },
    };
}

function buildNumericTraitOfferRecord(): Record<string, unknown> {
    return {
        ...buildCollectionOfferRecord(),
        order_hash:
            "0xe42d30d10b52ac6e813d3ecb2e14bf79ccc61db4c65fc89d70cacb2ae9cfae52",
        criteria: {
            contract: {
                address: CONTRACT,
            },
            numeric_traits: [{ type: "Biome", min: 42, max: 42 }],
            encoded_token_ids: "1,2,3",
        },
    };
}

function buildSdkV11ListingRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        orderHash:
            "0x9c7ee14dacd851335f25c9f18d14faeb0ece0b20d79710cc847eec28b3dc1e8d",
        protocolAddress: SEAPORT,
        protocolData: buildListingProtocolData(),
        price: {
            current: {
                value: "989199990000000000",
            },
        },
        remainingQuantity: 1,
        type: "basic",
    };
}

function buildSdkV11NumericTraitOfferRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        orderHash:
            "0x5c745eab5ab8c5635071c70bdfaa81157ea0e8311aa4f2177b374b63a3f3bb63",
        protocolAddress: SEAPORT,
        protocolData: buildCollectionOfferProtocolData(),
        price: {
            value: "1200000000000000000",
        },
        criteria: {
            contract: {
                address: CONTRACT,
            },
            numericTraits: [{ traitType: "Biome", min: 42, max: 42 }],
            encodedTokenIds: "1,2,3",
        },
    };
}

function buildListingProtocolData(): Record<string, unknown> {
    return {
        parameters: {
            offerer: MAKER,
            zone: ZERO_ADDRESS,
            offer: [
                {
                    itemType: 2,
                    token: CONTRACT,
                    identifierOrCriteria: "2522",
                    startAmount: "1",
                    endAmount: "1",
                },
            ],
            consideration: [
                {
                    itemType: 0,
                    token: ZERO_ADDRESS,
                    identifierOrCriteria: "0",
                    startAmount: "989199990000000000",
                    endAmount: "989199990000000000",
                    recipient: MAKER,
                },
            ],
            orderType: "0",
            startTime: "1700000000",
            endTime: "1800000000",
            zoneHash: ZERO_BYTES32,
            salt: "1",
            conduitKey: ZERO_BYTES32,
            totalOriginalConsiderationItems: "1",
            counter: "0",
        },
    };
}

function buildItemOfferProtocolData(): Record<string, unknown> {
    return {
        parameters: {
            offerer: MAKER,
            zone: ZERO_ADDRESS,
            offer: [
                {
                    itemType: 1,
                    token: WETH,
                    identifierOrCriteria: "0",
                    startAmount: "3310000000000000000",
                    endAmount: "3310000000000000000",
                },
            ],
            consideration: [
                {
                    itemType: 2,
                    token: CONTRACT,
                    identifierOrCriteria: "5788",
                    startAmount: "1",
                    endAmount: "1",
                    recipient: MAKER,
                },
            ],
            orderType: "0",
            startTime: "1700000000",
            endTime: "1800000000",
            zoneHash: ZERO_BYTES32,
            salt: "2",
            conduitKey: ZERO_BYTES32,
            totalOriginalConsiderationItems: "1",
            counter: "0",
        },
    };
}

function buildCollectionOfferProtocolData(): Record<string, unknown> {
    return {
        parameters: {
            offerer: MAKER,
            zone: ZERO_ADDRESS,
            offer: [
                {
                    itemType: 1,
                    token: WETH,
                    identifierOrCriteria: "0",
                    startAmount: "1200000000000000000",
                    endAmount: "1200000000000000000",
                },
            ],
            consideration: [
                {
                    itemType: 4,
                    token: CONTRACT,
                    identifierOrCriteria: "0",
                    startAmount: "1",
                    endAmount: "1",
                    recipient: MAKER,
                },
            ],
            orderType: "0",
            startTime: "1700000000",
            endTime: "1800000000",
            zoneHash: ZERO_BYTES32,
            salt: "3",
            conduitKey: ZERO_BYTES32,
            totalOriginalConsiderationItems: "1",
            counter: "0",
        },
    };
}
