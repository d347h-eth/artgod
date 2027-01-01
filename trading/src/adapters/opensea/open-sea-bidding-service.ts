import {
    biddingTraitsMatchToken,
    dedupeBiddingTraitCriteria,
} from "@artgod/shared/trading/offer-trait-criteria";
import {
    formatTradingTraitCriterionLabel,
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_BIDDING_CANCELLATION_METHOD,
    type TradingBiddingTraitCriterion,
} from "@artgod/shared/types";
import { formatUnits } from "viem";
import { isBiddingQuantity } from "@artgod/shared/config/bidding";
import { matchesTraitCompetition } from "../../domain/market/strategy/trait-competition.js";
import { dedupeTradingCompetitionSelectors } from "@artgod/shared/trading/trait-competition";
import {
    getOpenSeaOfferCriteria,
    inferOpenSeaNftSelectionKind,
    isOpenSeaCollectionWideOffer,
    normalizeOpenSeaOfferTraitCriteria,
    parseOpenSeaBiddingOffer,
    openSeaEncodedTokenIdsContain,
    resolveOpenSeaOfferPlacedAt,
} from "@artgod/shared/trading/open-sea-bidding-offers";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { getOpenSeaOrderHash } from "@artgod/shared/opensea/payload";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import {
    classifyOpenSeaError,
    isOpenSeaNotFoundError,
    isRetryableOpenSeaOffchainCancelError,
    isRetryableOpenSeaPlaceOfferError,
    isRetryableOpenSeaReadError,
    OPEN_SEA_ERROR_CATEGORY,
    type OpenSeaErrorCategory,
} from "@artgod/shared/trading/open-sea-error-codes";
import {
    computeOpenSeaMinItemOutbidWei,
    roundOpenSeaOfferPriceDown,
    roundOpenSeaOfferPriceUp,
} from "@artgod/shared/trading/open-sea-offer-price";
import {
    BIDDING_ONCHAIN_CANCEL_ERROR_CODE,
    BIDDING_ORDER_RECOVERY_REASON,
    BIDDING_ORDER_RECOVERY_STATUS,
    BIDDING_SERVICE_REQUEST_PRIORITY,
    BiddingCancelOfferResult,
    BiddingOrderRecoveryResult,
    BiddingService,
    BiddingServiceCancelContext,
    BiddingServiceRequestContext,
    getBiddingOnchainCancelErrorCode,
    OfferDiscoverySource,
    Order,
} from "../../application/use-cases/bidding/bidding-service.js";
import {
    CollectionOfferSnapshot,
    CollectionOfferSnapshotProvider,
} from "../../application/use-cases/bidding/collection-offer-snapshot-service.js";
import { TokenMetadataRepository } from "../../domain/market/token-metadata-repository.js";
import {
    BIDDER_TARGET_TYPE,
    BidderJob,
    bidderTargetRequiresOpenSeaSignedZoneTrust,
    formatBidderJobReference,
    TraitSelector,
    TraitTarget,
} from "../../domain/market/strategy/job.js";
import {
    BIDDING_DEFAULT_COLLECTION_TRAIT_OFFER_EXPIRATION_SECONDS,
    BIDDING_DEFAULT_COMPETITIVE_TRAIT_MAX_LOOKUP_SELECTORS,
    BIDDING_DEFAULT_ITEM_OFFER_EXPIRATION_SECONDS,
    BIDDING_DEFAULT_OPEN_SEA_OFFERS_PAGE_SIZE,
    BIDDING_DEFAULT_ORDER_LOOKUP_MAX_PAGES,
    BIDDING_DEFAULT_TOKEN_CRITERIA_TRAITS_BY_COLLECTION,
} from "../../config/bidding-defaults.js";
import {
    BIDDING_LOG_COMPONENT,
    createBiddingComponentLogger,
    toErrorLogFields,
} from "../../utils/bidding-log.js";
import { defaultRetryPolicy, RetryPolicy, retry } from "../support/retry.js";
import { observeBestEffort } from "../../utils/observe-best-effort.js";
import {
    TOKEN_BUCKET_RATE_LIMIT_PRIORITY,
    TokenBucketRateLimiter,
    type TokenBucketRateLimitPriority,
} from "../support/token-bucket-rate-limiter.js";
import {
    requirePlacedOrderIdentity,
    type OpenSeaApiClient,
    type OpenSeaBiddingSdkClient,
} from "./open-sea-client.js";
import {
    OPEN_SEA_OFFER_DURATION_ORDER_TYPE,
    OpenSeaOfferDurationPolicy,
    type OpenSeaDurationLimitsFetcher,
    type OpenSeaOfferDurationEventOutcome,
    type OpenSeaOfferDurationOrderType,
    type OpenSeaOfferDurationScopeSnapshot,
} from "./open-sea-offer-duration-policy.js";
import {
    extractSeaportOrderComponentsFromRawOrder,
    type SeaportOrderComponents,
} from "@artgod/shared/evm/seaport-order-components";
import {
    SEAPORT_ONCHAIN_CANCEL_STATUS,
    type SeaportOrderCancelPort,
} from "../wallet/viem-seaport-order-cancel-service.js";

type SnapshotScanSummary = {
    collectionWideAdded: number;
    explicitItemSkipped: number;
    criteriaSeen?: number;
    criteriaMatched?: number;
    criteriaMismatched?: number;
    criteriaUntracked?: number;
    encodedTokenIdsMatched?: number;
    encodedTokenIdsSkipped?: number;
    metadataFound?: boolean;
    tokenTraits?: TraitTarget[];
    mismatchSamples?: string[];
};

export interface OpenSeaBiddingServiceOptions {
    collectionOfferSnapshotProvider?: CollectionOfferSnapshotProvider;
    tokenMetadataRepository?: TokenMetadataRepository;
    rateLimiter?: TokenBucketRateLimiter;
    retryPolicy?: RetryPolicy;
    itemOfferExpirationSeconds?: number;
    collectionTraitOfferExpirationSeconds?: number;
    durationPolicy?: OpenSeaOfferDurationPolicy;
    orderLookupMaxPages?: number;
    offersPageSize?: number;
    tokenCriteriaTraitsByCollection?: Record<string, string[]>;
    competitiveTraitMaxLookupSelectors?: number;
    // Requires the caller to supply the generation-authorized trait trust decision.
    trustOpenSeaSignedZoneTraitOffers: boolean;
    seaportOrderCancelService?: SeaportOrderCancelPort;
    dryRun?: boolean;
    observability?: OpenSeaBiddingServiceObservabilityPort;
}

// Stable operation names describe each OpenSea SDK boundary used by bidding.
export const OPEN_SEA_BIDDING_OPERATION = {
    GetAllOffers: "get_all_offers",
    GetNftOffers: "get_nft_offers",
    GetCollectionOffers: "get_collection_offers",
    GetTraitOffers: "get_trait_offers",
    GetTraits: "get_traits",
    GetBestOffer: "get_best_offer",
    GetOrderByHash: "get_order_by_hash",
    GetDurationLimits: "get_duration_limits",
    CreateCollectionOffer: "create_collection_offer",
    CreateOffer: "create_offer",
    CancelOrder: "cancel_order",
} as const;

export type OpenSeaBiddingOperation =
    (typeof OPEN_SEA_BIDDING_OPERATION)[keyof typeof OPEN_SEA_BIDDING_OPERATION];

// Bounded outcome labels for explicit onchain Seaport cancel fallbacks.
export const OPEN_SEA_ONCHAIN_CANCEL_OUTCOME = {
    Cancelled: "cancelled",
    AlreadyInactive: "already_inactive",
    DryRun: "dry_run",
    Disabled: "disabled",
    GasCapExceeded: "gas_cap_exceeded",
    Failed: "failed",
} as const;

export type OpenSeaOnchainCancelOutcome =
    (typeof OPEN_SEA_ONCHAIN_CANCEL_OUTCOME)[keyof typeof OPEN_SEA_ONCHAIN_CANCEL_OUTCOME];

