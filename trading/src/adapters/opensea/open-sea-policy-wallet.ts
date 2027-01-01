import { AsyncLocalStorage } from "node:async_hooks";
import {
    getAddress,
    maxUint256,
    type Address,
    type Hex,
    type WalletClient,
} from "viem";
import { mainnet } from "viem/chains";
import {
    SEAPORT_ORDER_TYPES,
    extractSeaportOrderComponentsFromRawOrder,
    hashSeaportOrderComponents,
} from "@artgod/shared/evm/seaport-order-components";
import {
    isBiddingQuantity,
    isBiddingWeiAmount,
    OPEN_SEA_OFFER_DURATION_BOUNDS,
} from "@artgod/shared/config/bidding";
import {
    isReservedOpenSeaCollectionAddress,
    OPENSEA_MAINNET_SECURITY_POLICY,
} from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import { requirePlacedOrderIdentity } from "./open-sea-client.js";
import type { BiddingStartPolicy } from "../../domain/bidding-start-policy.js";
import {
    BIDDER_TARGET_TYPE,
    bidderTargetRequiresOpenSeaSignedZoneTrust,
    type BidderJob,
} from "../../domain/market/strategy/job.js";

const OPEN_SEA_SIGNING_INTENT = {
    Offer: "offer",
    OffchainCancellation: "offchain_cancellation",
} as const;

const OPEN_SEA_SDK_WALLET_ACTION = {
    SendTransaction: "sendTransaction",
    WriteContract: "writeContract",
    SignMessage: "signMessage",
    SignTransaction: "signTransaction",
} as const;

const OPEN_SEA_SIGNATURE_STATE = {
    Available: "available",
    Pending: "pending",
    Complete: "complete",
} as const;

const SEAPORT_PRIMARY_TYPE = {
    OrderComponents: "OrderComponents",
    OrderHash: "OrderHash",
} as const;

const SEAPORT_ITEM_TYPE = {
    Erc20: 1n,
    Erc721: 2n,
    Erc1155: 3n,
    Erc721WithCriteria: 4n,
    Erc1155WithCriteria: 5n,
} as const;

const SEAPORT_ORDER_TYPE = {
    PartialRestricted: 3n,
} as const;

const SEAPORT_ORDER_HASH_TYPES = {
    OrderHash: [{ name: "orderHash", type: "bytes32" }],
} as const;

// EIP-712 domain fields accepted by the pinned Seaport signing policy.
const SEAPORT_DOMAIN_FIELDS = [
    "chainId",
    "name",
    "version",
    "verifyingContract",
] as const;

type OpenSeaTypedDataInput = {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: string;
    message: Record<string, unknown>;
};

export type OpenSeaPolicyTypedDataSigner = {
    address: string;
    signTypedData(input: OpenSeaTypedDataInput): Promise<Hex>;
};

export type OpenSeaOfferSigningAuthorization = {
    job: BidderJob;
    totalAmountWei: bigint;
    expirationTime: number;
    verifyPlacement?: () => void;
};

export type OpenSeaPolicyWalletOptions = {
    wethAddress: string;
    biddingStartPolicy: BiddingStartPolicy;
};

type OfferSigningSession = {
    intent: typeof OPEN_SEA_SIGNING_INTENT.Offer;
    active: boolean;
    expectation: OfferSigningExpectation;
    verifyPlacement?: () => void;
    orderHash?: Hex;
    signatureState: (typeof OPEN_SEA_SIGNATURE_STATE)[keyof typeof OPEN_SEA_SIGNATURE_STATE];
};

type OfferSigningExpectation = {
    collectionAddress: Address;
    tokenId: bigint | null;
    quantity: bigint;
    requiresSignedZoneTrust: boolean;
    totalAmountWei: bigint;
    expirationTime: number;
    authorizedAt: number;
};

type CancellationSigningSession = {
    intent: typeof OPEN_SEA_SIGNING_INTENT.OffchainCancellation;
    active: boolean;
    protocolAddress: Address;
    orderHash: Hex;
    signatureState: (typeof OPEN_SEA_SIGNATURE_STATE)[keyof typeof OPEN_SEA_SIGNATURE_STATE];
};

