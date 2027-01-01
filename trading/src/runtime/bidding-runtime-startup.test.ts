import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RPC_ENDPOINT_LIST_ENV_KEY } from "@artgod/shared/config/rpc-endpoints";
import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { noopMetrics } from "@artgod/shared/observability/trading-metrics";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    COLLECTION_STANDARD,
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
    TRADING_BIDDING_CANCELLATION_METHOD,
    TRADING_BOT_KIND,
    TRADING_BOT_RUNTIME_STATE,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    TRADING_JOB_STATUS,
    TRADING_JOB_TARGET_KIND,
} from "@artgod/shared/types";
import { OpenSeaEventStream } from "../adapters/opensea/open-sea-event-stream.js";
import { CollectionOfferSnapshotService } from "../application/use-cases/bidding/collection-offer-snapshot-service.js";
import { Bidder } from "../application/use-cases/bidding/bidder.js";
import { SqliteBiddingJobSource } from "../adapters/jobs/sqlite-bidding-job-source.js";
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

async function startupFixture() {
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
        [ENV.CommandPollMs]: "60000",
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
    const balance = vi
        .spyOn(ViemMakerWethBalanceService.prototype, "getWethBalance")
        .mockResolvedValue(0n);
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
    const biddingConfig = config.bidding;
    const start = () =>
        startBiddingRuntime({
            config,
            biddingConfig,
            lifecycle,
            metrics: noopMetrics,
            walletId: metadata.walletId,
            signingAccount,
            biddingStartPolicy: policy,
        });
    return {
        start,
        policy,
        allowance,
        balance,
        lifecycle,
        listen,
        shutdown,
        heartbeat,
        signingAccount,
    };
}

