import type { OpenSeaBiddingTokenStandard } from "@artgod/shared/trading/open-sea-bidding-offers";
import { OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS } from "@artgod/shared/trading/open-sea-offer-price";
import type {
    TradingBiddingCancelOrigin,
    TradingBiddingCancellationMethod,
} from "@artgod/shared/types";
import { BidderJob } from "../../../domain/market/strategy/job.js";

export type OfferScope = "item" | "collection" | "trait" | "unknown";
export type OfferTokenStandard = OpenSeaBiddingTokenStandard;
export type OfferDiscoverySource =
    | "itemOffers"
    | "collectionOffers"
    | "traitOffers"
    | "bestOffer"
    | "stateRecovery"
    | "unknown";

// Request priorities let durable user commands outrank background hot-refresh reads at adapter bottlenecks.
export const BIDDING_SERVICE_REQUEST_PRIORITY = {
    Background: "background",
    UserCommand: "user_command",
} as const;

export type BiddingServiceRequestPriority =
    (typeof BIDDING_SERVICE_REQUEST_PRIORITY)[keyof typeof BIDDING_SERVICE_REQUEST_PRIORITY];

export type BiddingServiceRequestContext = {
    priority?: BiddingServiceRequestPriority;
    // Recheck the exact job after SDK preparation, just before signing.
    verifyPlacement?: () => void;
};

export type BiddingServiceCancelContext = BiddingServiceRequestContext & {
    cancelOrigin?: TradingBiddingCancelOrigin;
    onOnchainTxSubmitted?: (txHash: string) => void;
};

export type BiddingCancelOfferResult = {
    method: TradingBiddingCancellationMethod;
    onchainTxHash?: string | null;
};

export const BIDDING_ONCHAIN_CANCEL_ERROR_CODE = {
    Disabled: "onchain_cancel_disabled",
    GasCapExceeded: "onchain_cancel_gas_cap_exceeded",
} as const;

export type BiddingOnchainCancelErrorCode =
    (typeof BIDDING_ONCHAIN_CANCEL_ERROR_CODE)[keyof typeof BIDDING_ONCHAIN_CANCEL_ERROR_CODE];

const OPEN_SEA_OFFCHAIN_CANCEL_SAFETY_BUFFER_MS = 15_000;
const OPEN_SEA_OFFCHAIN_CANCEL_CLOCK_SKEW_RETRY_MS = 30_000;

export function getBiddingOnchainCancelErrorCode(
    error: unknown,
): BiddingOnchainCancelErrorCode | null {
    if (!error || typeof error !== "object") {
        return null;
    }
    const code = (error as { code?: unknown }).code;
    if (
        code === BIDDING_ONCHAIN_CANCEL_ERROR_CODE.Disabled ||
        code === BIDDING_ONCHAIN_CANCEL_ERROR_CODE.GasCapExceeded
    ) {
        return code;
    }
    return null;
}

// Computes the earliest ISO timestamp when free offchain cancel becomes eligible after OpenSea's 5m window.
export function computeOffchainCancelEligibleAtIso(
    placedAt: string | null | undefined,
    nowMs: number = Date.now(),
): string {
    const placedMs = placedAt ? Date.parse(placedAt) : Number.NaN;
    if (Number.isFinite(placedMs)) {
        const eligibleAtMs =
            placedMs +
            OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS +
            OPEN_SEA_OFFCHAIN_CANCEL_SAFETY_BUFFER_MS;
        if (eligibleAtMs > nowMs) {
            return new Date(eligibleAtMs).toISOString();
        }
        return new Date(
            nowMs + OPEN_SEA_OFFCHAIN_CANCEL_CLOCK_SKEW_RETRY_MS,
        ).toISOString();
    }
    return new Date(
        nowMs +
            OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS +
            OPEN_SEA_OFFCHAIN_CANCEL_SAFETY_BUFFER_MS,
    ).toISOString();
}

// Order is the adapter boundary model the bidder reasons over.
export interface Order {
    id: string;
    price: bigint;
    maker: string;
    protocolAddress?: string;
    placedAt?: string;
    expirationTime?: number;
    rawOrder?: unknown;
    offerScope?: OfferScope;
    tokenStandard?: OfferTokenStandard;
    discoverySource?: OfferDiscoverySource;
    priceSource?: string;
    source?: string;
    quantity?: bigint;
}

// BiddingOrderRecoveryStatus is the order lookup proof state used for cancellation safety.
export const BIDDING_ORDER_RECOVERY_STATUS = {
    Active: "active",
    InactiveOrMissing: "inactive_or_missing",
    Inconclusive: "inconclusive",
} as const;

export type BiddingOrderRecoveryStatus =
    (typeof BIDDING_ORDER_RECOVERY_STATUS)[keyof typeof BIDDING_ORDER_RECOVERY_STATUS];

// BiddingOrderRecoveryReason names adapter proof failures that keep cancellation retryable.
export const BIDDING_ORDER_RECOVERY_REASON = {
    DirectLookupFailed: "direct_lookup_failed",
    LookupUnavailable: "lookup_unavailable",
    ParseFailed: "parse_failed",
} as const;

export type BiddingOrderRecoveryReason =
    (typeof BIDDING_ORDER_RECOVERY_REASON)[keyof typeof BIDDING_ORDER_RECOVERY_REASON];

export type BiddingOrderRecoveryResult =
    | {
          status: typeof BIDDING_ORDER_RECOVERY_STATUS.Active;
          order: Order;
      }
    | {
          status: typeof BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing;
      }
    | {
          status: typeof BIDDING_ORDER_RECOVERY_STATUS.Inconclusive;
          reason: BiddingOrderRecoveryReason;
      };

export interface BiddingService {
    // Marketplace price rules apply before strategy comparisons and order tracking.
    // Rounding down returns zero when no positive offer fits the amount.
    roundOfferPriceDown(amount: bigint): bigint;
    // Preserve zero; positive amounts round to the next accepted unit price.
    roundOfferPriceUp(amount: bigint): bigint;
    // Minimum legal item offer price required to outbid an existing item offer on this marketplace.
    computeMinItemOutbidPrice(bestItemOfferPrice: bigint): bigint;
    getActiveOffers(
        job: BidderJob,
        context?: BiddingServiceRequestContext,
    ): Promise<Order[]>;
    getActiveTokenOfferByMaker(
        job: BidderJob,
        makerAddress: string,
        context?: BiddingServiceRequestContext,
    ): Promise<Order | null>;
    getOrder(
        orderHash: string,
        protocolAddress?: string,
        collectionAddress?: string,
        tokenId?: string,
        collectionSlug?: string,
        context?: BiddingServiceRequestContext,
    ): Promise<BiddingOrderRecoveryResult>;
    placeOffer(
        job: BidderJob,
        amount: bigint,
        context?: BiddingServiceRequestContext,
    ): Promise<{
        orderHash: string;
        protocolAddress: string;
        placedAt: string;
        expirationTime?: number;
    }>;
    cancelOffer(
        job: BidderJob,
        order: Order,
        context?: BiddingServiceCancelContext,
    ): Promise<BiddingCancelOfferResult | void>;
    // Cancels a recovered order when no active job declaration should be rehydrated.
    cancelRecoveredOrder(
        order: Order,
        context?: BiddingServiceCancelContext,
    ): Promise<BiddingCancelOfferResult | void>;
}
