export const TRADING_BOT_KIND = {
    Bidding: "bidding",
    Sniping: "sniping",
} as const;

export type TradingBotKind =
    (typeof TRADING_BOT_KIND)[keyof typeof TRADING_BOT_KIND];

export const TRADING_BOT_RUNTIME_STATE = {
    Bootstrapping: "bootstrapping",
    Running: "running",
    Stopped: "stopped",
    Error: "error",
} as const;

export type TradingBotRuntimeState =
    (typeof TRADING_BOT_RUNTIME_STATE)[keyof typeof TRADING_BOT_RUNTIME_STATE];

// Names the user-facing lifecycle derived from a bot's persisted heartbeat state.
export const TRADING_BOT_LIFECYCLE_STATUS = {
    Starting: "starting",
    Active: "active",
    Inactive: "inactive",
} as const;

export type TradingBotLifecycleStatus =
    (typeof TRADING_BOT_LIFECYCLE_STATUS)[keyof typeof TRADING_BOT_LIFECYCLE_STATUS];

// Names the Userland-readable relationship between one collection and the current bidding process authority.
export const TRADING_BIDDING_AUTHORIZATION_STATUS = {
    Included: "included",
    NotIncluded: "not_included",
    UpdateRequired: "update_required",
    Inactive: "inactive",
    Unavailable: "unavailable",
} as const;

export type TradingBiddingAuthorizationStatus =
    (typeof TRADING_BIDDING_AUTHORIZATION_STATUS)[keyof typeof TRADING_BIDDING_AUTHORIZATION_STATUS];

// Carries the current process authorization status and exact approved offer limits for one collection.
export type TradingBiddingAuthorization = {
    status: TradingBiddingAuthorizationStatus;
    maxUnitBidWei: string | null;
    maxQuantity: number | null;
};

export const TRADING_JOB_STATUS = {
    Enabled: "enabled",
    Paused: "paused",
    Archived: "archived",
} as const;

export type TradingJobStatus =
    (typeof TRADING_JOB_STATUS)[keyof typeof TRADING_JOB_STATUS];

export const TRADING_JOB_TARGET_KIND = {
    Token: "token",
    Collection: "collection",
    CompetitiveTrait: "competitive_trait",
} as const;

export type TradingJobTargetKind =
    (typeof TRADING_JOB_TARGET_KIND)[keyof typeof TRADING_JOB_TARGET_KIND];

export const TRADING_JOB_COMMAND_KIND = {
    JobCreated: "job_created",
    JobUpdated: "job_updated",
    JobPaused: "job_paused",
    JobArchived: "job_archived",
    CancelActiveOffer: "cancel_active_offer",
} as const;

export type TradingJobCommandKind =
    (typeof TRADING_JOB_COMMAND_KIND)[keyof typeof TRADING_JOB_COMMAND_KIND];

export const TRADING_JOB_COMMAND_STATUS = {
    Pending: "pending",
    Processing: "processing",
    Completed: "completed",
    FailedRetry: "failed_retry",
    FailedTerminal: "failed_terminal",
} as const;

export type TradingJobCommandStatus =
    (typeof TRADING_JOB_COMMAND_STATUS)[keyof typeof TRADING_JOB_COMMAND_STATUS];

export const TRADING_JOB_SIGNAL_KIND = {
    BiddingJobsChanged: "bidding_jobs_changed",
} as const;

export type TradingJobSignalKind =
    (typeof TRADING_JOB_SIGNAL_KIND)[keyof typeof TRADING_JOB_SIGNAL_KIND];

export const TRADING_JOB_SIGNAL_STREAM_SUFFIX = "trading-signals";

export const TRADING_JOB_SIGNAL_SUBJECT = {
    BiddingJobsChanged: "trading.bidding.jobs.changed",
} as const;

export type TradingBiddingJobsChangedSignal = {
    kind: typeof TRADING_JOB_SIGNAL_KIND.BiddingJobsChanged;
    commandIds: number[];
    jobIds: string[];
    publishedAt: string;
};

// Names the transport shapes accepted by the batch token bidding mutation.
export const TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND = {
    TokenIds: "token_ids",
    TokenBrowserFilter: "filter",
    TokenOfferFilter: "token_offer_filter",
} as const;

export type TradingBatchTokenBiddingJobSelectionKind =
    (typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND)[keyof typeof TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND];