// OpenSeaBiddingServiceObservabilityPort reports SDK timing and retry pressure without order identity.
export interface OpenSeaBiddingServiceObservabilityPort {
    onOpenSeaOperationStarted?(input: {
        operation: OpenSeaBiddingOperation;
        priority: TokenBucketRateLimitPriority;
    }): (succeeded: boolean) => void;
    onOpenSeaOperationFinished(input: {
        operation: OpenSeaBiddingOperation;
        priority: TokenBucketRateLimitPriority;
        durationMs: number;
        succeeded: boolean;
        expectedAbsence?: boolean;
    }): void;
    onOpenSeaRetry(input: {
        operation: OpenSeaBiddingOperation;
        priority: TokenBucketRateLimitPriority;
    }): void;
    onOpenSeaError?(input: {
        operation: OpenSeaBiddingOperation;
        category: OpenSeaErrorCategory;
    }): void;
    onOnchainCancelOutcome?(input: {
        outcome: OpenSeaOnchainCancelOutcome;
    }): void;
    onOfferDurationEffective?(input: {
        orderType: OpenSeaOfferDurationOrderType;
        effectiveSeconds: number;
    }): void;
    onOfferDurationEvent?(input: {
        orderType: OpenSeaOfferDurationOrderType;
        outcome: OpenSeaOfferDurationEventOutcome;
    }): void;
}

// Broad offers on a shared contract also rely on SignedZone for membership.
export const OPENSEA_SIGNED_ZONE_TRAIT_TRUST_REQUIRED_ERROR =
    "Trait and sub-collection offers require explicit OpenSea SignedZone trust in Admin Config";

const OPENSEA_MAINNET_CHAIN = "ethereum";
const log = createBiddingComponentLogger(
    BIDDING_LOG_COMPONENT.OpenSeaBiddingService,
);

const sdkCallCosts: Record<
    OpenSeaBiddingOperation,
    { get: number; post: number }
> = {
    [OPEN_SEA_BIDDING_OPERATION.GetAllOffers]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetNftOffers]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetCollectionOffers]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetTraitOffers]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetTraits]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetBestOffer]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetOrderByHash]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.GetDurationLimits]: { get: 1, post: 0 },
    [OPEN_SEA_BIDDING_OPERATION.CreateCollectionOffer]: {
        get: 1,
        post: 2,
    },
    [OPEN_SEA_BIDDING_OPERATION.CreateOffer]: { get: 1, post: 2 },
    [OPEN_SEA_BIDDING_OPERATION.CancelOrder]: { get: 0, post: 1 },
};

// OpenSeaBiddingService preserves the upstream offer-discovery and order-management logic behind ArtGod's BiddingService port.
export class OpenSeaBiddingService implements BiddingService {
    private readonly collectionOfferSnapshotProvider?: CollectionOfferSnapshotProvider;
    private readonly tokenMetadataRepository?: TokenMetadataRepository;
    private readonly rateLimiter: TokenBucketRateLimiter;
    private readonly retryPolicy: RetryPolicy;
    private readonly durationPolicy: OpenSeaOfferDurationPolicy;
    private readonly orderLookupMaxPages: number;
    private readonly offersPageSize: number;
    private readonly tokenCriteriaTraitsByCollection: Record<string, string[]>;
    private readonly competitiveTraitMaxLookupSelectors: number;
    private readonly trustOpenSeaSignedZoneTraitOffers: boolean;
    private readonly seaportOrderCancelService?: SeaportOrderCancelPort;
    private readonly dryRun: boolean;
    private readonly observability?: OpenSeaBiddingServiceObservabilityPort;

    constructor(
        private readonly sdk: OpenSeaBiddingSdkClient,
        private readonly makerAddress: string,
        options: OpenSeaBiddingServiceOptions,
    ) {
        this.collectionOfferSnapshotProvider =
            options.collectionOfferSnapshotProvider;
        this.tokenMetadataRepository = options.tokenMetadataRepository;
        this.rateLimiter =
            options.rateLimiter ??
            new TokenBucketRateLimiter({
                getMax: 4,
                getRefillPerSecond: 4,
                postMax: 2,
                postRefillPerSecond: 2,
            });
        this.retryPolicy = options.retryPolicy ?? defaultRetryPolicy;
        this.durationPolicy =
            options.durationPolicy ??
            new OpenSeaOfferDurationPolicy({
                itemOfferExpirationSeconds:
                    options.itemOfferExpirationSeconds ??
                    BIDDING_DEFAULT_ITEM_OFFER_EXPIRATION_SECONDS,
                collectionTraitOfferExpirationSeconds:
                    options.collectionTraitOfferExpirationSeconds ??
                    BIDDING_DEFAULT_COLLECTION_TRAIT_OFFER_EXPIRATION_SECONDS,
                observability: options.observability,
            });
        this.orderLookupMaxPages = Math.max(
            1,
            options.orderLookupMaxPages ??
                BIDDING_DEFAULT_ORDER_LOOKUP_MAX_PAGES,
        );
        this.offersPageSize = Math.max(
            1,
            options.offersPageSize ?? BIDDING_DEFAULT_OPEN_SEA_OFFERS_PAGE_SIZE,
        );
        this.tokenCriteriaTraitsByCollection =
            options.tokenCriteriaTraitsByCollection ??
            BIDDING_DEFAULT_TOKEN_CRITERIA_TRAITS_BY_COLLECTION;
        this.competitiveTraitMaxLookupSelectors = Math.max(
            1,
            options.competitiveTraitMaxLookupSelectors ??
                BIDDING_DEFAULT_COMPETITIVE_TRAIT_MAX_LOOKUP_SELECTORS,
        );
        this.trustOpenSeaSignedZoneTraitOffers =
            options.trustOpenSeaSignedZoneTraitOffers;
        this.seaportOrderCancelService = options.seaportOrderCancelService;
        this.dryRun = options.dryRun ?? false;
        this.observability = options.observability;
    }

    public roundOfferPriceDown(amount: bigint): bigint {
        return roundOpenSeaOfferPriceDown(amount);
    }

    public roundOfferPriceUp(amount: bigint): bigint {
        return roundOpenSeaOfferPriceUp(amount);
    }

    public computeMinItemOutbidPrice(bestItemOfferPrice: bigint): bigint {
        return computeOpenSeaMinItemOutbidWei(bestItemOfferPrice);
    }

    public async syncOfferDurationLimits(
        context: BiddingServiceRequestContext = {},
    ): Promise<void> {
        const fetcher = this.createDurationLimitsFetcher(context);
        if (!fetcher) {
            return;
        }
        await this.durationPolicy.syncFromOpenSea(fetcher);
    }

    public startOfferDurationLimitsSync(intervalMs?: number): () => void {
        const fetcher = this.createDurationLimitsFetcher();
        if (!fetcher) {
            return () => undefined;
        }
        return this.durationPolicy.startPeriodicSync(fetcher, intervalMs);
    }

    public getOfferDurationPolicySnapshot(): Record<
        OpenSeaOfferDurationOrderType,
        OpenSeaOfferDurationScopeSnapshot
    > {
        return this.durationPolicy.snapshot();
    }

