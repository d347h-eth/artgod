import {
    formatEther,
    getAddress,
    hashStruct,
    maxUint256,
    parseAbi,
    type Address,
    type Hash,
    type Hex,
} from "viem";
import {
    EvmTransactionPolicyService,
    formatEvmTransactionPolicyEvent,
    formatWeiAsGwei,
    type EvmTransactionPolicyConfig,
    type EvmTransactionPolicyEvent,
    type EvmTransactionPolicyReader,
} from "@artgod/shared/evm/transactions";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    BIDDING_LOG_COMPONENT,
    createBiddingComponentLogger,
    toErrorLogFields,
} from "../../utils/bidding-log.js";
import { SEAPORT_ORDER_TYPES } from "../opensea/open-sea-policy-wallet.js";
import { BIDDING_ONCHAIN_CANCEL_ERROR_CODE } from "../../application/use-cases/bidding/bidding-service.js";

const BASIS_POINTS_DENOMINATOR = 10_000n;
const GAS_LIMIT_HEADROOM_BPS = 12_000n;
const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const CANONICAL_UINT_STRING_PATTERN = /^(?:0|[1-9]\d*|0x[0-9a-fA-F]+)$/;

const log = createBiddingComponentLogger(
    BIDDING_LOG_COMPONENT.SeaportOrderCancelService,
);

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

export type SeaportOfferItem = {
    itemType: number;
    token: Address;
    identifierOrCriteria: bigint;
    startAmount: bigint;
    endAmount: bigint;
};

export type SeaportConsiderationItem = SeaportOfferItem & {
    recipient: Address;
};

