import { asRecord } from "../offchain/normalizer-utils.js";

// Machine-readable error codes from OpenSea's V1ErrorWrapper OpenAPI contract.
export const OPEN_SEA_ERROR_CODE = {
    BasicItemOfferMinOutbidIncrement: "BASIC_ITEM_OFFER_MIN_OUTBID_INCREMENT",
    BasicItemOfferRepostCooldown: "BASIC_ITEM_OFFER_REPOST_COOLDOWN",
    BasicItemOfferExpirationTooSoon: "BASIC_ITEM_OFFER_EXPIRATION_TOO_SOON",
    BasicItemOfferCreateRateLimited: "BASIC_ITEM_OFFER_CREATE_RATE_LIMITED",
    TraitOfferRepostCooldown: "TRAIT_OFFER_REPOST_COOLDOWN",
    TraitOfferCreateRateLimited: "TRAIT_OFFER_CREATE_RATE_LIMITED",
    MaxActiveOrdersReached: "MAX_ACTIVE_ORDERS_REACHED",
    OfferCreditsExhausted: "OFFER_CREDITS_EXHAUSTED",
    ListingRateLimited: "LISTING_RATE_LIMITED",
    OrderAlreadyExists: "ORDER_ALREADY_EXISTS",
    InsufficientPaymentAssetBalance: "INSUFFICIENT_PAYMENT_ASSET_BALANCE",
    InsufficientOrderAssetBalance: "INSUFFICIENT_ORDER_ASSET_BALANCE",
    BelowMinimumOrderValue: "BELOW_MINIMUM_ORDER_VALUE",
    ExpirationTooSoon: "EXPIRATION_TOO_SOON",
    ExpirationTooDistant: "EXPIRATION_TOO_DISTANT",
    StartTimeTooFarFuture: "START_TIME_TOO_FAR_FUTURE",
    MarketplaceFeeIncorrect: "MARKETPLACE_FEE_INCORRECT",
    CreatorFeeMissing: "CREATOR_FEE_MISSING",
    FeeBelowMinimum: "FEE_BELOW_MINIMUM",
    CollectionTradingDisabled: "COLLECTION_TRADING_DISABLED",
    ItemTradingDisabled: "ITEM_TRADING_DISABLED",
    CollectionOffersDisabled: "COLLECTION_OFFERS_DISABLED",
    ItemOffersDisabled: "ITEM_OFFERS_DISABLED",
    PaymentAssetUnsupportedForCollection:
        "PAYMENT_ASSET_UNSUPPORTED_FOR_COLLECTION",
    SeaportSignatureInvalid: "SEAPORT_SIGNATURE_INVALID",
    SeaportErc20InsufficientAllowance: "SEAPORT_ERC20_INSUFFICIENT_ALLOWANCE",
    SeaportErc721NotOwner: "SEAPORT_ERC721_NOT_OWNER",
    SeaportErc721ConduitNotApproved: "SEAPORT_ERC721_CONDUIT_NOT_APPROVED",
    TemporarilyUnavailable: "TEMPORARILY_UNAVAILABLE",
    ValidationError: "VALIDATION_ERROR",
    Unauthorized: "UNAUTHORIZED",
    Forbidden: "FORBIDDEN",
    NotFound: "NOT_FOUND",
    MethodNotAllowed: "METHOD_NOT_ALLOWED",
    Conflict: "CONFLICT",
    RateLimited: "RATE_LIMITED",
    InternalError: "INTERNAL_ERROR",
    InvalidParameter: "INVALID_PARAMETER",
    MissingParameter: "MISSING_PARAMETER",
    MissingHeader: "MISSING_HEADER",
    MalformedRequestBody: "MALFORMED_REQUEST_BODY",
    UnsupportedMediaType: "UNSUPPORTED_MEDIA_TYPE",
    PathNotFound: "PATH_NOT_FOUND",
    InvalidCursor: "INVALID_CURSOR",
} as const;

export type OpenSeaErrorCode =
    (typeof OPEN_SEA_ERROR_CODE)[keyof typeof OPEN_SEA_ERROR_CODE];

