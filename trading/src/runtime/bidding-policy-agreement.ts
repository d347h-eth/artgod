import type { EvmTransactionPolicyConfig } from "@artgod/shared/evm/transactions";
import type { EnabledBiddingConfig } from "../config/trading-config.js";
import { BIDDING_RUNTIME_ENV_KEY } from "../config/bidding-defaults.js";
import type { BiddingStartPolicy } from "../domain/bidding-start-policy.js";

// Rejects typed config drift before any transaction-capable runtime adapter is composed.
export function assertBiddingPolicyMatchesConfig(
    config: EnabledBiddingConfig,
    policy: BiddingStartPolicy,
): void {
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.WethAllowanceCapEth,
        config.wethAllowanceCapWei,
        policy.wethAllowanceCapWei,
    );
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.TrustOpenSeaSignedZoneTraitOffers,
        config.trustOpenSeaSignedZoneTraitOffers,
        policy.trustOpenSeaSignedZoneTraitOffers,
    );
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.TxMinPriorityFeeGwei,
        config.transactionPolicy.fees.minPriorityFeePerGasWei,
        policy.wethApproval.minPriorityFeePerGasWei,
    );
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.TxMaxFeeGwei,
        config.transactionPolicy.fees.maxFeePerGasWei,
        policy.wethApproval.maxFeePerGasWei,
    );
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.WethApprovalMaxGasFeeEth,
        config.wethApprovalMaxGasFeeWei,
        policy.wethApproval.maxTotalGasFeeWei,
    );
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.OnchainCancelMaxGasFeeEth,
        config.onchainCancelMaxGasFeeWei,
        policy.onchainCancelMaxGasFeeWei,
    );
    assertEqual(
        BIDDING_RUNTIME_ENV_KEY.TxPendingNoncePolicy,
        config.transactionPolicy.nonce.pendingNoncePolicy,
        policy.wethApproval.pendingNoncePolicy,
    );
}

// Combines wallet limits with config-owned estimator tuning.
export function buildApprovalTransactionPolicy(
    config: EnabledBiddingConfig,
    policy: BiddingStartPolicy,
): EvmTransactionPolicyConfig {
    return {
        fees: {
            minPriorityFeePerGasWei:
                policy.wethApproval.minPriorityFeePerGasWei,
            maxFeePerGasWei: policy.wethApproval.maxFeePerGasWei,
            priorityFeeHistoryBlockCount:
                config.transactionPolicy.fees.priorityFeeHistoryBlockCount,
            priorityFeeHistoryRewardPercentile:
                config.transactionPolicy.fees
                    .priorityFeeHistoryRewardPercentile,
            baseFeeMultiplierBps:
                config.transactionPolicy.fees.baseFeeMultiplierBps,
        },
        nonce: {
            pendingNoncePolicy: policy.wethApproval.pendingNoncePolicy,
        },
    };
}

function assertEqual<T extends bigint | boolean | string>(
    setting: string,
    configValue: T,
    reviewedValue: T,
): void {
    if (configValue !== reviewedValue) {
        throw new Error(
            `Bidding start policy does not match typed runtime config for ${setting}`,
        );
    }
}