// Builds the shared JetStream stream name for trading command wake-up signals.
export function tradingJobSignalStreamName(streamPrefix: string): string {
    return `${streamPrefix}-${TRADING_JOB_SIGNAL_STREAM_SUFFIX}`;
}

// Builds the shared subject for bidding job command wake-up signals.
export function tradingBiddingJobsChangedSubject(streamPrefix: string): string {
    return `${streamPrefix}.${TRADING_JOB_SIGNAL_SUBJECT.BiddingJobsChanged}`;
}

export type TradingTraitCriterion = {
    type: string;
    value: string;
};

// Observed marketplace offers may constrain a numeric interval as well as exact values.
// Declared bidding jobs continue to use TradingTraitCriterion exact targets.
export type TradingNumericTraitRange = {
    type: string;
    min: number;
    max: number;
    value?: never;
};

export type TradingBiddingTraitCriterion =
    | TradingTraitCriterion
    | TradingNumericTraitRange;

export function isTradingNumericTraitRange(
    criterion: TradingBiddingTraitCriterion,
): criterion is TradingNumericTraitRange {
    return criterion.value === undefined;
}

// Competition-only selector: an omitted value includes all standalone bids for
// that trait key. It never changes the criteria sent to the marketplace.
export type TradingTraitCompetitionSelector = {
    type: string;
    value?: string;
};

// A job references a specific immutable inventory version, never a mutable preset.
export type TradingCompetitionPresetVersion = {
    versionId: string;
    presetId: string;
    revision: number;
    // An omitted source value applies the preset to any exact value of that key.
    // This pattern never becomes the declared marketplace offer target.
    targetTraits: TradingTraitCompetitionSelector[];
    extraCompetitionTraits: TradingTraitCompetitionSelector[];
};

export type TradingCompetitionPreset = TradingCompetitionPresetVersion & {
    archivedAt: string | null;
};

// A reviewed job selection is pinned to both its declaration and preset version.
export type TradingCompetitionPresetReapplySelection = {
    jobId: string;
    expectedRevision: number;
    versionId: string;
};

export type TradingBiddingJobTargetDescriptor =
    | {
          targetKind: typeof TRADING_JOB_TARGET_KIND.Token;
          tokenId: string;
      }
    | {
          targetKind: typeof TRADING_JOB_TARGET_KIND.Collection;
          quantity: number;
          targetTraits: TradingTraitCriterion[];
      }
    | {
          targetKind: typeof TRADING_JOB_TARGET_KIND.CompetitiveTrait;
          quantity: number;
          targetTraits: TradingTraitCriterion[];
          competitorTraits: TradingTraitCriterion[];
      };

// Normalizes trait criteria before target comparison or persistence.
export function normalizeTradingTraitCriteria(
    traits: TradingTraitCriterion[],
): TradingTraitCriterion[] {
    return [...traits]
        .map((trait) => ({
            type: trait.type.trim(),
            value: trait.value.trim(),
        }))
        .sort(compareTradingTraitCriteria);
}

// Builds a stable key for comparing unordered trait criteria.
export function tradingTraitCriteriaKey(
    traits: TradingTraitCriterion[],
): string {
    return normalizeTradingTraitCriteria(traits)
        .map((trait) => `${trait.type}\u0000${trait.value}`)
        .join("\u0001");
}

// Builds the canonical identity key for one declared bidding target.
export function tradingBiddingJobTargetKey(
    target: TradingBiddingJobTargetDescriptor,
): string {
    if (target.targetKind === TRADING_JOB_TARGET_KIND.Token) {
        return `${target.targetKind}\u0002${target.tokenId.trim()}`;
    }

    if (target.targetKind === TRADING_JOB_TARGET_KIND.Collection) {
        return [
            target.targetKind,
            String(target.quantity),
            tradingTraitCriteriaKey(target.targetTraits),
        ].join("\u0002");
    }

    return [
        target.targetKind,
        String(target.quantity),
        tradingTraitCriteriaKey(target.targetTraits),
        tradingTraitCriteriaKey(target.competitorTraits),
    ].join("\u0002");
}

function compareTradingTraitCriteria(
    left: TradingTraitCriterion,
    right: TradingTraitCriterion,
): number {
    const typeCompare = left.type.localeCompare(right.type);
    return typeCompare === 0
        ? left.value.localeCompare(right.value)
        : typeCompare;
}