// Bounded low-cardinality categories used by retry, policy gates, and observability.
export const OPEN_SEA_ERROR_CATEGORY = {
    TemporarilyUnavailable: "temporarily_unavailable",
    ItemRateLimited: "item_rate_limited",
    TraitRateLimited: "trait_rate_limited",
    RateLimited: "rate_limited",
    CreditsExhausted: "credits_exhausted",
    MaxActiveOrdersReached: "max_active_orders_reached",
    ItemRepostCooldown: "item_repost_cooldown",
    TraitRepostCooldown: "trait_repost_cooldown",
    MinOutbidIncrement: "min_outbid_increment",
    ExpirationTooSoon: "expiration_too_soon",
    ExpirationTooDistant: "expiration_too_distant",
    StartTimeTooFarFuture: "start_time_too_far_future",
    OrderAlreadyExists: "order_already_exists",
    OnchainCancelRequired: "onchain_cancel_required",
    NotFound: "not_found",
    TradingDisabled: "trading_disabled",
    AllowanceOrBalance: "allowance_or_balance",
    Unauthorized: "unauthorized",
    Validation: "validation",
    ServerError: "server_error",
    Unknown: "unknown",
} as const;

export type OpenSeaErrorCategory =
    (typeof OPEN_SEA_ERROR_CATEGORY)[keyof typeof OPEN_SEA_ERROR_CATEGORY];

export type ClassifiedOpenSeaError = {
    category: OpenSeaErrorCategory;
    codes: readonly string[];
    primaryCode: string | null;
    statusCode: number | null;
    retryAfterSeconds: number | null;
    message: string;
};

// Matches OpenSea's 5-minute recent-order offchain cancel refusal until a dedicated code exists.
const RECENT_ORDER_OFFCHAIN_CANCEL_REFUSAL =
    /created recently must be cancell?ed onchain/i;

// Fallback permanent patterns for errors that carry neither HTTP status nor machine codes.
const PERMANENT_FALLBACK_PATTERNS = [
    /nft with identifier .+ not found/i,
    /unsupported trait/i,
    /trait .+ not found/i,
] as const;

const TRADING_DISABLED_CODES = new Set<string>([
    OPEN_SEA_ERROR_CODE.CollectionTradingDisabled,
    OPEN_SEA_ERROR_CODE.ItemTradingDisabled,
    OPEN_SEA_ERROR_CODE.CollectionOffersDisabled,
    OPEN_SEA_ERROR_CODE.ItemOffersDisabled,
    OPEN_SEA_ERROR_CODE.PaymentAssetUnsupportedForCollection,
]);

const ALLOWANCE_OR_BALANCE_CODES = new Set<string>([
    OPEN_SEA_ERROR_CODE.InsufficientPaymentAssetBalance,
    OPEN_SEA_ERROR_CODE.InsufficientOrderAssetBalance,
    OPEN_SEA_ERROR_CODE.SeaportErc20InsufficientAllowance,
    OPEN_SEA_ERROR_CODE.SeaportErc721NotOwner,
    OPEN_SEA_ERROR_CODE.SeaportErc721ConduitNotApproved,
]);

const NON_RETRYABLE_HTTP_STATUSES = new Set<number>([
    400, 401, 403, 404, 405, 409, 415, 422,
]);

// Classifies an OpenSea SDK or HTTP error by structured V1ErrorWrapper codes first, then status.
export function classifyOpenSeaError(error: unknown): ClassifiedOpenSeaError {
    const record = asRecord(error);
    const message = error instanceof Error ? error.message : String(error);
    const codes = extractOpenSeaErrorCodes(record);
    const statusCode = extractStatusCode(record);
    const retryAfterSeconds = extractRetryAfterSeconds(record);
    const primaryCode = codes[0] ?? null;

    const category = resolveCategory(codes, statusCode, message);
    return {
        category,
        codes,
        primaryCode,
        statusCode,
        retryAfterSeconds,
        message,
    };
}

// OpenSea explicitly marks TEMPORARILY_UNAVAILABLE safe to retry without changing the offer.
export function isRetryableOpenSeaPlaceOfferError(error: unknown): boolean {
    const classified = classifyOpenSeaError(error);
    return classified.codes.includes(
        OPEN_SEA_ERROR_CODE.TemporarilyUnavailable,
    );
}

// Offchain cancel retries only transient server/rate-limit/network failures, never 4xx refusals.
export function isRetryableOpenSeaOffchainCancelError(error: unknown): boolean {
    const classified = classifyOpenSeaError(error);
    if (
        classified.category ===
            OPEN_SEA_ERROR_CATEGORY.TemporarilyUnavailable ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.RateLimited ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.ServerError
    ) {
        return true;
    }
    if (
        classified.category === OPEN_SEA_ERROR_CATEGORY.OnchainCancelRequired ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.NotFound ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.Unauthorized ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.Validation ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.TradingDisabled ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.AllowanceOrBalance ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.OrderAlreadyExists
    ) {
        return false;
    }
    if (
        classified.statusCode !== null &&
        NON_RETRYABLE_HTTP_STATUSES.has(classified.statusCode)
    ) {
        return false;
    }
    return !PERMANENT_FALLBACK_PATTERNS.some((pattern) =>
        pattern.test(classified.message),
    );
}