export type SeaportOrderComponents = {
    offerer: Address;
    zone: Address;
    offer: SeaportOfferItem[];
    consideration: SeaportConsiderationItem[];
    orderType: number;
    startTime: bigint;
    endTime: bigint;
    zoneHash: Hex;
    salt: bigint;
    conduitKey: Hex;
    counter: bigint;
};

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
    private readonly authorization: SeaportOrderCancelAuthorization;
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
        this.authorization = authorization;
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

        const orderHash = requireBytes32(request.orderHash, "orderHash");
        const orderComponents = normalizeOrderComponents(
            request.orderComponents,
        );
        if (orderComponents.offerer !== makerAddress) {
            throw new Error(
                `Seaport onchain cancel rejected offerer ${orderComponents.offerer} (expected maker ${makerAddress})`,
            );
        }

        const computedHash = hashStruct({
            data: orderComponents,
            primaryType: "OrderComponents",
            types: SEAPORT_ORDER_TYPES,
        });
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
            this.readRequiredGasEstimate(makerAddress, orderComponents),
            this.transactionPolicyService.prepare({
                context: "seaport_onchain_cancel",
                fromAddress: makerAddress,
            }),
        ]);
        const gasLimit = multiplyByBpsCeil(gasEstimate, GAS_LIMIT_HEADROOM_BPS);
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

        this.assertAuthorizedFeeBounds({
            gasLimit,
            maxFeePerGasWei: preparedPolicy.maxFeePerGasWei,
            maxPriorityFeePerGasWei: preparedPolicy.maxPriorityFeePerGasWei,
            worstCaseGasFeeWei,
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

    private assertAuthorizedFeeBounds(params: {
        gasLimit: bigint;
        maxFeePerGasWei: bigint;
        maxPriorityFeePerGasWei: bigint;
        worstCaseGasFeeWei: bigint;
    }): void {
        const authorizedFees = this.authorization.transactionPolicy.fees;
        if (params.maxFeePerGasWei > authorizedFees.maxFeePerGasWei) {
            throw new Error(
                "Seaport onchain cancel max fee per gas exceeds the authorized cap",
            );
        }
        if (
            params.maxPriorityFeePerGasWei <
                authorizedFees.minPriorityFeePerGasWei ||
            params.maxPriorityFeePerGasWei > params.maxFeePerGasWei
        ) {
            throw new Error(
                "Seaport onchain cancel priority fee is outside the authorized relationship",
            );
        }
        if (
            params.gasLimit * params.maxFeePerGasWei !==
                params.worstCaseGasFeeWei ||
            params.worstCaseGasFeeWei > this.authorization.maxTotalGasFeeWei
        ) {
            throw new Error(
                "Seaport onchain cancel worst-case gas fee exceeds the authorized cap",
            );
        }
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

    private async readRequiredGasEstimate(
        makerAddress: Address,
        orderComponents: SeaportOrderComponents,
    ): Promise<bigint> {
        try {
            const gasEstimate = await this.readClient.estimateContractGas({
                account: makerAddress,
                address: this.seaportAddress,
                abi: seaportCancelAbi,
                functionName: "cancel",
                args: [[orderComponents]],
            });
            if (gasEstimate <= 0n) {
                throw new Error("RPC returned a non-positive gas estimate");
            }
            return gasEstimate;
        } catch (error) {
            log.error(
                "onchainCancelGasEstimateFailed",
                "Failed to estimate Seaport onchain cancel gas",
                {
                    makerAddress,
                    seaportAddress: this.seaportAddress,
                    ...toErrorLogFields(error),
                },
            );
            throw new Error(
                "Cannot enforce Seaport onchain cancel gas fee cap without a gas estimate",
                { cause: error },
            );
        }
    }
}

// Extracts and validates canonical Seaport 1.6 OrderComponents from a raw OpenSea order payload.
export function extractSeaportOrderComponentsFromRawOrder(
    rawOrder: unknown,
): SeaportOrderComponents | null {
    const root = asRecord(rawOrder);
    if (!root) {
        return null;
    }
    const protocolData =
        asRecord(root.protocol_data) ?? asRecord(root.protocolData);
    const parameters =
        asRecord(protocolData?.parameters) ??
        asRecord(root.parameters) ??
        (typeof root.offerer === "string" ? root : null);
    if (!parameters) {
        return null;
    }

    try {
        const offerRaw = Array.isArray(parameters.offer)
            ? parameters.offer
            : null;
        const considerationRaw = Array.isArray(parameters.consideration)
            ? parameters.consideration
            : null;
        if (!offerRaw || !considerationRaw) {
            return null;
        }

        const offer = offerRaw.map((item) => parseOfferItem(item));
        const consideration = considerationRaw.map((item) =>
            parseConsiderationItem(item),
        );
        return normalizeOrderComponents({
            offerer: getAddress(requireString(parameters.offerer, "offerer")),
            zone: getAddress(requireString(parameters.zone, "zone")),
            offer,
            consideration,
            orderType: parseUint8(parameters.orderType, "orderType"),
            startTime: parseUint256(parameters.startTime, "startTime"),
            endTime: parseUint256(parameters.endTime, "endTime"),
            zoneHash: requireBytes32(parameters.zoneHash, "zoneHash"),
            salt: parseUint256(parameters.salt, "salt"),
            conduitKey: requireBytes32(parameters.conduitKey, "conduitKey"),
            counter: parseUint256(parameters.counter, "counter"),
        });
    } catch {
        return null;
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

function normalizeOrderComponents(
    input: SeaportOrderComponents,
): SeaportOrderComponents {
    return {
        offerer: getAddress(input.offerer),
        zone: getAddress(input.zone),
        offer: input.offer.map((item) => ({
            itemType: parseUint8(item.itemType, "offer.itemType"),
            token: getAddress(item.token),
            identifierOrCriteria: parseUint256(
                item.identifierOrCriteria,
                "offer.identifierOrCriteria",
            ),
            startAmount: parseUint256(item.startAmount, "offer.startAmount"),
            endAmount: parseUint256(item.endAmount, "offer.endAmount"),
        })),
        consideration: input.consideration.map((item) => ({
            itemType: parseUint8(item.itemType, "consideration.itemType"),
            token: getAddress(item.token),
            identifierOrCriteria: parseUint256(
                item.identifierOrCriteria,
                "consideration.identifierOrCriteria",
            ),
            startAmount: parseUint256(
                item.startAmount,
                "consideration.startAmount",
            ),
            endAmount: parseUint256(item.endAmount, "consideration.endAmount"),
            recipient: getAddress(item.recipient),
        })),
        orderType: parseUint8(input.orderType, "orderType"),
        startTime: parseUint256(input.startTime, "startTime"),
        endTime: parseUint256(input.endTime, "endTime"),
        zoneHash: requireBytes32(input.zoneHash, "zoneHash"),
        salt: parseUint256(input.salt, "salt"),
        conduitKey: requireBytes32(input.conduitKey, "conduitKey"),
        counter: parseUint256(input.counter, "counter"),
    };
}

function parseOfferItem(raw: unknown): SeaportOfferItem {
    const record = asRecord(raw);
    if (!record) {
        throw new Error("Invalid offer item");
    }
    return {
        itemType: parseUint8(record.itemType, "offer.itemType"),
        token: getAddress(requireString(record.token, "offer.token")),
        identifierOrCriteria: parseUint256(
            record.identifierOrCriteria,
            "offer.identifierOrCriteria",
        ),
        startAmount: parseUint256(record.startAmount, "offer.startAmount"),
        endAmount: parseUint256(record.endAmount, "offer.endAmount"),
    };
}

function parseConsiderationItem(raw: unknown): SeaportConsiderationItem {
    const record = asRecord(raw);
    if (!record) {
        throw new Error("Invalid consideration item");
    }
    return {
        ...parseOfferItem(record),
        recipient: getAddress(
            requireString(record.recipient, "consideration.recipient"),
        ),
    };
}

function parseUint8(value: unknown, label: string): number {
    const parsed = Number(parseUint256(value, label));
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 255) {
        throw new Error(`Invalid uint8 ${label}`);
    }
    return parsed;
}

function parseUint256(value: unknown, label: string): bigint {
    if (typeof value === "bigint") {
        if (value < 0n || value > maxUint256) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        return value;
    }
    if (typeof value === "number") {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        return BigInt(value);
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (!CANONICAL_UINT_STRING_PATTERN.test(trimmed)) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        const parsed = BigInt(trimmed);
        if (parsed < 0n || parsed > maxUint256) {
            throw new Error(`Invalid uint256 ${label}`);
        }
        return parsed;
    }
    throw new Error(`Invalid uint256 ${label}`);
}

function requireString(value: unknown, label: string): string {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`Missing ${label}`);
    }
    return value.trim();
}

function requireBytes32(value: unknown, label: string): Hash {
    const text = requireString(value, label);
    if (!BYTES32_PATTERN.test(text)) {
        throw new Error(`Invalid bytes32 ${label}`);
    }
    return text.toLowerCase() as Hash;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function multiplyByBpsCeil(value: bigint, basisPoints: bigint): bigint {
    return (
        (value * basisPoints + BASIS_POINTS_DENOMINATOR - 1n) /
        BASIS_POINTS_DENOMINATOR
    );
}

function logTransactionPolicyEvent(event: EvmTransactionPolicyEvent): void {
    const fields = {
        policyEventType: event.type,
        policyContext: event.context,
        fromAddress: event.fromAddress,
        policySummary: formatEvmTransactionPolicyEvent(event),
    };
    if (
        event.type === "read_failed" ||
        event.type === "pending_nonce_detected"
    ) {
        log.warn(
            "onchainCancelTransactionPolicyWarning",
            "Seaport onchain cancel transaction policy warning",
            fields,
        );
        return;
    }
    log.info(
        "onchainCancelTransactionPolicyEvent",
        "Seaport onchain cancel transaction policy event",
        fields,
    );
}