// Reuses the enabled/paused/archived lifecycle for collection bidding price tiers.
export type TradingBiddingPriceTierStatus = TradingJobStatus;

export const TRADING_BIDDING_PRICE_TIER_DELTA_KIND = {
    Absolute: "absolute",
    Percent: "percent",
} as const;

export type TradingBiddingPriceTierDeltaKind =
    (typeof TRADING_BIDDING_PRICE_TIER_DELTA_KIND)[keyof typeof TRADING_BIDDING_PRICE_TIER_DELTA_KIND];

export const TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND = {
    Fixed: "fixed",
    ParentDelta: "parent_delta",
} as const;

export type TradingBiddingPriceTierFloorConfigKind =
    (typeof TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND)[keyof typeof TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND];

export const TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND = {
    Fixed: "fixed",
    FloorDelta: "floor_delta",
    ParentDelta: "parent_delta",
} as const;

export type TradingBiddingPriceTierCeilingConfigKind =
    (typeof TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND)[keyof typeof TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND];

// Default fixed bid increment used when a collection has not customized bidding settings yet.
export const DEFAULT_TRADING_BIDDING_PRICE_DELTA_ETH = "0.001";
export const DEFAULT_TRADING_BIDDING_PRICE_DELTA_WEI = "1000000000000000";

// Selects how price tiers are presented in the bidding automation form.
export const TRADING_BIDDING_TIER_SELECTION_MODE = {
    Buttons: "buttons",
    Dropdown: "dropdown",
} as const;

export type TradingBiddingTierSelectionMode =
    (typeof TRADING_BIDDING_TIER_SELECTION_MODE)[keyof typeof TRADING_BIDDING_TIER_SELECTION_MODE];

// Names bidding-owned entries stored in the generic collection settings table.
export const TRADING_BIDDING_COLLECTION_SETTING_KEY = {
    TierSelectionMode: "trading.bidding.tier_selection_mode",
    DefaultDeltaWei: "trading.bidding.default_delta_wei",
} as const;

export type TradingBiddingCollectionSettingKey =
    (typeof TRADING_BIDDING_COLLECTION_SETTING_KEY)[keyof typeof TRADING_BIDDING_COLLECTION_SETTING_KEY];

// Stores the original human-entered floor rule for a collection bidding tier.
export type TradingBiddingPriceTierFloorConfig =
    | {
          kind: typeof TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND.Fixed;
          valueEth: string;
      }
    | {
          kind: typeof TRADING_BIDDING_PRICE_TIER_FLOOR_CONFIG_KIND.ParentDelta;
          deltaKind: TradingBiddingPriceTierDeltaKind;
          deltaEth?: string;
          percent?: string;
      };

// Stores the original human-entered ceiling rule for a collection bidding tier.
export type TradingBiddingPriceTierCeilingConfig =
    | {
          kind: typeof TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND.Fixed;
          valueEth: string;
      }
    | {
          kind:
              | typeof TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND.FloorDelta
              | typeof TRADING_BIDDING_PRICE_TIER_CEILING_CONFIG_KIND.ParentDelta;
          deltaKind: TradingBiddingPriceTierDeltaKind;
          deltaEth?: string;
          percent?: string;
      };

// Persisted price tier plus its latest resolved scalar values.
export type PersistedBiddingPriceTierRecord = {
    tierId: string;
    chainId: number;
    collectionId: number;
    name: string;
    status: TradingBiddingPriceTierStatus;
    sortOrder: number;
    parentTierId: string | null;
    floorConfig: TradingBiddingPriceTierFloorConfig;
    ceilingConfig: TradingBiddingPriceTierCeilingConfig;
    deltaWei: string;
    resolvedFloorWei: string | null;
    resolvedCeilingWei: string | null;
    resolvedAt: string | null;
    lastError: string | null;
    revision: number;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
};

// Domain view of collection-scoped bidding UI defaults that feed tier and job drafting flows.
export type TradingBiddingCollectionSettingsRecord = {
    chainId: number;
    collectionId: number;
    tierSelectionMode: TradingBiddingTierSelectionMode;
    defaultDeltaWei: string;
    createdAt: string;
    updatedAt: string;
};

export const TRADING_BIDDING_JOB_PRICING_SOURCE_KIND = {
    Manual: "manual",
    PriceTier: "price_tier",
} as const;