type SigningSession = OfferSigningSession | CancellationSigningSession;

// Raised when the SDK requests an action outside the job or wallet limits.
export class OpenSeaPolicyViolationError extends Error {
    constructor(message: string) {
        super(`OpenSea wallet policy rejected request: ${message}`);
        this.name = "OpenSeaPolicyViolationError";
    }
}

// Restricts the OpenSea SDK to one validated typed-data signature for each authorized operation.
export class OpenSeaPolicyWallet {
    public readonly walletClient: WalletClient;

    private readonly makerAddress: Address;
    private readonly wethAddress: Address;
    private readonly biddingStartPolicy: BiddingStartPolicy;
    private readonly signingSessions = new AsyncLocalStorage<SigningSession>();

    constructor(
        private readonly signer: OpenSeaPolicyTypedDataSigner,
        options: OpenSeaPolicyWalletOptions,
    ) {
        this.makerAddress = normalizeAddress(
            signer.address,
            "typed-data signer",
        );
        this.wethAddress = normalizeAddress(
            options.wethAddress,
            "configured WETH address",
        );
        assertAddressEquals(
            this.wethAddress,
            OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
            "configured WETH address",
        );
        this.biddingStartPolicy = options.biddingStartPolicy;
        const restrictedAccount = Object.freeze({
            address: this.makerAddress,
            type: "local",
        });
        this.walletClient = Object.freeze({
            account: restrictedAccount,
            chain: mainnet,
            // OpenSea SDK v16 verifies walletClient.getChainId() before signing typed data.
            getChainId: async () => mainnet.id,
            signTypedData: async (input: unknown) =>
                await this.signTypedData(input),
            sendTransaction: async () =>
                this.rejectWalletAction(
                    OPEN_SEA_SDK_WALLET_ACTION.SendTransaction,
                ),
            writeContract: async () =>
                this.rejectWalletAction(
                    OPEN_SEA_SDK_WALLET_ACTION.WriteContract,
                ),
            signMessage: async () =>
                this.rejectWalletAction(OPEN_SEA_SDK_WALLET_ACTION.SignMessage),
            signTransaction: async () =>
                this.rejectWalletAction(
                    OPEN_SEA_SDK_WALLET_ACTION.SignTransaction,
                ),
        }) as unknown as WalletClient;
    }

    // Check the same target and spend limits before an allowance increase.
    public assertOfferEligible(job: BidderJob, unitPriceWei: bigint): void {
        this.validateOffer(job, unitPriceWei * targetQuantity(job.target));
    }

    // Authorizes exactly one offer signature while the SDK performs its existing build and post flow.
    public async authorizeOffer<T>(
        authorization: OpenSeaOfferSigningAuthorization,
        work: () => Promise<T>,
    ): Promise<T> {
        // Take primitive values from the running strategy pass. A later job edit
        // applies on its next pass, never halfway through SDK order construction.
        const authorizedAt = Math.floor(Date.now() / 1000);
        const { job, totalAmountWei, expirationTime } = authorization;
        if (
            !Number.isSafeInteger(expirationTime) ||
            expirationTime <= authorizedAt ||
            expirationTime - authorizedAt >
                OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds
        ) {
            throw new OpenSeaPolicyViolationError(
                "offer expiration outside the permitted lifetime",
            );
        }
        return await this.runSigningSession(
            {
                intent: OPEN_SEA_SIGNING_INTENT.Offer,
                active: true,
                expectation: {
                    ...this.validateOffer(job, totalAmountWei),
                    expirationTime,
                    authorizedAt,
                },
                verifyPlacement: authorization.verifyPlacement,
                signatureState: OPEN_SEA_SIGNATURE_STATE.Available,
            },
            work,
        );
    }

