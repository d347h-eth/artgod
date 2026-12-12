import { describe, expect, it, vi } from "vitest";
import {
    decodeFunctionData,
    encodeFunctionData,
    getAddress,
    parseEther,
    parseGwei,
    type Abi,
    type Hash,
} from "viem";
import {
    extractSeaportOrderComponentsFromRawOrder,
    hashSeaportOrderComponents,
    type SeaportOrderComponents,
} from "@artgod/shared/evm/seaport-order-components";
import {
    EVM_PENDING_NONCE_POLICY,
    EvmPendingNonceQueueError,
    type EvmTransactionPolicyConfig,
} from "@artgod/shared/evm/transactions";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    SEAPORT_ONCHAIN_CANCEL_STATUS,
    SeaportOnchainCancelDisabledError,
    SeaportOnchainCancelGasCapExceededError,
    ViemSeaportOrderCancelService,
} from "./viem-seaport-order-cancel-service.js";

const MAKER = "0x1111111111111111111111111111111111111111" as const;
const OTHER_ADDRESS = "0x2222222222222222222222222222222222222222" as const;
const COLLECTION = "0x3333333333333333333333333333333333333333" as const;
const TX_HASH =
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Hash;

function sampleComponents(
    overrides: Partial<SeaportOrderComponents> = {},
): SeaportOrderComponents {
    return {
        offerer: MAKER,
        zone: getAddress(OPENSEA_MAINNET_SECURITY_POLICY.signedZoneAddress),
        offer: [
            {
                itemType: 1,
                token: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
                identifierOrCriteria: 0n,
                startAmount: parseEther("0.25"),
                endAmount: parseEther("0.25"),
            },
        ],
        consideration: [
            {
                itemType: 2,
                token: COLLECTION,
                identifierOrCriteria: 42n,
                startAmount: 1n,
                endAmount: 1n,
                recipient: MAKER,
            },
        ],
        orderType: 3,
        startTime: 1_700_000_000n,
        endTime: 1_700_010_000n,
        zoneHash: OPENSEA_MAINNET_SECURITY_POLICY.zeroBytes32,
        salt: 12345n,
        conduitKey: OPENSEA_MAINNET_SECURITY_POLICY.conduitKey,
        counter: 0n,
        ...overrides,
    };
}

function hashOrder(components: SeaportOrderComponents): Hash {
    return hashSeaportOrderComponents(components);
}

function defaultPolicy(): EvmTransactionPolicyConfig {
    return {
        fees: {
            minPriorityFeePerGasWei: parseGwei("0.1"),
            priorityFeeHistoryBlockCount: 20,
            priorityFeeHistoryRewardPercentile: 70,
            baseFeeMultiplierBps: 12_500n,
            maxFeePerGasWei: parseGwei("20"),
        },
        nonce: {
            pendingNoncePolicy: EVM_PENDING_NONCE_POLICY.Fail,
        },
    };
}

function createClients(
    overrides: {
        preStatus?: readonly [boolean, boolean, bigint, bigint];
        postStatus?: readonly [boolean, boolean, bigint, bigint];
        gasEstimate?: bigint;
        baseFeePerGas?: bigint;
        pendingNonce?: number;
        receiptStatus?: "success" | "reverted";
    } = {},
) {
    let statusReadCount = 0;
    const readClient = {
        readContract: vi.fn(
            async (_args: {
                abi: Abi;
                functionName: string;
                args: readonly unknown[];
            }) => {
                statusReadCount += 1;
                if (statusReadCount === 1) {
                    return (
                        overrides.preStatus ?? ([false, false, 0n, 1n] as const)
                    );
                }
                return overrides.postStatus ?? ([false, true, 0n, 1n] as const);
            },
        ),
        estimateContractGas: vi.fn(
            async () => overrides.gasEstimate ?? 65_000n,
        ),
        getBlock: vi.fn(async () => ({
            number: 20_000_000n,
            baseFeePerGas: overrides.baseFeePerGas ?? parseGwei("5"),
        })),
        estimateFeesPerGas: vi.fn(async () => ({
            maxFeePerGas: parseGwei("8"),
            maxPriorityFeePerGas: parseGwei("1"),
        })),
        getFeeHistory: vi.fn(async () => ({
            reward: [[parseGwei("0.5")]],
        })),
        getTransactionCount: vi.fn(
            async ({ blockTag }: { blockTag: string }) =>
                blockTag === "pending" ? (overrides.pendingNonce ?? 7) : 7,
        ),
        waitForTransactionReceipt: vi.fn(async () => ({
            status: overrides.receiptStatus ?? ("success" as const),
        })),
    };
    const writeClient = {
        writeContract: vi.fn(
            async (_args: {
                abi: Abi;
                functionName: string;
                args: readonly unknown[];
            }) => TX_HASH,
        ),
    };
    return { readClient, writeClient };
}

