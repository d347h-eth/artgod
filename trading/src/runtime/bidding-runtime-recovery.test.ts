import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { PrivateKeyAccount } from "viem/accounts";
import { RPC_ENDPOINT_LIST_ENV_KEY } from "@artgod/shared/config/rpc-endpoints";
import { EVM_PENDING_NONCE_POLICY } from "@artgod/shared/evm/transactions";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { noopMetrics } from "@artgod/shared/observability/trading-metrics";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { TRADING_BOT_RUNTIME_STATE } from "@artgod/shared/types";
import type { SigningLeaseChainEvidence } from "@artgod/shared/security/bidding-policy";
import { MtlsBiddingSigningPolicy } from "../adapters/runtime/mtls-bidding-signing-policy.js";
import { ViemBiddingOrderFinality } from "../adapters/wallet/viem-bidding-order-finality.js";
import { loadTradingConfig } from "../config/trading-config.js";
import { BiddingMandate } from "../domain/bidding-mandate.js";
import { startBiddingRuntime } from "./bidding-runtime.js";

vi.mock("@artgod/shared/security/runtime-bootstrap", async (load) => ({
    ...(await load<
        typeof import("@artgod/shared/security/runtime-bootstrap")
    >()),
    getRuntimeBootstrap: () => ({
        role: RUNTIME_SECURITY.roles.tradingBidding,
    }),
}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it("starts recovery without waiting for finality and joins a later lease after the first RPC fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "artgod-recovery-"));
    const config = loadTradingConfig({
        ARTGOD_DB_PATH: join(directory, "recovery.sqlite"),
        CHAIN_ID: "1",
        [RPC_ENDPOINT_LIST_ENV_KEY]:
            '[{"url":"https://rpc.invalid","weight":1}]',
        NATS_URL: "nats://broker.invalid:1",
        NATS_STREAM_PREFIX: "recovery-fixture",
        WETH_ADDRESS: `0x${"12".repeat(20)}`,
        BIDDING_ENABLED: "true",
        OPENSEA_STREAM_SECRET_KEY: "unused",
        OPENSEA_BIDDING_SECRET_KEY: "unused",
        OPENSEA_SNAPSHOT_SECRET_KEY: "unused",
    });
    if (!config.bidding.enabled) throw new Error("Expected bidding config");
    setDbPath(config.dbPath);
    await createMigrationRunner().runMigrations();

    const makerAddress = `0x${"34".repeat(20)}`;
    const summary = {
        chain: { chainId: 1, name: "Ethereum" },
        requestedRevision: 2,
        contentDigest: "a".repeat(64),
        effectiveRevision: 1,
        enabledJobCount: 0,
        invalidatedJobCount: 0,
        legacyJobCount: 0,
        collectionCount: 0,
        unresolvedLeaseCount: 2,
    };
    const policy = MtlsBiddingSigningPolicy.prototype;
    const workload = vi
        .spyOn(policy, "readWorkload")
        .mockResolvedValue({ ...summary, jobs: new Map() });
    vi.spyOn(policy, "readSummary").mockResolvedValue(summary);
    vi.spyOn(policy, "acknowledge").mockResolvedValue(undefined);
    const reconcile = vi
        .spyOn(policy, "reconcile")
        .mockResolvedValue(undefined);
    const lease = {
        leaseId: "a",
        epoch: "prior",
        jobId: "job",
        jobRevision: 1,
        policyRevision: 1,
        contentDigest: "c".repeat(64),
        orderDigest: "d".repeat(64),
        makerAddress,
        orderHash: `0x${"ab".repeat(32)}`,
        expiresAt: 5,
        outcome: RUNTIME_SECURITY.signingLeaseOutcomes.uncertain,
    };
    const later = { ...lease, leaseId: "b", orderHash: `0x${"cd".repeat(32)}` };
    vi.spyOn(policy, "readLeases").mockImplementation(async ({ cursor }) => ({
        ...summary,
        items: cursor === lease.leaseId ? [later] : [lease, later],
        nextCursor: null,
    }));
    let failFirst!: (error: Error) => void;
    let confirmNext!: (evidence: SigningLeaseChainEvidence) => void;
    const finality = vi
        .spyOn(ViemBiddingOrderFinality.prototype, "read")
        .mockRejectedValue(new Error("Unexpected finality read"))
        .mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    failFirst = reject;
                }),
        )
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    confirmNext = resolve;
                }),
        );
    const lifecycle = { bootstrapping: vi.fn(), progress: vi.fn() };
    const heartbeat = () =>
        db.prepare("SELECT state FROM trading_bot_runtime_state").get();

    vi.useFakeTimers();
    const runtime = await startBiddingRuntime({
        config,
        biddingConfig: config.bidding,
        lifecycle,
        metrics: noopMetrics,
        walletId: "test",
        signingAccount: { address: makerAddress } as PrivateKeyAccount,
        biddingMandate: BiddingMandate.parse(
            {
                chainId: 1,
                collections: [],
                startPolicy: {
                    wethAllowanceCapWei: "0",
                    onchainCancelMaxGasFeeWei: "0",
                    trustOpenSeaSignedZoneTraitOffers: false,
                    wethApproval: {
                        minPriorityFeePerGasWei: "1",
                        maxFeePerGasWei: "2",
                        maxTotalGasFeeWei: "10",
                        pendingNoncePolicy: EVM_PENDING_NONCE_POLICY.Fail,
                    },
                },
            },
            1,
        ),
    });
    expect(workload).toHaveBeenCalledOnce();
    expect(lifecycle.bootstrapping).toHaveBeenCalledOnce();
    expect(heartbeat()).toMatchObject({
        state: TRADING_BOT_RUNTIME_STATE.Running,
    });
    expect(finality).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(config.bidding.commandPollMs * 3);
    expect(finality).toHaveBeenCalledOnce();
    failFirst(new Error("Finality unavailable"));
    await vi.advanceTimersByTimeAsync(config.bidding.commandPollMs);
    expect(finality).toHaveBeenNthCalledWith(2, later.orderHash);
    const shutdown = runtime.shutdown();
    await vi.advanceTimersByTimeAsync(config.bidding.commandPollMs);
    expect(heartbeat()).toMatchObject({
        state: TRADING_BOT_RUNTIME_STATE.Running,
    });
    confirmNext({
        chainId: 1,
        blockNumber: "10",
        blockHash: `0x${"ef".repeat(32)}`,
        blockTimestamp: 10,
        isCancelled: false,
        totalFilled: "0",
        totalSize: "0",
    });
    await shutdown;
    expect(reconcile).toHaveBeenCalledWith(
        expect.objectContaining({ leaseId: later.leaseId }),
    );
    expect(heartbeat()).toMatchObject({
        state: TRADING_BOT_RUNTIME_STATE.Stopped,
    });
    db.raw.close();
});