    // Authorizes exactly one pinned Seaport OrderHash signature for an offchain cancellation.
    public async authorizeOffchainCancellation<T>(
        protocolAddress: string,
        orderHash: string,
        work: () => Promise<T>,
    ): Promise<T> {
        const normalizedProtocolAddress = normalizeAddress(
            protocolAddress,
            "cancellation protocol address",
        );
        assertAddressEquals(
            normalizedProtocolAddress,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            "cancellation protocol address",
        );
        const normalizedOrderHash = requireBytes32(
            orderHash,
            "cancellation order hash",
        );
        return await this.runSigningSession(
            {
                intent: OPEN_SEA_SIGNING_INTENT.OffchainCancellation,
                active: true,
                protocolAddress: normalizedProtocolAddress,
                orderHash: normalizedOrderHash,
                signatureState: OPEN_SEA_SIGNATURE_STATE.Available,
            },
            work,
        );
    }

    private async runSigningSession<T>(
        session: SigningSession,
        work: () => Promise<T>,
    ): Promise<T> {
        return await this.signingSessions.run(session, async () => {
            try {
                const result = await work();
                if (
                    session.signatureState !== OPEN_SEA_SIGNATURE_STATE.Complete
                ) {
                    throw new OpenSeaPolicyViolationError(
                        `authorized ${session.intent} completed with 0 signatures`,
                    );
                }
                if (session.intent === OPEN_SEA_SIGNING_INTENT.Offer) {
                    // Track only the exact Seaport order that the wallet approved.
                    if (!session.orderHash)
                        throw new OpenSeaPolicyViolationError(
                            "missing Seaport order identity",
                        );
                    const identity = requirePlacedOrderIdentity(result);
                    assertBytes32Equals(
                        identity.orderHash,
                        session.orderHash,
                        "submitted order hash",
                    );
                    assertAddressEquals(
                        identity.protocolAddress,
                        OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                        "submitted protocol address",
                    );
                }
                return result;
            } finally {
                session.active = false;
            }
        });
    }

    private validateOffer(job: BidderJob, totalAmountWei: bigint) {
        if (!isBiddingWeiAmount(totalAmountWei)) {
            throw new OpenSeaPolicyViolationError(
                "offer amount must be a positive uint256",
            );
        }
        if (totalAmountWei > this.biddingStartPolicy.wethAllowanceCapWei) {
            throw new OpenSeaPolicyViolationError(
                `offer amount ${totalAmountWei} exceeds authorized WETH allowance cap ${this.biddingStartPolicy.wethAllowanceCapWei}`,
            );
        }
        const collectionAddress = normalizeAddress(
            job.collectionAddress,
            "offer collection address",
        );
        if (isReservedOpenSeaCollectionAddress(collectionAddress)) {
            throw new OpenSeaPolicyViolationError(
                "reserved collection address",
            );
        }
        const requiresSignedZoneTrust =
            bidderTargetRequiresOpenSeaSignedZoneTrust(
                job.target,
                job.tokenScopeKind,
            );
        if (
            requiresSignedZoneTrust &&
            !this.biddingStartPolicy.trustOpenSeaSignedZoneTraitOffers
        ) {
            throw new OpenSeaPolicyViolationError(
                "scoped offer requires explicit OpenSea SignedZone trust",
            );
        }

        const target = job.target;
        const quantity = targetQuantity(target);
        if (totalAmountWei > job.config.ceiling * quantity)
            throw new OpenSeaPolicyViolationError(
                "offer exceeds the job ceiling per NFT",
            );
        return {
            collectionAddress,
            tokenId:
                target.type === BIDDER_TARGET_TYPE.Token
                    ? requireUint(target.tokenId, "authorized token id")
                    : null,
            quantity,
            requiresSignedZoneTrust,
            totalAmountWei,
        };
    }

