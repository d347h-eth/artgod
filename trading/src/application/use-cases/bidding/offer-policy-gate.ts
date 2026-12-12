import {
    OPEN_SEA_ERROR_CATEGORY,
    classifyOpenSeaError,
} from "@artgod/shared/trading/open-sea-error-codes";
import {
    OPEN_SEA_REPOST_COOLDOWN_MS,
    isWithinOpenSeaRepostCooldownBand,
} from "@artgod/shared/trading/open-sea-offer-price";
import {
    TRADING_BIDDING_POLICY_DEFERRAL_REASON,
    TRADING_JOB_TARGET_KIND,
    type TradingBiddingJobPolicyDeferral,
    type TradingJobTargetKind,
} from "@artgod/shared/types";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../../domain/market/strategy/job.js";

const ONE_HOUR_MS = 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * ONE_HOUR_MS;
const EXEMPT_FIRST_ITEM_BID_PACING_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;
const DEFAULT_MAX_ACTIVE_ORDERS_BACKOFF_MS = 5 * 60 * 1000;
const CREDITS_EXHAUSTED_BASE_BACKOFF_MS = 2 * 60 * 1000;
const CREDITS_EXHAUSTED_MAX_BACKOFF_MS = 60 * 60 * 1000;
const MAX_TRACKED_TARGETS = 10_000;

export const DEFAULT_OFFER_POLICY_GATE_LIMITS = {
    itemHourlyLimit: 1000,
    itemDailyLimit: 5000,
    traitHourlyLimit: 1000,
    traitDailyLimit: 5000,
    exemptFirstItemBidDailyLimit: 25_000,
} as const;

type PolicyScope = "item" | "trait" | "collection";

type RepostCooldownEntry = {
    cancelledPriceWei: bigint;
    untilMs: number;
};

export type OfferPolicyGateOptions = {
    now?: () => number;
    itemHourlyLimit?: number;
    itemDailyLimit?: number;
    traitHourlyLimit?: number;
    traitDailyLimit?: number;
    exemptFirstItemBidDailyLimit?: number;
};

export type OfferPolicyGateSeedCancellation = {
    collectionAddress: string;
    tokenId: string;
    priceWei: string;
    completedAt: string;
};

export type OfferPolicyGateSeedDeferral = {
    collectionAddress: string;
    tokenId: string | null;
    targetKind: "token" | "collection" | "competitive_trait";
    hasTraits: boolean;
    deferral: TradingBiddingJobPolicyDeferral;
};

export type OfferPolicyGateSeedData = {
    recentItemCancellations: OfferPolicyGateSeedCancellation[];
    activeJobDeferrals: OfferPolicyGateSeedDeferral[];
};

export type OfferPolicyGateCheckResult =
    | { allowed: true }
    | { allowed: false; deferral: TradingBiddingJobPolicyDeferral };

// Tracks OpenSea offer-creation policy windows (repost cooldowns, per-scope rate limits,
// exempt-first-bid pacing, offer credits, and active-order caps) without blocking cancellations.
export class OfferPolicyGate {
    private readonly now: () => number;
    private readonly itemHourlyLimit: number;
    private readonly itemDailyLimit: number;
    private readonly traitHourlyLimit: number;
    private readonly traitDailyLimit: number;
    private readonly exemptFirstItemBidDailyLimit: number;

    private readonly repostCooldowns = new Map<string, RepostCooldownEntry>();
    private readonly lastItemPlacementAtMs = new Map<string, number>();
    private readonly placementTimestamps: Record<"item" | "trait", number[]> = {
        item: [],
        trait: [],
    };
    private exemptFirstItemBidTimestamps: number[] = [];
    private readonly scopeRateLimitUntilMs: Record<PolicyScope, number> = {
        item: 0,
        trait: 0,
        collection: 0,
    };
    private creditsExhaustedUntilMs = 0;
    private creditsConsecutiveHits = 0;
    private maxActiveOrdersUntilMs = 0;