    public async getActiveOffers(
        job: BidderJob,
        context: BiddingServiceRequestContext = {},
    ): Promise<Order[]> {
        const offers: Order[] = [];
        const lookupTraitSelectors = this.getLookupTraitSelectors(job);
        const isCompetitiveTraitJob =
            job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait;
        const competitiveBucketCounts = {
            collectionWide: new Set<string>(),
            targetTrait: new Set<string>(),
            competitorTraits: new Set<string>(),
        };
        let expandedTraitSelectorCount = 0;

        if (job.target.type === BIDDER_TARGET_TYPE.Token) {
            const tokenTarget = job.target;
            try {
                // 1. Fetch live item-specific offers for the exact token because this path must stay latency-sensitive.
                const itemOffers = await this.fetchNftOffers(
                    job.collectionSlug,
                    tokenTarget.tokenId,
                    "item offers",
                    context,
                );

                for (const rawOrder of itemOffers) {
                    const parsed = this.parseRawOffer(
                        rawOrder,
                        job.collectionAddress,
                        "itemOffers",
                    );
                    if (!parsed) {
                        continue;
                    }

                    this.addUniqueOffer(offers, parsed);
                }
            } catch (error) {
                log.error(
                    "itemOffersFetchFailed",
                    "Failed to get item offers",
                    {
                        ...jobLogFields(job),
                        ...toErrorLogFields(error),
                    },
                );
                throw error;
            }
        }

        if (job.target.type === BIDDER_TARGET_TYPE.Token) {
            try {
                // 2. Fetch broader collection-wide and criteria offers from the shared snapshot for token jobs.
                const cachedSnapshotOffers =
                    await this.getCachedTokenSnapshotOffers(job);
                cachedSnapshotOffers.forEach((offer) =>
                    this.addUniqueOffer(offers, offer),
                );
            } catch (error) {
                log.error(
                    "cachedTokenSnapshotOffersReadFailed",
                    "Failed to read cached token snapshot offers",
                    {
                        ...jobLogFields(job),
                        ...toErrorLogFields(error),
                    },
                );
                throw error;
            }
        } else {
            try {
                if (job.target.type === BIDDER_TARGET_TYPE.Collection) {
                    // 2a. Reuse the cached snapshot first for collection jobs so broad offer discovery stays authoritative but cheap.
                    const cachedSnapshotOffers =
                        this.getCachedCollectionSnapshotOffers(job);
                    if (cachedSnapshotOffers) {
                        cachedSnapshotOffers.forEach((offer) =>
                            this.addUniqueOffer(offers, offer),
                        );
                    } else {
                        // Trait competition needs all offer scopes if the shared snapshot is unavailable.
                        const collectionOffers =
                            await this.fetchAllCollectionOffers(
                                job.collectionSlug,
                                context,
                                (job.target.traits?.length ?? 0) > 0,
                            );
                        this.getLiveCollectionTargetOffers(
                            job,
                            collectionOffers,
                        ).forEach((offer) =>
                            this.addUniqueOffer(offers, offer),
                        );
                    }
                }

                if (job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait) {
                    const competitiveTarget = job.target;
                    // Expand type-only selectors into explicit trait targets before fetching each competing trait bucket.
                    const expandedTraitTargets =
                        await this.expandCompetitiveTraitSelectors(
                            job,
                            lookupTraitSelectors,
                            context,
                        );
                    expandedTraitSelectorCount = expandedTraitTargets.length;
                    if (
                        expandedTraitTargets.length >
                        this.competitiveTraitMaxLookupSelectors
                    ) {
                        throw new Error(
                            `[OpenSeaBiddingService] Competitive trait lookup selector count exceeds configured limit: jobId=${job.id}, selectorCount=${expandedTraitTargets.length}, limit=${this.competitiveTraitMaxLookupSelectors}`,
                        );
                    }
                    log.debug(
                        "competitiveTraitLookupResolved",
                        "Competitive trait lookup resolved selectors",
                        {
                            ...jobLogFields(job),
                            selectorCount: expandedTraitTargets.length,
                        },
                    );

                    // Competitive-trait jobs stay live, but fail the fan-out guard before expensive collection pagination.
                    const collectionOffers =
                        await this.fetchAllCollectionOffers(
                            job.collectionSlug,
                            context,
                        );

                    // Always include collection-wide offers from the live collection page.
                    collectionOffers.forEach((rawOffer) => {
                        if (!this.isCollectionWideOffer(rawOffer)) {
                            return;
                        }

                        const parsed = this.parseRawOffer(
                            rawOffer,
                            job.collectionAddress,
                            "collectionOffers",
                        );
                        if (!parsed) {
                            return;
                        }

                        competitiveBucketCounts.collectionWide.add(parsed.id);
                        this.addUniqueOffer(offers, parsed);
                    });

                    for (const traitTarget of expandedTraitTargets) {
                        // Fetch the live offers for each explicit target or competitor trait bucket.
                        const traitOffers = await this.fetchAllTraitOffers(
                            job.collectionSlug,
                            traitTarget.type,
                            traitTarget.value,
                            context,
                        );

                        traitOffers.forEach((rawOffer) => {
                            const parsed = this.parseRawOffer(
                                rawOffer,
                                job.collectionAddress,
                                "traitOffers",
                            );
                            if (!parsed) {
                                return;
                            }

                            const isTargetTrait =
                                traitTarget.type ===
                                    competitiveTarget.targetTrait.type &&
                                traitTarget.value ===
                                    competitiveTarget.targetTrait.value;
                            if (isTargetTrait) {
                                competitiveBucketCounts.targetTrait.add(
                                    parsed.id,
                                );
                            } else {
                                competitiveBucketCounts.competitorTraits.add(
                                    parsed.id,
                                );
                            }

                            this.addUniqueOffer(offers, parsed);
                        });
                    }
                }
            } catch (error) {
                log.error(
                    "collectionTraitOffersFetchFailed",
                    "Failed to fetch collection or trait offers",
                    {
                        ...jobLogFields(job),
                        ...toErrorLogFields(error),
                    },
                );
                throw error;
            }
        }

        if (job.target.type === BIDDER_TARGET_TYPE.Token) {
            const tokenTarget = job.target;
            try {
                // 3. Fetch best-offer as a catch-all fallback because OpenSea visibility is not perfectly uniform across endpoints.
                const bestOffer = await this.withRetry(
                    OPEN_SEA_BIDDING_OPERATION.GetBestOffer,
                    "best offer",
                    () =>
                        this.sdk.api.getBestOffer(
                            job.collectionSlug,
                            tokenTarget.tokenId,
                        ),
                    context,
                    isNotFoundError,
                );

                const parsed = this.parseRawOffer(
                    bestOffer,
                    job.collectionAddress,
                    "bestOffer",
                );
                if (parsed && !offers.find((offer) => offer.id === parsed.id)) {
                    log.debug("bestOfferFound", "Found best offer", {
                        ...jobLogFields(job),
                        ...orderLogFields(parsed),
                    });
                    offers.push(parsed);
                }
            } catch (error) {
                if (!isNotFoundError(error)) {
                    log.error(
                        "bestOfferFetchFailed",
                        "Failed to get best offer",
                        {
                            ...jobLogFields(job),
                            ...toErrorLogFields(error),
                        },
                    );
                    throw error;
                }
            }
        }

        if (isCompetitiveTraitJob) {
            log.debug(
                "competitiveTraitBuckets",
                "Competitive trait offer buckets resolved",
                {
                    ...jobLogFields(job),
                    collectionWideOfferCount:
                        competitiveBucketCounts.collectionWide.size,
                    targetTraitOfferCount:
                        competitiveBucketCounts.targetTrait.size,
                    competitorTraitOfferCount:
                        competitiveBucketCounts.competitorTraits.size,
                    selectorsRequested: lookupTraitSelectors.length,
                    selectorsExpanded: expandedTraitSelectorCount,
                    trackedOfferCount: offers.length,
                },
            );
        }

        return offers.sort((left, right) =>
            left.price > right.price ? -1 : 1,
        );
    }

    public async getActiveTokenOfferByMaker(
        job: BidderJob,
        makerAddress: string,
        context: BiddingServiceRequestContext = {},
    ): Promise<Order | null> {
        if (job.target.type !== BIDDER_TARGET_TYPE.Token) {
            return null;
        }
        const tokenTarget = job.target;

        try {
            const tokenOffers = await this.fetchNftOffers(
                job.collectionSlug,
                tokenTarget.tokenId,
                "maker token offers",
                context,
            );

            for (const rawOrder of tokenOffers) {
                const parsed = this.parseRawOffer(
                    rawOrder,
                    job.collectionAddress,
                    "itemOffers",
                );
                if (
                    parsed?.maker.toLowerCase() === makerAddress.toLowerCase()
                ) {
                    return parsed;
                }
            }

            return null;
        } catch (error) {
            log.error(
                "activeTokenOfferByMakerFetchFailed",
                "Failed to get active token offer by maker",
                {
                    ...jobLogFields(job),
                    makerAddress,
                    ...toErrorLogFields(error),
                },
            );
            throw error;
        }
    }

