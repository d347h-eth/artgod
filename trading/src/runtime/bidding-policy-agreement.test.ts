import { describe, expect, it } from "vitest";
import { BiddingStartPolicy } from "../domain/bidding-start-policy.js";
import type { EnabledBiddingConfig } from "../config/trading-config.js";
import {
    assertBiddingPolicyMatchesConfig,
    buildApprovalTransactionPolicy,
} from "./bidding-policy-agreement.js";

describe("bidding policy agreement", () => {
    it("accepts exact typed agreement and keeps estimator tuning outside the policy", () => {
        const config = biddingConfig();
        const policy = reviewedLimits();

        expect(() =>
            assertBiddingPolicyMatchesConfig(config, policy),
        ).not.toThrow();
        expect(buildApprovalTransactionPolicy(config, policy)).toEqual(
            config.transactionPolicy,
        );
    });

    it.each([
        [
            "allowance",
            (config: EnabledBiddingConfig) =>
                (config.wethAllowanceCapWei = 101n),
        ],
        [
            "trait trust",
            (config: EnabledBiddingConfig) =>
                (config.trustOpenSeaSignedZoneTraitOffers = false),
        ],
        [
            "minimum priority fee",
            (config: EnabledBiddingConfig) =>
                (config.transactionPolicy.fees.minPriorityFeePerGasWei = 2n),
        ],
        [
            "maximum fee per gas",
            (config: EnabledBiddingConfig) =>
                (config.transactionPolicy.fees.maxFeePerGasWei = 11n),
        ],
        [
            "maximum total fee",
            (config: EnabledBiddingConfig) =>
                (config.wethApprovalMaxGasFeeWei = 1001n),
        ],
        [
            "onchain cancel maximum total fee",
            (config: EnabledBiddingConfig) =>
                (config.onchainCancelMaxGasFeeWei = 2001n),
        ],
    ])("rejects %s drift", (_label, mutate) => {
        const config = biddingConfig();
        mutate(config);

        expect(() =>
            assertBiddingPolicyMatchesConfig(config, reviewedLimits()),
        ).toThrow("does not match typed runtime config");
    });
});

function reviewedLimits(): BiddingStartPolicy {
    return BiddingStartPolicy.parse({
        wethAllowanceCapWei: "100",
        trustOpenSeaSignedZoneTraitOffers: true,
        wethApproval: {
            minPriorityFeePerGasWei: "1",
            maxFeePerGasWei: "10",
            maxTotalGasFeeWei: "1000",
            pendingNoncePolicy: "fail",
        },
        onchainCancelMaxGasFeeWei: "2000",
    });
}

function biddingConfig(): EnabledBiddingConfig {
    return {
        enabled: true,
        wethAllowanceCapWei: 100n,
        wethApprovalMaxGasFeeWei: 1000n,
        onchainCancelMaxGasFeeWei: 2000n,
        trustOpenSeaSignedZoneTraitOffers: true,
        transactionPolicy: {
            fees: {
                minPriorityFeePerGasWei: 1n,
                maxFeePerGasWei: 10n,
                priorityFeeHistoryBlockCount: 20,
                priorityFeeHistoryRewardPercentile: 70,
                baseFeeMultiplierBps: 12_500n,
            },
            nonce: { pendingNoncePolicy: "fail" },
        },
    } as EnabledBiddingConfig;
}
