import { ReadModelBadRequestError } from "@artgod/shared/read-models/errors";
import { TRADING_JOB_STATUS } from "@artgod/shared/types";
import {
    isBiddingQuantity,
    MAX_BIDDING_QUANTITY,
} from "@artgod/shared/config/bidding";

// Parses the shared editable bidding job status from admin HTTP payloads.
export function parseEditableBiddingJobStatus(
    value: unknown,
): typeof TRADING_JOB_STATUS.Enabled | typeof TRADING_JOB_STATUS.Paused {
    if (
        value === TRADING_JOB_STATUS.Enabled ||
        value === TRADING_JOB_STATUS.Paused
    ) {
        return value;
    }
    throw new ReadModelBadRequestError("status is invalid");
}

// Parses required string fields at the HTTP boundary before use-case validation.
export function parseRequiredString(value: unknown, field: string): string {
    if (typeof value !== "string") {
        throw new ReadModelBadRequestError(`${field} must be a string`);
    }
    return value;
}

// Parses optional string fields at the HTTP boundary without inventing defaults.
export function parseOptionalString(
    value: unknown,
    field: string,
): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== "string") {
        throw new ReadModelBadRequestError(`${field} must be a string`);
    }
    return value;
}

// Parses optional positive integer quantities shared by bidding target handlers.
export function parseOptionalQuantity(
    value: unknown,
    field = "quantity",
): number | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!isBiddingQuantity(value)) {
        throw new ReadModelBadRequestError(
            `${field} must be an integer > 0 and <= ${MAX_BIDDING_QUANTITY}`,
        );
    }
    return value;
}
export function parsePositiveRevision(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
        throw new ReadModelBadRequestError(
            "expectedRevision must be a positive integer",
        );
    return value;
}
