// OpenSea WETH offer precision: https://docs.opensea.io/changelog/api-changes.
// Offer prices use these steps; editable bid deltas use a compatible step for their range.
const WHOLE_WETH_TIER_MIN_WEI = 1_000_000_000_000_000_000n;
const TENTH_WETH_TIER_MIN_WEI = 100_000_000_000_000_000n;
const TWO_DECIMAL_STEP_WEI = 10_000_000_000_000_000n;
const THREE_DECIMAL_STEP_WEI = 1_000_000_000_000_000n;
const FOUR_DECIMAL_STEP_WEI = 100_000_000_000_000n;
const BPS_DENOMINATOR = 10_000n;
const OPEN_SEA_MIN_ITEM_OUTBID_BPS = 10_100n;
const OPEN_SEA_DEFAULT_REPOST_COOLDOWN_BAND_BPS = 110n;

// OpenSea enforces a 5-minute onchain-only cancel window after order creation.
export const OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS = 5 * 60 * 1000;
// OpenSea enforces a 2-hour repost cooldown after cancelling an item offer within the band.
export const OPEN_SEA_REPOST_COOLDOWN_MS = 2 * 60 * 60 * 1000;

// Largest valid WETH unit offer price at or below the amount; zero means no bid.
export function roundOpenSeaOfferPriceDown(amountWei: bigint): bigint {
    const stepWei = getOpenSeaOfferPriceStepWei(amountWei);
    return (amountWei / stepWei) * stepWei;
}

// Smallest valid WETH unit offer price at or above the amount; preserves zero.
export function roundOpenSeaOfferPriceUp(amountWei: bigint): bigint {
    const stepWei = getOpenSeaOfferPriceStepWei(amountWei);
    return ((amountWei + stepWei - 1n) / stepWei) * stepWei;
}

// The smallest price step for one WETH offer amount, including an empty/zero draft.
export function getOpenSeaOfferPriceStepWei(amountWei: bigint): bigint {
    if (amountWei < 0n) {
        throw new RangeError("Offer price must be non-negative");
    }
    if (amountWei >= WHOLE_WETH_TIER_MIN_WEI) {
        return TWO_DECIMAL_STEP_WEI;
    }
    if (amountWei >= TENTH_WETH_TIER_MIN_WEI) {
        return THREE_DECIMAL_STEP_WEI;
    }
    return FOUR_DECIMAL_STEP_WEI;
}

// Use the coarser endpoint step so a delta stays compatible across a mixed-tier range.
// Endpoints may be zero or temporarily reversed while the operator edits the form.
export function getOpenSeaBidDeltaStepWei(
    floorWei: bigint,
    ceilingWei: bigint,
): bigint {
    const floorStep = getOpenSeaOfferPriceStepWei(floorWei);
    const ceilingStep = getOpenSeaOfferPriceStepWei(ceilingWei);
    return floorStep > ceilingStep ? floorStep : ceilingStep;
}

// A configured UI delta must be positive and a whole number of the range's steps.
export function isValidOpenSeaBidDeltaWei(
    deltaWei: bigint,
    floorWei: bigint,
    ceilingWei: bigint,
): boolean {
    const stepWei = getOpenSeaBidDeltaStepWei(floorWei, ceilingWei);
    return deltaWei > 0n && deltaWei % stepWei === 0n;
}

// Closest positive compatible delta; halfway cases choose the larger value.
export function nearestOpenSeaBidDeltaWei(
    deltaWei: bigint,
    floorWei: bigint,
    ceilingWei: bigint,
): bigint {
    const stepWei = getOpenSeaBidDeltaStepWei(floorWei, ceilingWei);
    if (deltaWei <= stepWei) {
        return stepWei;
    }
    return ((deltaWei + stepWei / 2n) / stepWei) * stepWei;
}

// Minimum valid WETH item offer price that satisfies OpenSea's >= +1% outbid increment rule.
export function computeOpenSeaMinItemOutbidWei(
    bestItemOfferWei: bigint,
): bigint {
    if (bestItemOfferWei < 0n) {
        throw new RangeError("Offer price must be non-negative");
    }
    if (bestItemOfferWei === 0n) {
        return 0n;
    }
    const minOutbidRaw =
        (bestItemOfferWei * OPEN_SEA_MIN_ITEM_OUTBID_BPS +
            BPS_DENOMINATOR -
            1n) /
        BPS_DENOMINATOR;
    return roundOpenSeaOfferPriceUp(minOutbidRaw);
}

// Checks whether a candidate item offer sits inside OpenSea's post-cancellation repost cooldown band.
export function isWithinOpenSeaRepostCooldownBand(
    candidateWei: bigint,
    cancelledWei: bigint,
    toleranceBps: bigint = OPEN_SEA_DEFAULT_REPOST_COOLDOWN_BAND_BPS,
): boolean {
    if (candidateWei < 0n || cancelledWei < 0n || toleranceBps < 0n) {
        throw new RangeError(
            "Offer prices and cooldown tolerance must be non-negative",
        );
    }
    if (cancelledWei === 0n) {
        return false;
    }
    const diff =
        candidateWei >= cancelledWei
            ? candidateWei - cancelledWei
            : cancelledWei - candidateWei;
    return diff * BPS_DENOMINATOR <= cancelledWei * toleranceBps;
}

export type OpenSeaRepostCooldownBypassPricesWei = {
    minHigherWei: bigint;
    maxLowerWei: bigint | null;
};

// Computes the closest valid OpenSea WETH offer prices strictly outside the repost cooldown band.
export function computeOpenSeaRepostCooldownBypassPricesWei(
    cancelledWei: bigint,
    toleranceBps: bigint = OPEN_SEA_DEFAULT_REPOST_COOLDOWN_BAND_BPS,
): OpenSeaRepostCooldownBypassPricesWei {
    if (cancelledWei <= 0n) {
        throw new RangeError("Cancelled offer price must be positive");
    }
    if (toleranceBps < 0n) {
        throw new RangeError("Cooldown tolerance must be non-negative");
    }

    // Adding 1 wei clears the inclusive <= boundary in isWithinOpenSeaRepostCooldownBand.
    const minEscapeOffsetWei =
        (cancelledWei * toleranceBps) / BPS_DENOMINATOR + 1n;
    const minHigherWei = roundOpenSeaOfferPriceUp(
        cancelledWei + minEscapeOffsetWei,
    );
    const maxLowerRaw =
        cancelledWei > minEscapeOffsetWei
            ? cancelledWei - minEscapeOffsetWei
            : 0n;
    const maxLowerRounded = roundOpenSeaOfferPriceDown(maxLowerRaw);

    return {
        minHigherWei,
        maxLowerWei: maxLowerRounded > 0n ? maxLowerRounded : null,
    };
}
