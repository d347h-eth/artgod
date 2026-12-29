import { strict as assert } from "node:assert";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { describe, it } from "vitest";
import { Chain, OpenSeaAPI } from "@opensea/sdk";
import {
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_BIDDING_CANCELLATION_METHOD,
} from "@artgod/shared/types";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    SEAPORT_ONCHAIN_CANCEL_STATUS,
    type SeaportOrderCancelPort,
    type SeaportOrderCancelRequest,
} from "../wallet/viem-seaport-order-cancel-service.js";
import {
    OPEN_SEA_ERROR_CATEGORY,
    OPEN_SEA_ERROR_CODE,
    classifyOpenSeaError,
} from "@artgod/shared/trading/open-sea-error-codes";
import { parseEther } from "viem";
import {
    TokenMetadataRepository,
    type TokenMetadataTrait,
} from "../../domain/market/token-metadata-repository.js";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../domain/market/strategy/job.js";
import { Bidder } from "../../application/use-cases/bidding/bidder.js";
import {
    BIDDING_DEFAULT_OPEN_SEA_OFFERS_PAGE_SIZE,
    BIDDING_DEFAULT_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
} from "../../config/bidding-defaults.js";
import {
    createCollectionOfferSnapshotMetrics,
    type CollectionOfferSnapshot,
    type CollectionOfferSnapshotProvider,
} from "../../application/use-cases/bidding/collection-offer-snapshot-service.js";
import {
    BIDDING_ORDER_RECOVERY_REASON,
    BIDDING_ORDER_RECOVERY_STATUS,
    BIDDING_SERVICE_REQUEST_PRIORITY,
} from "../../application/use-cases/bidding/bidding-service.js";
import { TOKEN_BUCKET_RATE_LIMIT_PRIORITY } from "../support/token-bucket-rate-limiter.js";
import {
    isRetryableOpenSeaBiddingError,
    OPEN_SEA_BIDDING_OPERATION,
    OPENSEA_SIGNED_ZONE_TRAIT_TRUST_REQUIRED_ERROR,
    OpenSeaBiddingService as RuntimeOpenSeaBiddingService,
    type OpenSeaBiddingServiceOptions,
} from "./open-sea-bidding-service.js";
import {
    OpenSeaApiClient,
    OpenSeaBiddingSdkClient,
    OpenSeaCreateCollectionOfferInput,
    OpenSeaCreateCollectionOfferResponse,
    OpenSeaCreateOfferInput,
    OpenSeaCreateOfferResponse,
    OpenSeaOffersPage,
} from "./open-sea-client.js";

const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const TEST_RETRY_POLICY = {
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
};
const TEST_MULTI_ATTEMPT_RETRY_POLICY = {
    maxAttempts: 5,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
};
const TEST_OPENSEA_NFT_NOT_FOUND_ERROR =
    "Server Error: NFT with identifier unminted-tile-5785 not found in collection terraforms";

type TestOpenSeaBiddingServiceOptions = Omit<
    OpenSeaBiddingServiceOptions,
    "trustOpenSeaSignedZoneTraitOffers"
> &
    Partial<
        Pick<OpenSeaBiddingServiceOptions, "trustOpenSeaSignedZoneTraitOffers">
    >;

// Keeps unrelated adapter tests explicit about the production-required trust input.
class OpenSeaBiddingService extends RuntimeOpenSeaBiddingService {
    constructor(
        sdk: OpenSeaBiddingSdkClient,
        makerAddress: string,
        options: TestOpenSeaBiddingServiceOptions = {},
    ) {
        super(sdk, makerAddress, {
            trustOpenSeaSignedZoneTraitOffers:
                BIDDING_DEFAULT_TRUST_OPENSEA_SIGNED_ZONE_TRAIT_OFFERS,
            ...options,
        });
    }
}

class MockOpenSeaSdk implements OpenSeaBiddingSdkClient {
    public api: OpenSeaApiClient = {
        getOffersByNFT: async (
            _slug: string,
            _tokenId: string,
            _limit?: number,
            _next?: string,
        ): Promise<OpenSeaOffersPage> => ({ offers: [] }),
        getAllOffers: async (
            _slug: string,
            _limit?: number,
            _next?: string,
        ): Promise<OpenSeaOffersPage> => ({ offers: [] }),
        getOrderByHash: async (
            _orderHash: string,
            _protocolAddress: string,
        ): Promise<unknown> => {
            throw new Error("not implemented");
        },
        getCollectionOffers: async (
            _slug: string,
            _limit?: number,
            _next?: string,
        ): Promise<OpenSeaOffersPage> => ({ offers: [] }),
        getTraitOffers: async (
            _slug: string,
            _type: string,
            _value: string,
            _limit?: number,
            _next?: string,
        ): Promise<OpenSeaOffersPage> => ({ offers: [] }),
        getTraits: async (_slug: string): Promise<{ counts: {} }> => ({
            counts: {},
        }),
        getBestOffer: async (_slug: string, _tokenId: string) => null,
    };

    public async createCollectionOffer(
        _input: OpenSeaCreateCollectionOfferInput,
    ): Promise<OpenSeaCreateCollectionOfferResponse | null> {
        return null;
    }

    public async createOffer(
        _input: OpenSeaCreateOfferInput,
    ): Promise<OpenSeaCreateOfferResponse> {
        return {};
    }

    public async offchainCancelOrder(
        _protocolAddress: string,
        _orderHash: string,
        _chain?: string,
        _offererSignature?: string,
        _useSignerToDeriveOffererSignature?: boolean,
    ): Promise<void> {
        return;
    }
}

type RawTestCollectionOfferSnapshot = Omit<
    CollectionOfferSnapshot,
    "metrics"
> & {
    metrics?: CollectionOfferSnapshot["metrics"];
};

class FakeCollectionOfferSnapshotProvider implements CollectionOfferSnapshotProvider {
    constructor(
        private readonly snapshots: Record<
            string,
            RawTestCollectionOfferSnapshot
        >,
    ) {}

    public getSnapshot(collectionSlug: string): CollectionOfferSnapshot | null {
        const snapshot = this.snapshots[collectionSlug];
        if (!snapshot) {
            return null;
        }

        return {
            ...snapshot,
            metrics:
                snapshot.metrics ??
                createCollectionOfferSnapshotMetrics({
                    offerCount: snapshot.offers.length,
                }),
        };
    }
}

class FakeTokenMetadataRepository implements TokenMetadataRepository {
    constructor(private readonly rows: Record<string, TokenMetadataTrait[]>) {}

    async getTraits(
        collectionSlug: string,
        tokenId: string,
    ): Promise<TokenMetadataTrait[]> {
        return this.rows[`${collectionSlug}:${tokenId}`] ?? [];
    }
}

function makeOffer(
    id: string,
    maker: string,
    priceWei: string,
    collectionAddress: string,
    criteria?: unknown,
    itemType: number = 4,
) {
    return {
        order_hash: id,
        maker: { address: maker },
        protocol_address: "0xprotocol",
        protocol_data: {
            parameters: {
                offer: [{ token: WETH, startAmount: priceWei }],
                consideration: [
                    {
                        itemType,
                        token: collectionAddress,
                        startAmount: "1",
                    },
                ],
            },
        },
        criteria,
    };
}

