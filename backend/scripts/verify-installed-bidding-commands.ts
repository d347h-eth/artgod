/** Installed-runtime gate only. All writes are confined to the fixture store. */
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import path from "node:path";
import { db, setDbPath } from "@artgod/shared/database";
import { NATS_BIDDING_SIGNAL_CONSUMER } from "@artgod/shared/queue/nats-trading-signals";
import { installRuntimeBootstrap } from "@artgod/shared/security/runtime-bootstrap";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { OPENSEA_MAINNET_SECURITY_POLICY } from "@artgod/shared/trading/open-sea-mainnet-security-policy";
import {
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    TRADING_JOB_STATUS,
    type TradingBiddingJobsChangedSignal,
} from "@artgod/shared/types";
import type {
    BiddingJobView,
    TokenBiddingJobMutationStatus,
} from "../src/application/use-cases/trading/types.js";
import { NatsBiddingJobCommandSignalListener } from "../../trading/src/adapters/jobs/nats-bidding-job-command-signal-listener.js";
import { SqliteBiddingJobCommandRepository } from "../../trading/src/adapters/jobs/sqlite-bidding-job-command-repository.js";
import { SqliteBiddingJobRuntimeState } from "../../trading/src/adapters/jobs/sqlite-bidding-job-runtime-state.js";
import { SqliteBiddingJobSource } from "../../trading/src/adapters/jobs/sqlite-bidding-job-source.js";
import { Bidder } from "../../trading/src/application/use-cases/bidding/bidder.js";
import {
    BIDDING_COMMAND_TRIGGER,
    BiddingJobCommandReconciler,
} from "../../trading/src/application/use-cases/bidding/bidding-job-command-reconciler.js";
import {
    BIDDING_ORDER_RECOVERY_STATUS,
    type BiddingService,
    type Order,
} from "../../trading/src/application/use-cases/bidding/bidding-service.js";
import {
    BIDDING_DEFAULT_COMMAND_BATCH_SIZE,
    BIDDING_DEFAULT_COMMAND_CLAIM_TIMEOUT_MS,
    BIDDING_DEFAULT_COMMAND_MAX_ATTEMPTS,
    BIDDING_DEFAULT_SCAN_SLEEP_MS,
} from "../../trading/src/config/bidding-defaults.js";

type Reply = { status: number; body: { job: BiddingJobView } };
type Fixture = {
    database: string;
    epoch: string;
    streamPrefix: string;
    bootstrap: unknown;
    save(status: TokenBiddingJobMutationStatus): Promise<Reply>;
    purge(): Promise<void>;
    read(): Promise<Reply>;
    commands(): {
        command_id: number;
        job_id: string;
        command_kind: string;
        requested_revision: number;
        status: string;
    }[];
    check(name: string, passed: boolean): void;
};

const maker = "0x" + "2".repeat(40);
const orderHash = "0x" + "3".repeat(64);

// Run the real command and strategy code with no wallet, SDK or marketplace access.
function createBidder(market: BiddingService) {
    const state = new SqliteBiddingJobRuntimeState();
    const source = new SqliteBiddingJobSource(
        OPENSEA_MAINNET_SECURITY_POLICY.chainId,
    );
    const bidder = new Bidder(
        market,
        maker,
        BIDDING_DEFAULT_SCAN_SLEEP_MS,
        {
            dryRun: false,
            getEnabledRevision: (jobId) => source.getEnabledRevision(jobId),
        },
        undefined,
        undefined,
        state,
    );
    const reconciler = new BiddingJobCommandReconciler(
        new SqliteBiddingJobCommandRepository(),
        source,
        bidder,
        {
            prepareEnabledJob: async () => {},
            reconcileEnabledJobs: async () => {},
        },
        {
            batchSize: BIDDING_DEFAULT_COMMAND_BATCH_SIZE,
            claimTimeoutMs: BIDDING_DEFAULT_COMMAND_CLAIM_TIMEOUT_MS,
            maxAttempts: BIDDING_DEFAULT_COMMAND_MAX_ATTEMPTS,
        },
        state,
    );
    return { source, bidder, reconciler };
}

export async function verifyInstalledBiddingCommands(fixture: Fixture) {
    const root = realpathSync(
        path.resolve(
            import.meta.dirname,
            "../../tmp/installed-runtime-security",
        ),
    );
    const database = realpathSync(fixture.database);
    assert.match(
        path.relative(root, database),
        /^run-[\w-]+\/runtime\/synthetic\.sqlite$/,
    );
    const bootstrap = installRuntimeBootstrap(
        fixture.bootstrap,
        RUNTIME_SECURITY.roles.tradingBidding,
    );
    assert.equal(bootstrap.epoch, fixture.epoch);
    setDbPath(database);
    const modeKey = RUNTIME_SECURITY.env.runtimeMode;
    const oldMode = process.env[modeKey];
    process.env[modeKey] = RUNTIME_SECURITY.modes.installed;
    try {
        return await exerciseCommands(fixture, bootstrap.nats.url);
    } finally {
        if (oldMode === undefined) delete process.env[modeKey];
        else process.env[modeKey] = oldMode;
        db.raw.close();
    }
}