// Read operations fail fast on permanent 4xx errors and known missing-asset patterns.
export function isRetryableOpenSeaReadError(error: unknown): boolean {
    const classified = classifyOpenSeaError(error);
    if (
        classified.category ===
            OPEN_SEA_ERROR_CATEGORY.TemporarilyUnavailable ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.RateLimited ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.ServerError
    ) {
        return true;
    }
    if (
        classified.statusCode !== null &&
        NON_RETRYABLE_HTTP_STATUSES.has(classified.statusCode)
    ) {
        return false;
    }
    if (
        classified.category === OPEN_SEA_ERROR_CATEGORY.NotFound ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.Unauthorized ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.Validation ||
        classified.category === OPEN_SEA_ERROR_CATEGORY.TradingDisabled
    ) {
        return false;
    }
    return !PERMANENT_FALLBACK_PATTERNS.some((pattern) =>
        pattern.test(classified.message),
    );
}

export function isOpenSeaNotFoundError(error: unknown): boolean {
    const classified = classifyOpenSeaError(error);
    return (
        classified.category === OPEN_SEA_ERROR_CATEGORY.NotFound ||
        classified.statusCode === 404 ||
        classified.codes.includes(OPEN_SEA_ERROR_CODE.NotFound) ||
        classified.codes.includes(OPEN_SEA_ERROR_CODE.PathNotFound) ||
        classified.message.includes("404")
    );
}

