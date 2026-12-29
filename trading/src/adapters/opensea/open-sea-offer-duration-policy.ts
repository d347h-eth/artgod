import { OPEN_SEA_OFFER_DURATION_BOUNDS } from "@artgod/shared/config/bidding";
import {
    OPEN_SEA_ERROR_CATEGORY,
    type OpenSeaErrorCategory,
} from "@artgod/shared/trading/open-sea-error-codes";
import {
    BIDDING_LOG_COMPONENT,
    createBiddingComponentLogger,
    toErrorLogFields,
} from "../../utils/bidding-log.js";
import { observeBestEffort } from "../../utils/observe-best-effort.js";
import type { OpenSeaOrderDurationLimits } from "./open-sea-client.js";

export const OPEN_SEA_OFFER_DURATION_ORDER_TYPE = {
    ItemOffer: "item_offer",
    CollectionOffer: "collection_offer",
    TraitOffer: "trait_offer",
} as const;

export type OpenSeaOfferDurationOrderType =
    (typeof OPEN_SEA_OFFER_DURATION_ORDER_TYPE)[keyof typeof OPEN_SEA_OFFER_DURATION_ORDER_TYPE];

export const OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME = {
    SyncUpdated: "sync_updated",
    SyncUnchanged: "sync_unchanged",
    SyncFailed: "sync_failed",
    SyncInvalid: "sync_invalid",
    ReactiveAdjusted: "reactive_adjusted",
    ReactiveUnchanged: "reactive_unchanged",
} as const;

export type OpenSeaOfferDurationEventOutcome =
    (typeof OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME)[keyof typeof OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME];

export interface OpenSeaOfferDurationObservabilityPort {
    onOfferDurationEffective?(input: {
        orderType: OpenSeaOfferDurationOrderType;
        effectiveSeconds: number;
    }): void;
    onOfferDurationEvent?(input: {
        orderType: OpenSeaOfferDurationOrderType;
        outcome: OpenSeaOfferDurationEventOutcome;
    }): void;
}

const ALL_OFFER_DURATION_ORDER_TYPES: readonly OpenSeaOfferDurationOrderType[] =
    [
        OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
        OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer,
        OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer,
    ];

export const DEFAULT_DURATION_LIMITS_SYNC_INTERVAL_MS = 60 * 60 * 1000;
const REACTIVE_REFRESH_COOLDOWN_MS = 60 * 1000;
const REACTIVE_TOO_DISTANT_STEP_SECONDS = 3600;

export type OpenSeaDurationLimitsFetcher = (
    orderType: OpenSeaOfferDurationOrderType,
) => Promise<OpenSeaOrderDurationLimits>;

export type OpenSeaOfferDurationPolicyConfig = {
    itemOfferExpirationSeconds: number;
    collectionTraitOfferExpirationSeconds: number;
    now?: () => number;
    observability?: OpenSeaOfferDurationObservabilityPort;
};

type ScopeDurationState = {
    configuredSeconds: number;
    liveMinSeconds: number;
    liveMaxSeconds: number;
    signingBufferSeconds: number;
    reactiveMinFloorSeconds: number;
    reactiveMaxCapSeconds: number;
    lastReactiveSyncAtMs: number;
};

export type OpenSeaOfferDurationScopeSnapshot = {
    configuredSeconds: number;
    liveMinSeconds: number;
    liveMaxSeconds: number;
    effectiveSeconds: number;
};

const log = createBiddingComponentLogger(
    BIDDING_LOG_COMPONENT.OpenSeaBiddingService,
);

// Combines static config, periodic OpenSea duration_limits sync, and reactive TOO_SOON/TOO_DISTANT adjustments.
export class OpenSeaOfferDurationPolicy {
    private readonly now: () => number;
    private readonly observability?: OpenSeaOfferDurationObservabilityPort;
    private readonly scopes: Record<
        OpenSeaOfferDurationOrderType,
        ScopeDurationState
    >;

    constructor(config: OpenSeaOfferDurationPolicyConfig) {
        this.now = config.now ?? Date.now;
        this.observability = config.observability;
        this.scopes = {
            [OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer]: {
                configuredSeconds: config.itemOfferExpirationSeconds,
                liveMinSeconds: OPEN_SEA_OFFER_DURATION_BOUNDS.ItemMinSeconds,
                liveMaxSeconds: OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds,
                signingBufferSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.ItemSigningBufferSeconds,
                reactiveMinFloorSeconds: 0,
                reactiveMaxCapSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds,
                lastReactiveSyncAtMs: 0,
            },
            [OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer]: {
                configuredSeconds: config.collectionTraitOfferExpirationSeconds,
                liveMinSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.CollectionTraitMinSeconds,
                liveMaxSeconds: OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds,
                signingBufferSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.CollectionTraitSigningBufferSeconds,
                reactiveMinFloorSeconds: 0,
                reactiveMaxCapSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds,
                lastReactiveSyncAtMs: 0,
            },
            [OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer]: {
                configuredSeconds: config.collectionTraitOfferExpirationSeconds,
                liveMinSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.CollectionTraitMinSeconds,
                liveMaxSeconds: OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds,
                signingBufferSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.CollectionTraitSigningBufferSeconds,
                reactiveMinFloorSeconds: 0,
                reactiveMaxCapSeconds:
                    OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds,
                lastReactiveSyncAtMs: 0,
            },
        };
        for (const orderType of ALL_OFFER_DURATION_ORDER_TYPES) {
            this.observeEffectiveDuration(orderType);
        }
    }

