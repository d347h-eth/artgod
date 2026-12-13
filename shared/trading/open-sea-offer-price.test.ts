import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { parseEther } from "viem";
import {
    OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS,
    OPEN_SEA_REPOST_COOLDOWN_MS,
    computeOpenSeaMinItemOutbidWei,
    computeOpenSeaRepostCooldownBypassPricesWei,
    getOpenSeaBidDeltaStepWei,
    getOpenSeaOfferPriceStepWei,
    isValidOpenSeaBidDeltaWei,
    isWithinOpenSeaRepostCooldownBand,
    nearestOpenSeaBidDeltaWei,
    roundOpenSeaOfferPriceDown,
    roundOpenSeaOfferPriceUp,
} from "./open-sea-offer-price.js";

describe("OpenSea WETH offer price precision", () => {
    it.each([
        ["0", "0", "0"],
        ["0.000000000000000001", "0", "0.0001"],
        ["0.000099999999999999", "0", "0.0001"],
        ["0.0001", "0.0001", "0.0001"],
        ["0.054234567890123456", "0.0542", "0.0543"],
        ["0.0999", "0.0999", "0.0999"],
        ["0.099999999999999999", "0.0999", "0.1"],
        ["0.1", "0.1", "0.1"],
        ["0.100000000000000001", "0.1", "0.101"],
        ["0.235678901234567891", "0.235", "0.236"],
        ["0.999", "0.999", "0.999"],
        ["0.999999999999999999", "0.999", "1"],
        ["1", "1", "1"],
        ["1.000000000000000001", "1", "1.01"],
        ["1.3016563", "1.3", "1.31"],
        ["13.2002", "13.2", "13.21"],
        ["1000000000.123456789012345678", "1000000000.12", "1000000000.13"],
    ])("rounds %s WETH within the correct price tier", (input, down, up) => {
        const amountWei = parseEther(input);
        const roundedDown = roundOpenSeaOfferPriceDown(amountWei);
        const roundedUp = roundOpenSeaOfferPriceUp(amountWei);

        assert.equal(roundedDown, parseEther(down));
        assert.equal(roundedUp, parseEther(up));
        assert.ok(roundedDown <= amountWei);
        assert.ok(roundedUp >= amountWei);
        assert.equal(roundOpenSeaOfferPriceUp(roundedDown), roundedDown);
        assert.equal(roundOpenSeaOfferPriceDown(roundedUp), roundedUp);
    });

    it("rejects negative prices in both rounding directions", () => {
        assert.throws(() => roundOpenSeaOfferPriceDown(-1n), /non-negative/);
        assert.throws(() => roundOpenSeaOfferPriceUp(-1n), /non-negative/);
    });
});