export type TradingBiddingJobPricingSourceKind =
    (typeof TRADING_BIDDING_JOB_PRICING_SOURCE_KIND)[keyof typeof TRADING_BIDDING_JOB_PRICING_SOURCE_KIND];

// Explains how the bot-facing scalar bidding prices were resolved at submit time.
export type TradingBiddingJobPricingSource =
    | {
          kind: typeof TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.Manual;
      }
    | {
          kind: typeof TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.PriceTier;
          tierId: string;
          tierName: string;
          resolvedAt: string | null;
          resolvedFloorWei: string;
          resolvedCeilingWei: string;
          deltaWei: string;
      };

// Names collection bid-book scope filters used by backend API and frontend navigation.
export const COLLECTION_BIDDING_BID_SCOPE_FILTER = {
    Token: "token",
    Traits: "traits",
    Collection: "collection",
} as const;

export type CollectionBiddingBidScopeFilter =
    (typeof COLLECTION_BIDDING_BID_SCOPE_FILTER)[keyof typeof COLLECTION_BIDDING_BID_SCOPE_FILTER];

// Orders bid-book scope filters for stable segmented-control cycling.
export const COLLECTION_BIDDING_BID_SCOPE_FILTERS = [
    COLLECTION_BIDDING_BID_SCOPE_FILTER.Token,
    COLLECTION_BIDDING_BID_SCOPE_FILTER.Traits,
    COLLECTION_BIDDING_BID_SCOPE_FILTER.Collection,
] as const;

// Names trait-filter join modes supported by collection bidding views.
export const COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE = {
    Or: "or",
    And: "and",
} as const;

export type CollectionBiddingTraitFilterJoinMode =
    (typeof COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE)[keyof typeof COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE];

// Lists trait-filter join modes for validation at transport boundaries.
export const COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODES = [
    COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.Or,
    COLLECTION_BIDDING_TRAIT_FILTER_JOIN_MODE.And,
] as const;

// Names bid-book query parameters shared by frontend links and backend handlers.
export const COLLECTION_BIDDING_BID_BOOK_QUERY_PARAMS = {
    BidScope: "bid_scope",
    TraitJoin: "trait_join",
    Maker: "maker",
    Ownership: "ownership",
    OwnState: "own_state",
    PriceTier: "price_tier",
    ShowMuted: "show_muted",
} as const;

// Names local-ownership filters supported by private bid-book reads.
export const COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER = {
    Own: "own",
} as const;

// Identifies the requested local-ownership subset of a private bid book.
export type CollectionBiddingBidBookOwnershipFilter =
    (typeof COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER)[keyof typeof COLLECTION_BIDDING_BID_BOOK_OWNERSHIP_FILTER];

export const TRADING_BIDDING_BID_BOOK_SOURCE = {
    BotSnapshot: "bot_snapshot",
    Orders: "orders",
} as const;

export type TradingBiddingBidBookSource =
    (typeof TRADING_BIDDING_BID_BOOK_SOURCE)[keyof typeof TRADING_BIDDING_BID_BOOK_SOURCE];

// Distinguishes real marketplace rows from local job-intent rows rendered in admin bid books.
export const TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND = {
    MarketBid: "market_bid",
    OwnJobIntent: "own_job_intent",
} as const;

export type TradingBiddingBidBookRowMaterializationKind =
    (typeof TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND)[keyof typeof TRADING_BIDDING_BID_BOOK_ROW_MATERIALIZATION_KIND];

// Names local job intent and tracked-order lifecycle states in own bid books.
export const TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE = {
    WaitingForBot: "waiting_for_bot",
    Verifying: "verifying",
    Unconfirmed: "unconfirmed",
    Queued: "queued",
    Paused: "paused",
    AuthorizationRequired: "authorization_required",
    AuthorizationUnavailable: "authorization_unavailable",
    Replacing: "replacing",
    Canceling: "canceling",
    CancelFailed: "cancel_failed",
    Cancelled: "cancelled",
} as const;

export type TradingBiddingBidBookOwnJobPhase =
    (typeof TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE)[keyof typeof TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE];