    public resolveEffectiveDurationSeconds(
        orderType: OpenSeaOfferDurationOrderType,
    ): number {
        const state = this.scopes[orderType];
        const minAllowed = Math.max(
            state.liveMinSeconds + state.signingBufferSeconds,
            state.reactiveMinFloorSeconds,
        );
        const liveCeiling = Math.max(
            state.liveMinSeconds,
            state.liveMaxSeconds -
                OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSafetyMarginSeconds,
        );
        const maxAllowed = Math.max(
            minAllowed,
            Math.min(liveCeiling, state.reactiveMaxCapSeconds),
        );
        return Math.min(
            maxAllowed,
            Math.max(minAllowed, Math.floor(state.configuredSeconds)),
        );
    }

    public snapshot(): Record<
        OpenSeaOfferDurationOrderType,
        OpenSeaOfferDurationScopeSnapshot
    > {
        return {
            [OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer]: this.scopeSnapshot(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            ),
            [OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer]:
                this.scopeSnapshot(
                    OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer,
                ),
            [OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer]: this.scopeSnapshot(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer,
            ),
        };
    }

    public async syncFromOpenSea(
        fetcher: OpenSeaDurationLimitsFetcher,
        orderTypes: readonly OpenSeaOfferDurationOrderType[] = ALL_OFFER_DURATION_ORDER_TYPES,
    ): Promise<void> {
        for (const orderType of orderTypes) {
            try {
                const limits = await fetcher(orderType);
                this.applyLiveLimits(orderType, limits);
            } catch (error) {
                this.observeEvent(
                    orderType,
                    OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncFailed,
                );
                log.warn(
                    "durationLimitsSyncFailed",
                    "Failed to refresh OpenSea offer duration limits; keeping active bounds",
                    {
                        orderType,
                        ...toErrorLogFields(error),
                    },
                );
            }
        }
    }

    public startPeriodicSync(
        fetcher: OpenSeaDurationLimitsFetcher,
        intervalMs: number = DEFAULT_DURATION_LIMITS_SYNC_INTERVAL_MS,
    ): () => void {
        let inFlight = false;
        const timer = setInterval(() => {
            if (inFlight) return;
            inFlight = true;
            void this.syncFromOpenSea(fetcher).finally(() => {
                inFlight = false;
            });
        }, intervalMs);
        timer.unref?.();
        return () => {
            clearInterval(timer);
        };
    }

    // Adjusts in-memory duration bounds reactively after an OpenSea TOO_SOON/TOO_DISTANT error.
    // Returns true when bounds changed and one immediate placement retry is warranted.
    public async handleDurationRejection(params: {
        orderType: OpenSeaOfferDurationOrderType;
        category: OpenSeaErrorCategory;
        attemptedDurationSeconds: number;
        fetcher?: OpenSeaDurationLimitsFetcher;
    }): Promise<boolean> {
        const { orderType, category, attemptedDurationSeconds, fetcher } =
            params;
        if (
            category !== OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon &&
            category !== OPEN_SEA_ERROR_CATEGORY.ExpirationTooDistant
        ) {
            return false;
        }

        const state = this.scopes[orderType];
        const previousEffective =
            this.resolveEffectiveDurationSeconds(orderType);
        const nowMs = this.now();
        if (
            fetcher &&
            nowMs - state.lastReactiveSyncAtMs >= REACTIVE_REFRESH_COOLDOWN_MS
        ) {
            state.lastReactiveSyncAtMs = nowMs;
            await this.syncFromOpenSea(fetcher, [orderType]);
        }

        if (category === OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon) {
            const liveCeiling = Math.max(
                state.liveMinSeconds,
                state.liveMaxSeconds -
                    OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSafetyMarginSeconds,
            );
            const bumpedFloor = Math.min(
                liveCeiling,
                Math.max(
                    state.reactiveMinFloorSeconds,
                    attemptedDurationSeconds + state.signingBufferSeconds,
                ),
            );
            state.reactiveMinFloorSeconds = bumpedFloor;
        } else {
            const minAllowed = Math.max(
                state.liveMinSeconds + state.signingBufferSeconds,
                state.reactiveMinFloorSeconds,
            );
            const loweredCap = Math.max(
                minAllowed,
                Math.min(
                    state.reactiveMaxCapSeconds,
                    attemptedDurationSeconds -
                        REACTIVE_TOO_DISTANT_STEP_SECONDS,
                ),
            );
            state.reactiveMaxCapSeconds = loweredCap;
        }

        const nextEffective = this.resolveEffectiveDurationSeconds(orderType);
        this.observeEffectiveDuration(orderType);
        const changed = nextEffective !== attemptedDurationSeconds;
        this.observeEvent(
            orderType,
            changed
                ? OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.ReactiveAdjusted
                : OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.ReactiveUnchanged,
        );
        log.warn(
            "offerDurationReactivelyAdjusted",
            "Adjusted OpenSea offer duration after API duration rejection",
            {
                orderType,
                category,
                attemptedDurationSeconds,
                previousEffectiveSeconds: previousEffective,
                nextEffectiveSeconds: nextEffective,
                liveMinSeconds: state.liveMinSeconds,
                liveMaxSeconds: state.liveMaxSeconds,
            },
        );
        return changed;
    }