describe("ViemSeaportOrderCancelService", () => {
    it("rejects construction for any non-pinned Seaport contract address", () => {
        const { readClient, writeClient } = createClients();
        expect(
            () =>
                new ViemSeaportOrderCancelService(
                    readClient,
                    writeClient,
                    OTHER_ADDRESS,
                    {
                        transactionPolicy: defaultPolicy(),
                        maxTotalGasFeeWei: parseEther("0.01"),
                    },
                ),
        ).toThrow("pinned Seaport 1.6");
    });

    it("refuses onchain cancel cleanly when maxTotalGasFeeWei is zero", async () => {
        const { readClient, writeClient } = createClients();
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: 0n,
            },
        );
        const components = sampleComponents();

        await expect(
            service.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash: hashOrder(components),
                orderComponents: components,
            }),
        ).rejects.toBeInstanceOf(SeaportOnchainCancelDisabledError);
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("rejects forged orderComponents whose hashStruct does not match target orderHash", async () => {
        const { readClient, writeClient } = createClients();
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();
        const forgedHash = hashOrder(sampleComponents({ salt: 99999n }));

        await expect(
            service.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash: forgedHash,
                orderComponents: components,
            }),
        ).rejects.toThrow("does not match target orderHash");
        expect(readClient.readContract).not.toHaveBeenCalled();
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("rejects orders whose offerer does not match the authorized maker", async () => {
        const { readClient, writeClient } = createClients();
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents({ offerer: OTHER_ADDRESS });

        await expect(
            service.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash: hashOrder(components),
                orderComponents: components,
            }),
        ).rejects.toThrow("rejected offerer");
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("returns already_inactive without broadcasting when Seaport already marks the order cancelled", async () => {
        const { readClient, writeClient } = createClients({
            preStatus: [false, true, 0n, 1n],
        });
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();

        const result = await service.cancelOrder({
            makerAddress: MAKER,
            protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            orderHash: hashOrder(components),
            orderComponents: components,
        });

        expect(result.status).toBe(
            SEAPORT_ONCHAIN_CANCEL_STATUS.AlreadyInactive,
        );
        expect(result.transactionHash).toBeNull();
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("refuses broadcast when worst-case gas fee exceeds maxTotalGasFeeWei", async () => {
        const { readClient, writeClient } = createClients({
            gasEstimate: 100_000n, // headroom -> 120_000 gas
            baseFeePerGas: parseGwei("10"), // maxFee ~13.5 gwei -> 0.00162 ETH
        });
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.001"),
            },
        );
        const components = sampleComponents();

        await expect(
            service.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash: hashOrder(components),
                orderComponents: components,
            }),
        ).rejects.toBeInstanceOf(SeaportOnchainCancelGasCapExceededError);
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("refuses broadcast when the wallet already has a pending nonce", async () => {
        const { readClient, writeClient } = createClients({
            pendingNonce: 8,
        });
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();

        await expect(
            service.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash: hashOrder(components),
                orderComponents: components,
            }),
        ).rejects.toBeInstanceOf(EvmPendingNonceQueueError);
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("submits Seaport cancel, invokes onTransactionSubmitted before confirmation, and verifies post-status", async () => {
        const events: string[] = [];
        const { readClient, writeClient } = createClients();
        readClient.waitForTransactionReceipt.mockImplementationOnce(
            async () => {
                events.push("waitForReceipt");
                return { status: "success" };
            },
        );
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();
        const orderHash = hashOrder(components);

        const result = await service.cancelOrder({
            makerAddress: MAKER,
            protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            orderHash,
            orderComponents: components,
            onTransactionSubmitted: (txHash) => {
                events.push(`submitted:${txHash}`);
            },
        });

        expect(result).toEqual({
            status: SEAPORT_ONCHAIN_CANCEL_STATUS.Cancelled,
            orderHash,
            transactionHash: TX_HASH,
        });
        expect(events).toEqual([`submitted:${TX_HASH}`, "waitForReceipt"]);
        expect(writeClient.writeContract).toHaveBeenCalledWith(
            expect.objectContaining({
                address: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                functionName: "cancel",
                args: [[components]],
                gas: 78_000n, // 65_000 * 1.2
                nonce: 7,
            }),
        );
        expect(readClient.readContract).toHaveBeenCalledTimes(2);

        // Verify the exact ABI + args passed to viem encode into Seaport 1.6 wire calldata with canonical selectors.
        const writeCall = writeClient.writeContract.mock.calls[0]?.[0];
        expect(writeCall).toBeDefined();
        const cancelCalldata = encodeFunctionData({
            abi: writeCall!.abi,
            functionName: writeCall!.functionName,
            args: writeCall!.args,
        });
        expect(cancelCalldata.slice(0, 10)).toBe("0xfd9f1e10");
        expect(
            decodeFunctionData({
                abi: writeCall!.abi,
                data: cancelCalldata,
            }),
        ).toEqual({
            functionName: "cancel",
            args: [[components]],
        });

        const statusCall = readClient.readContract.mock.calls[0]?.[0];
        expect(statusCall).toBeDefined();
        const statusCalldata = encodeFunctionData({
            abi: statusCall!.abi,
            functionName: statusCall!.functionName,
            args: statusCall!.args,
        });
        expect(statusCalldata.slice(0, 10)).toBe("0x46423aa7");
        expect(
            decodeFunctionData({
                abi: statusCall!.abi,
                data: statusCalldata,
            }),
        ).toEqual({
            functionName: "getOrderStatus",
            args: [orderHash],
        });
    });

    it("fails closed without broadcasting when gas estimation errors or returns zero", async () => {
        const { readClient, writeClient } = createClients({ gasEstimate: 0n });
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();

        await expect(
            service.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash: hashOrder(components),
                orderComponents: components,
            }),
        ).rejects.toThrow(
            "Cannot enforce Seaport onchain cancel gas fee cap without a gas estimate",
        );
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("still confirms an already-broadcast cancel even if onTransactionSubmitted callback throws", async () => {
        const { readClient, writeClient } = createClients();
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();
        const orderHash = hashOrder(components);

        const result = await service.cancelOrder({
            makerAddress: MAKER,
            protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            orderHash,
            orderComponents: components,
            onTransactionSubmitted: () => {
                throw new Error("sqlite busy");
            },
        });

        expect(result).toEqual({
            status: SEAPORT_ONCHAIN_CANCEL_STATUS.Cancelled,
            orderHash,
            transactionHash: TX_HASH,
        });
        expect(readClient.waitForTransactionReceipt).toHaveBeenCalledWith({
            hash: TX_HASH,
        });
    });

    it("fails loudly if the cancel receipt reverts or the order remains active after confirmation", async () => {
        const reverted = createClients({ receiptStatus: "reverted" });
        const revertedService = new ViemSeaportOrderCancelService(
            reverted.readClient,
            reverted.writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();
        const orderHash = hashOrder(components);

        await expect(
            revertedService.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash,
                orderComponents: components,
            }),
        ).rejects.toThrow(`reverted for order ${orderHash}`);

        const stillActive = createClients({
            postStatus: [false, false, 0n, 1n],
        });
        const stillActiveService = new ViemSeaportOrderCancelService(
            stillActive.readClient,
            stillActive.writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );

        await expect(
            stillActiveService.cancelOrder({
                makerAddress: MAKER,
                protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
                orderHash,
                orderComponents: components,
            }),
        ).rejects.toThrow("still active onchain after cancel transaction");
    });

    it("returns dry_run after validating hash and onchain status without estimating gas or broadcasting", async () => {
        const { readClient, writeClient } = createClients();
        const service = new ViemSeaportOrderCancelService(
            readClient,
            writeClient,
            OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            {
                transactionPolicy: defaultPolicy(),
                maxTotalGasFeeWei: parseEther("0.01"),
            },
        );
        const components = sampleComponents();
        const orderHash = hashOrder(components);

        const result = await service.cancelOrder({
            makerAddress: MAKER,
            protocolAddress: OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress,
            orderHash,
            orderComponents: components,
            dryRun: true,
        });

        expect(result).toEqual({
            status: SEAPORT_ONCHAIN_CANCEL_STATUS.DryRun,
            orderHash,
            transactionHash: null,
        });
        expect(readClient.estimateContractGas).not.toHaveBeenCalled();
        expect(writeClient.writeContract).not.toHaveBeenCalled();
    });

    it("extracts canonical Seaport OrderComponents from OpenSea protocol_data payloads including hex salts", () => {
        const components = sampleComponents({ salt: 0x1234n });
        const extracted = extractSeaportOrderComponentsFromRawOrder({
            order_hash: hashOrder(components),
            protocol_data: {
                parameters: {
                    offerer: components.offerer.toLowerCase(),
                    zone: components.zone.toLowerCase(),
                    offer: components.offer.map((item) => ({
                        itemType: item.itemType,
                        token: item.token.toLowerCase(),
                        identifierOrCriteria:
                            item.identifierOrCriteria.toString(),
                        startAmount: item.startAmount.toString(),
                        endAmount: item.endAmount.toString(),
                    })),
                    consideration: components.consideration.map((item) => ({
                        itemType: item.itemType,
                        token: item.token.toLowerCase(),
                        identifierOrCriteria:
                            item.identifierOrCriteria.toString(),
                        startAmount: item.startAmount.toString(),
                        endAmount: item.endAmount.toString(),
                        recipient: item.recipient.toLowerCase(),
                    })),
                    orderType: components.orderType,
                    startTime: components.startTime.toString(),
                    endTime: components.endTime.toString(),
                    zoneHash: components.zoneHash,
                    salt: "0x1234",
                    conduitKey: components.conduitKey,
                    counter: components.counter.toString(),
                },
            },
        });

        expect(extracted).toEqual(components);
        expect(extractSeaportOrderComponentsFromRawOrder(null)).toBeNull();
    });
});