// Resolves the enabled-job phase that follows directly from current bidding authorization availability.
export function resolveTradingBiddingAuthorizationJobPhase(
    status: TradingBiddingAuthorizationStatus,
): TradingBiddingBidBookOwnJobPhase | null {
    if (status === TRADING_BIDDING_AUTHORIZATION_STATUS.Inactive) {
        return TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.WaitingForBot;
    }
    if (
        status === TRADING_BIDDING_AUTHORIZATION_STATUS.NotIncluded ||
        status === TRADING_BIDDING_AUTHORIZATION_STATUS.UpdateRequired
    ) {
        return TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.AuthorizationRequired;
    }
    if (status === TRADING_BIDDING_AUTHORIZATION_STATUS.Unavailable) {
        return TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE.AuthorizationUnavailable;
    }
    return null;
}

// Names bot-owned market position decisions persisted after a real bidding refresh.
export const TRADING_BIDDING_JOB_RUNTIME_BID_POSITION = {
    Winning: "winning",
    Draw: "draw",
    Losing: "losing",
} as const;

export type TradingBiddingJobRuntimeBidPosition =
    (typeof TRADING_BIDDING_JOB_RUNTIME_BID_POSITION)[keyof typeof TRADING_BIDDING_JOB_RUNTIME_BID_POSITION];

// Validates serialized bot-owned bid position values at adapter boundaries.
export function isTradingBiddingJobRuntimeBidPosition(
    value: unknown,
): value is TradingBiddingJobRuntimeBidPosition {
    return (
        value === TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning ||
        value === TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw ||
        value === TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing
    );
}

// Names bot-owned pricing constraints that explain why a bid cannot move further.
export const TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT = {
    Ceiling: "ceiling",
    Floor: "floor",
} as const;

export type TradingBiddingJobRuntimeConstraint =
    (typeof TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT)[keyof typeof TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT];

// Names OpenSea marketplace policy deferrals persisted on job runtime state.
export const TRADING_BIDDING_POLICY_DEFERRAL_REASON = {
    RepostCooldown: "repost_cooldown",
    RateLimited: "rate_limited",
    CreditsExhausted: "credits_exhausted",
    MaxActiveOrders: "max_active_orders",
} as const;

export type TradingBiddingPolicyDeferralReason =
    (typeof TRADING_BIDDING_POLICY_DEFERRAL_REASON)[keyof typeof TRADING_BIDDING_POLICY_DEFERRAL_REASON];

export function isTradingBiddingPolicyDeferralReason(
    value: unknown,
): value is TradingBiddingPolicyDeferralReason {
    return (
        value === TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown ||
        value === TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited ||
        value === TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted ||
        value === TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders
    );
}

export type TradingBiddingJobPolicyDeferral = {
    reason: TradingBiddingPolicyDeferralReason;
    until: string;
    blockedPriceWei: string | null;
};

// Distinguishes explicit user/command cancels from strategy-driven replacements.
export const TRADING_BIDDING_CANCEL_ORIGIN = {
    ExplicitCommand: "explicit_command",
    Strategy: "strategy",
} as const;

export type TradingBiddingCancelOrigin =
    (typeof TRADING_BIDDING_CANCEL_ORIGIN)[keyof typeof TRADING_BIDDING_CANCEL_ORIGIN];

export const TRADING_BIDDING_CANCELLATION_METHOD = {
    Offchain: "offchain",
    Onchain: "onchain",
} as const;

export type TradingBiddingCancellationMethod =
    (typeof TRADING_BIDDING_CANCELLATION_METHOD)[keyof typeof TRADING_BIDDING_CANCELLATION_METHOD];

// Describes an active own-order cancellation's settlement path and scheduled offchain retry time.
export type TradingBiddingBidBookOwnCancellation = {
    method: TradingBiddingCancellationMethod;
    nextRetryAt: string | null;
};

// Own market rows can lack current lifecycle or bot-decision evidence.
export const TRADING_BIDDING_BID_BOOK_OWN_STATE = {
    Unknown: "unknown",
} as const;

// Derive badge states so new lifecycle phases remain reachable through filters.
export const TRADING_BIDDING_BID_BOOK_OWN_STATES = [
    ...Object.values(TRADING_BIDDING_BID_BOOK_OWN_JOB_PHASE),
    ...Object.values(TRADING_BIDDING_JOB_RUNTIME_BID_POSITION),
    ...Object.values(TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT),
    ...Object.values(TRADING_BIDDING_BID_BOOK_OWN_STATE),
] as const;

export type TradingBiddingBidBookOwnState =
    (typeof TRADING_BIDDING_BID_BOOK_OWN_STATES)[number];