    private async signTypedData(input: unknown): Promise<Hex> {
        const session = this.signingSessions.getStore();
        if (!session) {
            throw new OpenSeaPolicyViolationError(
                "typed-data signature was requested without authorization",
            );
        }
        if (!session.active) {
            throw new OpenSeaPolicyViolationError(
                `authorized ${session.intent} is no longer active`,
            );
        }
        if (session.signatureState !== OPEN_SEA_SIGNATURE_STATE.Available) {
            throw new OpenSeaPolicyViolationError(
                `authorized ${session.intent} requested more than one signature`,
            );
        }

        const typedData = normalizeTypedDataInput(input);
        if (session.intent === OPEN_SEA_SIGNING_INTENT.Offer) {
            this.assertOfferTypedData(typedData, session.expectation);
            // Hash the same frozen SDK message the wallet receives. The shared
            // Seaport adapter also verifies this identity during cancellation.
            const order = extractSeaportOrderComponentsFromRawOrder({
                parameters: typedData.message,
            });
            if (!order) {
                throw new OpenSeaPolicyViolationError(
                    "invalid Seaport order components",
                );
            }
            session.orderHash = hashSeaportOrderComponents(order);
        } else {
            this.assertCancellationTypedData(typedData, session);
        }

        // Even a failed wallet attempt consumes this single SDK operation.
        session.signatureState = OPEN_SEA_SIGNATURE_STATE.Pending;
        // SDK order construction can outlive the job revision that started it.
        if (session.intent === OPEN_SEA_SIGNING_INTENT.Offer) {
            session.verifyPlacement?.();
        }
        const signature = await this.signer.signTypedData(typedData);
        if (!session.active) {
            throw new OpenSeaPolicyViolationError(
                `authorized ${session.intent} is no longer active`,
            );
        }
        session.signatureState = OPEN_SEA_SIGNATURE_STATE.Complete;
        return signature;
    }

    private assertOfferTypedData(
        typedData: OpenSeaTypedDataInput,
        expectation: OfferSigningExpectation,
    ): void {
        assertSeaportDomain(
            typedData.domain,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
        );
        assertPrimaryType(
            typedData.primaryType,
            SEAPORT_PRIMARY_TYPE.OrderComponents,
        );
        assertTypedDataTypes(typedData.types, SEAPORT_ORDER_TYPES);

        const order = typedData.message;
        assertAddressEquals(
            requireString(order.offerer, "order offerer"),
            this.makerAddress,
            "order offerer",
        );
        assertAddressEquals(
            requireString(order.zone, "order zone"),
            OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress,
            "order zone",
        );
        assertBytes32Equals(
            order.zoneHash,
            OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32,
            "order zone hash",
        );
        assertBytes32Equals(
            order.conduitKey,
            OPENSEA_MAINNET_SECURITY_POLICY.conduitKey,
            "order conduit key",
        );
        assertUintEquals(
            order.orderType,
            SEAPORT_ORDER_TYPE.PartialRestricted,
            "order type",
        );
        const startTime = requireUint(order.startTime, "order start time");
        const endTime = requireUint(order.endTime, "order end time");
        assertUintEquals(
            endTime,
            BigInt(expectation.expirationTime),
            "order expiration",
        );
        // The pinned Seaport SDK defaults to local time while building the order.
        const now = BigInt(Math.floor(Date.now() / 1000));
        if (startTime < BigInt(expectation.authorizedAt) || startTime > now) {
            throw new OpenSeaPolicyViolationError(
                "order start time outside SDK preparation window",
            );
        }
        if (
            endTime <= now ||
            endTime - now > BigInt(OPEN_SEA_OFFER_DURATION_BOUNDS.MaxSeconds)
        ) {
            throw new OpenSeaPolicyViolationError(
                "invalid offer expiration at signing",
            );
        }
        requireUint(order.salt, "order salt");
        requireUint(order.counter, "order counter");

        this.assertOfferItems(order.offer, expectation.totalAmountWei);
        this.assertConsiderationItems(order.consideration, expectation);
        if (order.totalOriginalConsiderationItems !== undefined) {
            assertUintEquals(
                order.totalOriginalConsiderationItems,
                BigInt(
                    requireArray(order.consideration, "order consideration")
                        .length,
                ),
                "total original consideration item count",
            );
        }
    }