describe("OpenSeaBiddingService", () => {
    const makerAddress = "0xmaker";
    const collectionSlug = "sluggy";
    const collectionAddress = "0xcollection";
    const protocolAddress = "0xprotocol";
    const orderHash = "0xhash";

    it.each([
        [
            "balance tail above 1 WETH",
            "1.3",
            "1.4",
            "0.01",
            "1.3016563",
            "1.31",
            "1.3",
        ],
        [
            "balance tail below 1 WETH",
            "0.2",
            "0.3",
            "0.001",
            "0.2356789",
            "0.236",
            "0.235",
        ],
        [
            "balance tail below 0.1 WETH",
            "0.04",
            "0.06",
            "0.0001",
            "0.050056789",
            "0.051",
            "0.05",
        ],
        [
            "balance below the configured floor",
            "1.3",
            "1.4",
            "0.01",
            "1.295643",
            "0",
            "1.29",
        ],
        [
            "unaligned job ceiling",
            "1.3",
            "1.355555",
            "0.01",
            "2",
            "1.4",
            "1.35",
        ],
        ["unaligned job floor", "1.301", "1.4", "0.01", "2", "0", "1.31"],
        [
            "range without a valid price",
            "1.305",
            "1.309",
            "0.01",
            "2",
            "0",
            "0",
        ],
        [
            "affordable floor above the rounded balance",
            "1.305",
            "1.4",
            "0.01",
            "1.306",
            "0",
            "0",
        ],
        [
            "empty range at the 0.1 WETH boundary",
            "0.09995",
            "0.1",
            "0.0001",
            "0.09999",
            "0",
            "0",
        ],
        [
            "delta finer than marketplace precision",
            "1.3",
            "1.4",
            "0.001",
            "2",
            "1.3",
            "1.31",
        ],
        [
            "competitor unit price with extra decimals",
            "1.3",
            "1.4",
            "0.01",
            "2",
            "1.3005",
            "1.32",
        ],
        ["bid crosses 0.1 WETH", "0.08", "0.2", "0.0001", "1", "0.0999", "0.1"],
        ["bid crosses 1 WETH", "0.9", "1.2", "0.001", "2", "0.999", "1"],
        [
            "balance just below 0.1 WETH",
            "0.05",
            "0.2",
            "0.001",
            "0.099999999999999999",
            "0.1",
            "0.0999",
        ],
        [
            "balance just below 1 WETH",
            "0.9",
            "1.2",
            "0.01",
            "0.999999999999999999",
            "1",
            "0.999",
        ],
        [
            "balance below the minimum offer",
            "0.0001",
            "0.0002",
            "0.0001",
            "0.000099999999999999",
            "0",
            "0",
        ],
    ])(
        "rounds bids before OpenSea submission: %s",
        async (_case, floor, ceiling, delta, balance, competitor, expected) => {
            const sdk = new MockOpenSeaSdk();
            const offers: unknown[] =
                competitor === "0"
                    ? []
                    : [
                          makeOffer(
                              "0xcompetitor",
                              "0xother",
                              parseEther(competitor).toString(),
                              collectionAddress,
                          ),
                      ];
            sdk.api.getOffersByNFT = async () => ({ offers });
            const submittedAmounts: bigint[] = [];
            const cancelledOrders: string[] = [];
            sdk.createOffer = async (input) => {
                const amount = parseEther(input.amount);
                submittedAmounts.push(amount);
                offers.push({
                    ...makeOffer(
                        orderHash,
                        makerAddress,
                        amount.toString(),
                        collectionAddress,
                        undefined,
                        2,
                    ),
                    expiration_time: input.expirationTime,
                });
                return {
                    orderHash,
                    protocolAddress,
                    expirationTime: input.expirationTime,
                };
            };
            sdk.offchainCancelOrder = async (_protocol, hash) => {
                cancelledOrders.push(hash);
            };
            const service = new OpenSeaBiddingService(sdk, makerAddress, {
                retryPolicy: TEST_RETRY_POLICY,
            });
            const bidder = new Bidder(
                service,
                makerAddress,
                1000,
                { dryRun: false },
                undefined,
                { getWethBalance: async () => parseEther(balance) },
            );
            const job: BidderJob = {
                id: "job-balance-precision",
                revision: 1,
                network: "eth",
                collectionId: 1,
                tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
                collectionSlug,
                collectionAddress,
                target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                config: {
                    floor: parseEther(floor),
                    ceiling: parseEther(ceiling),
                    delta: parseEther(delta),
                },
                state: {},
            };
            await bidder.addJob(job);

            await bidder.scanOnce();

            const expectedAmount = parseEther(expected);
            const expectedSubmissions =
                expectedAmount === 0n ? [] : [expectedAmount];
            assert.deepEqual(submittedAmounts, expectedSubmissions);
            assert.equal(
                job.state.currentPrice,
                expectedAmount === 0n ? undefined : expectedAmount,
            );
            assert.ok(expectedAmount <= parseEther(balance));
            assert.ok(expectedAmount <= job.config.ceiling);

            // Reobserving the normalized order must not cause a cancel/replace loop.
            await bidder.scanOnce();

            assert.deepEqual(submittedAmounts, expectedSubmissions);
            assert.deepEqual(cancelledOrders, []);
        },
    );

    it("classifies permanent OpenSea target errors as non-retryable", () => {
        assert.equal(
            isRetryableOpenSeaBiddingError(
                new Error(TEST_OPENSEA_NFT_NOT_FOUND_ERROR),
            ),
            false,
        );
        assert.equal(
            isRetryableOpenSeaBiddingError(new Error("network unavailable")),
            true,
        );
    });

    it("places collection offers with expiration and quantity-aware totals", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_RETRY_POLICY,
        });
        const job = {
            id: "job-1",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 2,
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        sdk.createCollectionOffer = async (input: any) => {
            assert.equal(input.collectionSlug, collectionSlug);
            assert.equal(input.accountAddress, makerAddress);
            assert.equal(input.amount, "2");
            assert.equal(input.quantity, 2);
            const now = Math.floor(Date.now() / 1000);
            const expected = now + (3 * 60 + 52) * 60;
            assert.ok(
                input.expirationTime >= expected - 60 &&
                    input.expirationTime <= expected + 60,
            );

            return {
                order_hash: orderHash,
                protocol_address: protocolAddress,
                expiration_time: input.expirationTime,
            };
        };

        const beforePlaceMs = Date.now();
        const result = await service.placeOffer(job, 1_000000000000000000n);
        const afterPlaceMs = Date.now();

        assert.equal(result.orderHash, orderHash);
        assert.equal(result.protocolAddress, protocolAddress);
        assert.ok(Date.parse(result.placedAt) >= beforePlaceMs);
        assert.ok(Date.parse(result.placedAt) <= afterPlaceMs);
        assert.ok(result.expirationTime !== undefined);
    });

    it("passes command priority into OpenSea rate limiting", async () => {
        const sdk = new MockOpenSeaSdk();
        const waits: Array<{
            getCost: number;
            postCost: number;
            priority: number | undefined;
        }> = [];
        const operations: Array<{
            operation: string;
            priority: number;
            succeeded: boolean;
        }> = [];
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_RETRY_POLICY,
            rateLimiter: {
                wait: async (
                    getCost: number,
                    postCost: number,
                    options?: { priority?: number },
                ) => {
                    waits.push({
                        getCost,
                        postCost,
                        priority: options?.priority,
                    });
                },
            } as any,
            observability: {
                onOpenSeaOperationFinished: (input) => operations.push(input),
                onOpenSeaRetry: () => undefined,
            },
        });
        const job = {
            id: "job-priority",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        sdk.createOffer = async () => ({
            order_hash: orderHash,
            protocol_address: protocolAddress,
        });

        await service.placeOffer(job, 1_000000000000000000n, {
            priority: BIDDING_SERVICE_REQUEST_PRIORITY.UserCommand,
        });

        assert.deepEqual(waits, [
            {
                getCost: 1,
                postCost: 2,
                priority: TOKEN_BUCKET_RATE_LIMIT_PRIORITY.UserCommand,
            },
        ]);
        assert.equal(operations.length, 1);
        assert.deepEqual(
            operations.map(({ operation, priority, succeeded }) => ({
                operation,
                priority,
                succeeded,
            })),
            [
                {
                    operation: OPEN_SEA_BIDDING_OPERATION.CreateOffer,
                    priority: TOKEN_BUCKET_RATE_LIMIT_PRIORITY.UserCommand,
                    succeeded: true,
                },
            ],
        );
    });

    it("preserves SDK success and retries when observability callbacks throw", async () => {
        const sdk = new MockOpenSeaSdk();
        let sdkCalls = 0;
        sdk.api.getOffersByNFT = async () => {
            sdkCalls += 1;
            if (sdkCalls === 1) {
                throw new Error("temporary OpenSea failure");
            }
            return { offers: [] };
        };
        const service = new OpenSeaBiddingService(sdk, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
            observability: {
                onOpenSeaOperationFinished: () => {
                    throw new Error("operation observer failed");
                },
                onOpenSeaRetry: () => {
                    throw new Error("retry observer failed");
                },
            },
        });
        const job = {
            id: "job-throwing-observer-success",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const offers = await service.getActiveOffers(job);

        assert.deepEqual(offers, []);
        assert.equal(sdkCalls, 2);
    });

    it("preserves the original SDK error when operation observability throws", async () => {
        const sdk = new MockOpenSeaSdk();
        const sdkError = new Error(TEST_OPENSEA_NFT_NOT_FOUND_ERROR);
        sdk.api.getOffersByNFT = async () => {
            throw sdkError;
        };
        const service = new OpenSeaBiddingService(sdk, makerAddress, {
            retryPolicy: TEST_RETRY_POLICY,
            observability: {
                onOpenSeaOperationFinished: () => {
                    throw new Error("operation observer failed");
                },
                onOpenSeaRetry: () => {
                    throw new Error("retry observer failed");
                },
            },
        });
        const job = {
            id: "job-throwing-observer-error",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        let caught: unknown;

        try {
            await service.getActiveOffers(job);
        } catch (error) {
            caught = error;
        }

        assert.equal(caught, sdkError);
    });

    it("does not report or retry a missing best offer as a provider failure", async () => {
        const sdk = new MockOpenSeaSdk();
        const operations: Array<{
            operation: string;
            succeeded: boolean;
            expectedAbsence?: boolean;
        }> = [];
        const retries: string[] = [];
        let bestOfferCalls = 0;
        sdk.api.getBestOffer = async () => {
            bestOfferCalls += 1;
            throw Object.assign(new Error("Best offer not found"), {
                status: 404,
            });
        };
        const service = new OpenSeaBiddingService(sdk, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
            observability: {
                onOpenSeaOperationFinished: (input) => operations.push(input),
                onOpenSeaRetry: ({ operation }) => retries.push(operation),
            },
        });
        const job = {
            id: "job-missing-best-offer",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const offers = await service.getActiveOffers(job);

        assert.deepEqual(offers, []);
        assert.equal(bestOfferCalls, 1);
        assert.deepEqual(
            operations
                .filter(
                    ({ operation }) =>
                        operation === OPEN_SEA_BIDDING_OPERATION.GetBestOffer,
                )
                .map(({ succeeded, expectedAbsence }) => ({
                    succeeded,
                    expectedAbsence,
                })),
            [{ succeeded: true, expectedAbsence: true }],
        );
        assert.ok(!retries.includes(OPEN_SEA_BIDDING_OPERATION.GetBestOffer));
    });

    it("blocks trait and sub-collection placement before the SDK unless SignedZone trust is explicitly enabled", async () => {
        const sdk = new MockOpenSeaSdk();
        let sdkCalls = 0;
        sdk.createCollectionOffer = async () => {
            sdkCalls += 1;
            return null;
        };
        const service = new OpenSeaBiddingService(sdk, makerAddress);
        const traitJob = {
            id: "job-trait-disabled",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: 1,
                targetTrait: { type: "Outfit", value: "Kimono" },
                competitorTraits: [],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        await assert.rejects(
            () => service.placeOffer(traitJob, 1_000000000000000000n),
            new RegExp(OPENSEA_SIGNED_ZONE_TRAIT_TRUST_REQUIRED_ERROR),
        );
        for (const tokenScopeKind of [
            COLLECTION_TOKEN_SCOPE_KIND.TokenRange,
            COLLECTION_TOKEN_SCOPE_KIND.ExplicitTokenIds,
        ]) {
            await assert.rejects(
                service.placeOffer(
                    {
                        ...traitJob,
                        tokenScopeKind,
                        target: {
                            type: BIDDER_TARGET_TYPE.Collection,
                            quantity: 1,
                        },
                    },
                    parseEther("1"),
                ),
                new RegExp(OPENSEA_SIGNED_ZONE_TRAIT_TRUST_REQUIRED_ERROR),
            );
        }
        assert.equal(sdkCalls, 0);
    });

    it("places competitive-trait and multi-trait collection offers after explicit SignedZone trust", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            trustOpenSeaSignedZoneTraitOffers: true,
        });

        const competitiveTraitJob = {
            id: "job-ct",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: 1,
                targetTrait: { type: "Outfit", value: "Kimono" },
                competitorTraits: [{ type: "Background" }],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        const multiTraitJob = {
            id: "job-mt",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
                traits: [
                    { type: "Biome", value: "81" },
                    { type: "Mode", value: "Terrain" },
                ],
            },
            config: {
                floor: 1n,
                ceiling: 2n,
                delta: 1n,
                extraCompetitionTraits: [{ type: "Zone" }],
            },
            state: {},
        };

        const inputs: any[] = [];
        sdk.createCollectionOffer = async (input: any) => {
            inputs.push(input);
            return {
                order_hash: orderHash,
                protocol_address: protocolAddress,
                expiration_time: input.expirationTime,
            };
        };

        await service.placeOffer(competitiveTraitJob, 1_000000000000000000n);
        await service.placeOffer(multiTraitJob, 1_000000000000000000n);

        assert.equal(inputs[0].traitType, "Outfit");
        assert.equal(inputs[0].traitValue, "Kimono");
        assert.equal(inputs[0].traits, undefined);
        assert.deepEqual(inputs[1].traits, [
            { type: "Biome", value: "81" },
            { type: "Mode", value: "Terrain" },
        ]);
        assert.equal(inputs[1].traitType, undefined);
        assert.equal(inputs[1].traitValue, undefined);
        assert.equal(inputs[1].extraCompetitionTraits, undefined);
        assert.ok(!JSON.stringify(inputs[1]).includes("Zone"));
    });

    it("retains distinct competitor selectors when fetching trait buckets", async () => {
        for (const { targetTrait, competitorTraits, expected } of [
            {
                targetTrait: { type: "A|B", value: "C" },
                competitorTraits: [{ type: "A", value: "B|C" }],
                expected: [
                    ["A|B", "C"],
                    ["A", "B|C"],
                ],
            },
            {
                targetTrait: { type: "Mode", value: "*" },
                competitorTraits: [{ type: "Mode" }],
                expected: [
                    ["Mode", "*"],
                    ["Mode", "Terrain"],
                ],
            },
        ]) {
            const sdk = new MockOpenSeaSdk();
            const calls: string[][] = [];
            sdk.api.getTraits = async () => ({
                counts: { Mode: { "*": 1, Terrain: 1 } },
            });
            sdk.api.getTraitOffers = async (_slug, type, value) => {
                calls.push([type, value]);
                return { offers: [] };
            };
            const service = new OpenSeaBiddingService(sdk, makerAddress);
            const job: BidderJob = {
                id: "selector-job",
                revision: 1,
                network: "eth",
                collectionId: 1,
                tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
                collectionSlug,
                collectionAddress,
                target: {
                    type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                    quantity: 1,
                    targetTrait,
                    competitorTraits,
                },
                config: { floor: 1n, ceiling: 2n, delta: 1n },
                state: {},
            };
            await service.getActiveOffers(job);
            assert.deepEqual(calls, expected);
        }
    });

    it("preserves distinct delimiter-containing criteria when placing an offer", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk, makerAddress, {
            trustOpenSeaSignedZoneTraitOffers: true,
        });
        const traits = [
            { type: "A|B", value: "C" },
            { type: "A", value: "B|C" },
        ];
        const job: BidderJob = {
            id: "delimiter-job",
            revision: 1,
            network: "eth",
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
                traits: [...traits, traits[0]],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        let submitted: OpenSeaCreateCollectionOfferInput | undefined;
        sdk.createCollectionOffer = async (input) => {
            submitted = input;
            return { orderHash: "  ", order_hash: orderHash, protocolAddress };
        };
        await service.placeOffer(job, parseEther("0.3"));
        assert.deepEqual(submitted?.traits, traits);
    });

    it("places token offers with unit amount and returns expiration", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress);
        const job = {
            id: "job-token",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        sdk.createOffer = async (input: any) => {
            assert.equal(input.asset.tokenAddress, collectionAddress);
            assert.equal(input.asset.tokenId, "123");
            assert.equal(input.amount, "1");
            return {
                orderHash,
                protocolAddress,
                expirationTime: input.expirationTime,
            };
        };

        const beforePlaceMs = Date.now();
        const result = await service.placeOffer(job, 1_000000000000000000n);
        const afterPlaceMs = Date.now();

        assert.equal(result.orderHash, orderHash);
        assert.equal(result.protocolAddress, protocolAddress);
        assert.ok(Date.parse(result.placedAt) >= beforePlaceMs);
        assert.ok(Date.parse(result.placedAt) <= afterPlaceMs);
        assert.ok(result.expirationTime !== undefined);
    });

    it("rejects placed offers without a complete OpenSea order identity", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress);
        const tokenJob = {
            id: "job-token",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        const collectionJob = {
            id: "job-collection",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Collection, quantity: 1 },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        sdk.createOffer = async () => ({
            orderHash: "",
            protocolAddress,
        });
        await assert.rejects(
            () => service.placeOffer(tokenJob, 1_000000000000000000n),
            /missing order hash/,
        );

        sdk.createCollectionOffer = async () => ({
            order_hash: orderHash,
            protocol_address: "   ",
        });
        await assert.rejects(
            () => service.placeOffer(collectionJob, 1_000000000000000000n),
            /missing protocol address/,
        );
    });

    it("cancels offers via offchainCancelOrder and requires protocol address", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress);
        const calls: unknown[][] = [];

        sdk.offchainCancelOrder = async (...args: unknown[]) => {
            calls.push(args);
        };

        await service.cancelOffer({} as any, {
            id: orderHash,
            maker: makerAddress,
            price: 1n,
            protocolAddress,
        });

        assert.deepEqual(calls, [
            [
                protocolAddress,
                orderHash,
                "ethereum",
                undefined,
                true,
                makerAddress,
            ],
        ]);
    });

    it("completes cancellation retries when observability callbacks throw", async () => {
        const sdk = new MockOpenSeaSdk();
        let sdkCalls = 0;
        sdk.offchainCancelOrder = async () => {
            sdkCalls += 1;
            if (sdkCalls === 1) {
                throw new Error("temporary OpenSea failure");
            }
        };
        const service = new OpenSeaBiddingService(sdk, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
            observability: {
                onOpenSeaOperationFinished: () => {
                    throw new Error("operation observer failed");
                },
                onOpenSeaRetry: () => {
                    throw new Error("retry observer failed");
                },
            },
        });

        await service.cancelOffer({} as any, {
            id: orderHash,
            maker: makerAddress,
            price: 1n,
            protocolAddress,
        });

        assert.equal(sdkCalls, 2);
    });

    it("recovers a raw order hash when the SDK hash alias is empty", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk, makerAddress);
        sdk.api.getOrderByHash = async () => ({
            ...makeOffer(
                orderHash,
                makerAddress,
                "300000000000000000",
                collectionAddress,
            ),
            orderHash: "",
            status: "ACTIVE",
        });
        const result = await service.getOrder(
            orderHash,
            protocolAddress,
            collectionAddress,
        );
        assert.equal(result.status, BIDDING_ORDER_RECOVERY_STATUS.Active);
        if (result.status === BIDDING_ORDER_RECOVERY_STATUS.Active)
            assert.equal(result.order.id, orderHash);
    });

    it("recovers an order directly by hash and drops inactive direct lookups", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress);

        sdk.api.getOrderByHash = async () => ({
            order_hash: orderHash,
            status: "ACTIVE",
            maker: { address: makerAddress },
            protocol_address: protocolAddress,
            protocol_data: {
                parameters: {
                    offer: [{ token: WETH, amount: "1000000000000000000" }],
                    consideration: [
                        {
                            token: collectionAddress,
                            identifierOrCriteria: "123",
                            amount: "1",
                            itemType: 2,
                        },
                    ],
                },
            },
        });

        const active = await service.getOrder(
            orderHash,
            protocolAddress,
            collectionAddress,
        );
        assert.equal(active.status, BIDDING_ORDER_RECOVERY_STATUS.Active);
        assert.equal(
            active.status === BIDDING_ORDER_RECOVERY_STATUS.Active
                ? active.order.id
                : null,
            orderHash,
        );

        sdk.api.getOrderByHash = async () => ({
            order_hash: orderHash,
            status: "CANCELLED",
            maker: { address: makerAddress },
            protocol_data: {
                parameters: {
                    offer: [{ token: WETH, amount: "1000000000000000000" }],
                    consideration: [{ itemType: 2, token: collectionAddress }],
                },
            },
        });

        const inactive = await service.getOrder(
            orderHash,
            protocolAddress,
            collectionAddress,
        );
        assert.equal(
            inactive.status,
            BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
        );
    });

    it("returns inconclusive order recovery when direct lookup fails without scanning collection offers", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_RETRY_POLICY,
        });
        let collectionScanCalls = 0;

        sdk.api.getOrderByHash = async () => {
            throw new Error("OpenSea unavailable");
        };
        sdk.api.getAllOffers = async () => {
            collectionScanCalls += 1;
            throw new Error("unused");
        };

        const recovered = await service.getOrder(
            orderHash,
            protocolAddress,
            collectionAddress,
            undefined,
            collectionSlug,
        );

        assert.deepEqual(recovered, {
            status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
            reason: BIDDING_ORDER_RECOVERY_REASON.DirectLookupFailed,
        });
        assert.equal(collectionScanCalls, 0);
    });

    it("treats direct order-not-found as absent without scanning collection offers", async () => {
        const sdk = new MockOpenSeaSdk();
        const operations: Array<{
            operation: string;
            succeeded: boolean;
            expectedAbsence?: boolean;
        }> = [];
        const retries: string[] = [];
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
            observability: {
                onOpenSeaOperationFinished: (input) => operations.push(input),
                onOpenSeaRetry: ({ operation }) => retries.push(operation),
            },
        });
        let collectionScanCalls = 0;
        let directLookupCalls = 0;
        let directLookupError = "Order not found";

        sdk.api.getOrderByHash = async () => {
            directLookupCalls += 1;
            throw new Error(directLookupError);
        };
        sdk.api.getAllOffers = async () => {
            collectionScanCalls += 1;
            throw new Error("unused");
        };

        for (const expectedAbsence of [
            "Order not found",
            "Order is inactive",
        ]) {
            directLookupError = expectedAbsence;
            const recovered = await service.getOrder(
                orderHash,
                protocolAddress,
                collectionAddress,
                undefined,
                collectionSlug,
            );

            assert.deepEqual(recovered, {
                status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
            });
        }

        assert.equal(directLookupCalls, 2);
        assert.equal(collectionScanCalls, 0);
        assert.deepEqual(
            operations.map(({ operation, succeeded, expectedAbsence }) => ({
                operation,
                succeeded,
                expectedAbsence,
            })),
            [
                {
                    operation: OPEN_SEA_BIDDING_OPERATION.GetOrderByHash,
                    succeeded: true,
                    expectedAbsence: true,
                },
                {
                    operation: OPEN_SEA_BIDDING_OPERATION.GetOrderByHash,
                    succeeded: true,
                    expectedAbsence: true,
                },
            ],
        );
        assert.deepEqual(retries, []);
    });

    it("queries maker-specific token offers and returns the best parsed order", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress);
        const job = {
            id: "job-maker",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        sdk.api.getOffersByNFT = async (slug, tokenId, limit, next) => {
            assert.equal(slug, collectionSlug);
            assert.equal(tokenId, "123");
            assert.equal(limit, BIDDING_DEFAULT_OPEN_SEA_OFFERS_PAGE_SIZE);
            assert.equal(next, undefined);
            return {
                offers: [
                    {
                        orderHash: "0xother",
                        maker: { address: "0xother" },
                        protocolAddress,
                        currentPrice: "2000000000000000000",
                        expirationTime: 1234567890,
                        paymentToken: WETH,
                    },
                    {
                        orderHash,
                        maker: { address: "0xmaker" },
                        protocolAddress,
                        currentPrice: "1000000000000000000",
                        expirationTime: 1234567890,
                        paymentToken: WETH,
                    },
                ],
            };
        };

        const result = await service.getActiveTokenOfferByMaker(job, "0xmaker");

        assert.ok(result);
        assert.equal(result?.id, orderHash);
        assert.equal(result?.maker, "0xmaker");
        assert.equal(result?.price, 1_000000000000000000n);
        assert.equal(result?.expirationTime, 1234567890);
    });

    it("does not retry permanent OpenSea token-target errors", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
        });
        const job = {
            id: "job-permanent-error",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "unminted-tile-5785",
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        let calls = 0;
        sdk.api.getOffersByNFT = async () => {
            calls++;
            throw new Error(TEST_OPENSEA_NFT_NOT_FOUND_ERROR);
        };

        await assert.rejects(
            () => service.getActiveOffers(job),
            /NFT with identifier unminted-tile-5785 not found/,
        );

        assert.equal(calls, 1);
    });

    it("includes collection-wide and expanded competitive-trait buckets", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress);
        const job = {
            id: "job-competitive",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: 1,
                targetTrait: { type: "Outfit", value: "Kimono" },
                competitorTraits: [{ type: "Background" }],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        const traitRequests: string[] = [];

        sdk.api.getCollectionOffers = async () => ({
            offers: [
                makeOffer(
                    "0xcollectionwide",
                    "0xother1",
                    "100000000000000000",
                    collectionAddress,
                    { encoded_token_ids: "*" },
                ),
                makeOffer(
                    "0xignored-in-collection-page",
                    "0xother2",
                    "200000000000000000",
                    collectionAddress,
                    { trait: { type: "Outfit", value: "Kimono" } },
                ),
            ],
        });
        sdk.api.getTraits = async () => ({
            counts: {
                Outfit: { Kimono: 10 },
                Background: { Blue: 7, Green: 6 },
            },
        });
        sdk.api.getTraitOffers = async (_slug, type, value) => {
            traitRequests.push(`${type}:${value}`);
            if (type === "Outfit" && value === "Kimono") {
                return {
                    offers: [
                        makeOffer(
                            "0xtargettrait",
                            "0xother3",
                            "300000000000000000",
                            collectionAddress,
                            { trait: { type: "Outfit", value: "Kimono" } },
                        ),
                    ],
                };
            }
            if (type === "Background" && value === "Blue") {
                return {
                    offers: [
                        makeOffer(
                            "0xcompetitor-blue",
                            "0xother4",
                            "400000000000000000",
                            collectionAddress,
                            { trait: { type: "Background", value: "Blue" } },
                        ),
                    ],
                };
            }
            if (type === "Background" && value === "Green") {
                return {
                    offers: [
                        makeOffer(
                            "0xcompetitor-green",
                            makerAddress,
                            "500000000000000000",
                            collectionAddress,
                            { trait: { type: "Background", value: "Green" } },
                        ),
                    ],
                };
            }
            return { offers: [] };
        };

        const offers = await service.getActiveOffers(job);
        const ids = offers.map((offer) => offer.id);

        assert.ok(ids.includes("0xcollectionwide"));
        assert.ok(ids.includes("0xtargettrait"));
        assert.ok(ids.includes("0xcompetitor-blue"));
        assert.ok(ids.includes("0xcompetitor-green"));
        assert.ok(!ids.includes("0xignored-in-collection-page"));
        assert.ok(traitRequests.includes("Outfit:Kimono"));
        assert.ok(traitRequests.includes("Background:Blue"));
        assert.ok(traitRequests.includes("Background:Green"));
    });

    it("fails closed when competitive-trait expansion exceeds the lookup budget", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            competitiveTraitMaxLookupSelectors: 2,
        });
        const job = {
            id: "job-competitive-too-wide",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: 1,
                targetTrait: { type: "Outfit", value: "Kimono" },
                competitorTraits: [{ type: "Background" }],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        let collectionOfferCalls = 0;
        let traitOfferCalls = 0;

        sdk.api.getCollectionOffers = async () => {
            collectionOfferCalls++;
            return { offers: [] };
        };
        sdk.api.getTraits = async () => ({
            counts: {
                Outfit: { Kimono: 10 },
                Background: { Blue: 7, Green: 6 },
            },
        });
        sdk.api.getTraitOffers = async () => {
            traitOfferCalls++;
            return { offers: [] };
        };

        await assert.rejects(
            () => service.getActiveOffers(job),
            /Competitive trait lookup selector count exceeds configured limit/,
        );
        assert.equal(collectionOfferCalls, 0);
        assert.equal(traitOfferCalls, 0);
    });

    it("keeps ranged competition and token applicability consistent across snapshot and fallback reads", async () => {
        const mode = { type: "Mode", value: "Terrain" };
        const rawOffers = [
            [1, 2],
            [19, 20],
        ].map(([min, max]) =>
            makeOffer(
                `0xrange-${min}`,
                "0xother",
                "300000000000000000",
                collectionAddress,
                {
                    traits: [mode],
                    numeric_traits: [{ type: "Level", min, max }],
                },
            ),
        );
        const target = {
            id: "range-job",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
                traits: [mode],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        for (const cached of [true, false]) {
            const sdk = new MockOpenSeaSdk();
            sdk.api.getAllOffers = async () => ({ offers: rawOffers });
            const service = new OpenSeaBiddingService(
                sdk as any,
                makerAddress,
                {
                    collectionOfferSnapshotProvider: cached
                        ? new FakeCollectionOfferSnapshotProvider({
                              [collectionSlug]: {
                                  collectionSlug,
                                  refreshedAt: Date.now(),
                                  offers: rawOffers,
                              },
                          })
                        : undefined,
                },
            );
            assert.deepEqual(await service.getActiveOffers(target), []);
            assert.deepEqual(
                (
                    await service.getActiveOffers({
                        ...target,
                        target: {
                            ...target.target,
                            traits: [mode, { type: "Level", value: "1" }],
                        },
                    })
                ).map((offer) => offer.id),
                ["0xrange-1"],
            );
            assert.deepEqual(
                await service.getActiveOffers({
                    ...target,
                    target: {
                        ...target.target,
                        traits: [mode, { type: "Level", value: "10" }],
                    },
                }),
                [],
            );
        }
        const sdk = new MockOpenSeaSdk();
        sdk.api.getOffersByNFT = async () => ({ offers: [] });
        sdk.api.getCollectionOffers = async () => ({ offers: [] });
        sdk.api.getBestOffer = async () => null;
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            collectionOfferSnapshotProvider:
                new FakeCollectionOfferSnapshotProvider({
                    [collectionSlug]: {
                        collectionSlug,
                        refreshedAt: Date.now(),
                        offers: rawOffers,
                    },
                }),
            tokenMetadataRepository: new FakeTokenMetadataRepository({
                [`${collectionSlug}:132`]: [
                    mode,
                    { type: "Level", value: "10" },
                ],
                [`${collectionSlug}:1`]: [mode, { type: "Level", value: "1" }],
            }),
        });
        assert.deepEqual(
            await service.getActiveOffers({
                ...target,
                target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "132" },
            }),
            [],
        );
        assert.deepEqual(
            (
                await service.getActiveOffers({
                    ...target,
                    target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "1" },
                })
            ).map((offer) => offer.id),
            ["0xrange-1"],
        );
    });

    it("uses cached snapshot discovery for multi-trait collection jobs and skips live collection fetches", async () => {
        const sdk = new MockOpenSeaSdk();
        let liveCollectionOfferCalls = 0;
        sdk.api.getCollectionOffers = async () => {
            liveCollectionOfferCalls++;
            return {
                offers: [
                    makeOffer(
                        "0xlive-collectionwide",
                        "0xother",
                        "100000000000000000",
                        collectionAddress,
                        { encoded_token_ids: "*" },
                    ),
                ],
            };
        };

        const snapshotProvider = new FakeCollectionOfferSnapshotProvider({
            [collectionSlug]: {
                collectionSlug,
                refreshedAt: Date.now(),
                offers: [
                    makeOffer(
                        "0xcollectionwide",
                        "0xother0",
                        "100000000000000000",
                        collectionAddress,
                        { encoded_token_ids: "*" },
                    ),
                    makeOffer(
                        "0xmulti-match",
                        "0xother1",
                        "200000000000000000",
                        collectionAddress,
                        {
                            traits: [
                                { type: "Mode", value: "Terrain" },
                                { type: "Biome", value: "81" },
                            ],
                        },
                    ),
                    makeOffer(
                        "0xsingle-only",
                        "0xother2",
                        "300000000000000000",
                        collectionAddress,
                        { trait: { type: "Biome", value: "81" } },
                    ),
                    makeOffer(
                        "0xmulti-miss",
                        "0xother3",
                        "400000000000000000",
                        collectionAddress,
                        {
                            traits: [
                                { type: "Biome", value: "81" },
                                { type: "Mode", value: "Water" },
                            ],
                        },
                    ),
                    makeOffer(
                        "0xexplicit-item",
                        "0xother4",
                        "500000000000000000",
                        collectionAddress,
                        undefined,
                        2,
                    ),
                ],
            },
        });
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            collectionOfferSnapshotProvider: snapshotProvider,
        });
        const job = {
            id: "job-multi-trait",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
                traits: [
                    { type: "Biome", value: "81" },
                    { type: "Mode", value: "Terrain" },
                ],
            },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const offers = await service.getActiveOffers(job);
        const ids = offers.map((offer) => offer.id);

        assert.ok(ids.includes("0xcollectionwide"));
        assert.ok(ids.includes("0xmulti-match"));
        assert.ok(ids.includes("0xsingle-only"));
        assert.ok(!ids.includes("0xmulti-miss"));
        assert.ok(!ids.includes("0xexplicit-item"));
        assert.equal(liveCollectionOfferCalls, 0);
    });

    it("paginates all scopes for trait competition when the snapshot is missing and rejects partial traversal", async () => {
        const sdk = new MockOpenSeaSdk();
        const mode = { type: "Mode", value: "Terrain" };
        const zone = { type: "Zone", value: "Kairo" };
        const job = {
            id: "trait-fallback",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
                traits: [mode, zone],
            },
            config: { floor: 1n, ceiling: 10n, delta: 1n },
            state: {},
        };
        const requests: Array<string | undefined> = [];
        sdk.api.getCollectionOffers = async () => {
            throw new Error("collection-only endpoint loses trait competition");
        };
        sdk.api.getAllOffers = async (_slug, _limit, cursor) => {
            requests.push(cursor);
            return cursor
                ? {
                      offers: [
                          makeOffer("zone", "other", "4", collectionAddress, {
                              trait: zone,
                          }),
                          makeOffer(
                              "narrower",
                              "other",
                              "9",
                              collectionAddress,
                              {
                                  traits: [
                                      mode,
                                      zone,
                                      { type: "Biome", value: "91" },
                                  ],
                              },
                          ),
                          makeOffer("mode", "other", "3", collectionAddress, {
                              trait: mode,
                          }),
                      ],
                  }
                : {
                      offers: [
                          makeOffer(
                              "collection",
                              "other",
                              "1",
                              collectionAddress,
                              { encoded_token_ids: "*" },
                          ),
                          makeOffer("exact", "other", "2", collectionAddress, {
                              traits: [mode, zone],
                          }),
                          makeOffer("mode", "other", "3", collectionAddress, {
                              trait: mode,
                          }),
                      ],
                      next: "page2",
                  };
        };
        const service = new OpenSeaBiddingService(sdk, makerAddress, {
            retryPolicy: TEST_RETRY_POLICY,
        });
        assert.deepEqual(
            (await service.getActiveOffers(job)).map((offer) => offer.id),
            ["zone", "mode", "exact", "collection"],
        );
        assert.deepEqual(requests, [undefined, "page2"]);
        sdk.api.getAllOffers = async () => ({ offers: [], next: "repeat" });
        await assert.rejects(
            service.getActiveOffers(job),
            /Incomplete trait competition/,
        );
        sdk.api.getAllOffers = async () => {
            throw new Error("page unavailable");
        };
        await assert.rejects(service.getActiveOffers(job), /page unavailable/);
    });

    it("uses the same standalone extra-trait policy for cached and fallback competition", async () => {
        const mode = { type: "Mode", value: "Terrain" };
        const zone = { type: "Zone", value: "Kairo" };
        const offers = [
            makeOffer("target", "other", "1", collectionAddress, {
                trait: zone,
            }),
            makeOffer("extra", "other", "2", collectionAddress, {
                trait: mode,
            }),
            makeOffer("whole-key", "other", "3", collectionAddress, {
                trait: { type: "Biome", value: "1000" },
            }),
            makeOffer("wrong-value", "other", "4", collectionAddress, {
                trait: { type: "Mode", value: "Water" },
            }),
            makeOffer("multi-extra", "other", "5", collectionAddress, {
                traits: [mode, zone],
            }),
        ];
        const job = {
            id: "extras",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
                traits: [zone],
            },
            config: {
                floor: 1n,
                ceiling: 10n,
                delta: 1n,
                extraCompetitionTraits: [mode, { type: "Biome" }],
            },
            state: {},
        };
        for (const cached of [true, false]) {
            const sdk = new MockOpenSeaSdk();
            sdk.api.getAllOffers = async () => {
                assert.equal(cached, false);
                return { offers };
            };
            sdk.api.getTraitOffers = async () => {
                throw new Error("unexpected selector fan-out");
            };
            sdk.api.getTraits = async () => {
                throw new Error("unexpected key expansion");
            };
            const service = new OpenSeaBiddingService(sdk, makerAddress, {
                collectionOfferSnapshotProvider: cached
                    ? new FakeCollectionOfferSnapshotProvider({
                          [collectionSlug]: {
                              collectionSlug,
                              refreshedAt: Date.now(),
                              offers,
                          },
                      })
                    : undefined,
            });
            assert.deepEqual(
                (await service.getActiveOffers(job)).map((offer) => offer.id),
                ["whole-key", "extra", "target"],
            );
        }
    });

    it("uses cached token snapshot discovery for collection-wide and applicable criteria offers", async () => {
        const sdk = new MockOpenSeaSdk();
        let collectionOfferCalls = 0;
        sdk.api.getOffersByNFT = async () => ({ offers: [] });
        sdk.api.getCollectionOffers = async () => {
            collectionOfferCalls++;
            return { offers: [] };
        };
        sdk.api.getBestOffer = async () => null;

        const snapshotProvider = new FakeCollectionOfferSnapshotProvider({
            terraforms: {
                collectionSlug: "terraforms",
                refreshedAt: Date.now(),
                offers: [
                    makeOffer(
                        "0xcollection-wide",
                        "0xother0",
                        "50000000000000000",
                        collectionAddress,
                        { encoded_token_ids: "*" },
                    ),
                    makeOffer(
                        "0xsingle-trait",
                        "0xother1",
                        "100000000000000000",
                        collectionAddress,
                        {
                            encoded_token_ids: "100,123,456",
                            traits: [{ type: "Zone", value: "8" }],
                        },
                    ),
                    makeOffer(
                        "0xmulti-trait",
                        "0xother2",
                        "200000000000000000",
                        collectionAddress,
                        {
                            encoded_token_ids: "120:125,200",
                            traits: [
                                { type: "Zone", value: "8" },
                                { type: "Biome", value: "53" },
                            ],
                        },
                    ),
                    makeOffer(
                        "0xother-token-item",
                        makerAddress,
                        "800000000000000000",
                        collectionAddress,
                        undefined,
                        2,
                    ),
                    makeOffer(
                        "0xnon-match",
                        "0xother3",
                        "300000000000000000",
                        collectionAddress,
                        {
                            encoded_token_ids: "999,1000",
                            traits: [{ type: "Biome", value: "9" }],
                        },
                    ),
                    makeOffer(
                        "0xencoded-miss-traits-match",
                        "0xother5",
                        "350000000000000000",
                        collectionAddress,
                        {
                            encoded_token_ids: "999,1000",
                            traits: [{ type: "Zone", value: "8" }],
                        },
                    ),
                    makeOffer(
                        "0xunsupported-trait",
                        "0xother4",
                        "400000000000000000",
                        collectionAddress,
                        {
                            encoded_token_ids: "123,500",
                            traits: [{ type: "Chroma", value: "Flow" }],
                        },
                    ),
                ],
            },
        });
        const tokenMetadataRepository = new FakeTokenMetadataRepository({
            "terraforms:123": [
                { type: "Zone", value: "8" },
                { type: "Biome", value: "53" },
                { type: "Chroma", value: "Flow" },
            ],
        });
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            collectionOfferSnapshotProvider: snapshotProvider,
            tokenMetadataRepository,
        });
        const job = {
            id: "token-job",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug: "terraforms",
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const offers = await service.getActiveOffers(job);
        const ids = offers.map((offer) => offer.id);

        assert.ok(ids.includes("0xcollection-wide"));
        assert.ok(ids.includes("0xsingle-trait"));
        assert.ok(ids.includes("0xmulti-trait"));
        assert.ok(!ids.includes("0xother-token-item"));
        assert.ok(!ids.includes("0xnon-match"));
        assert.ok(!ids.includes("0xencoded-miss-traits-match"));
        assert.ok(ids.includes("0xunsupported-trait"));
        assert.equal(collectionOfferCalls, 0);
    });

    it("matches wildcard and criteria-only token snapshot offers against token metadata by default", async () => {
        const sdk = new MockOpenSeaSdk();
        sdk.api.getOffersByNFT = async () => ({ offers: [] });
        sdk.api.getCollectionOffers = async () => ({ offers: [] });
        sdk.api.getBestOffer = async () => null;

        const snapshotProvider = new FakeCollectionOfferSnapshotProvider({
            terraforms: {
                collectionSlug: "terraforms",
                refreshedAt: Date.now(),
                offers: [
                    makeOffer(
                        "0xwildcard-zone",
                        "0xother1",
                        "100000000000000000",
                        collectionAddress,
                        {
                            encoded_token_ids: "*",
                            traits: [{ type: "Zone", value: "8" }],
                        },
                    ),
                    makeOffer(
                        "0xcriteria-only-biome",
                        "0xother2",
                        "200000000000000000",
                        collectionAddress,
                        {
                            traits: [{ type: "Biome", value: "53" }],
                        },
                    ),
                    makeOffer(
                        "0xcriteria-only-miss",
                        "0xother3",
                        "300000000000000000",
                        collectionAddress,
                        {
                            traits: [{ type: "Mode", value: "Day" }],
                        },
                    ),
                ],
            },
        });
        const tokenMetadataRepository = new FakeTokenMetadataRepository({
            "terraforms:123": [
                { type: "Zone", value: "8" },
                { type: "Biome", value: "53" },
            ],
        });
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            collectionOfferSnapshotProvider: snapshotProvider,
            tokenMetadataRepository,
        });
        const job = {
            id: "token-job",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug: "terraforms",
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const offers = await service.getActiveOffers(job);
        const ids = offers.map((offer) => offer.id);

        assert.ok(ids.includes("0xwildcard-zone"));
        assert.ok(ids.includes("0xcriteria-only-biome"));
        assert.ok(!ids.includes("0xcriteria-only-miss"));
    });

    it("uses configured token criteria traits as an optional matching restriction", async () => {
        const sdk = new MockOpenSeaSdk();
        sdk.api.getOffersByNFT = async () => ({ offers: [] });
        sdk.api.getCollectionOffers = async () => ({ offers: [] });
        sdk.api.getBestOffer = async () => null;

        const snapshotProvider = new FakeCollectionOfferSnapshotProvider({
            terraforms: {
                collectionSlug: "terraforms",
                refreshedAt: Date.now(),
                offers: [
                    makeOffer(
                        "0xconfigured-zone",
                        "0xother1",
                        "100000000000000000",
                        collectionAddress,
                        {
                            traits: [{ type: "Zone", value: "8" }],
                        },
                    ),
                    makeOffer(
                        "0xrestricted-biome",
                        "0xother2",
                        "200000000000000000",
                        collectionAddress,
                        {
                            traits: [{ type: "Biome", value: "53" }],
                        },
                    ),
                ],
            },
        });
        const tokenMetadataRepository = new FakeTokenMetadataRepository({
            "terraforms:123": [
                { type: "Zone", value: "8" },
                { type: "Biome", value: "53" },
            ],
        });
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            collectionOfferSnapshotProvider: snapshotProvider,
            tokenMetadataRepository,
            tokenCriteriaTraitsByCollection: {
                terraforms: ["Zone"],
            },
        });
        const job = {
            id: "token-job",
            revision: 1,
            network: "eth" as const,
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug: "terraforms",
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const offers = await service.getActiveOffers(job);
        const ids = offers.map((offer) => offer.id);

        assert.ok(ids.includes("0xconfigured-zone"));
        assert.ok(!ids.includes("0xrestricted-biome"));
    });

    it("retries placeOffer on TEMPORARILY_UNAVAILABLE and fails fast on 400 policy codes", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
        });
        const tokenJob: BidderJob = {
            id: "token-job-retry",
            revision: 1,
            network: "eth",
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        let attempts = 0;
        sdk.createOffer = async () => {
            attempts += 1;
            if (attempts === 1) {
                const err = new Error(
                    "Server Error: dependency unavailable",
                ) as Error & { statusCode?: number; codes?: string[] };
                err.statusCode = 400;
                err.codes = [OPEN_SEA_ERROR_CODE.TemporarilyUnavailable];
                throw err;
            }
            return {
                orderHash,
                protocolAddress,
            };
        };

        const placed = await service.placeOffer(tokenJob, parseEther("1"));
        assert.equal(placed.orderHash, orderHash);
        assert.equal(attempts, 2);

        let cooldownAttempts = 0;
        sdk.createOffer = async () => {
            cooldownAttempts += 1;
            const err = new Error("Server Error: cooldown active") as Error & {
                statusCode?: number;
                codes?: string[];
            };
            err.statusCode = 400;
            err.codes = [OPEN_SEA_ERROR_CODE.BasicItemOfferRepostCooldown];
            throw err;
        };

        await assert.rejects(
            () => service.placeOffer(tokenJob, parseEther("1")),
            /cooldown active/,
        );
        assert.equal(cooldownAttempts, 1);
    });

    it("fails fast on 400 recent-order onchain cancel refusal without retrying", async () => {
        const sdk = new MockOpenSeaSdk();
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            retryPolicy: TEST_MULTI_ATTEMPT_RETRY_POLICY,
        });
        let attempts = 0;
        sdk.offchainCancelOrder = async () => {
            attempts += 1;
            const err = new Error(
                "Server Error: Orders created recently must be cancelled onchain",
            ) as Error & { statusCode?: number; codes?: string[] };
            err.statusCode = 400;
            err.codes = [OPEN_SEA_ERROR_CODE.ValidationError];
            throw err;
        };

        await assert.rejects(
            () =>
                service.cancelOffer({} as any, {
                    id: orderHash,
                    maker: makerAddress,
                    price: 1n,
                    protocolAddress,
                }),
            /must be cancelled onchain/,
        );
        assert.equal(attempts, 1);
    });

    it("preserves V1ErrorWrapper codes and statusCode from OpenSea SDK v16 OpenSeaAPI", async () => {
        const api = new OpenSeaAPI({
            chain: Chain.Mainnet,
            apiKey: "test-key",
            fetch: async () =>
                new Response(
                    JSON.stringify({
                        errors: ["Outbid increment too small"],
                        codes: [
                            OPEN_SEA_ERROR_CODE.BasicItemOfferMinOutbidIncrement,
                        ],
                    }),
                    {
                        status: 400,
                        headers: { "content-type": "application/json" },
                    },
                ),
        });

        let caught: unknown;
        try {
            await api.orders.getDurationLimits("item_offer");
        } catch (error) {
            caught = error;
        }
        const classified = classifyOpenSeaError(caught);
        assert.equal(classified.statusCode, 400);
        assert.deepEqual(classified.codes, [
            OPEN_SEA_ERROR_CODE.BasicItemOfferMinOutbidIncrement,
        ]);
        assert.equal(
            classified.category,
            OPEN_SEA_ERROR_CATEGORY.MinOutbidIncrement,
        );
    });

    it("applies separate expiration durations for item vs collection/trait offers and syncs live duration_limits", async () => {
        const sdk = new MockOpenSeaSdk();
        const fetchedTypes: string[] = [];
        sdk.api.getDurationLimits = async (orderType) => {
            fetchedTypes.push(orderType);
            if (orderType === "item_offer") {
                return {
                    minDurationSeconds: 7200,
                    maxDurationSeconds: 2592000,
                    presetDurationsSeconds: [],
                };
            }
            return {
                minDurationSeconds: 900,
                maxDurationSeconds: 2592000,
                presetDurationsSeconds: [],
            };
        };

        const observedOps: string[] = [];
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            itemOfferExpirationSeconds: 5000,
            collectionTraitOfferExpirationSeconds: 1800,
            trustOpenSeaSignedZoneTraitOffers: true,
            observability: {
                onOpenSeaOperationFinished: ({ operation }) => {
                    observedOps.push(operation);
                },
                onOpenSeaRetry: () => undefined,
            },
        });

        const capturedItemExpirations: number[] = [];
        sdk.createOffer = async (input) => {
            capturedItemExpirations.push(input.expirationTime);
            return {
                orderHash,
                protocolAddress,
                expirationTime: input.expirationTime,
            };
        };
        const capturedCollectionExpirations: number[] = [];
        sdk.createCollectionOffer = async (input) => {
            capturedCollectionExpirations.push(input.expirationTime);
            return {
                orderHash,
                protocolAddress,
                expirationTime: input.expirationTime,
            };
        };

        const tokenJob: BidderJob = {
            id: "token-exp",
            revision: 1,
            network: "eth",
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        const collectionJob: BidderJob = {
            id: "collection-exp",
            revision: 1,
            network: "eth",
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Collection, quantity: 1 },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const beforeInitial = Math.floor(Date.now() / 1000);
        await service.placeOffer(tokenJob, parseEther("1"));
        await service.placeOffer(collectionJob, parseEther("1"));
        assert.ok(
            Math.abs(capturedItemExpirations[0]! - (beforeInitial + 5000)) <= 5,
        );
        assert.ok(
            Math.abs(
                capturedCollectionExpirations[0]! - (beforeInitial + 1800),
            ) <= 5,
        );

        await service.syncOfferDurationLimits();
        assert.deepEqual(fetchedTypes, [
            "item_offer",
            "collection_offer",
            "trait_offer",
        ]);
        assert.ok(
            observedOps.includes(OPEN_SEA_BIDDING_OPERATION.GetDurationLimits),
        );

        const beforeSynced = Math.floor(Date.now() / 1000);
        await service.placeOffer(tokenJob, parseEther("1"));
        // Live item minimum 7200 + 300s signing buffer = 7500s overrides configured 5000s.
        assert.ok(
            Math.abs(capturedItemExpirations[1]! - (beforeSynced + 7500)) <= 5,
        );
    });

    it("reactively adjusts duration and performs one retry on TOO_SOON and TOO_DISTANT rejections", async () => {
        const sdk = new MockOpenSeaSdk();
        sdk.api.getDurationLimits = async () => ({
            minDurationSeconds: 7200,
            maxDurationSeconds: 86400,
            presetDurationsSeconds: [],
        });
        const service = new OpenSeaBiddingService(sdk as any, makerAddress, {
            itemOfferExpirationSeconds: 5000,
            collectionTraitOfferExpirationSeconds: 1800,
        });
        const tokenJob: BidderJob = {
            id: "token-reactive-exp",
            revision: 1,
            network: "eth",
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };

        const seenExpirations: number[] = [];
        let attempts = 0;
        sdk.createOffer = async (input) => {
            attempts += 1;
            seenExpirations.push(input.expirationTime);
            if (attempts === 1) {
                const err = new Error(
                    "Server Error: expiration too soon",
                ) as Error & { statusCode?: number; codes?: string[] };
                err.statusCode = 400;
                err.codes = [
                    OPEN_SEA_ERROR_CODE.BasicItemOfferExpirationTooSoon,
                ];
                throw err;
            }
            return {
                orderHash,
                protocolAddress,
                expirationTime: input.expirationTime,
            };
        };

        const placed = await service.placeOffer(tokenJob, parseEther("1"));
        assert.equal(placed.orderHash, orderHash);
        assert.equal(attempts, 2);
        assert.ok(seenExpirations[1]! - seenExpirations[0]! >= 2400);

        // Now simulate TOO_DISTANT lowering the cap on a collection offer.
        const distantService = new OpenSeaBiddingService(
            sdk as any,
            makerAddress,
            {
                itemOfferExpirationSeconds: 13920,
                collectionTraitOfferExpirationSeconds: 172800,
            },
        );
        const collectionJob: BidderJob = {
            id: "collection-reactive-distant",
            revision: 1,
            network: "eth",
            collectionId: 1,
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionSlug,
            collectionAddress,
            target: { type: BIDDER_TARGET_TYPE.Collection, quantity: 1 },
            config: { floor: 1n, ceiling: 2n, delta: 1n },
            state: {},
        };
        const distantExpirations: number[] = [];
        let distantAttempts = 0;
        sdk.createCollectionOffer = async (input) => {
            distantAttempts += 1;
            distantExpirations.push(input.expirationTime);
            if (distantAttempts === 1) {
                const err = new Error(
                    "Server Error: expiration too distant",
                ) as Error & { statusCode?: number; codes?: string[] };
                err.statusCode = 400;
                err.codes = [OPEN_SEA_ERROR_CODE.ExpirationTooDistant];
                throw err;
            }
            return {
                orderHash,
                protocolAddress,
                expirationTime: input.expirationTime,
            };
        };

        const placedCollection = await distantService.placeOffer(
            collectionJob,
            parseEther("1"),
        );
        assert.equal(placedCollection.orderHash, orderHash);
        assert.equal(distantAttempts, 2);
        assert.ok(distantExpirations[1]! < distantExpirations[0]!);
    });

    it("executes onchain Seaport cancel ONLY for explicit commands when offchain cancel fails with 5m window", async () => {
        const sdk = new MockOpenSeaSdk();
        const validMaker = "0x1111111111111111111111111111111111111111";
        const validCollection = "0x2222222222222222222222222222222222222222";
        const validOrderHash =
            "0x1111111111111111111111111111111111111111111111111111111111111111";
        const txHash =
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as const;
        const rawOrder = {
            order_hash: validOrderHash,
            protocol_data: {
                parameters: {
                    offerer: validMaker,
                    zone: OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress,
                    offer: [
                        {
                            itemType: 1,
                            token: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
                            identifierOrCriteria: "0",
                            startAmount: "1000",
                            endAmount: "1000",
                        },
                    ],
                    consideration: [
                        {
                            itemType: 2,
                            token: validCollection,
                            identifierOrCriteria: "123",
                            startAmount: "1",
                            endAmount: "1",
                            recipient: validMaker,
                        },
                    ],
                    orderType: 3,
                    startTime: "1700000000",
                    endTime: "1700010000",
                    zoneHash: OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32,
                    salt: "77",
                    conduitKey: OPENSEA_MAINNET_SECURITY_POLICY.conduitKey,
                    counter: "0",
                },
            },
        };
        sdk.offchainCancelOrder = async () => {
            const err = new Error(
                "Server Error: Orders created recently must be cancelled onchain",
            ) as Error & { statusCode?: number; codes?: string[] };
            err.statusCode = 400;
            err.codes = [OPEN_SEA_ERROR_CODE.ValidationError];
            throw err;
        };
        sdk.api.getOrderByHash = async () => rawOrder;

        const onchainRequests: SeaportOrderCancelRequest[] = [];
        const seaportOrderCancelService: SeaportOrderCancelPort = {
            cancelOrder: async (request) => {
                onchainRequests.push(request);
                request.onTransactionSubmitted?.(txHash);
                return {
                    status: SEAPORT_ONCHAIN_CANCEL_STATUS.Cancelled,
                    orderHash: request.orderHash as `0x${string}`,
                    transactionHash: txHash,
                };
            },
        };
        const service = new OpenSeaBiddingService(sdk as any, validMaker, {
            seaportOrderCancelService,
        });

        // Strategy cancel MUST NEVER execute an onchain transaction.
        await assert.rejects(
            () =>
                service.cancelOffer(
                    {} as any,
                    {
                        id: validOrderHash,
                        maker: validMaker,
                        price: 1000n,
                        protocolAddress:
                            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                        rawOrder,
                    },
                    { cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.Strategy },
                ),
            /must be cancelled onchain/,
        );
        assert.equal(onchainRequests.length, 0);

        // Explicit command cancel falls back to direct Seaport 1.6 cancel (fetching components when missing).
        const submittedHashes: string[] = [];
        const result = await service.cancelOffer(
            {} as any,
            {
                id: validOrderHash,
                maker: validMaker,
                price: 1000n,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            },
            {
                cancelOrigin: TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
                onOnchainTxSubmitted: (hash) => submittedHashes.push(hash),
            },
        );
        assert.equal(onchainRequests.length, 1);
        assert.deepEqual(submittedHashes, [txHash]);
        assert.deepEqual(result, {
            method: TRADING_BIDDING_CANCELLATION_METHOD.Onchain,
            onchainTxHash: txHash,
        });
    });
});