// Aggregate selection belongs to filtering, without adding another row badge.
export const COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER = {
    Active: "active",
} as const;

export const COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTERS = [
    COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTER.Active,
    ...TRADING_BIDDING_BID_BOOK_OWN_STATES,
] as const;

export type CollectionBiddingBidBookOwnStateFilter =
    (typeof COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTERS)[number];

// Counts own rows under the selected tier, before state selection or pagination.
export type TradingBiddingBidBookOwnStateCounts = {
    total: number;
    states: Record<CollectionBiddingBidBookOwnStateFilter, number>;
};

// The manual sentinel or a persisted collection price-tier id; null means no filter.
export type CollectionBiddingBidBookPriceTierFilter = string;

// Declared pricing attribution is independent of fresh bot decision evidence.
export type TradingBiddingBidBookOwnJob = {
    jobId: string;
    priceTierId: string | null;
};

export type TradingBiddingBidBookPriceTier = {
    tierId: string;
    name: string;
    status: TradingBiddingPriceTierStatus;
    sortOrder: number;
};

// Counts own rows after the selected state, before tier selection or pagination.
export type TradingBiddingBidBookPriceTierCounts = {
    manual: number;
    tiers: Array<TradingBiddingBidBookPriceTier & { count: number }>;
};

export function isCollectionBiddingBidBookOwnStateFilter(
    value: unknown,
): value is CollectionBiddingBidBookOwnStateFilter {
    return COLLECTION_BIDDING_BID_BOOK_OWN_STATE_FILTERS.some(
        (state) => state === value,
    );
}

// Validates serialized bot-owned bid constraint values at adapter boundaries.
export function isTradingBiddingJobRuntimeConstraint(
    value: unknown,
): value is TradingBiddingJobRuntimeConstraint {
    return (
        value === TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling ||
        value === TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Floor
    );
}

// Identifies whether a bid-book row has one market price or a configured job price range.
export const TRADING_BIDDING_BID_BOOK_PRICE_KIND = {
    Exact: "exact",
    Range: "range",
} as const;

export type TradingBiddingBidBookPriceKind =
    (typeof TRADING_BIDDING_BID_BOOK_PRICE_KIND)[keyof typeof TRADING_BIDDING_BID_BOOK_PRICE_KIND];

export const TRADING_BIDDING_BID_SCOPE_KIND = {
    Collection: "collection",
    Trait: "trait",
    Token: "token",
    TokenSet: "token_set",
    Unknown: "unknown",
} as const;

export type TradingBiddingBidScopeKind =
    (typeof TRADING_BIDDING_BID_SCOPE_KIND)[keyof typeof TRADING_BIDDING_BID_SCOPE_KIND];

export const TRADING_BIDDING_BID_SCOPE_LABEL = {
    Collection: "collection",
    TokenSet: "token set",
    Unknown: "unknown",
} as const;

export type TradingBiddingBidScopeLabel =
    (typeof TRADING_BIDDING_BID_SCOPE_LABEL)[keyof typeof TRADING_BIDDING_BID_SCOPE_LABEL];

// Caps trait text used in bidding labels and normalized marketplace criteria.
export const TRADING_TRAIT_TEXT_MAX_LENGTH = 96;

// Normalizes trait text before it crosses bidding parser and read-model boundaries.
export function normalizeTradingTraitText(value: string): string {
    const trimmed = value.trim();
    return trimmed.length <= TRADING_TRAIT_TEXT_MAX_LENGTH
        ? trimmed
        : `${trimmed.slice(0, TRADING_TRAIT_TEXT_MAX_LENGTH - 3)}...`;
}

// Formats one trait criterion for bidding labels.
export function formatTradingTraitCriterionLabel(
    trait: TradingBiddingTraitCriterion,
): string {
    const type = normalizeTradingTraitText(trait.type);
    return `${type}=${formatTradingTraitCriterionValue(trait)}`;
}

export function formatTradingTraitCriterionValue(
    trait: TradingBiddingTraitCriterion,
): string {
    if (isTradingNumericTraitRange(trait)) {
        return `${trait.min}–${trait.max}`;
    }
    return normalizeTradingTraitText(trait.value);
}

