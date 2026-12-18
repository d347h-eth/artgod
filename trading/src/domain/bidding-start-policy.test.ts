import { describe, it, expect } from "vitest";
import { maxUint256 } from "viem";
import { BiddingStartPolicy } from "./bidding-start-policy.js";

describe("BiddingStartPolicy", () => {
    it("keeps zero allowance and disabled onchain cancellation frozen", () => {
        const raw = serializedStartPolicy();
        raw.wethAllowanceCapWei = "0";
        raw.onchainCancelMaxGasFeeWei = "0";
        const policy = BiddingStartPolicy.parse(raw);
        expect(policy.wethAllowanceCapWei).toBe(0n);
        expect(policy.onchainCancelMaxGasFeeWei).toBe(0n);
        expect(policy.wethApproval.maxFeePerGasWei).toBe(10n);
        expect(policy.trustOpenSeaSignedZoneTraitOffers).toBe(true);
        expect(Object.isFrozen(policy)).toBe(true);
        expect(Object.isFrozen(policy.wethApproval)).toBe(true);
        expect(policy.toJSON()).toEqual(raw);
    });

    it.each([
        ["missing policy", undefined],
        [
            "non-canonical allowance",
            {
                ...serializedStartPolicy(),
                wethAllowanceCapWei: "01",
            },
        ],
        [
            "overflow allowance",
            {
                ...serializedStartPolicy(),
                wethAllowanceCapWei: (maxUint256 + 1n).toString(),
            },
        ],
        [
            "zero priority fee",
            {
                ...serializedStartPolicy(),
                wethApproval: {
                    ...serializedStartPolicy().wethApproval,
                    minPriorityFeePerGasWei: "0",
                },
            },
        ],
        [
            "priority above max fee",
            {
                ...serializedStartPolicy(),
                wethApproval: {
                    ...serializedStartPolicy().wethApproval,
                    minPriorityFeePerGasWei: "11",
                },
            },
        ],
        [
            "unsupported pending nonce policy",
            {
                ...serializedStartPolicy(),
                wethApproval: {
                    ...serializedStartPolicy().wethApproval,
                    pendingNoncePolicy: "replace",
                },
            },
        ],
        [
            "non-canonical onchain cancel gas fee",
            {
                ...serializedStartPolicy(),
                onchainCancelMaxGasFeeWei: "01",
            },
        ],
    ])("rejects %s", (_label, startPolicy) => {
        expect(() => BiddingStartPolicy.parse(startPolicy)).toThrow();
    });
});

function serializedStartPolicy() {
    return {
        wethAllowanceCapWei: "100",
        trustOpenSeaSignedZoneTraitOffers: true,
        wethApproval: {
            minPriorityFeePerGasWei: "1",
            maxFeePerGasWei: "10",
            maxTotalGasFeeWei: "1000",
            pendingNoncePolicy: "fail",
        },
        onchainCancelMaxGasFeeWei: "2000",
    };
}
