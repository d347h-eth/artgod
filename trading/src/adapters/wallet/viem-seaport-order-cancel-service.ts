import {
    formatEther,
    getAddress,
    parseAbi,
    type Address,
    type Hash,
} from "viem";
import {
    hashSeaportOrderComponents,
    normalizeSeaportOrderComponents,
    requireSeaportBytes32,
    type SeaportOrderComponents,
} from "@artgod/shared/evm/seaport-order-components";
import {
    EvmTransactionPolicyService,
    formatWeiAsGwei,
    type EvmTransactionPolicyConfig,
    type EvmTransactionPolicyReader,
} from "@artgod/shared/evm/transactions";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    BIDDING_LOG_COMPONENT,
    createBiddingComponentLogger,
    toErrorLogFields,
} from "../../utils/bidding-log.js";
import { BIDDING_ONCHAIN_CANCEL_ERROR_CODE } from "../../application/use-cases/bidding/bidding-service.js";
import {
    applyMandatedGasLimitHeadroom,
    assertAuthorizedTransactionFeeBounds,
    createTransactionPolicyEventLogger,
    freezeTransactionPolicyConfig,
    readRequiredPositiveGasEstimate,
} from "./viem-mandated-transaction.js";

const log = createBiddingComponentLogger(
    BIDDING_LOG_COMPONENT.SeaportOrderCancelService,
);

const logTransactionPolicyEvent = createTransactionPolicyEventLogger({
    log,
    warningMessage: "Seaport onchain cancel transaction policy warning",
    infoMessage: "Seaport onchain cancel transaction policy event",
});

const seaportCancelAbi = parseAbi([
    "struct OfferItem { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; }",
    "struct ConsiderationItem { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; address recipient; }",
    "struct OrderComponents { address offerer; address zone; OfferItem[] offer; ConsiderationItem[] consideration; uint8 orderType; uint256 startTime; uint256 endTime; bytes32 zoneHash; uint256 salt; bytes32 conduitKey; uint256 counter; }",
    "function cancel(OrderComponents[] orders) external returns (bool cancelled)",
    "function getOrderStatus(bytes32 orderHash) external view returns (bool isValidated, bool isCancelled, uint256 totalFilled, uint256 totalSize)",
]);

export const SEAPORT_ONCHAIN_CANCEL_STATUS = {
    Cancelled: "cancelled",
    AlreadyInactive: "already_inactive",
    DryRun: "dry_run",
} as const;

export type SeaportOnchainCancelStatus =
    (typeof SEAPORT_ONCHAIN_CANCEL_STATUS)[keyof typeof SEAPORT_ONCHAIN_CANCEL_STATUS];

export const SEAPORT_ONCHAIN_CANCEL_DISABLED_ERROR =
    "Onchain cancel is disabled (BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH=0); waiting for free offchain cancel after 5 minutes";

// Raised when the operator opted out of onchain cancels via a zero gas-fee cap.
export class SeaportOnchainCancelDisabledError extends Error {
    public readonly code = BIDDING_ONCHAIN_CANCEL_ERROR_CODE.Disabled;

    constructor(message: string = SEAPORT_ONCHAIN_CANCEL_DISABLED_ERROR) {
        super(message);
        this.name = "SeaportOnchainCancelDisabledError";
    }
}

// Raised when the estimated worst-case network fee exceeds the mandate's onchain-cancel gas cap.
export class SeaportOnchainCancelGasCapExceededError extends Error {
    public readonly code = BIDDING_ONCHAIN_CANCEL_ERROR_CODE.GasCapExceeded;
    public readonly worstCaseGasFeeWei: bigint;
    public readonly maxTotalGasFeeWei: bigint;