    private applyLiveLimits(
        orderType: OpenSeaOfferDurationOrderType,
        limits: OpenSeaOrderDurationLimits,
    ): void {
        const state = this.scopes[orderType];
        const minSeconds = limits.minDurationSeconds;
        const maxSeconds = limits.maxDurationSeconds;
        const staticMin =
            orderType === OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer
                ? OPEN_SEA_OFFER_DURATION_BOUNDS.ItemMinSeconds
                : OPEN_SEA_OFFER_DURATION_BOUNDS.CollectionTraitMinSeconds;
        // Retain the last usable interval. Raising the minimum to the static
        // maximum could otherwise extend even a short offer by its signing buffer.
        if (
            !Number.isSafeInteger(minSeconds) ||
            !Number.isSafeInteger(maxSeconds) ||
            minSeconds < staticMin ||
            maxSeconds > OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds ||
            minSeconds + state.signingBufferSeconds >
                maxSeconds -
                    OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSafetyMarginSeconds
        ) {
            this.observeEvent(
                orderType,
                OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncInvalid,
            );
            log.warn(
                "durationLimitsInvalid",
                "Ignored malformed OpenSea duration limits response",
                {
                    orderType,
                    minDurationSeconds: limits.minDurationSeconds,
                    maxDurationSeconds: limits.maxDurationSeconds,
                },
            );
            return;
        }

        const previousMin = state.liveMinSeconds;
        const previousMax = state.liveMaxSeconds;
        const previousEffective =
            this.resolveEffectiveDurationSeconds(orderType);

        state.liveMinSeconds = minSeconds;
        state.liveMaxSeconds = maxSeconds;
        // Reset reactive bounds when live limits catch up beyond them.
        if (
            state.reactiveMinFloorSeconds > 0 &&
            state.liveMinSeconds + state.signingBufferSeconds >=
                state.reactiveMinFloorSeconds
        ) {
            state.reactiveMinFloorSeconds = 0;
        }
        if (
            state.liveMaxSeconds -
                OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSafetyMarginSeconds <=
            state.reactiveMaxCapSeconds
        ) {
            state.reactiveMaxCapSeconds = state.liveMaxSeconds;
        }

        const nextEffective = this.resolveEffectiveDurationSeconds(orderType);
        this.observeEffectiveDuration(orderType);
        if (
            previousMin !== state.liveMinSeconds ||
            previousMax !== state.liveMaxSeconds ||
            previousEffective !== nextEffective
        ) {
            this.observeEvent(
                orderType,
                OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncUpdated,
            );
            log.info(
                "durationLimitsUpdated",
                "Updated live OpenSea offer duration limits",
                {
                    orderType,
                    previousMinSeconds: previousMin,
                    previousMaxSeconds: previousMax,
                    liveMinSeconds: state.liveMinSeconds,
                    liveMaxSeconds: state.liveMaxSeconds,
                    configuredSeconds: state.configuredSeconds,
                    effectiveSeconds: nextEffective,
                },
            );
        } else {
            this.observeEvent(
                orderType,
                OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncUnchanged,
            );
        }
    }

    private observeEffectiveDuration(
        orderType: OpenSeaOfferDurationOrderType,
    ): void {
        const effectiveSeconds =
            this.resolveEffectiveDurationSeconds(orderType);
        observeBestEffort(() =>
            this.observability?.onOfferDurationEffective?.({
                orderType,
                effectiveSeconds,
            }),
        );
    }

    private observeEvent(
        orderType: OpenSeaOfferDurationOrderType,
        outcome: OpenSeaOfferDurationEventOutcome,
    ): void {
        observeBestEffort(() =>
            this.observability?.onOfferDurationEvent?.({
                orderType,
                outcome,
            }),
        );
    }

    private scopeSnapshot(
        orderType: OpenSeaOfferDurationOrderType,
    ): OpenSeaOfferDurationScopeSnapshot {
        const state = this.scopes[orderType];
        return {
            configuredSeconds: state.configuredSeconds,
            liveMinSeconds: state.liveMinSeconds,
            liveMaxSeconds: state.liveMaxSeconds,
            effectiveSeconds: this.resolveEffectiveDurationSeconds(orderType),
        };
    }
}
