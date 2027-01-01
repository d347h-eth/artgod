import {
    EVM_PENDING_NONCE_POLICY,
    type EvmPendingNoncePolicy,
} from "@artgod/shared/evm/transactions";
import { maxUint256 } from "viem";

const POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]*$/;
const NON_NEGATIVE_INTEGER_PATTERN = /^(0|[1-9][0-9]*)$/;

export type BiddingWethApprovalPolicySnapshot = {
    minPriorityFeePerGasWei: string;
    maxFeePerGasWei: string;
    maxTotalGasFeeWei: string;
    pendingNoncePolicy: EvmPendingNoncePolicy;
};

export type BiddingStartPolicySnapshot = {
    wethAllowanceCapWei: string;
    trustOpenSeaSignedZoneTraitOffers: boolean;
    wethApproval: BiddingWethApprovalPolicySnapshot;
    onchainCancelMaxGasFeeWei: string;
};

// Owns the canonical allowance, trait-trust, approval, and onchain-cancel authority for one process.
export class BiddingStartPolicy {
    public readonly wethAllowanceCapWei: bigint;
    public readonly trustOpenSeaSignedZoneTraitOffers: boolean;
    public readonly wethApproval: Readonly<{
        minPriorityFeePerGasWei: bigint;
        maxFeePerGasWei: bigint;
        maxTotalGasFeeWei: bigint;
        pendingNoncePolicy: EvmPendingNoncePolicy;
    }>;
    public readonly onchainCancelMaxGasFeeWei: bigint;

    private constructor(
        wethAllowanceCapWei: bigint,
        trustOpenSeaSignedZoneTraitOffers: boolean,
        wethApproval: {
            minPriorityFeePerGasWei: bigint;
            maxFeePerGasWei: bigint;
            maxTotalGasFeeWei: bigint;
            pendingNoncePolicy: EvmPendingNoncePolicy;
        },
        onchainCancelMaxGasFeeWei: bigint,
    ) {
        this.wethAllowanceCapWei = wethAllowanceCapWei;
        this.trustOpenSeaSignedZoneTraitOffers =
            trustOpenSeaSignedZoneTraitOffers;
        this.wethApproval = Object.freeze(wethApproval);
        this.onchainCancelMaxGasFeeWei = onchainCancelMaxGasFeeWei;
        Object.freeze(this);
    }

    // Parses the complete global authority before any runtime adapter is composed.
    public static parse(raw: unknown): BiddingStartPolicy {
        if (!isRecord(raw)) {
            throw new BiddingStartPolicyError("start policy must be an object");
        }
        if (typeof raw.trustOpenSeaSignedZoneTraitOffers !== "boolean") {
            throw new BiddingStartPolicyError(
                "start policy trait trust must be a boolean",
            );
        }
        if (!isRecord(raw.wethApproval)) {
            throw new BiddingStartPolicyError(
                "WETH approval policy must be an object",
            );
        }

        const wethAllowanceCapWei = requireCanonicalUint(
            raw.wethAllowanceCapWei,
            "WETH allowance cap",
            true,
        );
        const minPriorityFeePerGasWei = requireCanonicalUint(
            raw.wethApproval.minPriorityFeePerGasWei,
            "WETH approval minimum priority fee per gas",
            false,
        );
        const maxFeePerGasWei = requireCanonicalUint(
            raw.wethApproval.maxFeePerGasWei,
            "WETH approval maximum fee per gas",
            false,
        );
        const maxTotalGasFeeWei = requireCanonicalUint(
            raw.wethApproval.maxTotalGasFeeWei,
            "WETH approval maximum total gas fee",
            false,
        );
        const onchainCancelMaxGasFeeWei = requireCanonicalUint(
            raw.onchainCancelMaxGasFeeWei,
            "onchain cancel maximum total gas fee",
            true,
        );
        if (minPriorityFeePerGasWei > maxFeePerGasWei) {
            throw new BiddingStartPolicyError(
                "WETH approval minimum priority fee per gas exceeds maximum fee per gas",
            );
        }
        if (
            raw.wethApproval.pendingNoncePolicy !==
            EVM_PENDING_NONCE_POLICY.Fail
        ) {
            throw new BiddingStartPolicyError(
                "WETH approval pending nonce policy is unsupported",
            );
        }

        return new BiddingStartPolicy(
            wethAllowanceCapWei,
            raw.trustOpenSeaSignedZoneTraitOffers,
            {
                minPriorityFeePerGasWei,
                maxFeePerGasWei,
                maxTotalGasFeeWei,
                pendingNoncePolicy: EVM_PENDING_NONCE_POLICY.Fail,
            },
            onchainCancelMaxGasFeeWei,
        );
    }

    // Returns the exact canonical base-unit authority for projections and logs.
    public toJSON(): BiddingStartPolicySnapshot {
        return {
            wethAllowanceCapWei: this.wethAllowanceCapWei.toString(),
            trustOpenSeaSignedZoneTraitOffers:
                this.trustOpenSeaSignedZoneTraitOffers,
            wethApproval: {
                minPriorityFeePerGasWei:
                    this.wethApproval.minPriorityFeePerGasWei.toString(),
                maxFeePerGasWei: this.wethApproval.maxFeePerGasWei.toString(),
                maxTotalGasFeeWei:
                    this.wethApproval.maxTotalGasFeeWei.toString(),
                pendingNoncePolicy: this.wethApproval.pendingNoncePolicy,
            },
            onchainCancelMaxGasFeeWei:
                this.onchainCancelMaxGasFeeWei.toString(),
        };
    }
}

// Raised when the native wallet limits are invalid.
export class BiddingStartPolicyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BiddingStartPolicyError";
    }
}

function requireCanonicalUint(
    value: unknown,
    label: string,
    allowZero: boolean,
): bigint {
    const pattern = allowZero
        ? NON_NEGATIVE_INTEGER_PATTERN
        : POSITIVE_INTEGER_PATTERN;
    if (typeof value !== "string" || !pattern.test(value)) {
        throw new BiddingStartPolicyError(
            `${label} must be canonical ${allowZero ? "non-negative" : "positive"} wei`,
        );
    }
    const parsed = BigInt(value);
    if (parsed > maxUint256) {
        throw new BiddingStartPolicyError(`${label} exceeds uint256`);
    }
    return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