it("starts the regular command consumer after unlock with no enabled jobs", async () => {
    const {
        start,
        allowance,
        lifecycle,
        listen,
        shutdown,
        heartbeat,
        signingAccount,
    } = await startupFixture();
    const runtime = await start();
    try {
        expect(allowance).toHaveBeenCalledWith(
            expect.objectContaining({
                ownerAddress: signingAccount.address,
                dryRun: false,
            }),
        );
        expect(allowance.mock.calls[0]?.[0].canIncrease()).toBe(false);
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

function createTokenJobSeeder() {
    const address = "0x1111111111111111111111111111111111111111";
    const collection = db
        .prepare(
            "INSERT INTO collections (chain_id, slug, address, standard, status, token_scope_kind, opensea_slug, opensea_ready_at, opensea_status) " +
                "VALUES (1, 'allowance', ?, ?, ?, ?, 'allowance', CURRENT_TIMESTAMP, ?)",
        )
        .run(
            address,
            COLLECTION_STANDARD.Erc721,
            COLLECTION_STATUS.Live,
            COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            OPENSEA_COLLECTION_STATUS.Ready,
        );
    const seed = (id: string, status: string, price = "100000000000000000") => {
        db.prepare(
            "INSERT INTO trading_jobs (job_id, bot_kind, chain_id, collection_id, status, target_kind, token_id) VALUES (?, ?, 1, ?, ?, ?, ?)",
        ).run(
            id,
            TRADING_BOT_KIND.Bidding,
            collection.lastInsertRowid,
            status,
            TRADING_JOB_TARGET_KIND.Token,
            id,
        );
        db.prepare(
            "INSERT INTO trading_bidding_job_specs (job_id, floor_wei, ceiling_wei, delta_wei) VALUES (?, ?, ?, '1000000000000000')",
        ).run(id, price, price);
    };
    return seed;
}

it("does not subscribe to a purged collection after startup command replay", async () => {
    const { start, lifecycle } = await startupFixture();
    const seed = createTokenJobSeeder();
    // A job arrives after startup read its initial inventory.
    vi.mocked(
        OpenSeaBiddingService.prototype.syncOfferDurationLimits,
    ).mockImplementationOnce(async () => {
        seed("1", TRADING_JOB_STATUS.Enabled);
        db.prepare(
            "INSERT INTO trading_job_commands (job_id, bot_kind, command_kind, status, requested_revision, payload_json) VALUES ('1', ?, ?, ?, 1, '{}')",
        ).run(
            TRADING_BOT_KIND.Bidding,
            TRADING_JOB_COMMAND_KIND.JobCreated,
            TRADING_JOB_COMMAND_STATUS.Pending,
        );
    });
    const snapshot = vi
        .spyOn(CollectionOfferSnapshotService.prototype, "refreshAndWait")
        .mockResolvedValue(undefined);
    const subscribe = vi
        .spyOn(OpenSeaEventStream.prototype, "registerHandler")
        .mockImplementation(() => {});
    vi.spyOn(Bidder.prototype, "refreshJobForCommand").mockResolvedValue(
        undefined,
    );
    vi.spyOn(Bidder.prototype, "start").mockImplementation(() => {});
    // Simulate the purge transaction at the boundary before subscriptions open.
    lifecycle.progress.mockImplementation(({ phase, detail }) => {
        if (
            phase === BIDDING_RUNTIME_BOOTSTRAP_PHASE.CommandReconciliation &&
            detail === "processed=1"
        ) {
            db.prepare("DELETE FROM trading_jobs WHERE job_id = '1'").run();
        }
    });
    const runtime = await start();
    try {
        expect(snapshot).toHaveBeenCalledOnce();
        expect(await new SqliteBiddingJobSource(1).loadEnabledJobs()).toEqual(
            [],
        );
        expect(subscribe).not.toHaveBeenCalled();
    } finally {
        await runtime.shutdown();
    }
});

it.each(["confirmed", "unknown"])(
    "drains cancellations before a single allowance increase for new bids, broadcast outcome %s",
    async (outcome) => {
        const { start, allowance, balance, signingAccount, policy } =
            await startupFixture();
        const orderId = "0x" + "ab".repeat(32);
        const seed = createTokenJobSeeder();
        seed("1", TRADING_JOB_STATUS.Paused);
        const enqueue = () =>
            db
                .prepare(
                    "INSERT INTO trading_job_commands (job_id, bot_kind, command_kind, status, requested_revision, payload_json) VALUES ('1', ?, ?, ?, 1, ?)",
                )
                .run(
                    TRADING_BOT_KIND.Bidding,
                    TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                    TRADING_JOB_COMMAND_STATUS.Pending,
                    JSON.stringify({ activeOrderId: orderId }),
                );
        enqueue();
        const events: string[] = [];
        const protocol = OPENSEA_MAINNET_SECURITY_POLICY;
        const cap = policy.wethAllowanceCapWei;
        allowance.mockImplementation(async ({ canIncrease }) => {
            const deferIncrease = !canIncrease();
            events.push(deferIncrease ? "inspect" : "increase");
            if (!deferIncrease && outcome === "unknown")
                throw new Error("RPC connection lost after broadcast");
            return {
                status: deferIncrease
                    ? WETH_ALLOWANCE_RECONCILIATION_STATUS.IncreaseDeferred
                    : WETH_ALLOWANCE_RECONCILIATION_STATUS.Updated,
                ownerAddress: signingAccount.address,
                spenderAddress: protocol.conduitAddress,
                desiredAllowanceWei: cap,
                previousAllowanceWei: 1n,
                currentAllowanceWei: deferIncrease ? 1n : cap,
            };
        });
        balance.mockResolvedValue(2n * cap);
        vi.spyOn(
            OpenSeaBiddingService.prototype,
            "getActiveOffers",
        ).mockImplementation(async (job) =>
            job.id === "1"
                ? [
                      {
                          id: orderId,
                          price: 1n,
                          maker: signingAccount.address,
                          protocolAddress: protocol.seaportAddress,
                          offerScope: "item",
                      },
                  ]
                : [],
        );
        vi.spyOn(
            OpenSeaBiddingService.prototype,
            "cancelOffer",
        ).mockImplementation(async () => {
            events.push("cancel");
            return {
                method: TRADING_BIDDING_CANCELLATION_METHOD.Offchain,
                onchainTxHash: null,
            };
        });
        vi.spyOn(
            OpenSeaBiddingService.prototype,
            "placeOffer",
        ).mockImplementation(async (job) => {
            events.push("place");
            return {
                orderHash: "0x" + job.id.repeat(64),
                protocolAddress: protocol.seaportAddress,
                placedAt: new Date().toISOString(),
            };
        });
        // Manually drive the real bidder so the second cancellation stays pending across scans.
        const scan = vi
            .spyOn(Bidder.prototype, "start")
            .mockImplementation(() => {});
        const runtime = await start();
        try {
            expect(events).toEqual(["inspect", "cancel"]);
            const bidder = scan.mock.contexts[0];
            if (!(bidder instanceof Bidder))
                throw new Error("Missing runtime bidder");
            const source = new SqliteBiddingJobSource(1);
            seed("2", TRADING_JOB_STATUS.Enabled, (2n * cap).toString());
            await bidder.addJob((await source.loadEnabledJobById("2"))!);
            await expect(bidder.refreshJobForCommand("2")).rejects.toThrow(
                /allowance cap/,
            );
            expect(events).toEqual(["inspect", "cancel"]);
            for (const id of ["3", "4"]) {
                seed(id, TRADING_JOB_STATUS.Enabled);
                await bidder.addJob((await source.loadEnabledJobById(id))!);
            }
            const pending = enqueue();
            await bidder.refreshJobForCommand("3");
            expect(events).toEqual(["inspect", "cancel"]);
            db.prepare(
                "UPDATE trading_job_commands SET status = ? WHERE command_id = ?",
            ).run(
                TRADING_JOB_COMMAND_STATUS.Processing,
                pending.lastInsertRowid,
            );
            await bidder.refreshJobForCommand("4");
            expect(events).toEqual(["inspect", "cancel"]);
            db.prepare(
                "UPDATE trading_job_commands SET status = ? WHERE command_id = ?",
            ).run(
                TRADING_JOB_COMMAND_STATUS.FailedRetry,
                pending.lastInsertRowid,
            );
            if (outcome === "unknown") {
                for (const id of ["3", "4"]) {
                    await expect(
                        bidder.refreshJobForCommand(id),
                    ).rejects.toThrow(/restart the bot/);
                }
                expect(events).toEqual(["inspect", "cancel", "increase"]);
                return;
            }
            // Another declaration supersedes this job during gas estimation.
            allowance.mockImplementationOnce(async ({ canIncrease }) => {
                expect(canIncrease()).toBe(true);
                db.prepare(
                    "UPDATE trading_jobs SET revision = revision + 1 WHERE job_id = '3'",
                ).run();
                expect(canIncrease()).toBe(false);
                return {
                    status: WETH_ALLOWANCE_RECONCILIATION_STATUS.IncreaseDeferred,
                    ownerAddress: signingAccount.address,
                    spenderAddress: protocol.conduitAddress,
                    desiredAllowanceWei: cap,
                    previousAllowanceWei: 1n,
                    currentAllowanceWei: 1n,
                };
            });
            await bidder.refreshJobForCommand("3");
            expect(events).toEqual(["inspect", "cancel"]);
            await bidder.addJob((await source.loadEnabledJobById("3"))!);
            await Promise.all(
                ["3", "4"].map((id) => bidder.refreshJobForCommand(id)),
            );
            expect(events).toEqual([
                "inspect",
                "cancel",
                "increase",
                "place",
                "place",
            ]);
        } finally {
            await runtime.shutdown();
        }
    },
);