    constructor(params: {
        orderHash: Hash;
        gasLimit: bigint;
        maxFeePerGasWei: bigint;
        worstCaseGasFeeWei: bigint;
        maxTotalGasFeeWei: bigint;
    }) {
        super(
            `Cannot submit Seaport onchain cancel for ${params.orderHash}: worst-case gas fee ${formatEther(params.worstCaseGasFeeWei)} ETH exceeds configured cap ${formatEther(params.maxTotalGasFeeWei)} ETH (gasLimit=${params.gasLimit}, maxFeePerGas=${formatWeiAsGwei(params.maxFeePerGasWei)})`,
        );
        this.name = "SeaportOnchainCancelGasCapExceededError";
        this.worstCaseGasFeeWei = params.worstCaseGasFeeWei;
        this.maxTotalGasFeeWei = params.maxTotalGasFeeWei;
    }
}

export type SeaportOrderCancelAuthorization = {
    transactionPolicy: EvmTransactionPolicyConfig;
    maxTotalGasFeeWei: bigint;
};

export type SeaportOrderCancelRequest = {
    makerAddress: string;
    protocolAddress: string;
    orderHash: string;
    orderComponents: SeaportOrderComponents;
    dryRun?: boolean;
    onTransactionSubmitted?: (transactionHash: Hash) => void;
};

export type SeaportOrderCancelResult = {
    status: SeaportOnchainCancelStatus;
    orderHash: Hash;
    transactionHash: Hash | null;
};

export interface SeaportOrderCancelPort {
    cancelOrder(
        request: SeaportOrderCancelRequest,
    ): Promise<SeaportOrderCancelResult>;
}

type SeaportOrderStatusTuple = readonly [boolean, boolean, bigint, bigint];

type SeaportCancelReadClient = EvmTransactionPolicyReader & {
    readContract(args: {
        address: Address;
        abi: typeof seaportCancelAbi;
        functionName: "getOrderStatus";
        args: readonly [Hash];
    }): Promise<SeaportOrderStatusTuple>;
    estimateContractGas(args: {
        account: Address;
        address: Address;
        abi: typeof seaportCancelAbi;
        functionName: "cancel";
        args: readonly [readonly [SeaportOrderComponents]];
    }): Promise<bigint>;
    waitForTransactionReceipt(args: {
        hash: Hash;
    }): Promise<{ status: "success" | "reverted" }>;
};

type SeaportCancelWriteClient = {
    writeContract(args: {
        address: Address;
        abi: typeof seaportCancelAbi;
        functionName: "cancel";
        args: readonly [readonly [SeaportOrderComponents]];
        gas: bigint;
        maxFeePerGas: bigint;
        maxPriorityFeePerGas: bigint;
        nonce: number;
    }): Promise<Hash>;
};

// Direct Seaport 1.6 onchain order cancellation bounded by ArtGod's native custody mandate.
export class ViemSeaportOrderCancelService implements SeaportOrderCancelPort {
    private readonly seaportAddress: Address;
    private readonly authorization: Readonly<SeaportOrderCancelAuthorization>;
    private readonly transactionPolicyService: EvmTransactionPolicyService;

    constructor(
        private readonly readClient: SeaportCancelReadClient,
        private readonly writeClient: SeaportCancelWriteClient,
        seaportAddress: string,
        authorization: SeaportOrderCancelAuthorization,
    ) {
        this.seaportAddress = getAddress(seaportAddress);
        if (
            this.seaportAddress !==
            getAddress(OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress)
        ) {
            throw new Error(
                "Seaport onchain cancel contract does not match the pinned Seaport 1.6 address",
            );
        }
        if (authorization.maxTotalGasFeeWei < 0n) {
            throw new Error("maxTotalGasFeeWei must be non-negative");
        }
        this.authorization = Object.freeze({
            maxTotalGasFeeWei: authorization.maxTotalGasFeeWei,
            transactionPolicy: freezeTransactionPolicyConfig(
                authorization.transactionPolicy,
            ),
        });
        this.transactionPolicyService = new EvmTransactionPolicyService(
            this.readClient,
            this.authorization.transactionPolicy,
            {
                onEvent: logTransactionPolicyEvent,
            },
        );
    }