    private assertOfferItems(value: unknown, totalAmountWei: bigint): void {
        const items = requireArray(value, "order offer");
        if (items.length !== 1) {
            throw new OpenSeaPolicyViolationError(
                `order must contain exactly one WETH offer item; received ${items.length}`,
            );
        }
        const item = requireRecord(items[0], "WETH offer item");
        assertUintEquals(
            item.itemType,
            SEAPORT_ITEM_TYPE.Erc20,
            "WETH offer item type",
        );
        assertAddressEquals(
            requireString(item.token, "WETH offer token"),
            this.wethAddress,
            "WETH offer token",
        );
        assertUintEquals(
            item.identifierOrCriteria,
            0n,
            "WETH offer identifier",
        );
        assertUintEquals(
            item.startAmount,
            totalAmountWei,
            "WETH offer start amount",
        );
        assertUintEquals(
            item.endAmount,
            totalAmountWei,
            "WETH offer end amount",
        );
    }

    private assertConsiderationItems(
        value: unknown,
        expectation: OfferSigningExpectation,
    ): void {
        const items = requireArray(value, "order consideration").map(
            (item, index) =>
                requireRecord(item, `order consideration item ${index}`),
        );
        const nftItems = items.filter(
            (item) =>
                normalizeAddress(
                    requireString(item.token, "consideration token"),
                    "consideration token",
                ) === expectation.collectionAddress,
        );
        if (nftItems.length !== 1) {
            throw new OpenSeaPolicyViolationError(
                `order must contain exactly one target NFT item; received ${nftItems.length}`,
            );
        }

        this.assertTargetNftItem(nftItems[0], expectation);
        let feeTotalWei = 0n;
        for (const item of items) {
            if (item === nftItems[0]) {
                continue;
            }
            feeTotalWei += this.assertWethFeeItem(item);
        }
        if (feeTotalWei > expectation.totalAmountWei) {
            throw new OpenSeaPolicyViolationError(
                `order fee allocations ${feeTotalWei} exceed offer amount ${expectation.totalAmountWei}`,
            );
        }
    }

    private assertTargetNftItem(
        item: Record<string, unknown>,
        expectation: OfferSigningExpectation,
    ): void {
        assertAddressEquals(
            requireString(item.recipient, "target NFT recipient"),
            this.makerAddress,
            "target NFT recipient",
        );
        if (expectation.tokenId !== null) {
            assertOneOfUint(
                item.itemType,
                [SEAPORT_ITEM_TYPE.Erc721, SEAPORT_ITEM_TYPE.Erc1155],
                "target NFT item type",
            );
            assertUintEquals(
                item.identifierOrCriteria,
                expectation.tokenId,
                "target token id",
            );
            assertConstantItemAmount(item, 1n, "target token amount");
            return;
        }

        assertOneOfUint(
            item.itemType,
            [
                SEAPORT_ITEM_TYPE.Erc721WithCriteria,
                SEAPORT_ITEM_TYPE.Erc1155WithCriteria,
            ],
            "target NFT criteria item type",
        );
        if (!expectation.requiresSignedZoneTrust) {
            assertUintEquals(
                item.identifierOrCriteria,
                0n,
                "collection-wide criteria root",
            );
        } else {
            requireUint(item.identifierOrCriteria, "scoped criteria root");
        }
        assertConstantItemAmount(
            item,
            expectation.quantity,
            "target NFT quantity",
        );
    }

    private assertWethFeeItem(item: Record<string, unknown>): bigint {
        assertUintEquals(
            item.itemType,
            SEAPORT_ITEM_TYPE.Erc20,
            "fee item type",
        );
        assertAddressEquals(
            requireString(item.token, "fee token"),
            this.wethAddress,
            "fee token",
        );
        assertUintEquals(item.identifierOrCriteria, 0n, "fee identifier");
        const recipient = normalizeAddress(
            requireString(item.recipient, "fee recipient"),
            "fee recipient",
        );
        if (
            recipient ===
            normalizeAddress(
                OPENSEA_MAINNET_SECURITY_POLICY.zeroAddress,
                "zero address",
            )
        ) {
            throw new OpenSeaPolicyViolationError(
                "fee recipient must not be the zero address",
            );
        }
        const amount = requireUint(item.startAmount, "fee start amount");
        assertUintEquals(item.endAmount, amount, "fee end amount");
        return amount;
    }