    public async getOrder(
        orderHash: string,
        protocolAddress?: string,
        collectionAddress?: string,
        _tokenId?: string,
        collectionSlug?: string,
        context: BiddingServiceRequestContext = {},
    ): Promise<BiddingOrderRecoveryResult> {
        let foundOrder: unknown = null;
        let directLookupInconclusive = false;

        if (protocolAddress) {
            try {
                log.debug(
                    "orderDirectLookupStarted",
                    "Fetching order by hash",
                    {
                        orderHash,
                        protocolAddress,
                    },
                );
                const response = await this.withRetry(
                    OPEN_SEA_BIDDING_OPERATION.GetOrderByHash,
                    "order by hash",
                    () =>
                        this.sdk.api.getOrderByHash(orderHash, protocolAddress),
                    context,
                    isDirectOrderAbsentError,
                );

                if (matchesOrderHash(response, orderHash)) {
                    foundOrder = response;
                    log.debug(
                        "orderDirectLookupFound",
                        "Found order by direct lookup",
                        {
                            orderHash,
                            protocolAddress,
                        },
                    );
                }
            } catch (error) {
                log.debug(
                    "orderDirectLookupFailed",
                    "Order direct lookup failed",
                    {
                        orderHash,
                        protocolAddress,
                        ...toErrorLogFields(error),
                    },
                );
                directLookupInconclusive = !isDirectOrderAbsentError(error);
            }
        }

        if (!foundOrder) {
            log.debug("orderNotFound", "Order not found in market", {
                orderHash,
                collectionSlug: collectionSlug ?? null,
                directLookupInconclusive,
            });
            if (!directLookupInconclusive) {
                return {
                    status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
                };
            }
            return {
                status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
                reason: protocolAddress
                    ? BIDDING_ORDER_RECOVERY_REASON.DirectLookupFailed
                    : BIDDING_ORDER_RECOVERY_REASON.LookupUnavailable,
            };
        }

        const parsed = this.parseRawOffer(
            foundOrder,
            collectionAddress,
            "stateRecovery",
        );
        if (!parsed) {
            return {
                status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
                reason: BIDDING_ORDER_RECOVERY_REASON.ParseFailed,
            };
        }

        const status = stringOrUndefined(
            asRecord(foundOrder)?.status,
        )?.toLowerCase();
        if (status) {
            if (status !== "active") {
                log.debug(
                    "recoveredOrderInactive",
                    "Recovered order is not active",
                    {
                        orderHash,
                        status,
                    },
                );
                return {
                    status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
                };
            }

            log.debug("orderRecovered", "Successfully recovered order", {
                orderHash,
                status,
            });
            return {
                status: BIDDING_ORDER_RECOVERY_STATUS.Active,
                order: parsed,
            };
        }

        if (isLegacyInactive(foundOrder)) {
            log.debug(
                "recoveredOrderLegacyInactive",
                "Recovered order is not active by legacy checks",
                { orderHash },
            );
            return { status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing };
        }

        return {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: parsed,
        };
    }

    public async placeOffer(
        job: BidderJob,
        amount: bigint,
        context: BiddingServiceRequestContext = {},
    ): Promise<{
        orderHash: string;
        protocolAddress: string;
        placedAt: string;
        expirationTime?: number;
    }> {
        if (
            bidderTargetRequiresOpenSeaSignedZoneTrust(
                job.target,
                job.tokenScopeKind,
            ) &&
            !this.trustOpenSeaSignedZoneTraitOffers
        ) {
            throw new Error(OPENSEA_SIGNED_ZONE_TRAIT_TRUST_REQUIRED_ERROR);
        }

        const orderType = this.resolveDurationOrderType(job);
        let durationAdjustmentAttempted = false;
        // A new SDK invocation builds a distinct Seaport order. Once the
        // signer is reached, a lost reply cannot safely restart placement.
        let signingStarted = false;
        const signing = {
            verifyPlacement: () => {
                signingStarted = true;
                context.verifyPlacement?.();
            },
            shouldRetry: (error: unknown) =>
                !signingStarted && isRetryableOpenSeaPlaceOfferError(error),
        };

        while (true) {
            const durationSeconds =
                this.durationPolicy.resolveEffectiveDurationSeconds(orderType);
            try {
                return await this.placeOfferWithDuration(
                    job,
                    amount,
                    durationSeconds,
                    context,
                    signing,
                );
            } catch (error) {
                const classified = classifyOpenSeaError(error);
                if (
                    !durationAdjustmentAttempted &&
                    (classified.category ===
                        OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon ||
                        classified.category ===
                            OPEN_SEA_ERROR_CATEGORY.ExpirationTooDistant)
                ) {
                    durationAdjustmentAttempted = true;
                    const adjusted =
                        await this.durationPolicy.handleDurationRejection({
                            orderType,
                            category: classified.category,
                            attemptedDurationSeconds: durationSeconds,
                            fetcher: this.createDurationLimitsFetcher(context),
                        });
                    if (adjusted && !signingStarted) {
                        continue;
                    }
                }
                log.error("offerPlaceFailed", "Failed to place offer", {
                    ...jobLogFields(job),
                    amountWei: amount.toString(),
                    amountEth: formatUnits(amount, 18),
                    ...openSeaErrorLogFields(error),
                });
                throw error;
            }
        }
    }

    private async placeOfferWithDuration(
        job: BidderJob,
        amount: bigint,
        durationSeconds: number,
        context: BiddingServiceRequestContext,
        signing: {
            verifyPlacement: () => void;
            shouldRetry: (error: unknown) => boolean;
        },
    ): Promise<{
        orderHash: string;
        protocolAddress: string;
        placedAt: string;
        expirationTime?: number;
    }> {
        if (
            job.target.type === BIDDER_TARGET_TYPE.Collection ||
            job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait
        ) {
            const quantity = job.target.quantity;
            if (!isBiddingQuantity(quantity))
                throw new Error("Invalid offer quantity");
            const totalAmountWei = amount * BigInt(quantity);
            const totalAmountDecimal = formatUnits(totalAmountWei, 18);
            const placementTraits = this.getPlacementTraits(job);
            const singlePlacementTrait =
                placementTraits.length === 1 ? placementTraits[0] : undefined;
            const traitType =
                job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait
                    ? singlePlacementTrait?.type
                    : undefined;
            const traitValue =
                job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait
                    ? singlePlacementTrait?.value
                    : undefined;
            const traits =
                job.target.type === BIDDER_TARGET_TYPE.Collection &&
                placementTraits.length > 0
                    ? placementTraits
                    : undefined;

            let lastExpirationTime =
                Math.floor(Date.now() / 1000) + durationSeconds;
            const order = await retry(
                () => {
                    const expirationTime =
                        Math.floor(Date.now() / 1000) + durationSeconds;
                    lastExpirationTime = expirationTime;
                    return this.trackSdkCall(
                        OPEN_SEA_BIDDING_OPERATION.CreateCollectionOffer,
                        () =>
                            this.sdk.createCollectionOffer(
                                {
                                    collectionSlug: job.collectionSlug,
                                    accountAddress: this.makerAddress,
                                    amount: totalAmountDecimal,
                                    quantity,
                                    traitType,
                                    traitValue,
                                    traits,
                                    expirationTime,
                                },
                                {
                                    job,
                                    totalAmountWei,
                                    expirationTime,
                                    verifyPlacement: signing.verifyPlacement,
                                },
                            ),
                        context,
                    );
                },
                this.retryPolicy,
                {
                    shouldRetry: signing.shouldRetry,
                    onRetry: ({ attempt, error }) => {
                        this.observeRetry(
                            OPEN_SEA_BIDDING_OPERATION.CreateCollectionOffer,
                            toRateLimitPriority(context),
                        );
                        log.info(
                            "offerPlaceRetry",
                            "Retrying collection offer placement after TEMPORARILY_UNAVAILABLE",
                            {
                                ...jobLogFields(job),
                                attempt,
                                ...openSeaErrorLogFields(error),
                            },
                        );
                    },
                },
            );
            const placedAt = new Date().toISOString();
            if (!order) {
                throw new Error(
                    "Failed to create collection offer (no order returned)",
                );
            }

            const identity = requirePlacedOrderIdentity(order);
            return {
                ...identity,
                placedAt,
                expirationTime:
                    this.tryParseNumber(
                        order.expiration_time ?? order.expirationTime,
                    ) ?? lastExpirationTime,
            };
        }

        if (job.target.type !== BIDDER_TARGET_TYPE.Token) {
            throw new Error(
                "Invalid target type for placeOffer (expected token)",
            );
        }
        const tokenTarget = job.target;

        let lastExpirationTime =
            Math.floor(Date.now() / 1000) + durationSeconds;
        const order = await retry(
            () => {
                const expirationTime =
                    Math.floor(Date.now() / 1000) + durationSeconds;
                lastExpirationTime = expirationTime;
                return this.trackSdkCall(
                    OPEN_SEA_BIDDING_OPERATION.CreateOffer,
                    () =>
                        this.sdk.createOffer(
                            {
                                asset: {
                                    tokenAddress: job.collectionAddress,
                                    tokenId: tokenTarget.tokenId,
                                },
                                accountAddress: this.makerAddress,
                                amount: formatUnits(amount, 18),
                                expirationTime,
                            },
                            {
                                job,
                                totalAmountWei: amount,
                                expirationTime,
                                verifyPlacement: signing.verifyPlacement,
                            },
                        ),
                    context,
                );
            },
            this.retryPolicy,
            {
                shouldRetry: signing.shouldRetry,
                onRetry: ({ attempt, error }) => {
                    this.observeRetry(
                        OPEN_SEA_BIDDING_OPERATION.CreateOffer,
                        toRateLimitPriority(context),
                    );
                    log.info(
                        "offerPlaceRetry",
                        "Retrying item offer placement after TEMPORARILY_UNAVAILABLE",
                        {
                            ...jobLogFields(job),
                            attempt,
                            ...openSeaErrorLogFields(error),
                        },
                    );
                },
            },
        );
        const placedAt = new Date().toISOString();
        if (!order) {
            throw new Error("Failed to create token offer (no order returned)");
        }

        const identity = requirePlacedOrderIdentity(order);
        return {
            ...identity,
            placedAt,
            expirationTime:
                this.tryParseNumber(
                    order.expiration_time ?? order.expirationTime,
                ) ?? lastExpirationTime,
        };
    }

