import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import {
    TRADING_BIDDING_POLICY_DEFERRAL_REASON,
    TRADING_JOB_COMMAND_KIND,
    TRADING_JOB_COMMAND_STATUS,
    TRADING_JOB_STATUS,
    type TradingJobStatus,
} from "@artgod/shared/types";
import { OPEN_SEA_ERROR_CODE } from "@artgod/shared/trading/open-sea-error-codes";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../../domain/market/strategy/job.js";
import { Bidder } from "./bidder.js";
import { OfferPolicyGate } from "./offer-policy-gate.js";
import { startBiddingCommandReconciliationLoop } from "../../../runtime/bidding-command-reconciliation-loop.js";
import {
    BIDDING_ORDER_RECOVERY_REASON,
    BIDDING_ORDER_RECOVERY_STATUS,
    type BiddingOrderRecoveryResult,
    type BiddingService,
    type Order,
} from "./bidding-service.js";
import type {
    BiddingJobCommand,
    BiddingJobCommandRepository,
} from "./bidding-job-command-repository.js";
import {
    BIDDING_COMMAND_DURABLE_OUTCOME,
    BIDDING_COMMAND_RECONCILIATION_RESULT,
    BIDDING_COMMAND_TRIGGER,
    BiddingJobCommandReconciler,
    type BiddingCommandObservabilityPort,
    type BiddingCommandTrigger,
    type BiddingCommandReconciliationResult,
    type BiddingJobCommandProgress,
} from "./bidding-job-command-reconciler.js";
import type {
    BiddingJobSource,
    BiddingJobSourceRecord,
} from "./bidding-job-source.js";

const makerAddress = "0x00000000000000000000000000000000000000aa";

function makeJob(jobId: string): BidderJob {
    return {
        id: jobId,
        revision: 1,
        network: "eth",
        tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
        collectionId: 1,
        collectionAddress: "0x1111111111111111111111111111111111111111",
        collectionSlug: "terraforms",
        target: {
            type: BIDDER_TARGET_TYPE.Token,
            tokenId: "1",
        },
        config: {
            floor: 100000000000000000n,
            ceiling: 200000000000000000n,
            delta: 1000000000000000n,
        },
        state: {},
    };
}

function makeCommand(
    commandId: number,
    jobId: string,
    commandKind: BiddingJobCommand["commandKind"],
    payload: Record<string, unknown> = { jobId },
    attempts = 1,
): BiddingJobCommand {
    return {
        commandId,
        jobId,
        commandKind,
        status: TRADING_JOB_COMMAND_STATUS.Processing,
        requestedRevision: 1,
        payload,
        attempts,
        createdAtMs: Date.parse("2026-07-14T10:00:00Z"),
        claimedAtMs: Date.parse("2026-07-14T10:00:01Z"),
    };
}

class FakeCommandRepository implements BiddingJobCommandRepository {
    completed: number[] = [];
    retryFailures: Array<{ commandId: number; error: string }> = [];
    terminalFailures: Array<{ commandId: number; error: string }> = [];
    private readonly delayedJobs = new Set<string>();
    private readonly claimedJobs = new Map<number, string>();

    constructor(private readonly commands: BiddingJobCommand[]) {}

    async claimNextBatch(params: {
        limit: number;
        claimTimeoutMs: number;
    }): Promise<BiddingJobCommand[]> {
        void params.claimTimeoutMs;
        const index = this.commands.findIndex(
            (command) => !this.delayedJobs.has(command.jobId),
        );
        if (index === -1) return [];
        const claimed = this.commands.splice(index, params.limit);
        for (const command of claimed)
            this.claimedJobs.set(command.commandId, command.jobId);
        return claimed;
    }

    async markCompleted(commandId: number): Promise<void> {
        this.completed.push(commandId);
    }

    async markFailedRetry(commandId: number, error: string): Promise<void> {
        this.delayedJobs.add(this.claimedJobs.get(commandId)!);
        this.retryFailures.push({ commandId, error });
    }

    async markFailedTerminal(commandId: number, error: string): Promise<void> {
        this.terminalFailures.push({ commandId, error });
    }

    remainingCommandIds(): number[] {
        return this.commands.map((command) => command.commandId);
    }
}

class ThrowAfterFirstClaimCommandRepository extends FakeCommandRepository {
    private claimCalls = 0;

    override async claimNextBatch(params: {
        limit: number;
        claimTimeoutMs: number;
    }): Promise<BiddingJobCommand[]> {
        this.claimCalls += 1;
        if (this.claimCalls > 1) {
            throw new Error("next command claim failed");
        }
        return await super.claimNextBatch(params);
    }
}

class FakeJobSource implements BiddingJobSource {
    constructor(
        private readonly records: Map<string, BiddingJobSourceRecord>,
        private readonly schedulableJobIds?: ReadonlySet<string>,
    ) {}

    async loadEnabledJobs(): Promise<BidderJob[]> {
        return Array.from(this.records.values())
            .filter(
                (record) =>
                    record.status === TRADING_JOB_STATUS.Enabled &&
                    (!this.schedulableJobIds ||
                        this.schedulableJobIds.has(record.job.id)),
            )
            .map((record) => record.job);
    }

    async loadJobById(jobId: string): Promise<BiddingJobSourceRecord | null> {
        return this.records.get(jobId) ?? null;
    }

    async loadEnabledJobById(jobId: string): Promise<BidderJob | null> {
        const record = this.records.get(jobId);
        return record?.status === TRADING_JOB_STATUS.Enabled &&
            (!this.schedulableJobIds || this.schedulableJobIds.has(jobId))
            ? record.job
            : null;
    }
}

class FakeBiddingService implements BiddingService {
    roundOfferPriceDown(amount: bigint): bigint {
        return amount;
    }

    roundOfferPriceUp(amount: bigint): bigint {
        return amount;
    }

    computeMinItemOutbidPrice(bestItemOfferPrice: bigint): bigint {
        return bestItemOfferPrice;
    }

    cancelled: string[] = [];
    cancellationRevisions: number[] = [];
    placeError: Error | null = null;
    orderLookupResult: BiddingOrderRecoveryResult = {
        status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
    };
    activeOffersError: Error | null = null;
    activeOfferReads = 0;
    placements = 0;

    constructor(private readonly offers: Order[] = []) {}

    async getActiveOffers(): Promise<Order[]> {
        this.activeOfferReads++;
        if (this.activeOffersError) {
            throw this.activeOffersError;
        }
        return this.offers;
    }

    async getActiveTokenOfferByMaker(): Promise<Order | null> {
        return null;
    }

    async getOrder(): Promise<BiddingOrderRecoveryResult> {
        return this.orderLookupResult;
    }