// Formats bid-scope labels shared by snapshot projection and normalized order fallback rows.
export function formatTradingBiddingBidScopeLabel(input: {
    kind: TradingBiddingBidScopeKind;
    tokenId?: string | null;
    traits?: TradingBiddingTraitCriterion[];
}): string {
    if (input.kind === TRADING_BIDDING_BID_SCOPE_KIND.Token) {
        return input.tokenId
            ? `#${input.tokenId}`
            : TRADING_BIDDING_BID_SCOPE_LABEL.Unknown;
    }

    if (input.kind === TRADING_BIDDING_BID_SCOPE_KIND.Trait) {
        const traits = input.traits ?? [];
        return traits.length > 0
            ? traits.map(formatTradingTraitCriterionLabel).join(" + ")
            : TRADING_BIDDING_BID_SCOPE_LABEL.Unknown;
    }

    if (input.kind === TRADING_BIDDING_BID_SCOPE_KIND.Collection) {
        return TRADING_BIDDING_BID_SCOPE_LABEL.Collection;
    }

    if (input.kind === TRADING_BIDDING_BID_SCOPE_KIND.TokenSet) {
        return TRADING_BIDDING_BID_SCOPE_LABEL.TokenSet;
    }

    return TRADING_BIDDING_BID_SCOPE_LABEL.Unknown;
}

export type PersistedBiddingJobRuntimeState = {
    currentPriceWei: string | null;
    activeOrderId: string | null;
    activeProtocolAddress: string | null;
    activeOrderPlacedAt: string | null;
    activeOrderVerifiedAt: string | null;
    activeExpirationTimeMs: number | null;
    bidPosition: TradingBiddingJobRuntimeBidPosition | null;
    bidConstraints: TradingBiddingJobRuntimeConstraint[];
    competitorPriceWei: string | null;
    lastRunAt: string | null;
    lastError: string | null;
    policyDeferral?: TradingBiddingJobPolicyDeferral | null;
    cancellationRequestedAt: string | null;
    cancellationCompletedAt: string | null;
    cancellationError: string | null;
    updatedAt: string;
};

/** Fields written by the bidder. Cancellation state has a separate lifecycle. */
export type BiddingJobRuntimeStateSnapshot = Omit<
    PersistedBiddingJobRuntimeState,
    | "cancellationRequestedAt"
    | "cancellationCompletedAt"
    | "cancellationError"
    | "updatedAt"
> & { jobId: string; jobRevision: number };

type PersistedBiddingJobBase = {
    jobId: string;
    botKind: typeof TRADING_BOT_KIND.Bidding;
    chainId: number;
    collectionId: number;
    collectionSlug: string;
    collectionOpenseaSlug: string | null;
    collectionAddress: string;
    status: TradingJobStatus;
    floorWei: string;
    ceilingWei: string;
    deltaWei: string;
    priceTierId: string | null;
    pricingSource: TradingBiddingJobPricingSource | null;
    revision: number;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
    runtime: PersistedBiddingJobRuntimeState | null;
};

export type PersistedTokenBiddingJobRecord = PersistedBiddingJobBase & {
    targetKind: typeof TRADING_JOB_TARGET_KIND.Token;
    tokenId: string;
    quantity: null;
    targetTraits: [];
    competitorTraits: [];
};

export type PersistedCollectionBiddingJobRecord = PersistedBiddingJobBase & {
    targetKind: typeof TRADING_JOB_TARGET_KIND.Collection;
    tokenId: null;
    quantity: number;
    targetTraits: TradingTraitCriterion[];
    competitionPreset: TradingCompetitionPresetVersion | null;
    competitorTraits: [];
};

export type PersistedCompetitiveTraitBiddingJobRecord =
    PersistedBiddingJobBase & {
        targetKind: typeof TRADING_JOB_TARGET_KIND.CompetitiveTrait;
        tokenId: null;
        quantity: number;
        targetTraits: TradingTraitCriterion[];
        competitorTraits: TradingTraitCriterion[];
    };

export type PersistedBiddingJobRecord =
    | PersistedTokenBiddingJobRecord
    | PersistedCollectionBiddingJobRecord
    | PersistedCompetitiveTraitBiddingJobRecord;

export type TradingJobCommandRecord = {
    commandId: number;
    jobId: string;
    botKind: TradingBotKind;
    commandKind: TradingJobCommandKind;
    status: TradingJobCommandStatus;
    requestedRevision: number;
    payload: Record<string, unknown>;
    attempts: number;
    lastError: string | null;
    createdAt: string;
    claimedAt: string | null;
    completedAt: string | null;
};