    private resolveDurationOrderType(
        job: BidderJob,
    ): OpenSeaOfferDurationOrderType {
        if (job.target.type === BIDDER_TARGET_TYPE.Token) {
            return OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer;
        }
        if (job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait) {
            return OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer;
        }
        return this.getPlacementTraits(job).length > 0
            ? OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer
            : OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer;
    }

    private createDurationLimitsFetcher(
        context: BiddingServiceRequestContext = {},
    ): OpenSeaDurationLimitsFetcher | undefined {
        const getDurationLimits = this.sdk.api.getDurationLimits;
        if (!getDurationLimits) {
            return undefined;
        }
        return async (orderType) =>
            await this.trackSdkCall(
                OPEN_SEA_BIDDING_OPERATION.GetDurationLimits,
                () => getDurationLimits.call(this.sdk.api, orderType),
                context,
            );
    }

    public async cancelOffer(
        _job: BidderJob,
        order: Order,
        context: BiddingServiceCancelContext = {},
    ): Promise<BiddingCancelOfferResult> {
        return await this.cancelOrder(order, context);
    }

    public async cancelRecoveredOrder(
        order: Order,
        context: BiddingServiceCancelContext = {},
    ): Promise<BiddingCancelOfferResult> {
        return await this.cancelOrder(order, context);
    }

    private async cancelOrder(
        order: Order,
        context: BiddingServiceCancelContext,
    ): Promise<BiddingCancelOfferResult> {
        try {
            if (!order.protocolAddress) {
                throw new Error(
                    "Missing protocolAddress for offchain cancellation",
                );
            }

            await retry(
                async () => {
                    await this.trackSdkCall(
                        OPEN_SEA_BIDDING_OPERATION.CancelOrder,
                        () =>
                            this.sdk.offchainCancelOrder(
                                order.protocolAddress!,
                                order.id,
                                OPENSEA_MAINNET_CHAIN,
                                undefined,
                                true,
                                this.makerAddress,
                            ),
                        context,
                    );
                },
                this.retryPolicy,
                {
                    shouldRetry: isRetryableOpenSeaOffchainCancelError,
                    onRetry: ({ attempt, error }) => {
                        this.observeRetry(
                            OPEN_SEA_BIDDING_OPERATION.CancelOrder,
                            toRateLimitPriority(context),
                        );
                        log.info(
                            "offerCancelRetry",
                            "Retrying offer cancellation",
                            {
                                orderId: order.id,
                                protocolAddress: order.protocolAddress ?? null,
                                attempt,
                                ...openSeaErrorLogFields(error),
                            },
                        );
                    },
                },
            );
            return {
                method: TRADING_BIDDING_CANCELLATION_METHOD.Offchain,
                onchainTxHash: null,
            };
        } catch (error) {
            const classified = classifyOpenSeaError(error);
            if (
                classified.category ===
                    OPEN_SEA_ERROR_CATEGORY.OnchainCancelRequired &&
                context.cancelOrigin ===
                    TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand &&
                this.seaportOrderCancelService &&
                order.protocolAddress
            ) {
                return await this.cancelOrderOnchain(order, context);
            }
            log.error("offerCancelFailed", "Failed to cancel offer", {
                ...orderLogFields(order),
                cancelOrigin: context.cancelOrigin ?? null,
                ...openSeaErrorLogFields(error),
            });
            throw error;
        }
    }

