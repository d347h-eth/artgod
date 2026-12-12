import { describe, expect, it } from "vitest";
import {
    OPEN_SEA_ERROR_CATEGORY,
    OPEN_SEA_ERROR_CODE,
    classifyOpenSeaError,
    isOpenSeaNotFoundError,
    isRetryableOpenSeaOffchainCancelError,
    isRetryableOpenSeaPlaceOfferError,
    isRetryableOpenSeaReadError,
} from "./open-sea-error-codes.js";

function makeSdkError(
    message: string,
    extras: {
        statusCode?: number;
        codes?: string[];
        responseBody?: unknown;
        retryAfter?: number;
    } = {},
): Error {
    const error = new Error(message) as Error & Record<string, unknown>;
    if (extras.statusCode !== undefined) error.statusCode = extras.statusCode;
    if (extras.codes !== undefined) error.codes = extras.codes;
    if (extras.responseBody !== undefined) {
        error.responseBody = extras.responseBody;
    }
    if (extras.retryAfter !== undefined) error.retryAfter = extras.retryAfter;
    return error;
}

describe("open-sea-error-codes", () => {
    it("classifies OpenSea V1ErrorWrapper policy codes without relying on message wording", () => {
        const cases: Array<[string, string]> = [
            [
                OPEN_SEA_ERROR_CODE.BasicItemOfferMinOutbidIncrement,
                OPEN_SEA_ERROR_CATEGORY.MinOutbidIncrement,
            ],
            [
                OPEN_SEA_ERROR_CODE.BasicItemOfferRepostCooldown,
                OPEN_SEA_ERROR_CATEGORY.ItemRepostCooldown,
            ],
            [
                OPEN_SEA_ERROR_CODE.TraitOfferRepostCooldown,
                OPEN_SEA_ERROR_CATEGORY.TraitRepostCooldown,
            ],
            [
                OPEN_SEA_ERROR_CODE.BasicItemOfferExpirationTooSoon,
                OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon,
            ],
            [
                OPEN_SEA_ERROR_CODE.ExpirationTooSoon,
                OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon,
            ],
            [
                OPEN_SEA_ERROR_CODE.ExpirationTooDistant,
                OPEN_SEA_ERROR_CATEGORY.ExpirationTooDistant,
            ],
            [
                OPEN_SEA_ERROR_CODE.StartTimeTooFarFuture,
                OPEN_SEA_ERROR_CATEGORY.StartTimeTooFarFuture,
            ],
            [
                OPEN_SEA_ERROR_CODE.BasicItemOfferCreateRateLimited,
                OPEN_SEA_ERROR_CATEGORY.ItemRateLimited,
            ],
            [
                OPEN_SEA_ERROR_CODE.TraitOfferCreateRateLimited,
                OPEN_SEA_ERROR_CATEGORY.TraitRateLimited,
            ],
            [
                OPEN_SEA_ERROR_CODE.OfferCreditsExhausted,
                OPEN_SEA_ERROR_CATEGORY.CreditsExhausted,
            ],
            [
                OPEN_SEA_ERROR_CODE.MaxActiveOrdersReached,
                OPEN_SEA_ERROR_CATEGORY.MaxActiveOrdersReached,
            ],
            [
                OPEN_SEA_ERROR_CODE.OrderAlreadyExists,
                OPEN_SEA_ERROR_CATEGORY.OrderAlreadyExists,
            ],
            [
                OPEN_SEA_ERROR_CODE.ItemOffersDisabled,
                OPEN_SEA_ERROR_CATEGORY.TradingDisabled,
            ],
            [
                OPEN_SEA_ERROR_CODE.SeaportErc20InsufficientAllowance,
                OPEN_SEA_ERROR_CATEGORY.AllowanceOrBalance,
            ],
            [
                OPEN_SEA_ERROR_CODE.TemporarilyUnavailable,
                OPEN_SEA_ERROR_CATEGORY.TemporarilyUnavailable,
            ],
        ];

        for (const [code, expectedCategory] of cases) {
            const classified = classifyOpenSeaError(
                makeSdkError("opaque text", { statusCode: 400, codes: [code] }),
            );
            expect(classified.category).toBe(expectedCategory);
            expect(classified.primaryCode).toBe(code);
            expect(classified.statusCode).toBe(400);
        }
    });

    it("reads codes from responseBody when top-level codes is absent", () => {
        const classified = classifyOpenSeaError(
            makeSdkError("Server Error: cooldown", {
                statusCode: 400,
                responseBody: {
                    codes: [OPEN_SEA_ERROR_CODE.BasicItemOfferRepostCooldown],
                    errors: ["cooldown"],
                },
            }),
        );
        expect(classified.category).toBe(
            OPEN_SEA_ERROR_CATEGORY.ItemRepostCooldown,
        );
        expect(classified.codes).toEqual([
            OPEN_SEA_ERROR_CODE.BasicItemOfferRepostCooldown,
        ]);
    });

    it("classifies OpenSea recent-order offchain cancel refusal as OnchainCancelRequired", () => {
        const error = makeSdkError(
            "Server Error: Orders created recently must be cancelled onchain. Cancel it onchain with sdk.cancelOrder(...).",
            {
                statusCode: 400,
                codes: [OPEN_SEA_ERROR_CODE.ValidationError],
            },
        );
        const classified = classifyOpenSeaError(error);
        expect(classified.category).toBe(
            OPEN_SEA_ERROR_CATEGORY.OnchainCancelRequired,
        );
        expect(isRetryableOpenSeaOffchainCancelError(error)).toBe(false);
    });

    it("falls back to HTTP status for unrecognized future codes", () => {
        const error = makeSdkError("Server Error: new policy", {
            statusCode: 400,
            codes: ["SOME_BRAND_NEW_OPENSEA_CODE"],
        });
        expect(classifyOpenSeaError(error).category).toBe(
            OPEN_SEA_ERROR_CATEGORY.Validation,
        );
        expect(isRetryableOpenSeaPlaceOfferError(error)).toBe(false);
        expect(isRetryableOpenSeaOffchainCancelError(error)).toBe(false);
    });

    it("retries placeOffer only when TEMPORARILY_UNAVAILABLE is explicitly returned", () => {
        expect(
            isRetryableOpenSeaPlaceOfferError(
                makeSdkError("Server Error: try later", {
                    statusCode: 400,
                    codes: [OPEN_SEA_ERROR_CODE.TemporarilyUnavailable],
                }),
            ),
        ).toBe(true);
        expect(
            isRetryableOpenSeaPlaceOfferError(
                makeSdkError("Server Error: 503", { statusCode: 503 }),
            ),
        ).toBe(false);
        expect(
            isRetryableOpenSeaPlaceOfferError(new Error("fetch failed")),
        ).toBe(false);
    });

    it("distinguishes retryable vs non-retryable offchain cancel and read errors", () => {
        expect(
            isRetryableOpenSeaOffchainCancelError(
                makeSdkError("Server Error: invalid", { statusCode: 400 }),
            ),
        ).toBe(false);
        expect(
            isRetryableOpenSeaOffchainCancelError(
                makeSdkError("429 Too Many Requests", {
                    statusCode: 429,
                    retryAfter: 5,
                }),
            ),
        ).toBe(true);
        expect(
            isRetryableOpenSeaOffchainCancelError(
                makeSdkError("Server Error: 500", { statusCode: 500 }),
            ),
        ).toBe(true);
        expect(
            isRetryableOpenSeaOffchainCancelError(new Error("socket hang up")),
        ).toBe(true);

        expect(
            isRetryableOpenSeaReadError(
                new Error("NFT with identifier 123 not found"),
            ),
        ).toBe(false);
        expect(
            isRetryableOpenSeaReadError(
                makeSdkError("Server Error: 502", { statusCode: 502 }),
            ),
        ).toBe(true);
    });

    it("detects 404 via statusCode, NOT_FOUND code, or legacy 404 message", () => {
        expect(
            isOpenSeaNotFoundError(
                makeSdkError("Server Error: missing", { statusCode: 404 }),
            ),
        ).toBe(true);
        expect(
            isOpenSeaNotFoundError(
                makeSdkError("Server Error: missing", {
                    codes: [OPEN_SEA_ERROR_CODE.NotFound],
                }),
            ),
        ).toBe(true);
        expect(isOpenSeaNotFoundError(new Error("HTTP 404"))).toBe(true);
        expect(
            isOpenSeaNotFoundError(
                makeSdkError("Server Error: bad request", { statusCode: 400 }),
            ),
        ).toBe(false);
    });
});