async function exerciseCommands(fixture: Fixture, natsUrl: string) {
    const placements: number[] = [];
    const cancellations: { revision: number; id: string }[] = [];
    let order: Order | undefined;
    const market: BiddingService = {
        roundOfferPriceDown: (amount) => amount,
        roundOfferPriceUp: (amount) => amount,
        computeMinItemOutbidPrice: (amount) => amount,
        getActiveOffers: async () => (order ? [order] : []),
        getActiveTokenOfferByMaker: async () => order ?? null,
        getOrder: async (id) =>
            order?.id === id
                ? { status: BIDDING_ORDER_RECOVERY_STATUS.Active, order }
                : { status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing },
        placeOffer: async (job, price) => {
            placements.push(job.revision);
            const protocolAddress =
                OPENSEA_MAINNET_SECURITY_POLICY.seaportAddress;
            const placedAt = new Date().toISOString();
            const expirationTime = Math.floor(Date.now() / 1000) + 3600;
            order = {
                id: orderHash,
                maker,
                price,
                protocolAddress,
                placedAt,
                expirationTime,
            };
            return { orderHash, protocolAddress, placedAt, expirationTime };
        },
        cancelOffer: async (job, tracked) => {
            cancellations.push({ revision: job.revision, id: tracked.id });
            order = undefined;
        },
        cancelRecoveredOrder: async () =>
            assert.fail("Expected the tracked job"),
    };

    const running = createBidder(market);
    assert.deepEqual(await running.source.loadEnabledJobs(), []);
    await running.reconciler.processPendingCommands(
        BIDDING_COMMAND_TRIGGER.Startup,
    );
    const completed = () =>
        fixture
            .commands()
            .every(
                (row) => row.status === TRADING_JOB_COMMAND_STATUS.Completed,
            );
    fixture.check(
        "Startup drains paused and archived commands with no enabled jobs",
        completed() && placements.length === 0,
    );

    const wake = Promise.withResolvers<TradingBiddingJobsChangedSignal>();
    const listener = await new NatsBiddingJobCommandSignalListener({
        natsUrl,
        streamPrefix: fixture.streamPrefix,
        consumerName: NATS_BIDDING_SIGNAL_CONSUMER,
    }).start(async (signal) => {
        if (
            await running.reconciler.processPendingCommands(
                BIDDING_COMMAND_TRIGGER.Signal,
            )
        )
            wake.resolve(signal);
    });
    let saved: BiddingJobView;
    try {
        const reply = await fixture.save(TRADING_JOB_STATUS.Enabled);
        assert.equal(reply.status, 200);
        saved = reply.body.job;
        const timer = setTimeout(
            () => wake.reject(new Error("Missing bidding wake")),
            10_000,
        );
        const signal = await wake.promise.finally(() => clearTimeout(timer));
        const command = fixture.commands().at(-1)!;
        fixture.check(
            "A browser edit wakes Trading over authenticated NATS with the committed job and command IDs",
            signal.commandIds.includes(command.command_id) &&
                signal.jobIds.includes(saved.jobId) &&
                command.job_id === saved.jobId &&
                command.requested_revision === saved.revision &&
                completed(),
        );
        const {
            body: { job },
        } = await fixture.read();
        fixture.check(
            "The browser sees the strategy's tracked offer for the same job revision",
            placements.length === 1 &&
                placements[0] === saved.revision &&
                job.revision === saved.revision &&
                job.runtime?.activeOrderId === orderHash,
        );
    } finally {
        running.reconciler.closeAdmission();
        await listener.shutdown();
        await running.bidder.stop();
    }

    const paused = await fixture.save(TRADING_JOB_STATUS.Paused);
    const pending = fixture
        .commands()
        .filter((row) => row.status === TRADING_JOB_COMMAND_STATUS.Pending);
    fixture.check(
        "Pausing while the bot is stopped leaves a durable cancellation",
        paused.status === 200 &&
            paused.body.job.revision === saved.revision + 1 &&
            pending.some(
                (row) =>
                    row.job_id === saved.jobId &&
                    row.command_kind ===
                        TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            ) &&
            cancellations.length === 0,
    );

    const restarted = createBidder(market);
    try {
        assert.deepEqual(await restarted.source.loadEnabledJobs(), []);
        const processed = await restarted.reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Startup,
        );
        const duplicate = await restarted.reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );
        const {
            body: { job },
        } = await fixture.read();
        fixture.check(
            "Fresh startup with no enabled jobs cancels the old revision exactly once and clears the browser's tracked order",
            processed === pending.length &&
                completed() &&
                !duplicate &&
                cancellations.length === 1 &&
                cancellations[0].revision === saved.revision &&
                cancellations[0].id === orderHash &&
                placements.length === 1 &&
                job.status === TRADING_JOB_STATUS.Paused &&
                job.revision === paused.body.job.revision &&
                !job.runtime?.activeOrderId,
        );
        // An enabled job can be resident before its startup command is drained.
        // Purge from the browser and exercise Trading before another signal.
        const enabled = await fixture.save(TRADING_JOB_STATUS.Enabled);
        assert.equal(enabled.status, 200);
        const [resident] = await restarted.source.loadEnabledJobs();
        assert.equal(resident.id, enabled.body.job.jobId);
        await restarted.bidder.addJob(resident);
        await fixture.purge();
        await restarted.bidder.scanOnce();
        await restarted.reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );
        fixture.check(
            "A purged resident job cannot replace its offer and leaves the running schedule",
            placements.length === 1 && !restarted.bidder.getJob(resident.id),
        );
        return {
            placements: placements.length,
            cancellations: cancellations.length,
            processed,
        };
    } finally {
        restarted.reconciler.closeAdmission();
        await restarted.bidder.stop();
    }
}
