import { describe, expect, it, vi } from "vitest";
import { parseGwei } from "viem";
import {
    EVM_PENDING_NONCE_POLICY,
    type EvmTransactionPolicyConfig,
    type EvmTransactionPolicyEvent,
} from "@artgod/shared/evm/transactions";
import {
    applyMandatedGasLimitHeadroom,
    assertAuthorizedTransactionFeeBounds,
    createTransactionPolicyEventLogger,
    freezeTransactionPolicyConfig,
    readRequiredPositiveGasEstimate,
} from "./viem-mandated-transaction.js";

const AUTHORIZED_FEES: EvmTransactionPolicyConfig["fees"] = {
    minPriorityFeePerGasWei: parseGwei("0.1"),
    priorityFeeHistoryBlockCount: 20,
    priorityFeeHistoryRewardPercentile: 70,
    baseFeeMultiplierBps: 12_500n,
    maxFeePerGasWei: parseGwei("20"),
};

describe("viem-mandated-transaction", () => {
    it("applies ceiling basis-point headroom to gas estimates", () => {
        expect(applyMandatedGasLimitHeadroom(65_000n)).toBe(78_000n);
        expect(applyMandatedGasLimitHeadroom(1n)).toBe(2n);
    });

    it("fails closed when gas estimation throws or returns non-positive gas", async () => {
        const onError = vi.fn();
        await expect(
            readRequiredPositiveGasEstimate({
                estimateGas: async () => 0n,
                onError,
                failureMessage: "Cannot enforce gas cap",
            }),
        ).rejects.toThrow("Cannot enforce gas cap");
        expect(onError).toHaveBeenCalledTimes(1);

        expect(
            await readRequiredPositiveGasEstimate({
                estimateGas: async () => 45_000n,
                onError,
                failureMessage: "Cannot enforce gas cap",
            }),
        ).toBe(45_000n);
    });

    it("enforces authorized fee caps, priority bounds, and worst-case gas fee invariant", () => {
        const gasLimit = 100_000n;
        const maxFeePerGasWei = parseGwei("10");
        const maxPriorityFeePerGasWei = parseGwei("1");
        const worstCase = gasLimit * maxFeePerGasWei;

        expect(() =>
            assertAuthorizedTransactionFeeBounds({
                label: "Test tx",
                gasLimit,
                maxFeePerGasWei,
                maxPriorityFeePerGasWei,
                expectedWorstCaseGasFeeWei: worstCase,
                authorizedFees: AUTHORIZED_FEES,
                maxTotalGasFeeWei: worstCase,
            }),
        ).not.toThrow();

        expect(() =>
            assertAuthorizedTransactionFeeBounds({
                label: "Test tx",
                gasLimit,
                maxFeePerGasWei: parseGwei("25"),
                maxPriorityFeePerGasWei,
                expectedWorstCaseGasFeeWei: gasLimit * parseGwei("25"),
                authorizedFees: AUTHORIZED_FEES,
                maxTotalGasFeeWei: gasLimit * parseGwei("30"),
            }),
        ).toThrow("Test tx maximum fee per gas exceeds the authorized cap");

        expect(() =>
            assertAuthorizedTransactionFeeBounds({
                label: "Test tx",
                gasLimit,
                maxFeePerGasWei,
                maxPriorityFeePerGasWei: parseGwei("11"),
                expectedWorstCaseGasFeeWei: worstCase,
                authorizedFees: AUTHORIZED_FEES,
                maxTotalGasFeeWei: worstCase,
            }),
        ).toThrow(
            "Test tx priority fee is outside the authorized relationship",
        );

        expect(() =>
            assertAuthorizedTransactionFeeBounds({
                label: "Test tx",
                gasLimit,
                maxFeePerGasWei,
                maxPriorityFeePerGasWei,
                expectedWorstCaseGasFeeWei: worstCase,
                authorizedFees: AUTHORIZED_FEES,
                maxTotalGasFeeWei: worstCase - 1n,
            }),
        ).toThrow("Test tx worst-case gas fee exceeds the authorized cap");
    });

    it("routes warning vs info transaction policy events with structured fields", () => {
        const info = vi.fn();
        const warn = vi.fn();
        const onEvent = createTransactionPolicyEventLogger({
            log: { info, warn },
            warningMessage: "Policy warning",
            infoMessage: "Policy info",
        });

        const warningEvent: EvmTransactionPolicyEvent = {
            type: "pending_nonce_detected",
            context: "seaport_onchain_cancel",
            fromAddress: "0x1111111111111111111111111111111111111111",
            latestNonce: 5,
            pendingNonce: 7,
        };
        const infoEvent: EvmTransactionPolicyEvent = {
            type: "nonce_read",
            context: "seaport_onchain_cancel",
            fromAddress: "0x1111111111111111111111111111111111111111",
            blockTag: "latest",
            nonce: 5,
        };

        onEvent(warningEvent);
        onEvent(infoEvent);

        expect(warn).toHaveBeenCalledWith(
            "transactionPolicyPendingNonceDetected",
            "Policy warning",
            expect.objectContaining({
                pendingCount: 2,
                latestNonce: 5,
                pendingNonce: 7,
            }),
        );
        expect(info).toHaveBeenCalledWith(
            "transactionPolicyNonceRead",
            "Policy info",
            expect.objectContaining({
                blockTag: "latest",
                nonce: 5,
            }),
        );
    });

    it("freezes nested transaction policy config objects", () => {
        const frozen = freezeTransactionPolicyConfig({
            fees: AUTHORIZED_FEES,
            nonce: { pendingNoncePolicy: EVM_PENDING_NONCE_POLICY.Fail },
        });
        expect(Object.isFrozen(frozen)).toBe(true);
        expect(Object.isFrozen(frozen.fees)).toBe(true);
        expect(Object.isFrozen(frozen.nonce)).toBe(true);
    });
});