function resolveCategory(
    codes: readonly string[],
    statusCode: number | null,
    message: string,
): OpenSeaErrorCategory {
    // Branch on specific V1ErrorWrapper codes first.
    if (codes.includes(OPEN_SEA_ERROR_CODE.TemporarilyUnavailable)) {
        return OPEN_SEA_ERROR_CATEGORY.TemporarilyUnavailable;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.BasicItemOfferMinOutbidIncrement)) {
        return OPEN_SEA_ERROR_CATEGORY.MinOutbidIncrement;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.BasicItemOfferRepostCooldown)) {
        return OPEN_SEA_ERROR_CATEGORY.ItemRepostCooldown;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.TraitOfferRepostCooldown)) {
        return OPEN_SEA_ERROR_CATEGORY.TraitRepostCooldown;
    }
    if (
        codes.includes(OPEN_SEA_ERROR_CODE.BasicItemOfferExpirationTooSoon) ||
        codes.includes(OPEN_SEA_ERROR_CODE.ExpirationTooSoon)
    ) {
        return OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.ExpirationTooDistant)) {
        return OPEN_SEA_ERROR_CATEGORY.ExpirationTooDistant;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.StartTimeTooFarFuture)) {
        return OPEN_SEA_ERROR_CATEGORY.StartTimeTooFarFuture;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.BasicItemOfferCreateRateLimited)) {
        return OPEN_SEA_ERROR_CATEGORY.ItemRateLimited;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.TraitOfferCreateRateLimited)) {
        return OPEN_SEA_ERROR_CATEGORY.TraitRateLimited;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.OfferCreditsExhausted)) {
        return OPEN_SEA_ERROR_CATEGORY.CreditsExhausted;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.MaxActiveOrdersReached)) {
        return OPEN_SEA_ERROR_CATEGORY.MaxActiveOrdersReached;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.OrderAlreadyExists)) {
        return OPEN_SEA_ERROR_CATEGORY.OrderAlreadyExists;
    }
    if (codes.some((code) => TRADING_DISABLED_CODES.has(code))) {
        return OPEN_SEA_ERROR_CATEGORY.TradingDisabled;
    }
    if (codes.some((code) => ALLOWANCE_OR_BALANCE_CODES.has(code))) {
        return OPEN_SEA_ERROR_CATEGORY.AllowanceOrBalance;
    }
    if (
        codes.includes(OPEN_SEA_ERROR_CODE.NotFound) ||
        codes.includes(OPEN_SEA_ERROR_CODE.PathNotFound)
    ) {
        return OPEN_SEA_ERROR_CATEGORY.NotFound;
    }
    if (
        codes.includes(OPEN_SEA_ERROR_CODE.Unauthorized) ||
        codes.includes(OPEN_SEA_ERROR_CODE.Forbidden)
    ) {
        return OPEN_SEA_ERROR_CATEGORY.Unauthorized;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.RateLimited)) {
        return OPEN_SEA_ERROR_CATEGORY.RateLimited;
    }
    if (codes.includes(OPEN_SEA_ERROR_CODE.InternalError)) {
        return OPEN_SEA_ERROR_CATEGORY.ServerError;
    }

    // Recent-order offchain cancel refusal currently uses a generic 400 / VALIDATION_ERROR code.
    if (RECENT_ORDER_OFFCHAIN_CANCEL_REFUSAL.test(message)) {
        return OPEN_SEA_ERROR_CATEGORY.OnchainCancelRequired;
    }

    if (
        codes.includes(OPEN_SEA_ERROR_CODE.ValidationError) ||
        codes.includes(OPEN_SEA_ERROR_CODE.BelowMinimumOrderValue) ||
        codes.includes(OPEN_SEA_ERROR_CODE.MarketplaceFeeIncorrect) ||
        codes.includes(OPEN_SEA_ERROR_CODE.CreatorFeeMissing) ||
        codes.includes(OPEN_SEA_ERROR_CODE.FeeBelowMinimum) ||
        codes.includes(OPEN_SEA_ERROR_CODE.SeaportSignatureInvalid) ||
        codes.includes(OPEN_SEA_ERROR_CODE.InvalidParameter) ||
        codes.includes(OPEN_SEA_ERROR_CODE.MissingParameter) ||
        codes.includes(OPEN_SEA_ERROR_CODE.MissingHeader) ||
        codes.includes(OPEN_SEA_ERROR_CODE.MalformedRequestBody) ||
        codes.includes(OPEN_SEA_ERROR_CODE.UnsupportedMediaType) ||
        codes.includes(OPEN_SEA_ERROR_CODE.MethodNotAllowed) ||
        codes.includes(OPEN_SEA_ERROR_CODE.Conflict) ||
        codes.includes(OPEN_SEA_ERROR_CODE.InvalidCursor)
    ) {
        return OPEN_SEA_ERROR_CATEGORY.Validation;
    }

    // Fall back to HTTP status when no specific code matched (including unrecognized future codes).
    if (statusCode === 404) {
        return OPEN_SEA_ERROR_CATEGORY.NotFound;
    }
    if (statusCode === 429 || statusCode === 599) {
        return OPEN_SEA_ERROR_CATEGORY.RateLimited;
    }
    if (statusCode === 503) {
        return OPEN_SEA_ERROR_CATEGORY.TemporarilyUnavailable;
    }
    if (statusCode !== null && statusCode >= 500) {
        return OPEN_SEA_ERROR_CATEGORY.ServerError;
    }
    if (statusCode === 401 || statusCode === 403) {
        return OPEN_SEA_ERROR_CATEGORY.Unauthorized;
    }
    if (statusCode !== null && NON_RETRYABLE_HTTP_STATUSES.has(statusCode)) {
        return OPEN_SEA_ERROR_CATEGORY.Validation;
    }

    return OPEN_SEA_ERROR_CATEGORY.Unknown;
}

function extractOpenSeaErrorCodes(record: Record<string, unknown>): string[] {
    const candidates = [
        record.codes,
        asRecord(record.responseBody).codes,
        asRecord(asRecord(record.response).data).codes,
    ];
    for (const candidate of candidates) {
        if (!Array.isArray(candidate)) continue;
        const normalized = candidate
            .filter(
                (entry): entry is string =>
                    typeof entry === "string" && entry.trim().length > 0,
            )
            .map((entry) => entry.trim().toUpperCase());
        if (normalized.length > 0) {
            return normalized;
        }
    }
    const singleCode =
        typeof record.code === "string"
            ? record.code
            : typeof asRecord(record.responseBody).code === "string"
              ? (asRecord(record.responseBody).code as string)
              : null;
    if (singleCode && /^[A-Z][A-Z0-9_]+$/.test(singleCode.trim())) {
        return [singleCode.trim()];
    }
    return [];
}

function extractStatusCode(record: Record<string, unknown>): number | null {
    const raw =
        record.statusCode ?? record.status ?? asRecord(record.response).status;
    const numeric = Number(raw);
    return Number.isInteger(numeric) && numeric >= 100 && numeric <= 599
        ? numeric
        : null;
}

function extractRetryAfterSeconds(
    record: Record<string, unknown>,
): number | null {
    const raw = record.retryAfter ?? record.retryAfterSeconds;
    const numeric = Number(raw);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}