    constructor(options: OfferPolicyGateOptions = {}) {
        this.now = options.now ?? Date.now;
        this.itemHourlyLimit =
            options.itemHourlyLimit ??
            DEFAULT_OFFER_POLICY_GATE_LIMITS.itemHourlyLimit;
        this.itemDailyLimit =
            options.itemDailyLimit ??
            DEFAULT_OFFER_POLICY_GATE_LIMITS.itemDailyLimit;
        this.traitHourlyLimit =
            options.traitHourlyLimit ??
            DEFAULT_OFFER_POLICY_GATE_LIMITS.traitHourlyLimit;
        this.traitDailyLimit =
            options.traitDailyLimit ??
            DEFAULT_OFFER_POLICY_GATE_LIMITS.traitDailyLimit;
        this.exemptFirstItemBidDailyLimit =
            options.exemptFirstItemBidDailyLimit ??
            DEFAULT_OFFER_POLICY_GATE_LIMITS.exemptFirstItemBidDailyLimit;
    }

    public seedFromPersistedState(seed: OfferPolicyGateSeedData): void {
        const nowMs = this.now();
        for (const item of seed.recentItemCancellations) {
            const completedAtMs = Date.parse(item.completedAt);
            if (!Number.isFinite(completedAtMs)) {
                continue;
            }
            const untilMs = completedAtMs + OPEN_SEA_REPOST_COOLDOWN_MS;
            if (untilMs <= nowMs) {
                continue;
            }
            const priceWei = parsePositiveBigInt(item.priceWei);
            if (priceWei === null) {
                continue;
            }
            this.setRepostCooldown(
                makeTokenTargetKey(item.collectionAddress, item.tokenId),
                { cancelledPriceWei: priceWei, untilMs },
            );
        }

        for (const entry of seed.activeJobDeferrals) {
            const untilMs = Date.parse(entry.deferral.until);
            if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
                continue;
            }
            const { reason, blockedPriceWei } = entry.deferral;
            if (
                reason ===
                    TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown &&
                entry.targetKind === "token" &&
                entry.tokenId
            ) {
                const parsedPrice = parsePositiveBigInt(blockedPriceWei);
                if (parsedPrice !== null) {
                    this.setRepostCooldown(
                        makeTokenTargetKey(
                            entry.collectionAddress,
                            entry.tokenId,
                        ),
                        { cancelledPriceWei: parsedPrice, untilMs },
                    );
                }
            } else if (
                reason ===
                TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted
            ) {
                this.creditsExhaustedUntilMs = Math.max(
                    this.creditsExhaustedUntilMs,
                    untilMs,
                );
            } else if (
                reason ===
                TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders
            ) {
                this.maxActiveOrdersUntilMs = Math.max(
                    this.maxActiveOrdersUntilMs,
                    untilMs,
                );
            } else if (
                reason === TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited
            ) {
                const scope: PolicyScope =
                    entry.targetKind === "token"
                        ? "item"
                        : entry.targetKind === "competitive_trait" ||
                            entry.hasTraits
                          ? "trait"
                          : "collection";
                this.scopeRateLimitUntilMs[scope] = Math.max(
                    this.scopeRateLimitUntilMs[scope],
                    untilMs,
                );
            }
        }
    }

    public checkPlacement(params: {
        job: BidderJob;
        desiredPriceWei: bigint;
        isFirstItemBidOverCollection?: boolean;
        isRateLimitExempt?: boolean;
    }): OfferPolicyGateCheckResult {
        const nowMs = this.now();

        if (this.creditsExhaustedUntilMs > nowMs) {
            return {
                allowed: false,
                deferral: {
                    reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted,
                    until: new Date(this.creditsExhaustedUntilMs).toISOString(),
                    blockedPriceWei: null,
                },
            };
        }

        if (this.maxActiveOrdersUntilMs > nowMs) {
            return {
                allowed: false,
                deferral: {
                    reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders,
                    until: new Date(this.maxActiveOrdersUntilMs).toISOString(),
                    blockedPriceWei: null,
                },
            };
        }

        const scope = resolvePolicyScope(params.job);
        let qualifiesForExemptFirstItemBid = false;
        if (
            scope === "item" &&
            params.job.target.type === BIDDER_TARGET_TYPE.Token
        ) {
            const targetKey = makeTokenTargetKey(
                params.job.collectionAddress,
                params.job.target.tokenId,
            );
            const cooldown = this.repostCooldowns.get(targetKey);
            if (cooldown) {
                if (cooldown.untilMs <= nowMs) {
                    this.repostCooldowns.delete(targetKey);
                } else if (
                    isWithinOpenSeaRepostCooldownBand(
                        params.desiredPriceWei,
                        cooldown.cancelledPriceWei,
                    )
                ) {
                    return {
                        allowed: false,
                        deferral: {
                            reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                            until: new Date(cooldown.untilMs).toISOString(),
                            blockedPriceWei:
                                cooldown.cancelledPriceWei.toString(),
                        },
                    };
                }
            }

            if (params.isFirstItemBidOverCollection) {
                const lastPlacedAt = this.lastItemPlacementAtMs.get(targetKey);
                const withinRepeatWindow =
                    lastPlacedAt !== undefined &&
                    lastPlacedAt + EXEMPT_FIRST_ITEM_BID_PACING_MS > nowMs;
                if (lastPlacedAt !== undefined && !withinRepeatWindow) {
                    this.lastItemPlacementAtMs.delete(targetKey);
                }

                // Per OpenSea Dec 11 rules, a second first-item bid on the same NFT within 60s
                // is NOT rejected; it simply counts toward standard 1k/h + 5k/d item limits.
                if (!withinRepeatWindow) {
                    qualifiesForExemptFirstItemBid = true;
                    const exemptUntilMs =
                        this.checkExemptFirstItemBidDailyLimit(nowMs);
                    if (exemptUntilMs !== null) {
                        return {
                            allowed: false,
                            deferral: {
                                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
                                until: new Date(exemptUntilMs).toISOString(),
                                blockedPriceWei: null,
                            },
                        };
                    }
                }
            }
        }

        if (this.scopeRateLimitUntilMs[scope] > nowMs) {
            return {
                allowed: false,
                deferral: {
                    reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
                    until: new Date(
                        this.scopeRateLimitUntilMs[scope],
                    ).toISOString(),
                    blockedPriceWei: null,
                },
            };
        }

        // Collection-wide offers, >=1% real outbids, and Dec 11 first item bids outside the 60s repeat window
        // are exempt from the standard 1k/h + 5k/d bucket.
        const isExemptStandardLimit =
            qualifiesForExemptFirstItemBid ||
            (params.isRateLimitExempt === true &&
                !params.isFirstItemBidOverCollection);
        const countsTowardStandardRateLimit =
            (scope === "item" || scope === "trait") && !isExemptStandardLimit;
        if (countsTowardStandardRateLimit) {
            const limitUntilMs = this.checkRollingRateLimits(scope, nowMs);
            if (limitUntilMs !== null) {
                return {
                    allowed: false,
                    deferral: {
                        reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
                        until: new Date(limitUntilMs).toISOString(),
                        blockedPriceWei: null,
                    },
                };
            }
        }

        return { allowed: true };
    }

    public recordPlacementSuccess(params: {
        job: BidderJob;
        isFirstItemBidOverCollection?: boolean;
        isRateLimitExempt?: boolean;
    }): void {
        const nowMs = this.now();
        this.creditsConsecutiveHits = 0;
        this.creditsExhaustedUntilMs = 0;

        const scope = resolvePolicyScope(params.job);
        const targetKey =
            params.job.target.type === BIDDER_TARGET_TYPE.Token
                ? makeTokenTargetKey(
                      params.job.collectionAddress,
                      params.job.target.tokenId,
                  )
                : null;
        const lastPlacedAt =
            targetKey !== null
                ? this.lastItemPlacementAtMs.get(targetKey)
                : undefined;
        const withinFirstBidRepeatWindow =
            lastPlacedAt !== undefined &&
            lastPlacedAt + EXEMPT_FIRST_ITEM_BID_PACING_MS > nowMs;
        const qualifiesForExemptFirstItemBid =
            scope === "item" &&
            params.isFirstItemBidOverCollection === true &&
            !withinFirstBidRepeatWindow;
        const isExemptStandardLimit =
            qualifiesForExemptFirstItemBid ||
            (params.isRateLimitExempt === true &&
                !params.isFirstItemBidOverCollection);

        if (qualifiesForExemptFirstItemBid) {
            this.pruneExemptFirstItemBidTimestamps(nowMs);
            this.exemptFirstItemBidTimestamps.push(nowMs);
        } else if (
            (scope === "item" || scope === "trait") &&
            !isExemptStandardLimit
        ) {
            this.pruneTimestamps(scope, nowMs);
            this.placementTimestamps[scope].push(nowMs);
        }
        if (targetKey !== null) {
            this.setBoundedMapEntry(
                this.lastItemPlacementAtMs,
                targetKey,
                nowMs,
            );
        }
    }

    public recordOrderCancelled(params: {
        job: BidderJob;
        cancelledPriceWei: bigint;
        hasStrictlyHigherLiveOwnOffer?: boolean;
    }): void {
        this.recordTargetOrderCancelled({
            targetKind:
                params.job.target.type === BIDDER_TARGET_TYPE.Token
                    ? TRADING_JOB_TARGET_KIND.Token
                    : params.job.target.type ===
                        BIDDER_TARGET_TYPE.CompetitiveTrait
                      ? TRADING_JOB_TARGET_KIND.CompetitiveTrait
                      : TRADING_JOB_TARGET_KIND.Collection,
            collectionAddress: params.job.collectionAddress,
            tokenId:
                params.job.target.type === BIDDER_TARGET_TYPE.Token
                    ? params.job.target.tokenId
                    : null,
            cancelledPriceWei: params.cancelledPriceWei,
            hasStrictlyHigherLiveOwnOffer: params.hasStrictlyHigherLiveOwnOffer,
        });
    }

    public recordTargetOrderCancelled(params: {
        targetKind: TradingJobTargetKind;
        collectionAddress: string;
        tokenId: string | null;
        cancelledPriceWei: bigint;
        hasStrictlyHigherLiveOwnOffer?: boolean;
    }): void {
        const nowMs = this.now();
        // Cancelling an order immediately frees a wallet active-order slot.
        this.maxActiveOrdersUntilMs = 0;

        // OpenSea exempts cancelling an item offer while holding a strictly higher live own offer.
        if (params.hasStrictlyHigherLiveOwnOffer) {
            return;
        }

        if (
            params.targetKind === TRADING_JOB_TARGET_KIND.Token &&
            params.tokenId &&
            params.cancelledPriceWei > 0n
        ) {
            this.setRepostCooldown(
                makeTokenTargetKey(params.collectionAddress, params.tokenId),
                {
                    cancelledPriceWei: params.cancelledPriceWei,
                    untilMs: nowMs + OPEN_SEA_REPOST_COOLDOWN_MS,
                },
            );
        }
    }

    public recordPlacementRejection(params: {
        job: BidderJob;
        amountWei: bigint;
        error: unknown;
    }): TradingBiddingJobPolicyDeferral | null {
        const nowMs = this.now();
        const classified = classifyOpenSeaError(params.error);
        const retryAfterMs =
            classified.retryAfterSeconds !== null
                ? classified.retryAfterSeconds * 1000
                : null;

        if (
            classified.category === OPEN_SEA_ERROR_CATEGORY.ItemRepostCooldown
        ) {
            const untilMs = nowMs + OPEN_SEA_REPOST_COOLDOWN_MS;
            if (params.job.target.type === BIDDER_TARGET_TYPE.Token) {
                this.setRepostCooldown(
                    makeTokenTargetKey(
                        params.job.collectionAddress,
                        params.job.target.tokenId,
                    ),
                    { cancelledPriceWei: params.amountWei, untilMs },
                );
            }
            return {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                until: new Date(untilMs).toISOString(),
                blockedPriceWei: params.amountWei.toString(),
            };
        }

        if (
            classified.category === OPEN_SEA_ERROR_CATEGORY.ItemRateLimited ||
            classified.category === OPEN_SEA_ERROR_CATEGORY.TraitRateLimited ||
            classified.category === OPEN_SEA_ERROR_CATEGORY.RateLimited
        ) {
            const scope: PolicyScope =
                classified.category === OPEN_SEA_ERROR_CATEGORY.ItemRateLimited
                    ? "item"
                    : classified.category ===
                        OPEN_SEA_ERROR_CATEGORY.TraitRateLimited
                      ? "trait"
                      : resolvePolicyScope(params.job);
            const untilMs = Math.max(
                this.scopeRateLimitUntilMs[scope],
                nowMs + (retryAfterMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS),
            );
            this.scopeRateLimitUntilMs[scope] = untilMs;
            return {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
                until: new Date(untilMs).toISOString(),
                blockedPriceWei: null,
            };
        }

        if (classified.category === OPEN_SEA_ERROR_CATEGORY.CreditsExhausted) {
            this.creditsConsecutiveHits += 1;
            const exponentialBackoffMs = Math.min(
                CREDITS_EXHAUSTED_MAX_BACKOFF_MS,
                CREDITS_EXHAUSTED_BASE_BACKOFF_MS *
                    2 ** Math.min(10, this.creditsConsecutiveHits - 1),
            );
            const untilMs = Math.max(
                this.creditsExhaustedUntilMs,
                nowMs + Math.max(retryAfterMs ?? 0, exponentialBackoffMs),
            );
            this.creditsExhaustedUntilMs = untilMs;
            return {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted,
                until: new Date(untilMs).toISOString(),
                blockedPriceWei: null,
            };
        }

        if (
            classified.category ===
            OPEN_SEA_ERROR_CATEGORY.MaxActiveOrdersReached
        ) {
            const untilMs = Math.max(
                this.maxActiveOrdersUntilMs,
                nowMs + (retryAfterMs ?? DEFAULT_MAX_ACTIVE_ORDERS_BACKOFF_MS),
            );
            this.maxActiveOrdersUntilMs = untilMs;
            return {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders,
                until: new Date(untilMs).toISOString(),
                blockedPriceWei: null,
            };
        }

        return null;
    }

    private checkRollingRateLimits(
        scope: "item" | "trait",
        nowMs: number,
    ): number | null {
        const timestamps = this.pruneTimestamps(scope, nowMs);
        const hourlyLimit =
            scope === "item" ? this.itemHourlyLimit : this.traitHourlyLimit;
        const dailyLimit =
            scope === "item" ? this.itemDailyLimit : this.traitDailyLimit;

        if (timestamps.length >= dailyLimit) {
            const oldestDaily = timestamps[timestamps.length - dailyLimit]!;
            return oldestDaily + TWENTY_FOUR_HOURS_MS;
        }

        const oneHourCutoff = nowMs - ONE_HOUR_MS;
        const recentHourly = timestamps.filter((ts) => ts > oneHourCutoff);
        if (recentHourly.length >= hourlyLimit) {
            const oldestHourly =
                recentHourly[recentHourly.length - hourlyLimit]!;
            return oldestHourly + ONE_HOUR_MS;
        }

        return null;
    }

    private pruneTimestamps(scope: "item" | "trait", nowMs: number): number[] {
        const cutoff = nowMs - TWENTY_FOUR_HOURS_MS;
        const retained = this.placementTimestamps[scope].filter(
            (ts) => ts > cutoff,
        );
        this.placementTimestamps[scope] = retained;
        return retained;
    }

    private checkExemptFirstItemBidDailyLimit(nowMs: number): number | null {
        const timestamps = this.pruneExemptFirstItemBidTimestamps(nowMs);
        if (timestamps.length >= this.exemptFirstItemBidDailyLimit) {
            const oldest =
                timestamps[
                    timestamps.length - this.exemptFirstItemBidDailyLimit
                ]!;
            return oldest + TWENTY_FOUR_HOURS_MS;
        }
        return null;
    }

    private pruneExemptFirstItemBidTimestamps(nowMs: number): number[] {
        const cutoff = nowMs - TWENTY_FOUR_HOURS_MS;
        this.exemptFirstItemBidTimestamps =
            this.exemptFirstItemBidTimestamps.filter((ts) => ts > cutoff);
        return this.exemptFirstItemBidTimestamps;
    }

    private setRepostCooldown(
        targetKey: string,
        entry: RepostCooldownEntry,
    ): void {
        const existing = this.repostCooldowns.get(targetKey);
        if (existing && existing.untilMs > entry.untilMs) {
            return;
        }
        this.setBoundedMapEntry(this.repostCooldowns, targetKey, entry);
    }

    private setBoundedMapEntry<T>(
        map: Map<string, T>,
        key: string,
        value: T,
    ): void {
        if (map.has(key)) {
            map.delete(key);
        } else if (map.size >= MAX_TRACKED_TARGETS) {
            const oldestKey = map.keys().next().value;
            if (oldestKey !== undefined) {
                map.delete(oldestKey);
            }
        }
        map.set(key, value);
    }
}

function resolvePolicyScope(job: BidderJob): PolicyScope {
    if (job.target.type === BIDDER_TARGET_TYPE.Token) {
        return "item";
    }
    if (job.target.type === BIDDER_TARGET_TYPE.CompetitiveTrait) {
        return "trait";
    }
    return (job.target.traits?.length ?? 0) > 0 ? "trait" : "collection";
}

function makeTokenTargetKey(
    collectionAddress: string,
    tokenId: string,
): string {
    return `${collectionAddress.toLowerCase()}:${tokenId}`;
}

function parsePositiveBigInt(value: string | null | undefined): bigint | null {
    if (!value) {
        return null;
    }
    try {
        const parsed = BigInt(value);
        return parsed > 0n ? parsed : null;
    } catch {
        return null;
    }
}