    async placeOffer(): Promise<{
        orderHash: string;
        protocolAddress: string;
        placedAt: string;
        expirationTime?: number;
    }> {
        this.placements++;
        if (this.placeError) {
            throw this.placeError;
        }
        return {
            orderHash: "0xplaced",
            protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
            placedAt: "2026-05-17T00:00:00Z",
        };
    }

    async cancelOffer(job: BidderJob, order: Order): Promise<void> {
        this.cancelled.push(order.id);
        this.cancellationRevisions.push(job.revision);
    }

    async cancelRecoveredOrder(order: Order): Promise<void> {
        this.cancelled.push(order.id);
    }
}

function makeRecord(
    job: BidderJob,
    status: TradingJobStatus,
): BiddingJobSourceRecord {
    return {
        job,
        status,
        revision: job.revision,
        activeOrderJobRevision: job.state.activeOrderId ? job.revision : null,
    };
}

describe("BiddingJobCommandReconciler", () => {
    it.each([
        TRADING_JOB_COMMAND_KIND.JobCreated,
        TRADING_JOB_COMMAND_KIND.JobUpdated,
    ])(
        "completes unschedulable %s commands without market work or blocking later enabled commands",
        async (commandKind) => {
            const skippedJob = makeJob("unschedulable-job");
            const enabledJob = makeJob("enabled-job");
            const records = new Map([
                [
                    skippedJob.id,
                    makeRecord(skippedJob, TRADING_JOB_STATUS.Enabled),
                ],
                [
                    enabledJob.id,
                    makeRecord(enabledJob, TRADING_JOB_STATUS.Enabled),
                ],
            ]);
            const repository = new FakeCommandRepository([
                makeCommand(1, skippedJob.id, commandKind),
                makeCommand(
                    2,
                    enabledJob.id,
                    TRADING_JOB_COMMAND_KIND.JobUpdated,
                ),
            ]);
            const source = new FakeJobSource(records, new Set([enabledJob.id]));
            const service = new FakeBiddingService();
            const bidder = new Bidder(service, makerAddress, 60_000, {
                dryRun: true,
            });
            // A stale in-memory declaration must be removed rather than left scanning.
            await bidder.addJob(skippedJob);
            const prepared: string[] = [];
            const watched: string[][] = [];
            const reconciler = new BiddingJobCommandReconciler(
                repository,
                source,
                bidder,
                {
                    prepareEnabledJob: async (job) => {
                        prepared.push(job.id);
                    },
                    reconcileEnabledJobs: async (jobs) => {
                        watched.push(jobs.map((job) => job.id));
                    },
                },
                { batchSize: 10, claimTimeoutMs: 300_000, maxAttempts: 3 },
            );

            assert.equal(
                await reconciler.processPendingCommands(
                    BIDDING_COMMAND_TRIGGER.Startup,
                ),
                2,
            );
            assert.deepEqual(repository.completed, [1, 2]);
            assert.deepEqual(repository.retryFailures, []);
            assert.deepEqual(repository.terminalFailures, []);
            assert.deepEqual(prepared, [enabledJob.id]);
            assert.deepEqual(watched, [[enabledJob.id], [enabledJob.id]]);
            assert.equal(service.activeOfferReads, 1);
            assert.equal(service.placements, 0);
            assert.deepEqual(service.cancelled, []);
            assert.equal(bidder.getJob(skippedJob.id), undefined);
            assert.equal(
                records.get(skippedJob.id)?.status,
                TRADING_JOB_STATUS.Enabled,
            );
        },
    );

    it("allows only explicit cancellation for an unschedulable enabled job and never schedules it", async () => {
        const job = makeJob("unschedulable-cancel");
        job.revision = 2;
        job.state.activeOrderId = "0xactive";
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
            makeCommand(2, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer),
            makeCommand(3, job.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
        ]);
        const source = new FakeJobSource(
            new Map([
                [
                    job.id,
                    {
                        ...makeRecord(job, TRADING_JOB_STATUS.Enabled),
                        activeOrderJobRevision: 1,
                    },
                ],
            ]),
            new Set(),
        );
        const service = new FakeBiddingService([
            {
                id: "0xactive",
                maker: makerAddress,
                price: 100000000000000000n,
                protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
                offerScope: "item",
            },
        ]);
        const bidder = new Bidder(service, makerAddress, 60_000);
        const watched: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => {
                    throw new Error(
                        "Unschedulable command must not prepare market work",
                    );
                },
                reconcileEnabledJobs: async (jobs) => {
                    watched.push(jobs.map((item) => item.id));
                },
            },
            { batchSize: 10, claimTimeoutMs: 300_000, maxAttempts: 3 },
        );

        assert.equal(
            await reconciler.processPendingCommands(
                BIDDING_COMMAND_TRIGGER.Poll,
            ),
            3,
        );
        await bidder.scanOnce();
        assert.deepEqual(repository.completed, [1, 2, 3]);
        assert.deepEqual(repository.retryFailures, []);
        assert.deepEqual(service.cancelled, ["0xactive"]);
        assert.deepEqual(service.cancellationRevisions, [1]);
        assert.equal(service.activeOfferReads, 1);
        assert.equal(service.placements, 0);
        assert.deepEqual(watched, [[], [], []]);
        assert.equal(bidder.getJob(job.id), undefined);
    });

    it.each([
        {
            fail: false,
            attempts: 1,
            reclaimed: false,
            outcome: BIDDING_COMMAND_DURABLE_OUTCOME.Completed,
        },
        {
            fail: true,
            attempts: 1,
            reclaimed: false,
            outcome: BIDDING_COMMAND_DURABLE_OUTCOME.RetryScheduled,
        },
        {
            fail: true,
            attempts: 3,
            reclaimed: false,
            outcome: BIDDING_COMMAND_DURABLE_OUTCOME.FailedTerminal,
        },
        {
            fail: false,
            attempts: 2,
            reclaimed: true,
            outcome: BIDDING_COMMAND_DURABLE_OUTCOME.Completed,
        },
    ])(
        "reports durable $outcome after persistence (reclaimed=$reclaimed)",
        async ({ fail, attempts, reclaimed, outcome }) => {
            const job = makeJob("job");
            const command = {
                ...makeCommand(
                    1,
                    job.id,
                    TRADING_JOB_COMMAND_KIND.JobUpdated,
                    { jobId: job.id },
                    attempts,
                ),
                reclaimed,
            };
            const repository = new FakeCommandRepository([command]);
            const bidder = new Bidder(
                new FakeBiddingService(),
                makerAddress,
                60_000,
                { dryRun: true },
            );
            const outcomes: string[] = [];
            const reconciler = new BiddingJobCommandReconciler(
                repository,
                new FakeJobSource(
                    new Map([
                        [job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)],
                    ]),
                ),
                bidder,
                {
                    prepareEnabledJob: async () => {
                        if (fail)
                            throw new Error("synthetic preparation failure");
                    },
                    reconcileEnabledJobs: async () => {},
                },
                { batchSize: 1, claimTimeoutMs: 300_000, maxAttempts: 3 },
                undefined,
                {
                    onReconciliationFinished() {},
                    onCommandClaimed() {},
                    onCommandStrategyStarted() {},
                    onCommandFinished() {},
                    onCommandInFlightChanged() {},
                    onCommandDurableOutcome: (value) => {
                        if (
                            value.outcome ===
                            BIDDING_COMMAND_DURABLE_OUTCOME.Completed
                        )
                            assert.deepEqual(repository.completed, [1]);
                        if (
                            value.outcome ===
                            BIDDING_COMMAND_DURABLE_OUTCOME.RetryScheduled
                        )
                            assert.equal(repository.retryFailures.length, 1);
                        if (
                            value.outcome ===
                            BIDDING_COMMAND_DURABLE_OUTCOME.FailedTerminal
                        )
                            assert.equal(repository.terminalFailures.length, 1);
                        outcomes.push(value.outcome);
                    },
                },
            );
            await reconciler.processPendingCommands(
                BIDDING_COMMAND_TRIGGER.Poll,
            );
            assert.deepEqual(outcomes, [
                ...(reclaimed
                    ? [BIDDING_COMMAND_DURABLE_OUTCOME.StaleClaimRecovered]
                    : []),
                outcome,
            ]);
        },
    );

    it("does not claim that a retry was persisted when its durable write fails", async () => {
        const job = makeJob("job");
        const repository = new (class extends FakeCommandRepository {
            override async markFailedRetry(): Promise<void> {
                throw new Error("retry persistence failed");
            }
        })([makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobUpdated)]);
        const outcomes: string[] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            new FakeJobSource(
                new Map([
                    [job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)],
                ]),
            ),
            new Bidder(new FakeBiddingService(), makerAddress, 60_000, {
                dryRun: true,
            }),
            {
                prepareEnabledJob: async () => {
                    throw new Error("preparation failed");
                },
                reconcileEnabledJobs: async () => {},
            },
            { batchSize: 1, claimTimeoutMs: 300_000, maxAttempts: 3 },
            undefined,
            {
                onReconciliationFinished() {},
                onCommandClaimed() {},
                onCommandStrategyStarted() {},
                onCommandFinished() {},
                onCommandInFlightChanged() {},
                onCommandDurableOutcome: ({ outcome }) =>
                    outcomes.push(outcome),
            },
        );
        await assert.rejects(
            reconciler.processPendingCommands(BIDDING_COMMAND_TRIGGER.Poll),
            /retry persistence failed/,
        );
        assert.deepEqual(outcomes, []);
    });

    it("finishes the admitted command but leaves later rows pending across poll and queued signal drains", async () => {
        const jobs = [makeJob("first"), makeJob("second")];
        const repository = new FakeCommandRepository(
            jobs.map((job, index) =>
                makeCommand(
                    index + 1,
                    job.id,
                    TRADING_JOB_COMMAND_KIND.JobUpdated,
                ),
            ),
        );
        const source = new FakeJobSource(
            new Map(
                jobs.map((job) => [
                    job.id,
                    makeRecord(job, TRADING_JOB_STATUS.Enabled),
                ]),
            ),
        );
        const bidder = new Bidder(
            new FakeBiddingService(),
            makerAddress,
            60_000,
            { dryRun: true },
        );
        let admitted!: () => void;
        let release!: () => void;
        const started = new Promise<void>((resolve) => {
            admitted = resolve;
        });
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const results: BiddingCommandReconciliationResult[] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                async prepareEnabledJob() {
                    admitted();
                    await gate;
                },
                async reconcileEnabledJobs() {},
            },
            { batchSize: 10, claimTimeoutMs: 300_000, maxAttempts: 3 },
            undefined,
            {
                onReconciliationFinished: (input) => results.push(input.result),
                onCommandClaimed: () => {},
                onCommandStrategyStarted: () => {},
                onCommandFinished: () => {},
                onCommandInFlightChanged: () => {},
            },
        );
        const loop = startBiddingCommandReconciliationLoop(reconciler, 1);
        try {
            await started;
            const queuedSignals = [
                reconciler.processPendingCommands(
                    BIDDING_COMMAND_TRIGGER.Signal,
                ),
                reconciler.processPendingCommands(
                    BIDDING_COMMAND_TRIGGER.Signal,
                ),
            ];
            bidder.closeBackgroundRefreshAdmission();
            reconciler.closeAdmission();
            reconciler.closeAdmission(); // Idempotent Stop must not affect the admitted command.
            const drain = loop.shutdown();
            release();
            await drain;
            assert.deepEqual(await Promise.all(queuedSignals), [0, 0]);
            assert.deepEqual(repository.completed, [1]);
            assert.deepEqual(repository.remainingCommandIds(), [2]);
            assert.equal(bidder.getJob(jobs[1]!.id), undefined);
            assert.deepEqual(
                results,
                Array(3).fill(BIDDING_COMMAND_RECONCILIATION_RESULT.Stopped),
            );
            assert.equal(
                await reconciler.processPendingCommands(
                    BIDDING_COMMAND_TRIGGER.Poll,
                ),
                0,
            );
            assert.deepEqual(repository.remainingCommandIds(), [2]);
        } finally {
            release();
            await loop.shutdown();
            await bidder.stop();
        }
    });

    it("loads enabled job commands, prepares runtime dependencies, and refreshes the bidder", async () => {
        const job = makeJob("job-enabled");
        const command = makeCommand(
            1,
            job.id,
            TRADING_JOB_COMMAND_KIND.JobUpdated,
        );
        const nowMs = Date.now();
        command.createdAtMs = nowMs - 2_500;
        command.claimedAtMs = nowMs - 500;
        const repository = new FakeCommandRepository([command]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)]]),
        );
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(biddingService, makerAddress, 60_000, {
            dryRun: true,
        });
        const prepared: string[] = [];
        const reconciled: string[][] = [];
        const queueWaits: number[] = [];
        const strategyLatencies: Array<{
            claimToStrategyMs: number;
            createdToStrategyMs: number;
        }> = [];
        const inFlight: number[] = [];
        const observability: BiddingCommandObservabilityPort = {
            onReconciliationFinished: () => undefined,
            onCommandClaimed: (input) => queueWaits.push(input.queueWaitMs),
            onCommandStrategyStarted: (input) => strategyLatencies.push(input),
            onCommandFinished: () => undefined,
            onCommandInFlightChanged: (count) => inFlight.push(count),
        };
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async (preparedJob) => {
                    prepared.push(preparedJob.id);
                },
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
            undefined,
            observability,
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.equal(bidder.getJob(job.id)?.id, job.id);
        assert.deepEqual(prepared, [job.id]);
        assert.deepEqual(reconciled, [[job.id]]);
        assert.deepEqual(repository.completed, [1]);
        assert.deepEqual(queueWaits, [2_000]);
        assert.equal(strategyLatencies.length, 1);
        assert.ok(strategyLatencies[0]!.claimToStrategyMs >= 500);
        assert.equal(
            strategyLatencies[0]!.createdToStrategyMs -
                strategyLatencies[0]!.claimToStrategyMs,
            2_000,
        );
        assert.deepEqual(inFlight, [0, 1, 0]);
    });

    it("resets command pressure when the finish observer throws", async () => {
        const job = makeJob("job-throwing-finish-observer");
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)]]),
        );
        const bidder = new Bidder(
            new FakeBiddingService(),
            makerAddress,
            60_000,
            { dryRun: true },
        );
        const inFlight: number[] = [];
        const observability: BiddingCommandObservabilityPort = {
            onReconciliationFinished: () => undefined,
            onCommandClaimed: () => undefined,
            onCommandStrategyStarted: () => undefined,
            onCommandFinished: () => {
                throw new Error("finish observer unavailable");
            },
            onCommandInFlightChanged: (count) => inFlight.push(count),
        };
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
            undefined,
            observability,
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.deepEqual(repository.completed, [1]);
        assert.deepEqual(inFlight, [0, 1, 0]);
    });

    it("reports command start and finish progress to observers", async () => {
        const job = makeJob("job-observed");
        const command = makeCommand(
            1,
            job.id,
            TRADING_JOB_COMMAND_KIND.JobUpdated,
        );
        const repository = new FakeCommandRepository([command]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)]]),
        );
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(biddingService, makerAddress, 60_000, {
            dryRun: true,
        });
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );
        const started: BiddingJobCommandProgress[] = [];
        const finished: Array<
            BiddingJobCommandProgress & { succeeded: boolean }
        > = [];

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
            {
                onCommandStarted: (progress) => {
                    started.push(progress);
                },
                onCommandFinished: (progress) => {
                    finished.push(progress);
                },
            },
        );

        const expectedProgress = {
            trigger: BIDDING_COMMAND_TRIGGER.Poll,
            commandId: command.commandId,
            commandKind: command.commandKind,
            jobId: command.jobId,
            processed: 1,
            batchSize: 10,
        };
        assert.equal(processed, 1);
        assert.deepEqual(started, [expectedProgress]);
        assert.deepEqual(finished, [
            {
                ...expectedProgress,
                succeeded: true,
            },
        ]);
    });

    it("preserves processed batch work when a later command claim fails", async () => {
        const job = makeJob("job-claim-failure-after-work");
        const repository = new ThrowAfterFirstClaimCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)]]),
        );
        const bidder = new Bidder(
            new FakeBiddingService(),
            makerAddress,
            60_000,
            { dryRun: true },
        );
        const reconciliations: Array<{
            processed: number;
            result: BiddingCommandReconciliationResult;
        }> = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
            undefined,
            {
                onReconciliationFinished: ({ processed, result }) => {
                    reconciliations.push({ processed, result });
                },
                onCommandClaimed: () => undefined,
                onCommandStrategyStarted: () => undefined,
                onCommandFinished: () => undefined,
                onCommandInFlightChanged: () => undefined,
            },
        );

        await assert.rejects(
            reconciler.processPendingCommands(BIDDING_COMMAND_TRIGGER.Poll),
            /next command claim failed/,
        );

        assert.deepEqual(repository.completed, [1]);
        assert.deepEqual(reconciliations, [
            {
                processed: 1,
                result: BIDDING_COMMAND_RECONCILIATION_RESULT.Failure,
            },
        ]);
    });

    it("keeps enabled job commands retryable when immediate placement fails", async () => {
        const job = makeJob("job-enabled-place-fails");
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)]]),
        );
        const biddingService = new FakeBiddingService();
        biddingService.placeError = new Error("opensea placement unavailable");
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        const prepared: string[] = [];
        const reconciled: string[][] = [];
        const reconciliationResults: BiddingCommandReconciliationResult[] = [];
        const observability: BiddingCommandObservabilityPort = {
            onReconciliationFinished: (input) =>
                reconciliationResults.push(input.result),
            onCommandClaimed: () => undefined,
            onCommandStrategyStarted: () => undefined,
            onCommandFinished: () => undefined,
            onCommandInFlightChanged: () => undefined,
        };
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async (preparedJob) => {
                    prepared.push(preparedJob.id);
                },
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
            undefined,
            observability,
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.equal(bidder.getJob(job.id)?.id, job.id);
        assert.deepEqual(prepared, [job.id]);
        assert.deepEqual(reconciled, []);
        assert.deepEqual(repository.completed, []);
        assert.equal(repository.retryFailures.length, 1);
        assert.equal(repository.retryFailures[0]?.commandId, 1);
        assert.deepEqual(reconciliationResults, [
            BIDDING_COMMAND_RECONCILIATION_RESULT.CompletedWithFailures,
        ]);
        assert.match(
            repository.retryFailures[0]?.error ?? "",
            /opensea placement unavailable/,
        );
    });

    it("completes enabled job commands without another refresh when current runtime already satisfies the same declaration", async () => {
        const declaredJob = makeJob("job-already-satisfied");
        const liveJob = makeJob(declaredJob.id);
        liveJob.state.activeOrderId = "0xactive";
        liveJob.state.activeOrderVerifiedAt = "2026-05-17T00:00:00Z";
        liveJob.state.currentPrice = 200000000000000000n;
        const repository = new FakeCommandRepository([
            makeCommand(1, declaredJob.id, TRADING_JOB_COMMAND_KIND.JobCreated),
        ]);
        const source = new FakeJobSource(
            new Map([
                [
                    declaredJob.id,
                    makeRecord(declaredJob, TRADING_JOB_STATUS.Enabled),
                ],
            ]),
        );
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(liveJob);
        const prepared: string[] = [];
        const reconciled: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async (preparedJob) => {
                    prepared.push(preparedJob.id);
                },
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.deepEqual(prepared, []);
        assert.equal(biddingService.activeOfferReads, 0);
        assert.deepEqual(reconciled, [[declaredJob.id]]);
        assert.deepEqual(repository.completed, [1]);
    });

    it("refreshes immediately when job_updated changes pricing on an active job with a verified order", async () => {
        const initialJob = makeJob("job-updated-active");
        initialJob.revision = 1;
        initialJob.config.floor = 6_000_000_000_000_000n;
        initialJob.config.ceiling = 6_700_000_000_000_000n;
        initialJob.state.activeOrderId = "0xold-high";
        initialJob.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";
        initialJob.state.activeOrderVerifiedAt = "2026-12-12T19:42:38Z";
        initialJob.state.currentPrice = 6_000_000_000_000_000n;

        const updatedJob = makeJob(initialJob.id);
        updatedJob.revision = 2;
        updatedJob.config.floor = 700_000_000_000_000n;
        updatedJob.config.ceiling = 800_000_000_000_000n;
        updatedJob.config.delta = 100_000_000_000_000n;
        // DB mapRuntimeState returns {} when runtime_job_revision !== revision.
        updatedJob.state = {};

        const repository = new FakeCommandRepository([
            makeCommand(1, updatedJob.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
        ]);
        const source = new FakeJobSource(
            new Map([
                [
                    updatedJob.id,
                    makeRecord(updatedJob, TRADING_JOB_STATUS.Enabled),
                ],
            ]),
        );
        const biddingService = new FakeBiddingService([
            {
                id: "0xold-high",
                maker: makerAddress,
                price: 6_000_000_000_000_000n,
                protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
                offerScope: "item",
            },
        ]);
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(initialJob);
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Signal,
        );

        assert.equal(processed, 1);
        assert.deepEqual(repository.completed, [1]);
        assert.equal(biddingService.activeOfferReads, 1);
        assert.equal(biddingService.placements, 1);
        assert.deepEqual(biddingService.cancelled, ["0xold-high"]);
        assert.equal(
            bidder.getJob(updatedJob.id)?.state.currentPrice,
            700_000_000_000_000n,
        );
    });

    it("does not place when a pause commits during market discovery", async () => {
        const job = makeJob("pause-during-market-read");
        const records = new Map([
            [job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)],
        ]);
        const queue = [
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobCreated),
        ];
        const repository = new FakeCommandRepository(queue);
        const service = new FakeBiddingService();
        const bidder = new Bidder(service, makerAddress, 60_000, {
            getEnabledRevision: (id) =>
                records.get(id)?.status === TRADING_JOB_STATUS.Enabled
                    ? records.get(id)!.revision
                    : null,
        });
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            new FakeJobSource(records),
            bidder,
            {
                prepareEnabledJob: async () => {},
                reconcileEnabledJobs: async () => {},
            },
            { batchSize: 10, claimTimeoutMs: 300_000, maxAttempts: 3 },
        );
        service.getActiveOffers = async () => {
            if (records.get(job.id)?.status === TRADING_JOB_STATUS.Enabled) {
                // Backend commits the pause after strategy entry, before an order ID exists.
                const paused = {
                    ...makeJob(job.id),
                    revision: job.revision + 1,
                };
                records.set(
                    job.id,
                    makeRecord(paused, TRADING_JOB_STATUS.Paused),
                );
                queue.push(
                    {
                        ...makeCommand(
                            2,
                            job.id,
                            TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                        ),
                        requestedRevision: paused.revision,
                    },
                    {
                        ...makeCommand(
                            3,
                            job.id,
                            TRADING_JOB_COMMAND_KIND.JobPaused,
                        ),
                        requestedRevision: paused.revision,
                    },
                );
                return [];
            }
            return [
                {
                    id: "0xplaced",
                    maker: makerAddress,
                    price: job.config.floor,
                    protocolAddress:
                        "0x00000000006c3852cbef3e08e8df289169ede581",
                    offerScope: "item",
                },
            ];
        };

        await reconciler.processPendingCommands(BIDDING_COMMAND_TRIGGER.Signal);
        assert.deepEqual(repository.completed, [1, 2, 3]);
        assert.equal(service.placements, 0);
        assert.deepEqual(service.cancelled, []);
        assert.equal(bidder.getJob(job.id), undefined);
    });

    it("cancels maker offers before removing disabled jobs from scheduling", async () => {
        const job = makeJob("job-paused");
        job.state.activeOrderId = "0xactive";
        job.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer),
            makeCommand(2, job.id, TRADING_JOB_COMMAND_KIND.JobPaused),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Paused)]]),
        );
        const biddingService = new FakeBiddingService([
            {
                id: "0xactive",
                maker: makerAddress,
                price: 100000000000000000n,
                protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
                offerScope: "item",
            },
        ]);
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(job);
        const reconciled: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 2);
        assert.equal(bidder.getJob(job.id), undefined);
        assert.deepEqual(biddingService.cancelled, ["0xactive"]);
        assert.deepEqual(reconciled, [[], []]);
        assert.deepEqual(repository.completed, [1, 2]);
    });

    it("cancels active offers without unscheduling an enabled job", async () => {
        const job = makeJob("job-enabled-cancel");
        job.state.activeOrderId = "0xactive";
        job.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)]]),
        );
        const biddingService = new FakeBiddingService([
            {
                id: "0xactive",
                maker: makerAddress,
                price: 100000000000000000n,
                protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
                offerScope: "item",
            },
        ]);
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(job);
        const reconciled: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.equal(bidder.getJob(job.id)?.id, job.id);
        assert.deepEqual(biddingService.cancelled, ["0xactive"]);
        assert.deepEqual(reconciled, [[job.id]]);
        assert.deepEqual(repository.completed, [1]);
    });

    it("delays only the failed job and processes an unrelated cancellation in the same pass", async () => {
        const job = makeJob("job-archived");
        const other = makeJob("unrelated-job");
        other.state.activeOrderId = "0xother";
        job.state.activeOrderId = "0xmissing";
        job.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer),
            makeCommand(2, job.id, TRADING_JOB_COMMAND_KIND.JobArchived),
            makeCommand(
                3,
                other.id,
                TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
            ),
        ]);
        const source = new FakeJobSource(
            new Map([
                [job.id, makeRecord(job, TRADING_JOB_STATUS.Archived)],
                [other.id, makeRecord(other, TRADING_JOB_STATUS.Paused)],
            ]),
        );
        const biddingService = new (class extends FakeBiddingService {
            override async getActiveOffers(): Promise<Order[]> {
                if (++this.activeOfferReads === 1)
                    throw new Error("OpenSea unavailable");
                return [
                    {
                        id: "0xother",
                        maker: makerAddress,
                        price: 100000000000000000n,
                        offerScope: "item",
                    },
                ];
            }
        })();
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(job);
        const reconciled: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 2);
        assert.equal(bidder.getJob(job.id), undefined);
        assert.deepEqual(biddingService.cancelled, ["0xother"]);
        assert.equal(biddingService.activeOfferReads, 2);
        assert.deepEqual(reconciled, [[]]);
        assert.deepEqual(repository.completed, [3]);
        assert.equal(repository.retryFailures.length, 1);
        assert.equal(repository.retryFailures[0]?.commandId, 1);
        assert.deepEqual(repository.remainingCommandIds(), [2]);
    });

    it("retires a malformed command without executing it or blocking the next command", async () => {
        const job = makeJob("invalid-payload");
        const repository = new FakeCommandRepository([
            {
                ...makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.JobCreated),
                invalidPayload: true,
            },
            makeCommand(2, job.id, TRADING_JOB_COMMAND_KIND.JobPaused),
        ]);
        const biddingService = new FakeBiddingService();
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            new FakeJobSource(
                new Map([
                    [job.id, makeRecord(job, TRADING_JOB_STATUS.Enabled)],
                ]),
            ),
            new Bidder(biddingService, makerAddress, 60_000),
            {
                prepareEnabledJob: async () => {},
                reconcileEnabledJobs: async () => {},
            },
            { batchSize: 10, claimTimeoutMs: 300_000, maxAttempts: 3 },
        );
        assert.equal(
            await reconciler.processPendingCommands(
                BIDDING_COMMAND_TRIGGER.Poll,
            ),
            2,
        );
        assert.equal(biddingService.activeOfferReads, 0);
        assert.deepEqual(repository.completed, [2]);
        assert.deepEqual(
            repository.terminalFailures.map((row) => row.commandId),
            [1],
        );
        assert.deepEqual(repository.retryFailures, []);
    });

    it("keeps inconclusive tracked-order cancellation retryable", async () => {
        const job = makeJob("job-archived");
        job.state.activeOrderId = "0xmissing";
        job.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer),
            makeCommand(2, job.id, TRADING_JOB_COMMAND_KIND.JobArchived),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Archived)]]),
        );
        const biddingService = new FakeBiddingService([]);
        biddingService.orderLookupResult = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
            reason: BIDDING_ORDER_RECOVERY_REASON.DirectLookupFailed,
        };
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(job);
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.equal(bidder.getJob(job.id), undefined);
        assert.deepEqual(biddingService.cancelled, []);
        assert.deepEqual(repository.completed, []);
        assert.equal(repository.retryFailures.length, 1);
        assert.equal(repository.retryFailures[0]?.commandId, 1);
        assert.deepEqual(repository.remainingCommandIds(), [2]);
    });

    it("records terminal cancellation failures in the cancellation lifecycle", async () => {
        const job = makeJob("job-archived");
        job.state.activeOrderId = "0xactive";
        job.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";
        const repository = new FakeCommandRepository([
            makeCommand(
                1,
                job.id,
                TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                {
                    jobId: job.id,
                    activeOrderId: "0xactive",
                    activeProtocolAddress:
                        "0x00000000006c3852cbef3e08e8df289169ede581",
                },
                3,
            ),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Archived)]]),
        );
        const biddingService = new FakeBiddingService([]);
        biddingService.activeOffersError = new Error("OpenSea unavailable");
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(job);
        const failures: Array<{
            jobId: string;
            orderId: string;
            cancellationError: string;
        }> = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
            {
                markOfferCancellationFailed: async (failure) => {
                    failures.push(failure);
                },
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.deepEqual(repository.completed, []);
        assert.deepEqual(repository.retryFailures, []);
        assert.deepEqual(repository.terminalFailures, [
            { commandId: 1, error: "OpenSea unavailable" },
        ]);
        assert.deepEqual(failures, [
            {
                jobId: job.id,
                orderId: "0xactive",
                cancellationError: "OpenSea unavailable",
            },
        ]);
    });

    it("treats no-order cancellation as idempotent and continues later commands", async () => {
        const job = makeJob("job-archived-without-order");
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer),
            makeCommand(2, job.id, TRADING_JOB_COMMAND_KIND.JobArchived),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Archived)]]),
        );
        const biddingService = new FakeBiddingService([]);
        biddingService.activeOffersError = new Error(
            "Server Error: NFT with identifier unminted-tile-5785 not found in collection terraforms",
        );
        const bidder = new Bidder(biddingService, makerAddress, 60_000);
        await bidder.addJob(job);
        const reconciled: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 2);
        assert.equal(bidder.getJob(job.id), undefined);
        assert.equal(biddingService.activeOfferReads, 0);
        assert.deepEqual(biddingService.cancelled, []);
        assert.deepEqual(reconciled, [[], []]);
        assert.deepEqual(repository.completed, [1, 2]);
        assert.deepEqual(repository.retryFailures, []);
    });

    it("recovers cancellation state from command payload after the live job is gone", async () => {
        const job = makeJob("job-archived");
        job.revision = 2;
        const repository = new FakeCommandRepository([
            makeCommand(1, job.id, TRADING_JOB_COMMAND_KIND.CancelActiveOffer, {
                jobId: job.id,
                activeOrderJobRevision: 1,
                activeOrderId: "0xactive",
                activeProtocolAddress:
                    "0x00000000006c3852cbef3e08e8df289169ede581",
                activeOrderPlacedAt: "2026-05-17T00:00:00Z",
                currentPriceWei: "100000000000000000",
                activeExpirationTimeMs: 1_700_000_000_000,
            }),
        ]);
        const source = new FakeJobSource(
            new Map([[job.id, makeRecord(job, TRADING_JOB_STATUS.Archived)]]),
        );
        const biddingService = new FakeBiddingService([]);
        biddingService.orderLookupResult = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xactive",
                maker: makerAddress,
                price: 100000000000000000n,
                protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
                offerScope: "item",
            },
        };
        const recordedCancellationRevisions: number[] = [];
        const bidder = new Bidder(
            biddingService,
            makerAddress,
            60_000,
            {},
            undefined,
            undefined,
            {
                persistJobRuntimeState: () => undefined,
                recordJobOfferCancellation: (snapshot) => {
                    recordedCancellationRevisions.push(snapshot.jobRevision);
                },
            },
        );
        const reconciled: string[][] = [];
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async (jobs) => {
                    reconciled.push(jobs.map((item) => item.id));
                },
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 1);
        assert.deepEqual(biddingService.cancelled, ["0xactive"]);
        assert.deepEqual(recordedCancellationRevisions, [1, 1]);
        assert.equal(job.revision, 2);
        assert.deepEqual(reconciled, [[]]);
        assert.deepEqual(repository.completed, [1]);
    });

    it("completes policy-deferred job_created commands cleanly so subsequent cancel commands are never blocked", async () => {
        const jobA = makeJob("job-deferred");
        const jobB = makeJob("job-to-cancel");
        jobB.state.activeOrderId = "0xactive-cancel";
        jobB.state.activeProtocolAddress =
            "0x00000000006c3852cbef3e08e8df289169ede581";

        const repository = new FakeCommandRepository([
            makeCommand(1, jobA.id, TRADING_JOB_COMMAND_KIND.JobCreated),
            makeCommand(
                2,
                jobB.id,
                TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                {
                    jobId: jobB.id,
                    activeOrderId: "0xactive-cancel",
                    activeProtocolAddress:
                        "0x00000000006c3852cbef3e08e8df289169ede581",
                },
            ),
        ]);
        const source = new FakeJobSource(
            new Map([
                [jobA.id, makeRecord(jobA, TRADING_JOB_STATUS.Enabled)],
                [jobB.id, makeRecord(jobB, TRADING_JOB_STATUS.Paused)],
            ]),
        );
        const biddingService = new FakeBiddingService([]);
        const creditsError = Object.assign(
            new Error("Server Error: Offer credits exhausted"),
            {
                statusCode: 400,
                codes: [OPEN_SEA_ERROR_CODE.OfferCreditsExhausted],
            },
        );
        biddingService.placeError = creditsError;
        biddingService.orderLookupResult = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xactive-cancel",
                maker: makerAddress,
                price: 100n,
                protocolAddress: "0x00000000006c3852cbef3e08e8df289169ede581",
                offerScope: "item",
            },
        };
        const gate = new OfferPolicyGate();
        const persistedDeferrals: Array<string | null> = [];
        const bidder = new Bidder(
            biddingService,
            makerAddress,
            60_000,
            { offerPolicyGate: gate },
            undefined,
            undefined,
            {
                persistJobRuntimeState: (snapshot) => {
                    persistedDeferrals.push(
                        snapshot.policyDeferral?.reason ?? null,
                    );
                },
                recordJobOfferCancellation: () => undefined,
            },
        );
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            source,
            bidder,
            {
                prepareEnabledJob: async () => undefined,
                reconcileEnabledJobs: async () => undefined,
            },
            {
                batchSize: 10,
                claimTimeoutMs: 300_000,
                maxAttempts: 3,
            },
        );

        const processed = await reconciler.processPendingCommands(
            BIDDING_COMMAND_TRIGGER.Poll,
        );

        assert.equal(processed, 2);
        assert.deepEqual(repository.completed, [1, 2]);
        assert.deepEqual(repository.retryFailures, []);
        assert.deepEqual(biddingService.cancelled, ["0xactive-cancel"]);
        assert.equal(
            persistedDeferrals[0],
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted,
        );
    });
});