    private assertCancellationTypedData(
        typedData: OpenSeaTypedDataInput,
        session: CancellationSigningSession,
    ): void {
        assertSeaportDomain(typedData.domain, session.protocolAddress);
        assertPrimaryType(
            typedData.primaryType,
            SEAPORT_PRIMARY_TYPE.OrderHash,
        );
        assertTypedDataTypes(typedData.types, SEAPORT_ORDER_HASH_TYPES);
        assertBytes32Equals(
            typedData.message.orderHash,
            session.orderHash,
            "cancellation order hash",
        );
    }

    private rejectWalletAction(action: string): never {
        throw new OpenSeaPolicyViolationError(
            `SDK wallet action ${action} is not permitted`,
        );
    }
}

function normalizeTypedDataInput(input: unknown): OpenSeaTypedDataInput {
    const record = requireRecord(input, "typed-data request");
    return Object.freeze({
        domain: snapshotRecord(record.domain, "typed-data domain"),
        types: snapshotRecord(record.types, "typed-data types"),
        primaryType: requireString(
            record.primaryType,
            "typed-data primary type",
        ),
        message: snapshotRecord(record.message, "typed-data message"),
    });
}

function snapshotRecord(
    value: unknown,
    label: string,
): Record<string, unknown> {
    try {
        const snapshot = structuredClone(value);
        return deepFreeze(requireRecord(snapshot, label));
    } catch (error) {
        if (error instanceof OpenSeaPolicyViolationError) {
            throw error;
        }
        throw new OpenSeaPolicyViolationError(
            `${label} could not be copied into trusted memory`,
        );
    }
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
    if (!value || typeof value !== "object" || seen.has(value)) {
        return value;
    }
    seen.add(value);
    for (const nested of Object.values(value)) {
        deepFreeze(nested, seen);
    }
    return Object.freeze(value);
}

function assertSeaportDomain(
    domain: Record<string, unknown>,
    expectedVerifyingContract: string,
): void {
    assertExactRecordFields(domain, SEAPORT_DOMAIN_FIELDS, "EIP-712 domain");
    assertUintEquals(
        domain.chainId,
        BigInt(OPENSEA_MAINNET_SECURITY_POLICY.chainId),
        "EIP-712 chain id",
    );
    assertStringEquals(
        domain.name,
        OPENSEA_MAINNET_SECURITY_POLICY.seaportName,
        "EIP-712 domain name",
    );
    assertStringEquals(
        domain.version,
        OPENSEA_MAINNET_SECURITY_POLICY.seaportVersion,
        "EIP-712 domain version",
    );
    assertAddressEquals(
        requireString(domain.verifyingContract, "EIP-712 verifying contract"),
        expectedVerifyingContract,
        "EIP-712 verifying contract",
    );
}

function assertExactRecordFields(
    value: Record<string, unknown>,
    expectedFields: readonly string[],
    label: string,
): void {
    const actualFields = Object.keys(value).sort();
    const sortedExpectedFields = [...expectedFields].sort();
    if (JSON.stringify(actualFields) !== JSON.stringify(sortedExpectedFields)) {
        throw new OpenSeaPolicyViolationError(
            `${label} fields differ; received ${actualFields.join(",")}`,
        );
    }
}

function assertTypedDataTypes(
    actual: Record<string, unknown>,
    expected: Record<string, readonly { name: string; type: string }[]>,
): void {
    const actualNames = Object.keys(actual).sort();
    const expectedNames = Object.keys(expected).sort();
    if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
        throw new OpenSeaPolicyViolationError(
            `typed-data schemas differ; received ${actualNames.join(",")}`,
        );
    }
    for (const name of expectedNames) {
        const fields = requireArray(actual[name], `typed-data schema ${name}`);
        const normalizedFields = fields.map((field, index) => {
            const record = requireRecord(
                field,
                `typed-data schema ${name} field ${index}`,
            );
            return {
                name: requireString(record.name, "typed-data field name"),
                type: requireString(record.type, "typed-data field type"),
            };
        });
        if (
            JSON.stringify(normalizedFields) !== JSON.stringify(expected[name])
        ) {
            throw new OpenSeaPolicyViolationError(
                `typed-data schema ${name} does not match the pinned Seaport schema`,
            );
        }
    }
}