    private async cancelOrderOnchain(
        order: Order,
        context: BiddingServiceCancelContext,
    ): Promise<BiddingCancelOfferResult> {
        const protocolAddress = order.protocolAddress!;
        const observeOutcome = (outcome: OpenSeaOnchainCancelOutcome): void => {
            observeBestEffort(() =>
                this.observability?.onOnchainCancelOutcome?.({ outcome }),
            );
        };
        try {
            const resolved = await this.resolveOrderComponentsForOnchainCancel(
                order,
                protocolAddress,
                context,
            );
            if (resolved.alreadyInactive) {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.AlreadyInactive);
                return {
                    method: TRADING_BIDDING_CANCELLATION_METHOD.Offchain,
                    onchainTxHash: null,
                };
            }

            const result = await this.seaportOrderCancelService!.cancelOrder({
                makerAddress: this.makerAddress,
                protocolAddress,
                orderHash: order.id,
                orderComponents: resolved.orderComponents,
                dryRun: this.dryRun,
                onTransactionSubmitted: context.onOnchainTxSubmitted,
            });
            if (result.status === SEAPORT_ONCHAIN_CANCEL_STATUS.Cancelled) {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.Cancelled);
                return {
                    method: TRADING_BIDDING_CANCELLATION_METHOD.Onchain,
                    onchainTxHash: result.transactionHash,
                };
            }
            if (result.status === SEAPORT_ONCHAIN_CANCEL_STATUS.DryRun) {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.DryRun);
            } else {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.AlreadyInactive);
            }
            return {
                method: TRADING_BIDDING_CANCELLATION_METHOD.Offchain,
                onchainTxHash: null,
            };
        } catch (error) {
            const code = getBiddingOnchainCancelErrorCode(error);
            if (code === BIDDING_ONCHAIN_CANCEL_ERROR_CODE.Disabled) {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.Disabled);
            } else if (
                code === BIDDING_ONCHAIN_CANCEL_ERROR_CODE.GasCapExceeded
            ) {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.GasCapExceeded);
            } else {
                observeOutcome(OPEN_SEA_ONCHAIN_CANCEL_OUTCOME.Failed);
            }
            throw error;
        }
    }

    private async resolveOrderComponentsForOnchainCancel(
        order: Order,
        protocolAddress: string,
        context: BiddingServiceRequestContext,
    ): Promise<
        | { alreadyInactive: true }
        | { alreadyInactive: false; orderComponents: SeaportOrderComponents }
    > {
        const directComponents = extractSeaportOrderComponentsFromRawOrder(
            order.rawOrder,
        );
        if (directComponents) {
            return {
                alreadyInactive: false,
                orderComponents: directComponents,
            };
        }

        try {
            const rawOrder = await this.withRetry(
                OPEN_SEA_BIDDING_OPERATION.GetOrderByHash,
                "order by hash for onchain cancel",
                () => this.sdk.api.getOrderByHash(order.id, protocolAddress),
                context,
                isDirectOrderAbsentError,
            );
            const status = stringOrUndefined(
                asRecord(rawOrder)?.status,
            )?.toLowerCase();
            if ((status && status !== "active") || isLegacyInactive(rawOrder)) {
                return { alreadyInactive: true };
            }
            const fetchedComponents =
                extractSeaportOrderComponentsFromRawOrder(rawOrder);
            if (!fetchedComponents) {
                throw new Error(
                    `Missing Seaport OrderComponents for onchain cancel of order ${order.id}`,
                );
            }
            return {
                alreadyInactive: false,
                orderComponents: fetchedComponents,
            };
        } catch (error) {
            if (isDirectOrderAbsentError(error)) {
                return { alreadyInactive: true };
            }
            throw error;
        }
    }

    private async trackSdkCall<T>(
        action: OpenSeaBiddingOperation,
        fn: () => Promise<T>,
        context: BiddingServiceRequestContext = {},
        isExpectedAbsence?: (error: unknown) => boolean,
    ): Promise<T> {
        const cost = sdkCallCosts[action];
        const priority = toRateLimitPriority(context);
        await this.rateLimiter.wait(cost.get, cost.post, {
            priority,
        });
        const startedAt = Date.now();
        const finish = observeBestEffort(() =>
            this.observability?.onOpenSeaOperationStarted?.({
                operation: action,
                priority,
            }),
        );
        let succeeded = false;
        let expectedAbsence = false;
        try {
            const result = await fn();
            succeeded = true;
            return result;
        } catch (error) {
            expectedAbsence = isExpectedAbsence?.(error) ?? false;
            if (!expectedAbsence) {
                const classified = classifyOpenSeaError(error);
                observeBestEffort(() =>
                    this.observability?.onOpenSeaError?.({
                        operation: action,
                        category: classified.category,
                    }),
                );
            }
            throw error;
        } finally {
            observeBestEffort(() => finish?.(succeeded || expectedAbsence));
            this.observeOperationFinished(
                action,
                priority,
                Date.now() - startedAt,
                succeeded || expectedAbsence,
                expectedAbsence,
            );
        }
    }

    private async withRetry<T>(
        action: OpenSeaBiddingOperation,
        logLabel: string,
        fn: () => Promise<T>,
        context: BiddingServiceRequestContext = {},
        isExpectedAbsence?: (error: unknown) => boolean,
    ): Promise<T> {
        return await retry(
            async () =>
                await this.trackSdkCall(action, fn, context, isExpectedAbsence),
            this.retryPolicy,
            {
                shouldRetry: (error) =>
                    !(isExpectedAbsence?.(error) ?? false) &&
                    isRetryableOpenSeaBiddingError(error),
                onRetry: ({ attempt, error }) => {
                    this.observeRetry(action, toRateLimitPriority(context));
                    log.info("sdkCallRetry", "Retrying OpenSea SDK call", {
                        sdkAction: action,
                        logLabel,
                        attempt,
                        ...toErrorLogFields(error),
                    });
                },
            },
        );
    }

    private observeOperationFinished(
        operation: OpenSeaBiddingOperation,
        priority: TokenBucketRateLimitPriority,
        durationMs: number,
        succeeded: boolean,
        expectedAbsence: boolean = false,
    ): void {
        try {
            this.observability?.onOpenSeaOperationFinished({
                operation,
                priority,
                durationMs,
                succeeded,
                ...(expectedAbsence ? { expectedAbsence: true } : {}),
            });
        } catch {
            // Telemetry is best-effort and cannot replace an OpenSea SDK result or error.
        }
    }

    private observeRetry(
        operation: OpenSeaBiddingOperation,
        priority: TokenBucketRateLimitPriority,
    ): void {
        try {
            this.observability?.onOpenSeaRetry({ operation, priority });
        } catch {
            // Telemetry is best-effort and cannot interrupt OpenSea retry behavior.
        }
    }

    private async fetchNftOffers(
        collectionSlug: string,
        tokenId: string,
        logLabel: string,
        context: BiddingServiceRequestContext = {},
    ): Promise<unknown[]> {
        const offers: unknown[] = [];
        let cursor: string | undefined;
        let page = 0;
        const seenCursors = new Set<string>();

        while (page < this.orderLookupMaxPages) {
            const response = await this.withRetry(
                OPEN_SEA_BIDDING_OPERATION.GetNftOffers,
                `${logLabel} (page ${page + 1})`,
                () =>
                    this.sdk.api.getOffersByNFT(
                        collectionSlug,
                        tokenId,
                        this.offersPageSize,
                        cursor,
                    ),
                context,
            );

            offers.push(...asArray(response?.offers));

            const next =
                typeof response?.next === "string" ? response.next : undefined;
            if (!next) {
                break;
            }

            if (seenCursors.has(next)) {
                log.error(
                    "nftOfferPaginationLoop",
                    "NFT offer pagination loop detected",
                    {
                        collectionSlug,
                        tokenId,
                        cursor: next,
                    },
                );
                break;
            }

            seenCursors.add(next);
            cursor = next;
            page += 1;
        }

        return offers;
    }

    private tryParseNumber(value: unknown): number | null {
        if (value === null || value === undefined) {
            return null;
        }

        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }

    private inferNftSelectionKind(
        rawOrder: unknown,
        collectionAddress?: string,
    ): "item" | "criteria" | "unknown" {
        return inferOpenSeaNftSelectionKind(rawOrder, collectionAddress);
    }

    private getOfferCriteria(
        rawOffer: unknown,
    ): Record<string, unknown> | undefined {
        return getOpenSeaOfferCriteria(rawOffer);
    }

    private normalizeOfferTraitCriteria(
        criteria: unknown,
    ): TradingBiddingTraitCriterion[] {
        return normalizeOpenSeaOfferTraitCriteria(criteria);
    }

    private getPlacementTraits(job: BidderJob): TraitTarget[] {
        if (job.target.type === BIDDER_TARGET_TYPE.Collection) {
            return dedupeBiddingTraitCriteria(job.target.traits ?? []);
        }
        if (job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait) {
            return [job.target.targetTrait];
        }

        return [];
    }

    private getLookupTraitSelectors(job: BidderJob): TraitSelector[] {
        const selectors: TraitSelector[] = [];
        const placementTraits = this.getPlacementTraits(job);

        selectors.push(...placementTraits);
        if (job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait) {
            selectors.push(...job.target.competitorTraits);
        }

        return dedupeTradingCompetitionSelectors(selectors);
    }

    private getRestrictedCriteriaTraitTypes(
        collectionSlug: string,
    ): Set<string> | null {
        const traitTypes = this.tokenCriteriaTraitsByCollection[collectionSlug];
        if (!traitTypes || traitTypes.length === 0) {
            return null;
        }

        return new Set(traitTypes);
    }

    private formatTraitTargetsForLog(
        traits: TradingBiddingTraitCriterion[],
    ): string {
        if (traits.length === 0) {
            return "none";
        }

        return traits.map(formatTradingTraitCriterionLabel).join("|");
    }

    private addUniqueOffer(
        offers: Order[],
        offer: Order,
        bucket?: Set<string>,
    ): void {
        bucket?.add(offer.id);

        if (!offers.find((existing) => existing.id === offer.id)) {
            offers.push(offer);
        }
    }

    private async getCachedTokenSnapshotOffers(
        job: BidderJob,
    ): Promise<Order[]> {
        if (job.target.type !== BIDDER_TARGET_TYPE.Token) {
            return [];
        }
        const tokenTarget = job.target;

        if (!this.collectionOfferSnapshotProvider) {
            log.debug(
                "cachedSnapshotScanSkipped",
                "Cached snapshot scan skipped because no snapshot provider is configured",
                jobLogFields(job),
            );
            return [];
        }

        const snapshot = this.collectionOfferSnapshotProvider.getSnapshot(
            job.collectionSlug,
        );
        if (!snapshot) {
            log.debug(
                "cachedSnapshotMissing",
                "Cached snapshot scan skipped because no snapshot exists",
                jobLogFields(job),
            );
            return [];
        }

        const cachedOffers: Order[] = [];
        const summary: SnapshotScanSummary = {
            collectionWideAdded: 0,
            explicitItemSkipped: 0,
            criteriaSeen: 0,
            criteriaMatched: 0,
            criteriaMismatched: 0,
            criteriaUntracked: 0,
            encodedTokenIdsMatched: 0,
            encodedTokenIdsSkipped: 0,
            mismatchSamples: [],
        };

        snapshot.offers.forEach((rawOffer) => {
            if (
                this.inferNftSelectionKind(rawOffer, job.collectionAddress) ===
                "item"
            ) {
                summary.explicitItemSkipped++;
                return;
            }
            if (!this.isCollectionWideOffer(rawOffer)) {
                return;
            }

            const parsed = this.parseRawOffer(
                rawOffer,
                job.collectionAddress,
                "collectionOffers",
            );
            if (parsed) {
                this.addUniqueOffer(cachedOffers, parsed);
                summary.collectionWideAdded++;
            }
        });

        const restrictedTraitTypes = this.getRestrictedCriteriaTraitTypes(
            job.collectionSlug,
        );
        const canUseMetadataMatching = Boolean(this.tokenMetadataRepository);
        if (!canUseMetadataMatching) {
            this.logCachedSnapshotSummary(job, snapshot, {
                ...summary,
                metadataFound: false,
                tokenTraits: [],
            });
        }

        let tokenTraits: TraitTarget[] = [];
        let metadataFound = false;
        if (canUseMetadataMatching) {
            tokenTraits = await this.tokenMetadataRepository!.getTraits(
                job.collectionSlug,
                tokenTarget.tokenId,
            );
            metadataFound = tokenTraits.length > 0;
        }

        for (const rawOffer of snapshot.offers) {
            if (this.isCollectionWideOffer(rawOffer)) {
                continue;
            }
            if (
                this.inferNftSelectionKind(rawOffer, job.collectionAddress) ===
                "item"
            ) {
                continue;
            }

            const criteria = this.getOfferCriteria(rawOffer);
            const criteriaTraits = this.normalizeOfferTraitCriteria(criteria);
            if (criteriaTraits.length > 0) {
                summary.criteriaSeen!++;
            }

            const encodedIds =
                stringOrUndefined(criteria?.encoded_token_ids) ??
                stringOrUndefined(criteria?.encodedTokenIds);
            if (
                typeof encodedIds === "string" &&
                encodedIds.length > 0 &&
                encodedIds !== "*"
            ) {
                if (
                    openSeaEncodedTokenIdsContain(
                        encodedIds,
                        tokenTarget.tokenId,
                    )
                ) {
                    const parsed = this.parseRawOffer(
                        rawOffer,
                        job.collectionAddress,
                        "traitOffers",
                    );
                    if (parsed) {
                        this.addUniqueOffer(cachedOffers, parsed);
                        summary.encodedTokenIdsMatched!++;
                        summary.criteriaMatched!++;
                    }
                    continue;
                }

                summary.encodedTokenIdsSkipped!++;
                continue;
            }

            if (criteriaTraits.length === 0) {
                continue;
            }

            if (!canUseMetadataMatching) {
                summary.criteriaUntracked!++;
                continue;
            }

            if (
                restrictedTraitTypes &&
                criteriaTraits.some(
                    (criterion) => !restrictedTraitTypes.has(criterion.type),
                )
            ) {
                summary.criteriaUntracked!++;
                continue;
            }

            if (!metadataFound || tokenTraits.length === 0) {
                summary.criteriaMismatched!++;
                continue;
            }

            const matchesToken = biddingTraitsMatchToken(
                criteriaTraits,
                tokenTraits,
            );
            if (!matchesToken) {
                summary.criteriaMismatched!++;
                if (summary.mismatchSamples!.length < 5) {
                    summary.mismatchSamples!.push(
                        `${getOpenSeaOrderHash(rawOffer) ?? "unknown"}[${this.formatTraitTargetsForLog(criteriaTraits)}]`,
                    );
                }
                continue;
            }

            const parsed = this.parseRawOffer(
                rawOffer,
                job.collectionAddress,
                "traitOffers",
            );
            if (parsed) {
                this.addUniqueOffer(cachedOffers, parsed);
                summary.criteriaMatched!++;
            }
        }

        this.logCachedSnapshotSummary(job, snapshot, {
            ...summary,
            metadataFound,
            tokenTraits,
        });

        return cachedOffers;
    }

    private getCachedCollectionSnapshotOffers(job: BidderJob): Order[] | null {
        if (job.target.type !== BIDDER_TARGET_TYPE.Collection) {
            return null;
        }

        if (!this.collectionOfferSnapshotProvider) {
            log.debug(
                "cachedSnapshotScanSkipped",
                "Cached snapshot scan skipped because no snapshot provider is configured",
                jobLogFields(job),
            );
            return null;
        }

        const snapshot = this.collectionOfferSnapshotProvider.getSnapshot(
            job.collectionSlug,
        );
        if (!snapshot) {
            log.debug(
                "cachedSnapshotMissing",
                "Cached snapshot scan skipped because no snapshot exists",
                jobLogFields(job),
            );
            return null;
        }

        return this.collectCachedCollectionSnapshotOffers(job, snapshot);
    }

    private collectCachedCollectionSnapshotOffers(
        job: BidderJob,
        snapshot: CollectionOfferSnapshot,
    ): Order[] {
        const cachedOffers: Order[] = [];
        const targetTraits =
            job.target.type === BIDDER_TARGET_TYPE.Collection
                ? dedupeBiddingTraitCriteria(job.target.traits ?? [])
                : [];
        const summary: SnapshotScanSummary = {
            collectionWideAdded: 0,
            criteriaMatched: 0,
            explicitItemSkipped: 0,
        };

        snapshot.offers.forEach((rawOffer) => {
            if (
                this.inferNftSelectionKind(rawOffer, job.collectionAddress) ===
                "item"
            ) {
                summary.explicitItemSkipped++;
                return;
            }

            if (this.isCollectionWideOffer(rawOffer)) {
                const parsed = this.parseRawOffer(
                    rawOffer,
                    job.collectionAddress,
                    "collectionOffers",
                );
                if (parsed) {
                    this.addUniqueOffer(cachedOffers, parsed);
                    summary.collectionWideAdded++;
                }
                return;
            }

            if (targetTraits.length === 0) {
                return;
            }

            const criteriaTraits = this.normalizeOfferTraitCriteria(
                this.getOfferCriteria(rawOffer),
            );
            if (
                !matchesTraitCompetition(
                    criteriaTraits,
                    targetTraits,
                    job.config.extraCompetitionTraits,
                )
            ) {
                return;
            }

            const parsed = this.parseRawOffer(
                rawOffer,
                job.collectionAddress,
                "traitOffers",
            );
            if (parsed) {
                this.addUniqueOffer(cachedOffers, parsed);
                summary.criteriaMatched!++;
            }
        });

        log.debug(
            "cachedCollectionSnapshotScan",
            "Cached collection snapshot scan complete",
            {
                ...jobLogFields(job),
                snapshotOfferCount: snapshot.offers.length,
                snapshotAgeMs: Date.now() - snapshot.refreshedAt,
                collectionWideAdded: summary.collectionWideAdded,
                criteriaMatched: summary.criteriaMatched ?? 0,
                explicitItemSkipped: summary.explicitItemSkipped,
                targetTraits,
            },
        );

        return cachedOffers;
    }

    private logCachedSnapshotSummary(
        job: BidderJob,
        snapshot: CollectionOfferSnapshot,
        summary: SnapshotScanSummary,
    ): void {
        log.debug(
            "cachedTokenSnapshotScan",
            "Cached token snapshot scan complete",
            {
                ...jobLogFields(job),
                snapshotOfferCount: snapshot.offers.length,
                snapshotAgeMs: Date.now() - snapshot.refreshedAt,
                collectionWideAdded: summary.collectionWideAdded,
                explicitItemSkipped: summary.explicitItemSkipped,
                criteriaSeen: summary.criteriaSeen ?? 0,
                criteriaMatched: summary.criteriaMatched ?? 0,
                criteriaMismatched: summary.criteriaMismatched ?? 0,
                criteriaUntracked: summary.criteriaUntracked ?? 0,
                encodedTokenIdsMatched: summary.encodedTokenIdsMatched ?? 0,
                encodedTokenIdsSkipped: summary.encodedTokenIdsSkipped ?? 0,
                metadataFound: summary.metadataFound ?? false,
                tokenTraits: summary.tokenTraits ?? [],
                mismatchSamples: summary.mismatchSamples ?? [],
            },
        );
    }

    private isCollectionWideOffer(rawOffer: unknown): boolean {
        return isOpenSeaCollectionWideOffer(rawOffer);
    }

    private async fetchAllCollectionOffers(
        collectionSlug: string,
        context: BiddingServiceRequestContext = {},
        includeTraitOffers = false,
    ): Promise<unknown[]> {
        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const allOffers: unknown[] = [];

        while (true) {
            const response = await this.withRetry(
                includeTraitOffers
                    ? OPEN_SEA_BIDDING_OPERATION.GetAllOffers
                    : OPEN_SEA_BIDDING_OPERATION.GetCollectionOffers,
                "collection offers",
                () =>
                    (includeTraitOffers
                        ? this.sdk.api.getAllOffers.bind(this.sdk.api)
                        : this.sdk.api.getCollectionOffers.bind(this.sdk.api))(
                        collectionSlug,
                        this.offersPageSize,
                        cursor,
                    ),
                context,
            );

            allOffers.push(...asArray(response?.offers));

            const next =
                typeof response?.next === "string" ? response.next : undefined;
            if (!next) {
                break;
            }
            if (seenCursors.has(next)) {
                if (includeTraitOffers) {
                    throw new Error(
                        "Incomplete trait competition: all-offers pagination cursor repeated",
                    );
                }
                log.error(
                    "collectionOffersPaginationLoop",
                    "Collection offers pagination loop detected",
                    { collectionSlug, cursor: next },
                );
                break;
            }

            seenCursors.add(next);
            cursor = next;
        }

        return allOffers;
    }

    private async fetchAllTraitOffers(
        collectionSlug: string,
        traitType: string,
        traitValue: string,
        context: BiddingServiceRequestContext = {},
    ): Promise<unknown[]> {
        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        const allOffers: unknown[] = [];

        while (true) {
            const response = await this.withRetry(
                OPEN_SEA_BIDDING_OPERATION.GetTraitOffers,
                `trait offers ${traitType}=${traitValue}`,
                () =>
                    this.sdk.api.getTraitOffers(
                        collectionSlug,
                        traitType,
                        traitValue,
                        this.offersPageSize,
                        cursor,
                    ),
                context,
            );

            allOffers.push(...asArray(response?.offers));

            const next =
                typeof response?.next === "string" ? response.next : undefined;
            if (!next) {
                break;
            }
            if (seenCursors.has(next)) {
                log.error(
                    "traitOffersPaginationLoop",
                    "Trait offers pagination loop detected",
                    {
                        collectionSlug,
                        traitType,
                        traitValue,
                        cursor: next,
                    },
                );
                break;
            }

            seenCursors.add(next);
            cursor = next;
        }

        return allOffers;
    }

    private getLiveCollectionTargetOffers(
        job: BidderJob,
        rawOffers: unknown[],
    ): Order[] {
        if (job.target.type !== BIDDER_TARGET_TYPE.Collection) {
            return [];
        }

        const offers: Order[] = [];
        const targetTraits = dedupeBiddingTraitCriteria(
            job.target.traits ?? [],
        );

        rawOffers.forEach((rawOffer) => {
            if (!this.isCollectionWideOffer(rawOffer)) {
                return;
            }

            const parsed = this.parseRawOffer(
                rawOffer,
                job.collectionAddress,
                "collectionOffers",
            );
            if (parsed) {
                this.addUniqueOffer(offers, parsed);
            }
        });

        if (targetTraits.length === 0) {
            return offers;
        }

        rawOffers.forEach((rawOffer) => {
            const criteriaTraits = this.normalizeOfferTraitCriteria(
                this.getOfferCriteria(rawOffer),
            );
            if (
                this.inferNftSelectionKind(rawOffer, job.collectionAddress) ===
                    "item" ||
                !matchesTraitCompetition(
                    criteriaTraits,
                    targetTraits,
                    job.config.extraCompetitionTraits,
                )
            ) {
                return;
            }

            const parsed = this.parseRawOffer(
                rawOffer,
                job.collectionAddress,
                "traitOffers",
            );
            if (parsed) {
                this.addUniqueOffer(offers, parsed);
            }
        });

        return offers;
    }

    private async expandCompetitiveTraitSelectors(
        job: BidderJob,
        selectors: TraitSelector[],
        context: BiddingServiceRequestContext = {},
    ): Promise<TraitTarget[]> {
        const explicitTargets: TraitTarget[] = selectors
            .filter(
                (selector): selector is TraitTarget =>
                    typeof selector.value === "string",
            )
            .map((selector) => ({
                type: selector.type,
                value: selector.value,
            }));

        const typeOnlySelectors = selectors.filter(
            (selector) => selector.value === undefined,
        );
        if (typeOnlySelectors.length === 0) {
            return dedupeBiddingTraitCriteria(explicitTargets);
        }

        let traitsResponse: unknown;
        try {
            traitsResponse = await this.withRetry(
                OPEN_SEA_BIDDING_OPERATION.GetTraits,
                "collection traits",
                () => this.sdk.api.getTraits(job.collectionSlug),
                context,
            );
        } catch (error) {
            log.error(
                "typeOnlyTraitSelectorExpansionFailed",
                "Failed to expand type-only trait selectors",
                {
                    ...jobLogFields(job),
                    ...toErrorLogFields(error),
                },
            );
            return dedupeBiddingTraitCriteria(explicitTargets);
        }

        const counts = asRecord(asRecord(traitsResponse)?.counts);
        for (const selector of typeOnlySelectors) {
            const values = Object.keys(asRecord(counts[selector.type]));
            if (values.length === 0) {
                log.info(
                    "traitSelectorValuesMissing",
                    "No trait values found for selector type",
                    {
                        ...jobLogFields(job),
                        traitType: selector.type,
                    },
                );
                continue;
            }

            values.forEach((value) =>
                explicitTargets.push({
                    type: selector.type,
                    value,
                }),
            );
        }

        return dedupeBiddingTraitCriteria(explicitTargets);
    }

    private parseRawOffer(
        rawOffer: unknown,
        collectionAddress?: string,
        discoverySource: OfferDiscoverySource = "collectionOffers",
    ): Order | null {
        // Keep bidder runtime offer parsing centralized for snapshot projection and backend fallback reuse.
        const parsed = parseOpenSeaBiddingOffer(rawOffer, {
            collectionAddress,
            wethAddress: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
            discoverySource,
        });
        return parsed
            ? {
                  ...parsed,
                  placedAt: resolveOpenSeaOfferPlacedAt(parsed) ?? undefined,
              }
            : null;
    }
}

function asArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function jobLogFields(job: BidderJob): Record<string, unknown> {
    return {
        jobId: job.id,
        jobRef: formatBidderJobReference(job),
        collectionSlug: job.collectionSlug,
        collectionAddress: job.collectionAddress,
        targetType: job.target.type,
        tokenId:
            job.target.type === BIDDER_TARGET_TYPE.Token
                ? job.target.tokenId
                : null,
    };
}

function orderLogFields(order: Order): Record<string, unknown> {
    return {
        orderId: order.id,
        maker: order.maker,
        priceWei: order.price.toString(),
        priceEth: formatUnits(order.price, 18),
        offerScope: order.offerScope ?? null,
        priceSource: order.priceSource ?? order.source ?? null,
        quantity: order.quantity?.toString() ?? "1",
        protocolAddress: order.protocolAddress ?? null,
    };
}

function stringOrUndefined(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function matchesOrderHash(rawOrder: unknown, orderHash: string): boolean {
    return getOpenSeaOrderHash(rawOrder) === orderHash;
}

function isLegacyInactive(rawOrder: unknown): boolean {
    const order = asRecord(rawOrder);
    const expirationTime = Number(order.expirationTime);
    const isExpired =
        Number.isFinite(expirationTime) &&
        expirationTime > 0 &&
        expirationTime < Date.now() / 1000;

    return Boolean(
        order.cancelled || order.finalized || order.markedInvalid || isExpired,
    );
}

// isRetryableOpenSeaBiddingError separates transient provider failures from stable OpenSea validation errors.
export function isRetryableOpenSeaBiddingError(error: unknown): boolean {
    return isRetryableOpenSeaReadError(error);
}

function isNotFoundError(error: unknown): boolean {
    return isOpenSeaNotFoundError(error);
}

function openSeaErrorLogFields(error: unknown): Record<string, unknown> {
    const classified = classifyOpenSeaError(error);
    return {
        ...toErrorLogFields(error),
        openSeaErrorCategory: classified.category,
        openSeaErrorCode: classified.primaryCode,
        ...(classified.codes.length > 0
            ? { openSeaErrorCodes: classified.codes.slice(0, 8) }
            : {}),
        openSeaStatusCode: classified.statusCode,
        openSeaRetryAfterSeconds: classified.retryAfterSeconds,
    };
}

function isDirectOrderAbsentError(error: unknown): boolean {
    if (isNotFoundError(error)) {
        return true;
    }
    const message = toErrorMessage(error).trim().toLowerCase();
    return (
        message === "not found" ||
        /\border\b.*\bnot found\b/.test(message) ||
        /\bnot found\b.*\border\b/.test(message) ||
        /\border\b.*\b(?:inactive|not active)\b/.test(message) ||
        /\b(?:inactive|not active)\b.*\border\b/.test(message)
    );
}

function toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function toRateLimitPriority(
    context: BiddingServiceRequestContext,
): TokenBucketRateLimitPriority {
    return context.priority === BIDDING_SERVICE_REQUEST_PRIORITY.UserCommand
        ? TOKEN_BUCKET_RATE_LIMIT_PRIORITY.UserCommand
        : TOKEN_BUCKET_RATE_LIMIT_PRIORITY.Background;
}