describe("live schedule reconciliation", () => {
    function deferred() {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => {
            resolve = done;
        });
        return { resolve, promise };
    }
    async function running(onWatch?: () => void, onPrepare?: () => void) {
        const live = makeJob("job");
        const records = new Map([
            [live.id, makeRecord(makeJob(live.id), TRADING_JOB_STATUS.Enabled)],
        ]);
        const source = new FakeJobSource(records);
        const enabled = () =>
            new Map(
                Array.from(records).flatMap(([id, record]) =>
                    record.status === TRADING_JOB_STATUS.Enabled
                        ? [[id, record.revision] as const]
                        : [],
                ),
            );
        const commands: BiddingJobCommand[] = [];
        const repository = new FakeCommandRepository(commands);
        const service = new FakeBiddingService();
        const watched: string[][] = [];
        const config = {
            getEnabledRevision: (id: string) => enabled().get(id) ?? null,
            prepareOfferAllowance: async () => true,
        };
        const errors: number[] = [];
        const bidder = new Bidder(
            service,
            makerAddress,
            60_000,
            config,
            undefined,
            undefined,
            {
                persistJobRuntimeState(snapshot) {
                    if (snapshot.lastError) errors.push(snapshot.jobRevision);
                    const current = records.get(snapshot.jobId);
                    if (!current) throw Error("deleted job");
                    current.job.state.activeOrderId =
                        snapshot.activeOrderId ?? undefined;
                    current.job.state.activeProtocolAddress =
                        snapshot.activeProtocolAddress ?? undefined;
                    current.activeOrderJobRevision = snapshot.jobRevision;
                },
                recordJobOfferCancellation() {},
            },
        );
        await bidder.addJob(live);
        const reconciler = new BiddingJobCommandReconciler(
            repository,
            Object.assign(source, { getEnabledRevisions: enabled }),
            bidder,
            {
                async prepareEnabledJob() {
                    onPrepare?.();
                },
                async reconcileEnabledJobs(jobs) {
                    onWatch?.();
                    watched.push(jobs.map((job) => job.id));
                },
            },
            { batchSize: 10, claimTimeoutMs: 300_000, maxAttempts: 3 },
        );
        const drain = (
            trigger: BiddingCommandTrigger = BIDDING_COMMAND_TRIGGER.Signal,
        ) => reconciler.processPendingCommands(trigger);
        return {
            bidder,
            live,
            records,
            commands,
            repository,
            service,
            watched,
            drain,
            config,
            errors,
        };
    }

    it("retires a purged job and watch set even without a command or market action", async () => {
        const { bidder, live, records, watched, drain, service } =
            await running();
        records.clear();
        assert.equal(await drain(BIDDING_COMMAND_TRIGGER.Poll), 0);
        await bidder.refreshJob(live.id);
        assert.deepEqual(watched, [[]]);
        assert.deepEqual(bidder.getTokenTargetIds(), []);
        assert.equal(service.activeOfferReads, 0);
    });

    it("retires an orphaned watch after purge during failed job preparation", async () => {
        const { live, records, commands, watched, drain } = await running(
            undefined,
            () => {
                throw Error("snapshot failed");
            },
        );
        const added = makeJob("new");
        records.set(added.id, makeRecord(added, TRADING_JOB_STATUS.Enabled));
        commands.push(
            makeCommand(1, added.id, TRADING_JOB_COMMAND_KIND.JobCreated),
        );
        await drain();
        records.delete(added.id);
        await drain(BIDDING_COMMAND_TRIGGER.Poll);
        assert.deepEqual(watched, [[live.id]]);
    });

    it("retries failed watch cleanup on an empty poll without reactivating the purged job", async () => {
        let first = true;
        const { bidder, live, records, watched, drain } = await running(() => {
            if (first) {
                first = false;
                throw Error("stream retirement failed");
            }
        });
        records.clear();
        await assert.rejects(
            drain(BIDDING_COMMAND_TRIGGER.Poll),
            /stream retirement failed/,
        );
        assert.equal(bidder.getJob(live.id), undefined);
        await drain(BIDDING_COMMAND_TRIGGER.Poll);
        await drain(BIDDING_COMMAND_TRIGGER.Poll);
        assert.deepEqual(watched, [[]]);
    });

    it.each(["market read", "allowance", "wallet", "persistence"])(
        "stops a purged declaration during %s without starting another offer",
        async (phase) => {
            const { bidder, live, records, watched, drain, service, config } =
                await running();
            const place = service.placeOffer.bind(service);
            if (phase === "market read")
                service.getActiveOffers = async () => {
                    records.clear();
                    return [];
                };
            if (phase === "allowance")
                config.prepareOfferAllowance = async () => {
                    records.clear();
                    return true;
                };
            if (phase === "wallet" || phase === "persistence") {
                service.placeOffer = async (
                    ...args: Partial<Parameters<BiddingService["placeOffer"]>>
                ) => {
                    records.clear();
                    if (phase === "wallet") args[2]?.verifyPlacement?.();
                    return place();
                };
            }
            await bidder.refreshJob(live.id);
            assert.equal(bidder.getJob(live.id), undefined);
            await bidder.refreshJob(live.id);
            assert.equal(service.placements, phase === "persistence" ? 1 : 0);
            await drain(BIDDING_COMMAND_TRIGGER.Poll);
            assert.deepEqual(watched, [[]]);
        },
    );

    it.each([
        { status: TRADING_JOB_STATUS.Paused, replacement: false },
        { status: TRADING_JOB_STATUS.Archived, replacement: false },
        { status: TRADING_JOB_STATUS.Paused, replacement: true },
    ])(
        "waits for submitted order before completing $status cancellation (replacement $replacement)",
        async ({ status, replacement }) => {
            const {
                bidder,
                live,
                records,
                commands,
                repository,
                service,
                drain,
            } = await running();
            const started = deferred();
            const finish = deferred();
            const place = service.placeOffer.bind(service);
            service.placeOffer = async () => {
                started.resolve();
                await finish.promise;
                return place();
            };
            if (replacement) {
                live.revision = 2;
                records.set(
                    live.id,
                    makeRecord(
                        { ...live, state: { activeOrderId: "previous" } },
                        TRADING_JOB_STATUS.Enabled,
                    ),
                );
                live.state.activeOrderId = "previous";
            }
            service.getActiveOffers = async () =>
                service.placements
                    ? [
                          {
                              id: "0xplaced",
                              maker: makerAddress,
                              price: live.config.floor,
                              offerScope: "item",
                          },
                      ]
                    : replacement
                      ? [
                            {
                                id: "previous",
                                maker: makerAddress,
                                price: live.config.floor,
                                offerScope: "item",
                            },
                        ]
                      : [];
            const pass = bidder.refreshJob(live.id);
            await started.promise;
            const requestedRevision = live.revision + 1;
            records.set(
                live.id,
                makeRecord(
                    { ...makeJob(live.id), revision: requestedRevision },
                    status,
                ),
            );
            commands.push(
                {
                    ...makeCommand(
                        1,
                        live.id,
                        TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                        replacement
                            ? {
                                  activeOrderId: "previous",
                                  activeOrderJobRevision: 1,
                              }
                            : undefined,
                    ),
                    requestedRevision,
                },
                {
                    ...makeCommand(
                        2,
                        live.id,
                        status === TRADING_JOB_STATUS.Paused
                            ? TRADING_JOB_COMMAND_KIND.JobPaused
                            : TRADING_JOB_COMMAND_KIND.JobArchived,
                    ),
                    requestedRevision,
                },
            );
            const replay = drain();
            await new Promise<void>((resolve) => setImmediate(resolve));
            const premature = [...repository.completed];
            finish.resolve();
            await Promise.all([pass, replay]);
            assert.deepEqual(premature, []);
            assert.deepEqual(
                service.cancelled,
                replacement ? ["previous", "0xplaced"] : ["0xplaced"],
            );
            assert.equal(service.cancellationRevisions.at(-1), live.revision);
            assert.deepEqual(repository.completed, [1, 2]);
            assert.equal(bidder.getJob(live.id), undefined);
        },
    );

    it("preserves a newer reactivated job and its order during an old pause replay", async () => {
        const { bidder, live, records, commands, service, drain, repository } =
            await running();
        const current = {
            ...makeJob(live.id),
            revision: 3,
            state: { activeOrderId: "current" },
        };
        records.set(
            live.id,
            makeRecord(
                { ...current, state: { ...current.state } },
                TRADING_JOB_STATUS.Enabled,
            ),
        );
        await bidder.addJob(current);
        service.getActiveOffers = async () =>
            ["current", "previous"].map((id) => ({
                id,
                maker: makerAddress,
                price: live.config.floor,
                offerScope: "item" as const,
            }));
        commands.push(
            {
                ...makeCommand(
                    1,
                    live.id,
                    TRADING_JOB_COMMAND_KIND.CancelActiveOffer,
                    { activeOrderId: "previous", activeOrderJobRevision: 1 },
                ),
                requestedRevision: 2,
            },
            {
                ...makeCommand(2, live.id, TRADING_JOB_COMMAND_KIND.JobPaused),
                requestedRevision: 2,
            },
        );
        await drain();
        assert.deepEqual(repository.completed, [1, 2]);
        assert.deepEqual(service.cancelled, ["previous"]);
        assert.deepEqual(service.cancellationRevisions, [1]);
        assert.equal(bidder.getJob(live.id)?.state.activeOrderId, "current");
        assert.equal(records.get(live.id)?.job.state.activeOrderId, "current");
    });

    it.each(["market read", "placement", "error"])(
        "keeps the old pass isolated when an update arrives during %s",
        async (phase) => {
            const { bidder, live, records, commands, service, drain, errors } =
                await running();
            const started = deferred();
            const finish = deferred();
            const place = service.placeOffer.bind(service);
            const seen: Array<string | undefined> = [];
            service.getActiveOffers = async () => {
                if (bidder.getJob(live.id)?.revision === 2) {
                    seen.push(bidder.getJob(live.id)?.state.activeOrderId);
                    return [];
                }
                if (phase !== "placement") {
                    started.resolve();
                    await finish.promise;
                    if (phase === "error") throw Error("old strategy failed");
                }
                return [];
            };
            if (phase === "placement")
                service.placeOffer = async () => {
                    started.resolve();
                    await finish.promise;
                    return place();
                };
            const pass = bidder.refreshJob(live.id);
            await started.promise;
            records.set(
                live.id,
                makeRecord(
                    { ...makeJob(live.id), revision: 2 },
                    TRADING_JOB_STATUS.Enabled,
                ),
            );
            commands.push(
                makeCommand(1, live.id, TRADING_JOB_COMMAND_KIND.JobUpdated),
            );
            const replay = drain();
            await new Promise<void>((resolve) => setImmediate(resolve));
            const resident = bidder.getJob(live.id);
            finish.resolve();
            await Promise.all([pass, replay]);
            assert.equal(resident, live);
            assert.equal(bidder.getJob(live.id)?.revision, 2);
            assert.deepEqual(seen, [
                phase === "placement" ? "0xplaced" : undefined,
            ]);
            if (phase === "market read") assert.equal(service.placements, 1);
            if (phase === "error") assert.deepEqual(errors, [1]);
        },
    );
});