function assertPrimaryType(actual: string, expected: string): void {
    if (actual !== expected) {
        throw new OpenSeaPolicyViolationError(
            `typed-data primary type must be ${expected}; received ${actual}`,
        );
    }
}

function assertConstantItemAmount(
    item: Record<string, unknown>,
    expected: bigint,
    label: string,
): void {
    assertUintEquals(item.startAmount, expected, `${label} start`);
    assertUintEquals(item.endAmount, expected, `${label} end`);
}

function targetQuantity(target: BidderJob["target"]): bigint {
    if (target.type === BIDDER_TARGET_TYPE.Token) return 1n;
    if (!isBiddingQuantity(target.quantity))
        throw new OpenSeaPolicyViolationError(
            "offer quantity outside permitted bounds",
        );
    return BigInt(target.quantity);
}

function assertOneOfUint(
    value: unknown,
    expected: readonly bigint[],
    label: string,
): void {
    const actual = requireUint(value, label);
    if (!expected.includes(actual)) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be one of ${expected.join(",")}; received ${actual}`,
        );
    }
}

function assertUintEquals(
    value: unknown,
    expected: bigint,
    label: string,
): void {
    const actual = requireUint(value, label);
    if (actual !== expected) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be ${expected}; received ${actual}`,
        );
    }
}

function requireUint(value: unknown, label: string): bigint {
    let parsedValue: bigint | undefined;
    if (typeof value === "bigint") {
        parsedValue = value;
    }
    if (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0
    ) {
        parsedValue = BigInt(value);
    }
    if (
        typeof value === "string" &&
        (/^(0|[1-9]\d*)$/.test(value) || /^0x[0-9a-fA-F]+$/.test(value))
    ) {
        parsedValue = BigInt(value);
    }
    if (
        parsedValue !== undefined &&
        parsedValue >= 0n &&
        parsedValue <= maxUint256
    ) {
        return parsedValue;
    }
    throw new OpenSeaPolicyViolationError(
        `${label} must be an unsigned integer`,
    );
}

function assertStringEquals(
    value: unknown,
    expected: string,
    label: string,
): void {
    const actual = requireString(value, label);
    if (actual !== expected) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be ${expected}; received ${actual}`,
        );
    }
}

function assertAddressEquals(
    value: string | Address,
    expected: string | Address,
    label: string,
): void {
    const actualAddress = normalizeAddress(value, label);
    const expectedAddress = normalizeAddress(expected, `expected ${label}`);
    if (actualAddress !== expectedAddress) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be ${expectedAddress}; received ${actualAddress}`,
        );
    }
}

function normalizeAddress(value: string, label: string): Address {
    try {
        return getAddress(value);
    } catch {
        throw new OpenSeaPolicyViolationError(
            `${label} must be a valid EVM address`,
        );
    }
}

function assertBytes32Equals(
    value: unknown,
    expected: string,
    label: string,
): void {
    const actualHex = requireBytes32(value, label).toLowerCase();
    const expectedHex = requireBytes32(
        expected,
        `expected ${label}`,
    ).toLowerCase();
    if (actualHex !== expectedHex) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be ${expectedHex}; received ${actualHex}`,
        );
    }
}

function requireBytes32(value: unknown, label: string): Hex {
    if (typeof value !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(value)) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be a 32-byte hex value`,
        );
    }
    return value as Hex;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new OpenSeaPolicyViolationError(`${label} must be an object`);
    }
    return value as Record<string, unknown>;
}

function requireArray(value: unknown, label: string): unknown[] {
    if (!Array.isArray(value)) {
        throw new OpenSeaPolicyViolationError(`${label} must be an array`);
    }
    return value;
}

function requireString(value: unknown, label: string): string {
    if (typeof value !== "string" || value.length === 0) {
        throw new OpenSeaPolicyViolationError(
            `${label} must be a non-empty string`,
        );
    }
    return value;
}
