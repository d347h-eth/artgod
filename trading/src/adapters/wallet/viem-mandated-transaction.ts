import {
    formatEvmTransactionPolicyEvent,
    formatFeeMultiplierBps,
    formatOptionalGwei,
    formatWeiAsGwei,
    type EvmTransactionPolicyConfig,
    type EvmTransactionPolicyEvent,
} from "@artgod/shared/evm/transactions";
import { createBiddingComponentLogger } from "../../utils/bidding-log.js";

const BASIS_POINTS_DENOMINATOR = 10_000n;

// Deterministic gas-limit headroom (+20%) applied above RPC estimates on mandated write transactions.
export const MANDATED_TX_GAS_LIMIT_HEADROOM_BPS = 12_000n;

type ComponentLogger = Pick<
    ReturnType<typeof createBiddingComponentLogger>,
    "info" | "warn"
>;

// Rounds up a gas estimate by basis points (e.g. 12_000 bps -> 1.2x).
export function applyMandatedGasLimitHeadroom(
    gasEstimate: bigint,
    headroomBps: bigint = MANDATED_TX_GAS_LIMIT_HEADROOM_BPS,
): bigint {
    return (
        (gasEstimate * headroomBps + BASIS_POINTS_DENOMINATOR - 1n) /
        BASIS_POINTS_DENOMINATOR
    );
}

// Shallow-freezes the nested fee and nonce sections of an immutable transaction policy config.
export function freezeTransactionPolicyConfig(
    config: EvmTransactionPolicyConfig,
): Readonly<EvmTransactionPolicyConfig> {
    return Object.freeze({
        fees: Object.freeze({ ...config.fees }),
        nonce: Object.freeze({ ...config.nonce }),
    });
}

// Reads a required positive gas estimate and fails closed if RPC estimation errors or returns <= 0.
export async function readRequiredPositiveGasEstimate(params: {
    estimateGas: () => Promise<bigint>;
    onError: (error: unknown) => void;
    failureMessage: string;
}): Promise<bigint> {
    try {
        const gasEstimate = await params.estimateGas();
        if (gasEstimate <= 0n) {
            throw new Error("RPC returned a non-positive gas estimate");
        }
        return gasEstimate;
    } catch (error) {
        params.onError(error);
        throw new Error(params.failureMessage, { cause: error });
    }
}

// Verifies final fee parameters against the mandate's fee caps and total-gas budget immediately before broadcast.
export function assertAuthorizedTransactionFeeBounds(params: {
    label: string;
    gasLimit: bigint;
    maxFeePerGasWei: bigint;
    maxPriorityFeePerGasWei: bigint;
    expectedWorstCaseGasFeeWei: bigint;
    authorizedFees: EvmTransactionPolicyConfig["fees"];
    maxTotalGasFeeWei: bigint;
}): void {
    if (params.maxFeePerGasWei > params.authorizedFees.maxFeePerGasWei) {
        throw new Error(
            `${params.label} maximum fee per gas exceeds the authorized cap`,
        );
    }
    if (
        params.maxPriorityFeePerGasWei <
            params.authorizedFees.minPriorityFeePerGasWei ||
        params.maxPriorityFeePerGasWei > params.maxFeePerGasWei
    ) {
        throw new Error(
            `${params.label} priority fee is outside the authorized relationship`,
        );
    }
    const worstCaseGasFeeWei = params.gasLimit * params.maxFeePerGasWei;
    if (
        worstCaseGasFeeWei !== params.expectedWorstCaseGasFeeWei ||
        worstCaseGasFeeWei > params.maxTotalGasFeeWei
    ) {
        throw new Error(
            `${params.label} worst-case gas fee exceeds the authorized cap`,
        );
    }
}

// Creates a structured EvmTransactionPolicyService event logger shared across mandated write adapters.
export function createTransactionPolicyEventLogger(params: {
    log: ComponentLogger;
    warningMessage: string;
    infoMessage: string;
}): (event: EvmTransactionPolicyEvent) => void {
    return (event: EvmTransactionPolicyEvent): void => {
        const action = transactionPolicyEventAction(event);
        const fields = transactionPolicyEventFields(event);
        if (
            event.type === "read_failed" ||
            event.type === "pending_nonce_detected"
        ) {
            params.log.warn(action, params.warningMessage, fields);
            return;
        }
        params.log.info(action, params.infoMessage, fields);
    };
}

function transactionPolicyEventAction(
    event: EvmTransactionPolicyEvent,
): string {
    switch (event.type) {
        case "read_started":
            return "transactionPolicyReadStarted";
        case "read_failed":
            return "transactionPolicyReadFailed";
        case "latest_block_read":
            return "transactionPolicyLatestBlockRead";
        case "fee_estimate_read":
            return "transactionPolicyFeeEstimateRead";
        case "fee_history_read":
            return "transactionPolicyFeeHistoryRead";
        case "nonce_read":
            return "transactionPolicyNonceRead";
        case "pending_nonce_detected":
            return "transactionPolicyPendingNonceDetected";
        case "fee_policy_resolved":
            return "transactionPolicyResolved";
    }
}