describe("OpenSea bidding delta precision", () => {
    it.each([
        ["0", "0", "0.0001"],
        ["0.01", "0.0999", "0.0001"],
        ["0.0999", "0.1", "0.001"],
        ["0.1", "0.999", "0.001"],
        ["0.9", "1", "0.01"],
        ["1.3", "1.4", "0.01"],
        ["20", "30", "0.01"],
        ["1.3", "0.4", "0.01"],
    ])("uses a %s to %s WETH range step of %s", (floor, ceiling, step) => {
        expectStep(floor, ceiling, step);
    });

    it.each([
        ["-0.1", "0.1"],
        ["0.1", "-0.1"],
    ])("rejects negative endpoints (%s, %s)", (floor, ceiling) => {
        assert.throws(
            () =>
                getOpenSeaBidDeltaStepWei(
                    parseEther(floor),
                    parseEther(ceiling),
                ),
            /non-negative/,
        );
    });

    it.each([
        ["0", false, "0.01"],
        ["-1", false, "0.01"],
        ["0.001", false, "0.01"],
        ["0.01", true, "0.01"],
        ["0.014999999999999999", false, "0.01"],
        ["0.015", false, "0.02"],
        ["0.015000000000000001", false, "0.02"],
        ["0.019999999999999999", false, "0.02"],
        ["0.02", true, "0.02"],
        ["0.025", false, "0.03"],
        ["2", true, "2"],
    ])(
        "validates and suggests the closest delta for %s WETH",
        (delta, valid, expected) => {
            const floor = parseEther("1.3");
            const ceiling = parseEther("1.4");
            const amount = parseEther(delta);
            const nearest = nearestOpenSeaBidDeltaWei(amount, floor, ceiling);
            assert.equal(
                isValidOpenSeaBidDeltaWei(amount, floor, ceiling),
                valid,
            );
            assert.equal(nearest, parseEther(expected));
            assert.ok(isValidOpenSeaBidDeltaWei(nearest, floor, ceiling));
            assert.equal(
                nearestOpenSeaBidDeltaWei(nearest, floor, ceiling),
                nearest,
            );
        },
    );

    it.each([
        ["0.00015", "0.01", "0.09", "0.0002"],
        ["0.0044", "0.3", "0.4", "0.004"],
        ["0.0045", "0.3", "0.4", "0.005"],
        ["0.0001", "0.09", "0.1", "0.001"],
        ["0.001", "0.9", "1", "0.01"],
        ["0.01", "1.3", "1.3", "0.01"],
    ])(
        "suggests %s within %s to %s WETH as %s",
        (delta, floor, ceiling, expected) => {
            assert.equal(
                nearestOpenSeaBidDeltaWei(
                    parseEther(delta),
                    parseEther(floor),
                    parseEther(ceiling),
                ),
                parseEther(expected),
            );
        },
    );
});

function expectStep(floor: string, ceiling: string, step: string): void {
    assert.equal(
        getOpenSeaBidDeltaStepWei(parseEther(floor), parseEther(ceiling)),
        parseEther(step),
    );
    assert.equal(
        getOpenSeaOfferPriceStepWei(parseEther(ceiling)),
        getOpenSeaBidDeltaStepWei(0n, parseEther(ceiling)),
    );
}

