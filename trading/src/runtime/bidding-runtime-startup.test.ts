import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RPC_ENDPOINT_LIST_ENV_KEY } from "@artgod/shared/config/rpc-endpoints";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { noopMetrics } from "@artgod/shared/observability/trading-metrics";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    TRADING_BOT_KIND,
    TRADING_BOT_RUNTIME_STATE,
} from "@artgod/shared/types";
import { NatsBiddingJobCommandSignalListener } from "../adapters/jobs/nats-bidding-job-command-signal-listener.js";
import { ViemMakerWethBalanceService } from "../adapters/wallet/viem-maker-weth-balance-service.js";
import { OpenSeaBiddingService } from "../adapters/opensea/open-sea-bidding-service.js";
import {
    ViemWethAllowanceApprovalService,
    WETH_ALLOWANCE_RECONCILIATION_STATUS,
} from "../adapters/wallet/viem-weth-allowance-approval-service.js";
import { BIDDING_RUNTIME_ENV_KEY as ENV } from "../config/bidding-defaults.js";
import { loadTradingConfig } from "../config/trading-config.js";
import { assertBiddingPolicyMatchesConfig } from "./bidding-policy-agreement.js";
import {
    BIDDING_RUNTIME_BOOTSTRAP_PHASE,
    startBiddingRuntime,
} from "./bidding-runtime.js";
import { createSecretEnvelopeTestFrame } from "./secret-envelope-test-fixture.js";
import { consumeTradingSigningAuthority } from "./trading-signing-authority.js";

afterEach(() => {
    vi.restoreAllMocks();
    db.raw.close();
});

it("starts the regular command consumer after unlock with no enabled jobs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "artgod-empty-bidding-"));
    const config = loadTradingConfig({
        ARTGOD_DB_PATH: join(dir, "empty.sqlite"),
        CHAIN_ID: String(OPENSEA_MAINNET_SECURITY_POLICY.chainId),
        [RPC_ENDPOINT_LIST_ENV_KEY]:
            '[{"url":"https://rpc.invalid","weight":1}]',
        NATS_URL: "nats://broker.invalid:1",
        NATS_STREAM_PREFIX: "empty-fixture",
        WETH_ADDRESS: OPENSEA_MAINNET_SECURITY_POLICY.wethAddress,
        [ENV.Enabled]: "true",
        [ENV.DryRun]: "false",
        [ENV.WethAllowanceCapEth]: "0.5",
        [ENV.TrustOpenSeaSignedZoneTraitOffers]: "true",
        [ENV.TxMinPriorityFeeGwei]: "0.1",
        [ENV.TxMaxFeeGwei]: "10",
        [ENV.WethApprovalMaxGasFeeEth]: "0.01",
        [ENV.OnchainCancelMaxGasFeeEth]: "0.01",
        OPENSEA_STREAM_SECRET_KEY: "unused",
        OPENSEA_BIDDING_SECRET_KEY: "unused",
        OPENSEA_SNAPSHOT_SECRET_KEY: "unused",
    });
    setDbPath(config.dbPath);
    await createMigrationRunner().runMigrations();
    const { metadata, signingAccount } = consumeTradingSigningAuthority(
        createSecretEnvelopeTestFrame().frame,
        TRADING_BOT_KIND.Bidding,
    );
    if (!config.bidding.enabled || !metadata.biddingStartPolicy)
        throw new Error("Expected bidding limits");
    const policy = metadata.biddingStartPolicy;
    assertBiddingPolicyMatchesConfig(config.bidding, policy);

    // Only the external I/O boundaries are synthetic. Startup uses the actual
    // SQLite job source, heartbeat, command loop, strategy and shutdown path.
    vi.spyOn(
        ViemMakerWethBalanceService.prototype,
        "getWethBalance",
    ).mockResolvedValue(0n);
    const allowance = vi
        .spyOn(ViemWethAllowanceApprovalService.prototype, "ensureAllowance")
        .mockResolvedValue({
            status: WETH_ALLOWANCE_RECONCILIATION_STATUS.Exact,
            ownerAddress: signingAccount.address,
            spenderAddress: OPENSEA_MAINNET_SECURITY_POLICY.conduitAddress,
            desiredAllowanceWei: policy.wethAllowanceCapWei,
            previousAllowanceWei: policy.wethAllowanceCapWei,
            currentAllowanceWei: policy.wethAllowanceCapWei,
        });
    vi.spyOn(
        OpenSeaBiddingService.prototype,
        "syncOfferDurationLimits",
    ).mockResolvedValue(undefined);
    const shutdown = vi.fn(async () => {});
    const listen = vi
        .spyOn(NatsBiddingJobCommandSignalListener.prototype, "start")
        .mockResolvedValue({ shutdown });
    const lifecycle = { bootstrapping: vi.fn(), progress: vi.fn() };
    const heartbeat = () =>
        db.prepare("SELECT state FROM trading_bot_runtime_state").get();
    const runtime = await startBiddingRuntime({
        config,
        biddingConfig: config.bidding,
        lifecycle,
        metrics: noopMetrics,
        walletId: metadata.walletId,
        signingAccount,
        biddingStartPolicy: policy,
    });
    try {
        expect(allowance).toHaveBeenCalledWith(
            expect.objectContaining({
                ownerAddress: signingAccount.address,
                dryRun: false,
            }),
        );
        expect(lifecycle.progress).toHaveBeenCalledWith(
            expect.objectContaining({
                phase: BIDDING_RUNTIME_BOOTSTRAP_PHASE.CommandReconciliation,
                completed: 0,
            }),
        );
        expect(listen).toHaveBeenCalledOnce();
        expect(heartbeat()).toMatchObject({
            state: TRADING_BOT_RUNTIME_STATE.Running,
        });
    } finally {
        await runtime.shutdown();
    }
    expect(shutdown).toHaveBeenCalledOnce();
    expect(heartbeat()).toMatchObject({
        state: TRADING_BOT_RUNTIME_STATE.Stopped,
    });
});