function transactionPolicyEventFields(
    event: EvmTransactionPolicyEvent,
): Record<string, unknown> {
    const base = {
        policyEventType: event.type,
        policyContext: event.context,
        fromAddress: event.fromAddress,
        policySummary: formatEvmTransactionPolicyEvent(event),
    };

    switch (event.type) {
        case "read_started":
            return { ...base, readAction: event.action };
        case "read_failed":
            return {
                ...base,
                readAction: event.action,
                errorMessage: event.error,
            };
        case "latest_block_read":
            return {
                ...base,
                blockNumber: event.blockNumber?.toString() ?? null,
                baseFeePerGasWei: event.baseFeePerGasWei?.toString() ?? null,
                baseFeePerGasGwei: formatOptionalGwei(event.baseFeePerGasWei),
            };
        case "fee_estimate_read":
            return {
                ...base,
                gasPriceWei: event.gasPriceWei?.toString() ?? null,
                gasPriceGwei: formatOptionalGwei(event.gasPriceWei),
                maxFeePerGasWei: event.maxFeePerGasWei?.toString() ?? null,
                maxFeePerGasGwei: formatOptionalGwei(event.maxFeePerGasWei),
                maxPriorityFeePerGasWei:
                    event.maxPriorityFeePerGasWei?.toString() ?? null,
                maxPriorityFeePerGasGwei: formatOptionalGwei(
                    event.maxPriorityFeePerGasWei,
                ),
            };
        case "fee_history_read":
            return {
                ...base,
                blockCount: event.blockCount,
                rewardPercentile: event.rewardPercentile,
                rewardSampleWei: event.rewardSamples.map((sample) =>
                    sample.toString(),
                ),
                selectedPriorityFeePerGasWei:
                    event.selectedPriorityFeePerGasWei?.toString() ?? null,
                selectedPriorityFeePerGasGwei: formatOptionalGwei(
                    event.selectedPriorityFeePerGasWei,
                ),
            };
        case "nonce_read":
            return {
                ...base,
                blockTag: event.blockTag,
                nonce: event.nonce,
            };
        case "pending_nonce_detected":
            return {
                ...base,
                latestNonce: event.latestNonce,
                pendingNonce: event.pendingNonce,
                pendingCount: event.pendingNonce - event.latestNonce,
            };
        case "fee_policy_resolved":
            return {
                ...base,
                blockNumber: event.blockNumber?.toString() ?? null,
                baseFeePerGasWei: event.baseFeePerGasWei.toString(),
                baseFeePerGasGwei: formatWeiAsGwei(event.baseFeePerGasWei),
                nodeMaxFeePerGasWei:
                    event.nodeMaxFeePerGasWei?.toString() ?? null,
                nodeMaxFeePerGasGwei: formatOptionalGwei(
                    event.nodeMaxFeePerGasWei,
                ),
                nodeMaxPriorityFeePerGasWei:
                    event.nodeMaxPriorityFeePerGasWei?.toString() ?? null,
                nodeMaxPriorityFeePerGasGwei: formatOptionalGwei(
                    event.nodeMaxPriorityFeePerGasWei,
                ),
                feeHistoryPriorityFeePerGasWei:
                    event.feeHistoryPriorityFeePerGasWei?.toString() ?? null,
                feeHistoryPriorityFeePerGasGwei: formatOptionalGwei(
                    event.feeHistoryPriorityFeePerGasWei,
                ),
                configuredMinPriorityFeePerGasWei:
                    event.configuredMinPriorityFeePerGasWei.toString(),
                configuredMinPriorityFeePerGasGwei: formatWeiAsGwei(
                    event.configuredMinPriorityFeePerGasWei,
                ),
                configuredPriorityFeeHistoryBlockCount:
                    event.configuredPriorityFeeHistoryBlockCount,
                configuredPriorityFeeHistoryRewardPercentile:
                    event.configuredPriorityFeeHistoryRewardPercentile,
                configuredBaseFeeMultiplier: formatFeeMultiplierBps(
                    event.configuredBaseFeeMultiplierBps,
                ),
                configuredMaxFeePerGasWei:
                    event.configuredMaxFeePerGasWei.toString(),
                configuredMaxFeePerGasGwei: formatWeiAsGwei(
                    event.configuredMaxFeePerGasWei,
                ),
                maxPriorityFeePerGasWei:
                    event.maxPriorityFeePerGasWei.toString(),
                maxPriorityFeePerGasGwei: formatWeiAsGwei(
                    event.maxPriorityFeePerGasWei,
                ),
                uncappedMaxFeePerGasWei:
                    event.uncappedMaxFeePerGasWei.toString(),
                uncappedMaxFeePerGasGwei: formatWeiAsGwei(
                    event.uncappedMaxFeePerGasWei,
                ),
                maxFeePerGasWei: event.maxFeePerGasWei.toString(),
                maxFeePerGasGwei: formatWeiAsGwei(event.maxFeePerGasWei),
                latestNonce: event.latestNonce,
                pendingNonce: event.pendingNonce,
            };
    }
}