describe("OpenSea item outbid and repost cooldown helpers", () => {
    it("exports canonical OpenSea policy window durations", () => {
        assert.equal(OPEN_SEA_ONCHAIN_CANCEL_WINDOW_MS, 5 * 60 * 1000);
        assert.equal(OPEN_SEA_REPOST_COOLDOWN_MS, 2 * 60 * 60 * 1000);
    });

    it.each([
        ["0", "0"],
        ["0.0001", "0.0002"],
        ["0.05", "0.0505"],
        ["0.099", "0.1"],
        ["0.5", "0.505"],
        ["1", "1.01"],
        ["1.32", "1.34"],
        ["2.5", "2.53"],
    ])(
        "computes >= +1% legal item outbid for %s WETH as %s WETH",
        (best, expected) => {
            const bestWei = parseEther(best);
            const minOutbid = computeOpenSeaMinItemOutbidWei(bestWei);
            assert.equal(minOutbid, parseEther(expected));
            assert.equal(roundOpenSeaOfferPriceUp(minOutbid), minOutbid);
            if (bestWei > 0n) {
                assert.ok(minOutbid * 10_000n >= bestWei * 10_100n);
            }
        },
    );

    it("rejects negative prices in computeOpenSeaMinItemOutbidWei", () => {
        assert.throws(
            () => computeOpenSeaMinItemOutbidWei(-1n),
            /non-negative/,
        );
    });

    it.each([
        ["1", "1", true],
        ["1.01", "1", true],
        ["0.99", "1", true],
        ["1.011", "1", true],
        ["1.012", "1", false],
        ["0.988", "1", false],
        ["1", "0", false],
    ])(
        "classifies candidate %s vs cancelled %s within default repost cooldown band as %s",
        (candidate, cancelled, expected) => {
            assert.equal(
                isWithinOpenSeaRepostCooldownBand(
                    parseEther(candidate),
                    parseEther(cancelled),
                ),
                expected,
            );
        },
    );

    it("supports custom tolerance bps and rejects negative inputs", () => {
        assert.equal(
            isWithinOpenSeaRepostCooldownBand(
                parseEther("1.02"),
                parseEther("1"),
                200n,
            ),
            true,
        );
        assert.throws(
            () => isWithinOpenSeaRepostCooldownBand(-1n, 1n),
            /non-negative/,
        );
        assert.throws(
            () => isWithinOpenSeaRepostCooldownBand(1n, -1n),
            /non-negative/,
        );
        assert.throws(
            () => isWithinOpenSeaRepostCooldownBand(1n, 1n, -1n),
            /non-negative/,
        );
    });

    it.each([
        ["0.0001", "0.0002", null],
        ["0.0007", "0.0008", "0.0006"],
        ["0.0999", "0.101", "0.0988"],
        ["0.1", "0.102", "0.0988"],
        ["0.15", "0.152", "0.148"],
        ["1", "1.02", "0.988"],
        ["1.25", "1.27", "1.23"],
        ["10", "10.12", "9.88"],
    ])(
        "computes tightest valid WETH cooldown bypass prices for %s WETH (%s up, %s down)",
        (cancelled, expectedHigher, expectedLower) => {
            const cancelledWei = parseEther(cancelled);
            const bypass =
                computeOpenSeaRepostCooldownBypassPricesWei(cancelledWei);
            assert.equal(bypass.minHigherWei, parseEther(expectedHigher));
            assert.equal(
                bypass.maxLowerWei,
                expectedLower === null ? null : parseEther(expectedLower),
            );
            // Both returned bounds must be strictly outside the cooldown band and valid OpenSea steps.
            assert.equal(
                isWithinOpenSeaRepostCooldownBand(
                    bypass.minHigherWei,
                    cancelledWei,
                ),
                false,
            );
            assert.equal(
                roundOpenSeaOfferPriceUp(bypass.minHigherWei),
                bypass.minHigherWei,
            );
            const higherStep = getOpenSeaOfferPriceStepWei(
                bypass.minHigherWei - 1n,
            );
            const oneStepBelowHigher = bypass.minHigherWei - higherStep;
            if (oneStepBelowHigher >= cancelledWei) {
                assert.equal(
                    isWithinOpenSeaRepostCooldownBand(
                        oneStepBelowHigher,
                        cancelledWei,
                    ),
                    true,
                );
            }
            if (bypass.maxLowerWei !== null) {
                assert.equal(
                    isWithinOpenSeaRepostCooldownBand(
                        bypass.maxLowerWei,
                        cancelledWei,
                    ),
                    false,
                );
                assert.equal(
                    roundOpenSeaOfferPriceDown(bypass.maxLowerWei),
                    bypass.maxLowerWei,
                );
                const lowerStep = getOpenSeaOfferPriceStepWei(
                    bypass.maxLowerWei,
                );
                assert.equal(
                    isWithinOpenSeaRepostCooldownBand(
                        bypass.maxLowerWei + lowerStep,
                        cancelledWei,
                    ),
                    true,
                );
            }
        },
    );

    it("returns null lower bound when the escape offset reaches or exceeds the cancelled price", () => {
        const dust = computeOpenSeaRepostCooldownBypassPricesWei(1n);
        assert.equal(dust.minHigherWei, parseEther("0.0001"));
        assert.equal(dust.maxLowerWei, null);

        const fullBand = computeOpenSeaRepostCooldownBypassPricesWei(
            parseEther("1"),
            10_000n,
        );
        assert.equal(fullBand.minHigherWei, parseEther("2.01"));
        assert.equal(fullBand.maxLowerWei, null);
    });

    it("rejects non-positive cancelled price or negative tolerance in bypass helper", () => {
        assert.throws(
            () => computeOpenSeaRepostCooldownBypassPricesWei(0n),
            /positive/,
        );
        assert.throws(
            () =>
                computeOpenSeaRepostCooldownBypassPricesWei(
                    parseEther("1"),
                    -1n,
                ),
            /non-negative/,
        );
    });
});