    public async cancelOrder(
        request: SeaportOrderCancelRequest,
    ): Promise<SeaportOrderCancelResult> {
        if (this.authorization.maxTotalGasFeeWei === 0n) {
            throw new SeaportOnchainCancelDisabledError();
        }

        const makerAddress = getAddress(request.makerAddress);
        const protocolAddress = getAddress(request.protocolAddress);
        if (protocolAddress !== this.seaportAddress) {
            throw new Error(
                `Seaport onchain cancel rejected non-pinned protocol address ${protocolAddress}`,
            );
        }

        const orderHash = requireSeaportBytes32(request.orderHash, "orderHash");
        const orderComponents = normalizeSeaportOrderComponents(
            request.orderComponents,
        );
        if (orderComponents.offerer !== makerAddress) {
            throw new Error(
                `Seaport onchain cancel rejected offerer ${orderComponents.offerer} (expected maker ${makerAddress})`,
            );
        }

        const computedHash = hashSeaportOrderComponents(orderComponents);
        if (computedHash.toLowerCase() !== orderHash.toLowerCase()) {
            throw new Error(
                `Seaport order components hash ${computedHash} does not match target orderHash ${orderHash}`,
            );
        }

        const preStatus = await this.readOrderStatus(orderHash);
        if (isOrderAlreadyInactive(preStatus)) {
            log.info(
                "onchainCancelAlreadyInactive",
                "Skipped onchain Seaport cancel because order is already cancelled or filled",
                {
                    orderHash,
                    isCancelled: preStatus.isCancelled,
                    totalFilled: preStatus.totalFilled.toString(),
                    totalSize: preStatus.totalSize.toString(),
                },
            );
            return {
                status: SEAPORT_ONCHAIN_CANCEL_STATUS.AlreadyInactive,
                orderHash,
                transactionHash: null,
            };
        }

        if (request.dryRun) {
            log.info(
                "onchainCancelDryRun",
                "Dry run would submit Seaport onchain cancel",
                {
                    orderHash,
                    seaportAddress: this.seaportAddress,
                },
            );
            return {
                status: SEAPORT_ONCHAIN_CANCEL_STATUS.DryRun,
                orderHash,
                transactionHash: null,
            };
        }

        const [gasEstimate, preparedPolicy] = await Promise.all([
            readRequiredPositiveGasEstimate({
                estimateGas: () =>
                    this.readClient.estimateContractGas({
                        account: makerAddress,
                        address: this.seaportAddress,
                        abi: seaportCancelAbi,
                        functionName: "cancel",
                        args: [[orderComponents]],
                    }),
                onError: (error) => {
                    log.error(
                        "onchainCancelGasEstimateFailed",
                        "Failed to estimate Seaport onchain cancel gas",
                        {
                            makerAddress,
                            seaportAddress: this.seaportAddress,
                            ...toErrorLogFields(error),
                        },
                    );
                },
                failureMessage:
                    "Cannot enforce Seaport onchain cancel gas fee cap without a gas estimate",
            }),
            this.transactionPolicyService.prepare({
                context: "seaport_onchain_cancel",
                fromAddress: makerAddress,
            }),
        ]);
        const gasLimit = applyMandatedGasLimitHeadroom(gasEstimate);
        const worstCaseGasFeeWei = gasLimit * preparedPolicy.maxFeePerGasWei;

        if (worstCaseGasFeeWei > this.authorization.maxTotalGasFeeWei) {
            throw new SeaportOnchainCancelGasCapExceededError({
                orderHash,
                gasLimit,
                maxFeePerGasWei: preparedPolicy.maxFeePerGasWei,
                worstCaseGasFeeWei,
                maxTotalGasFeeWei: this.authorization.maxTotalGasFeeWei,
            });
        }

        assertAuthorizedTransactionFeeBounds({
            label: "Seaport onchain cancel",
            gasLimit,
            maxFeePerGasWei: preparedPolicy.maxFeePerGasWei,
            maxPriorityFeePerGasWei: preparedPolicy.maxPriorityFeePerGasWei,
            expectedWorstCaseGasFeeWei: worstCaseGasFeeWei,
            authorizedFees: this.authorization.transactionPolicy.fees,
            maxTotalGasFeeWei: this.authorization.maxTotalGasFeeWei,
        });

        log.info(
            "onchainCancelSubmitting",
            "Submitting explicit Seaport onchain cancel transaction",
            {
                orderHash,
                seaportAddress: this.seaportAddress,
                makerAddress,
                nonce: preparedPolicy.latestNonce,
                gasEstimate: gasEstimate.toString(),
                gasLimit: gasLimit.toString(),
                maxFeePerGasGwei: formatWeiAsGwei(
                    preparedPolicy.maxFeePerGasWei,
                ),
                maxPriorityFeePerGasGwei: formatWeiAsGwei(
                    preparedPolicy.maxPriorityFeePerGasWei,
                ),
                worstCaseGasFeeEth: formatEther(worstCaseGasFeeWei),
                maxTotalGasFeeEth: formatEther(
                    this.authorization.maxTotalGasFeeWei,
                ),
            },
        );

        const transactionHash = await this.writeClient.writeContract({
            address: this.seaportAddress,
            abi: seaportCancelAbi,
            functionName: "cancel",
            args: [[orderComponents]],
            gas: gasLimit,
            maxFeePerGas: preparedPolicy.maxFeePerGasWei,
            maxPriorityFeePerGas: preparedPolicy.maxPriorityFeePerGasWei,
            nonce: preparedPolicy.latestNonce,
        });

        // Persist the broadcast tx hash immediately before waiting for confirmation.
        try {
            request.onTransactionSubmitted?.(transactionHash);
        } catch (error) {
            log.warn(
                "onchainCancelTxCallbackFailed",
                "Failed to persist submitted onchain cancel transaction hash",
                {
                    orderHash,
                    transactionHash,
                    ...toErrorLogFields(error),
                },
            );
        }

        log.info(
            "onchainCancelBroadcast",
            "Seaport onchain cancel transaction broadcast",
            {
                orderHash,
                transactionHash,
            },
        );

        const receipt = await this.readClient.waitForTransactionReceipt({
            hash: transactionHash,
        });
        if (receipt.status !== "success") {
            throw new Error(
                `Seaport onchain cancel transaction ${transactionHash} reverted for order ${orderHash}`,
            );
        }

        const postStatus = await this.readOrderStatus(orderHash);
        if (!isOrderAlreadyInactive(postStatus)) {
            throw new Error(
                `Seaport order ${orderHash} is still active onchain after cancel transaction ${transactionHash}`,
            );
        }

        log.info(
            "onchainCancelConfirmed",
            "Confirmed Seaport onchain cancel transaction",
            {
                orderHash,
                transactionHash,
                isCancelled: postStatus.isCancelled,
            },
        );

        return {
            status: SEAPORT_ONCHAIN_CANCEL_STATUS.Cancelled,
            orderHash,
            transactionHash,
        };
    }

    private async readOrderStatus(orderHash: Hash): Promise<{
        isValidated: boolean;
        isCancelled: boolean;
        totalFilled: bigint;
        totalSize: bigint;
    }> {
        const [isValidated, isCancelled, totalFilled, totalSize] =
            await this.readClient.readContract({
                address: this.seaportAddress,
                abi: seaportCancelAbi,
                functionName: "getOrderStatus",
                args: [orderHash],
            });
        return { isValidated, isCancelled, totalFilled, totalSize };
    }
}

function isOrderAlreadyInactive(status: {
    isCancelled: boolean;
    totalFilled: bigint;
    totalSize: bigint;
}): boolean {
    return (
        status.isCancelled ||
        (status.totalSize > 0n && status.totalFilled >= status.totalSize)
    );
}
