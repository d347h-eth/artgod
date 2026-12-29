import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { parseEther } from "viem";
import {
    computeOpenSeaMinItemOutbidWei,
    roundOpenSeaOfferPriceDown,
    roundOpenSeaOfferPriceUp,
} from "@artgod/shared/trading/open-sea-offer-price";
import { OPEN_SEA_ERROR_CODE } from "@artgod/shared/trading/open-sea-error-codes";
import {
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_BIDDING_CANCELLATION_METHOD,
    TRADING_BIDDING_JOB_RUNTIME_BID_POSITION,
    TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT,
    TRADING_BIDDING_POLICY_DEFERRAL_REASON,
    type TradingBiddingJobRuntimeBidPosition,
    type TradingBiddingJobRuntimeConstraint,
} from "@artgod/shared/types";
import {
    MarketEvent,
    Scope,
    TraitCriterion,
    Type,
} from "../../../domain/market/event.js";
import {
    TokenMetadataRepository,
    type TokenMetadataTrait,
} from "../../../domain/market/token-metadata-repository.js";
import {
    BIDDER_TARGET_TYPE,
    BidderJob,
} from "../../../domain/market/strategy/job.js";
import {
    BIDDER_DECISION,
    BIDDER_MARKET_ACTION,
    BIDDER_OBSERVED_POSITION,
    BIDDER_REFRESH_REQUEST_OUTCOME,
    BIDDER_REFRESH_TRIGGER,
    BIDDER_SCAN_RESULT,
    Bidder,
    type BiddingJobOfferCancellationSnapshot,
    type BiddingJobRuntimeStateSnapshot,
    type BidderObservabilityPort,
    type BidderScanResult,
} from "./bidder.js";
import {
    BIDDING_WORK_STAGE,
    type BiddingWorkStage,
} from "./bidding-work-observability.js";
import {
    BIDDING_ONCHAIN_CANCEL_ERROR_CODE,
    computeOffchainCancelEligibleAtIso,
    BIDDING_ORDER_RECOVERY_REASON,
    BIDDING_ORDER_RECOVERY_STATUS,
    type BiddingCancelOfferResult,
    type BiddingOrderRecoveryResult,
    type BiddingServiceCancelContext,
    type Order,
} from "./bidding-service.js";
import { OfferPolicyGate } from "./offer-policy-gate.js";

class FakeBiddingService {
    // This strategy test double accepts every integer unit price.
    roundOfferPriceDown(amount: bigint): bigint {
        return amount;
    }

    roundOfferPriceUp(amount: bigint): bigint {
        return amount;
    }

    computeMinItemOutbidPrice(bestItemOfferPrice: bigint): bigint {
        return bestItemOfferPrice;
    }

    public activeTokenOfferByMaker: unknown = null;
    public activeTokenOfferByMakerImpl?: (job: BidderJob) => Promise<unknown>;
    public tokenOfferLookupJobIds: string[] = [];
    public activeOffers: unknown[] = [];
    public activeOffersImpl?: (job: BidderJob) => Promise<unknown[]>;
    public orderLookupResult: BiddingOrderRecoveryResult = {
        status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
    };
    public orderLookups: Array<{
        orderHash: string;
        protocolAddress?: string;
        collectionAddress?: string;
        tokenId?: string;
        collectionSlug?: string;
    }> = [];
    public placedAmounts: bigint[] = [];
    public placedOrderHash = "0xhash";
    public placedExpirationTime?: number;
    public placeError: Error | null = null;
    public canceledOrderIds: string[] = [];
    public cancelError: Error | null = null;

    async getActiveOffers(job: BidderJob): Promise<unknown[]> {
        if (this.activeOffersImpl) {
            return await this.activeOffersImpl(job);
        }
        return this.activeOffers;
    }

    async getActiveTokenOfferByMaker(job: BidderJob): Promise<unknown> {
        this.tokenOfferLookupJobIds.push(job.id);
        if (this.activeTokenOfferByMakerImpl) {
            return await this.activeTokenOfferByMakerImpl(job);
        }
        return this.activeTokenOfferByMaker;
    }

    async getOrder(
        orderHash: string,
        protocolAddress?: string,
        collectionAddress?: string,
        tokenId?: string,
        collectionSlug?: string,
    ): Promise<BiddingOrderRecoveryResult> {
        this.orderLookups.push({
            orderHash,
            protocolAddress,
            collectionAddress,
            tokenId,
            collectionSlug,
        });
        return this.orderLookupResult;
    }

    async placeOffer(
        _job: BidderJob,
        amount: bigint,
    ): Promise<{
        orderHash: string;
        protocolAddress: string;
        placedAt: string;
        expirationTime?: number;
    }> {
        if (this.placeError) {
            throw this.placeError;
        }
        this.placedAmounts.push(amount);
        return {
            orderHash: this.placedOrderHash,
            protocolAddress: "0xprotocol",
            placedAt: "2026-05-17T00:00:00Z",
            expirationTime: this.placedExpirationTime,
        };
    }

    async cancelOffer(
        _job: BidderJob,
        order: Order,
        _context?: BiddingServiceCancelContext,
    ): Promise<BiddingCancelOfferResult | void> {
        if (this.cancelError) {
            throw this.cancelError;
        }
        this.canceledOrderIds.push(order.id);
    }
}

class FakeOpenSeaBiddingService extends FakeBiddingService {
    override roundOfferPriceDown = roundOpenSeaOfferPriceDown;
    override roundOfferPriceUp = roundOpenSeaOfferPriceUp;
    override computeMinItemOutbidPrice = computeOpenSeaMinItemOutbidWei;
}

class FakeMakerWethBalanceService {
    public calls = 0;
    public error: Error | null = null;

    constructor(public balance: bigint) {}

    async getWethBalance(_address: string): Promise<bigint> {
        this.calls++;
        if (this.error) {
            throw this.error;
        }
        return this.balance;
    }
}

class FakeTokenMetadataRepository implements TokenMetadataRepository {
    constructor(
        private readonly rows: Record<string, TokenMetadataTrait[]> = {},
    ) {}

    async getTraits(
        collectionSlug: string,
        tokenId: string,
    ): Promise<TokenMetadataTrait[]> {
        return this.rows[`${collectionSlug}:${tokenId}`] ?? [];
    }
}

const makeJob = (
    id: string,
    slug: string,
    target: BidderJob["target"],
    currentPrice?: bigint,
    configOverrides: Partial<BidderJob["config"]> = {},
): BidderJob => ({
    id,
    revision: 1,
    network: "eth",
    tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
    collectionId: 1,
    collectionAddress: "0xcollection",
    collectionSlug: slug,
    target,
    config: {
        floor: 1n,
        ceiling: 10n,
        delta: 1n,
        ...configOverrides,
    },
    state: currentPrice === undefined ? {} : { currentPrice },
});

const makeEvent = (
    type: Type,
    scope: Scope,
    slug: string,
    tokenId: string,
    price: bigint,
    traitCriteria: TraitCriterion[] = [],
): MarketEvent => {
    const event = new MarketEvent(
        new Date().toISOString(),
        type,
        "0xorder",
        slug,
        tokenId,
        "0xcompetitor",
        1,
        "WETH",
        18,
        scope,
        traitCriteria,
    );

    event.setTotalPrice(price);
    return event;
};

const makeScanObservability = (
    results: BidderScanResult[],
    overrides: Partial<BidderObservabilityPort> = {},
): BidderObservabilityPort => ({
    onJobInventoryChanged: () => undefined,
    onScanFinished: (input) => results.push(input.result),
    onRefreshRequested: () => undefined,
    onRefreshStarted: () => undefined,
    onRefreshFinished: () => undefined,
    onRefreshPressureChanged: () => undefined,
    onMarketActionFinished: () => undefined,
    ...overrides,
});

describe("Bidder stream refresh", () => {
    it.each([false, true])(
        "separates a zero-ceiling decision from cancellation effects (hasOffer=%s)",
        async (hasOffer) => {
            const service = new FakeBiddingService();
            if (hasOffer)
                service.activeOffers = [
                    {
                        id: "mine",
                        price: 5n,
                        maker: "0xmaker",
                        protocolAddress: "0xprotocol",
                        offerScope: "item",
                    },
                ];
            const decisions: string[] = [];
            const actions: Array<
                Parameters<BidderObservabilityPort["onMarketActionFinished"]>[0]
            > = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun: false },
                undefined,
                new FakeMakerWethBalanceService(0n),
                undefined,
                makeScanObservability([], {
                    onDecision: ({ decision }) => decisions.push(decision),
                    onMarketActionFinished: (action) => actions.push(action),
                }),
            );
            await bidder.addJob(
                makeJob("job", "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: "1",
                }),
            );
            await bidder.scanOnce();
            assert.deepEqual(decisions, [BIDDER_DECISION.ZeroCeiling]);
            assert.deepEqual(service.placedAmounts, []);
            assert.deepEqual(
                service.canceledOrderIds,
                hasOffer ? ["mine"] : [],
            );
            assert.equal(actions.length, hasOffer ? 1 : 0);
            if (hasOffer) {
                assert.equal(
                    actions[0]?.action,
                    BIDDER_MARKET_ACTION.CancelOffer,
                );
                assert.equal(actions[0]?.succeeded, true);
                assert.equal(actions[0]?.dryRun, false);
            }
        },
    );

    it.each([
        [
            10n,
            BIDDER_DECISION.MaintainWinning,
            TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
        ],
        [
            250n,
            BIDDER_DECISION.MaintainCapped,
            TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
        ],
    ] as const)(
        "reports maintained positions without inventing market effects (competitor=%s)",
        async (competitorPrice, decision, position) => {
            const service = new FakeBiddingService();
            service.activeOffers = [
                {
                    id: "mine",
                    price: 15n,
                    maker: "0xmaker",
                    protocolAddress: "0xprotocol",
                    offerScope: "item",
                    expirationTime: Math.floor(Date.now() / 1000) + 3600,
                },
                {
                    id: "other",
                    price: competitorPrice,
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const decisions: string[] = [];
            let effects = 0;
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun: false },
                undefined,
                undefined,
                undefined,
                makeScanObservability([], {
                    onDecision: (value) => decisions.push(value.decision),
                    onMarketActionFinished: () => {
                        effects += 1;
                    },
                }),
            );
            const job = makeJob(
                "job",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "1" },
                undefined,
                { floor: 15n, ceiling: 15n },
            );
            job.state.activeOrderId = "mine";
            await bidder.addJob(job);
            await bidder.refreshJob(job.id);
            assert.deepEqual(decisions, [decision]);
            assert.equal(effects, 0);
            const health = bidder.readPositionHealth();
            assert.equal(health.positions[position], 1);
            assert.equal(
                health.positions[BIDDER_OBSERVED_POSITION.Unobserved],
                0,
            );
            assert.equal(
                health.constraints[
                    TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling
                ],
                competitorPrice > 15n ? 1 : 0,
            );
        },
    );

    it("reports live scan progress and the held stage before completion, then clears both", async () => {
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => {
            enter = resolve;
        });
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const service = new FakeBiddingService();
        service.activeOffersImpl = async () => {
            enter();
            await gate;
            throw new Error("held read failed");
        };
        const scans: BidderScanResult[] = [];
        const progress: Array<
            Parameters<
                NonNullable<BidderObservabilityPort["onScanProgress"]>
            >[0]
        > = [];
        const active = new Set<BiddingWorkStage>();
        const finished: Array<{ stage: BiddingWorkStage; succeeded: boolean }> =
            [];
        const bidder = new Bidder(
            service as any,
            "0xmaker",
            1000,
            { dryRun: true, maxConcurrentJobs: 1 },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scans, {
                onScanProgress: (value) => progress.push(value),
                onWorkStarted: (stage) => {
                    active.add(stage);
                    return (succeeded) => {
                        active.delete(stage);
                        finished.push({ stage, succeeded });
                    };
                },
            }),
        );
        for (const id of ["first", "second"])
            await bidder.addJob(
                makeJob(id, "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: id,
                }),
            );
        const scan = bidder.scanOnce();
        await entered;
        assert.equal(progress.at(-1)?.active, true);
        assert.equal(progress.at(-1)?.total, 2);
        assert.equal(progress.at(-1)?.completed, 0);
        assert.equal(active.has(BIDDING_WORK_STAGE.MarketRead), true);
        assert.deepEqual(scans, []);
        release();
        await scan;
        assert.deepEqual(scans, [BIDDER_SCAN_RESULT.CompletedWithFailures]);
        assert.equal(progress.at(-1)?.active, false);
        assert.equal(progress.at(-1)?.completed, 2);
        assert.equal(active.size, 0);
        assert.equal(
            finished.filter(
                (item) =>
                    item.stage === BIDDING_WORK_STAGE.MarketRead &&
                    !item.succeeded,
            ).length,
            2,
        );
    });

    it.each([false, true])(
        "separates place intent from failed effects and dry-run (dryRun=%s)",
        async (dryRun) => {
            const service = new FakeBiddingService();
            service.placeError = new Error("synthetic placement failure");
            const decisions: Array<
                Parameters<
                    NonNullable<BidderObservabilityPort["onDecision"]>
                >[0]
            > = [];
            const effects: Array<
                Parameters<BidderObservabilityPort["onMarketActionFinished"]>[0]
            > = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun },
                undefined,
                undefined,
                undefined,
                makeScanObservability([], {
                    onDecision: (value) => decisions.push(value),
                    onMarketActionFinished: (value) => effects.push(value),
                }),
            );
            await bidder.addJob(
                makeJob("job", "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: "1",
                }),
            );
            assert.equal(
                bidder.readPositionHealth().positions[
                    BIDDER_OBSERVED_POSITION.Unobserved
                ],
                1,
            );
            await bidder.refreshJob("job");
            assert.deepEqual(decisions, [
                {
                    decision: BIDDER_DECISION.Place,
                    targetType: BIDDER_TARGET_TYPE.Token,
                    dryRun,
                },
            ]);
            assert.equal(effects.length, 1);
            assert.equal(effects[0]?.succeeded, dryRun);
            assert.equal(effects[0]?.dryRun, dryRun);
            assert.deepEqual(service.placedAmounts, []);
            await bidder.removeJob("job");
            assert.equal(
                Object.values(bidder.readPositionHealth().positions).reduce(
                    (sum, value) => sum + value,
                    0,
                ),
                0,
            );
        },
    );

    it("returns unique token IDs from token-targeted jobs only", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
        );

        await bidder.addJob(
            makeJob("token-a", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );
        await bidder.addJob(
            makeJob("token-b", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "456",
            }),
        );
        await bidder.addJob(
            makeJob("collection-job", "terraforms", {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            }),
        );

        assert.deepEqual(bidder.getTokenTargetIds(), ["123", "456"]);
    });

    it("does not refresh non-token jobs on matching collection event", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
        );
        const refreshedJobIds: string[] = [];

        await bidder.addJob(
            makeJob("collection-job", "terraforms", {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            }),
        );
        await bidder.addJob(
            makeJob("trait-job", "terraforms", {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: 1,
                targetTrait: { type: "Biome", value: "Desert" },
                competitorTraits: [{ type: "Artifact" }],
            }),
        );
        await bidder.addJob(
            makeJob("other-collection-job", "digidaigaku", {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            }),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.CollectionOffer,
                Scope.Collection,
                "terraforms",
                "",
                5n,
            ),
        );

        assert.deepEqual(refreshedJobIds, []);
    });

    it("skips token jobs that do not have a warmed current price yet", async () => {
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });
        const refreshedJobIds: string[] = [];

        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.ItemReceivedBid,
                Scope.Item,
                "terraforms",
                "123",
                5n,
            ),
        );

        assert.deepEqual(refreshedJobIds, []);
    });

    it("skips hot refresh for token jobs that cannot beat the event price by ceiling", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
        );
        const refreshedJobIds: string[] = [];

        await bidder.addJob(
            makeJob(
                "token-low-ceiling",
                "terraforms",
                {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: "123",
                },
                5n,
                { floor: 1n, ceiling: 10n, delta: 1n },
            ),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.CollectionOffer,
                Scope.Collection,
                "terraforms",
                "",
                10n,
            ),
        );

        assert.deepEqual(refreshedJobIds, []);
    });

    it("warms currentPrice during bootstrap from a live maker-specific token offer lookup", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeTokenOfferByMaker = {
            id: "0xmy-order",
            price: 5n,
            maker: "0xmaker",
            protocolAddress: "0xprotocol",
            expirationTime: Math.floor(Date.now() / 1000) + 3600,
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });
        const refreshedJobIds: string[] = [];
        const job = makeJob("token-hit", "terraforms", {
            type: BIDDER_TARGET_TYPE.Token,
            tokenId: "123",
        });

        await bidder.addJob(job);
        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.bootstrapCurrentPrices();
        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.ItemReceivedBid,
                Scope.Item,
                "terraforms",
                "123",
                6n,
            ),
        );

        assert.deepEqual(refreshedJobIds, ["token-hit"]);
        assert.equal(job.state.currentPrice, 5n);
        assert.equal(job.state.activeOrderId, "0xmy-order");
        assert.ok(job.state.activeExpirationTimeMs !== undefined);
        assert.deepEqual(biddingService.tokenOfferLookupJobIds, ["token-hit"]);
    });

    it("skips bootstrap warm-up when the active maker offer expiration is unavailable", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeTokenOfferByMaker = {
            id: "0xmy-order",
            price: 5n,
            maker: "0xmaker",
            protocolAddress: "0xprotocol",
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });
        const job = makeJob("token-hit", "terraforms", {
            type: BIDDER_TARGET_TYPE.Token,
            tokenId: "123",
        });

        await bidder.addJob(job);

        await bidder.bootstrapCurrentPrices();

        assert.equal(job.state.currentPrice, undefined);
        assert.equal(job.state.activeOrderId, undefined);
        assert.equal(job.state.activeExpirationTimeMs, undefined);
    });

    it("bootstraps current prices in parallel without exceeding the maximum concurrency of 4", async () => {
        const biddingService = new FakeBiddingService();
        let inFlight = 0;
        let maxInFlight = 0;

        biddingService.activeTokenOfferByMakerImpl = async () => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 50));
            inFlight--;
            return null;
        };

        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
            bootstrapConcurrency: 4,
        });

        for (let index = 0; index < 8; index++) {
            await bidder.addJob(
                makeJob(`token-${index}`, "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: `${index}`,
                }),
            );
        }

        await bidder.bootstrapCurrentPrices();

        assert.ok(
            maxInFlight > 1,
            `Expected bootstrap warmup to run in parallel, got maxInFlight=${maxInFlight}`,
        );
        assert.ok(
            maxInFlight <= 4,
            `Expected bootstrap warmup to stay within 4 workers, got maxInFlight=${maxInFlight}`,
        );
        assert.equal(biddingService.tokenOfferLookupJobIds.length, 8);
    });

    it("runs different jobs concurrently up to the configured job limit during a scan", async () => {
        const biddingService = new FakeBiddingService();
        let inFlight = 0;
        let maxInFlight = 0;

        biddingService.activeOffersImpl = async () => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 20));
            inFlight--;
            return [];
        };

        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
            maxConcurrentJobs: 2,
        });

        await bidder.addJob(
            makeJob("token-1", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );
        await bidder.addJob(
            makeJob("token-2", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "2",
            }),
        );
        await bidder.addJob(
            makeJob("token-3", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "3",
            }),
        );

        await bidder.scanOnce();

        assert.equal(maxInFlight, 2);
    });

    it("reports a completed scan with failures when every job strategy fails", async () => {
        const biddingService = new FakeBiddingService();
        const scanResults: BidderScanResult[] = [];
        biddingService.activeOffersImpl = async () => {
            throw new Error("strategy unavailable");
        };
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: true },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scanResults),
        );
        await bidder.addJob(
            makeJob("token-1", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );
        await bidder.addJob(
            makeJob("token-2", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "2",
            }),
        );

        await bidder.scanOnce();

        assert.deepEqual(scanResults, [
            BIDDER_SCAN_RESULT.CompletedWithFailures,
        ]);
    });

    it("reports a completed scan with failures when only one job strategy fails", async () => {
        const biddingService = new FakeBiddingService();
        const scanResults: BidderScanResult[] = [];
        biddingService.activeOffersImpl = async (job) => {
            if (job.id === "token-failure") {
                throw new Error("strategy unavailable");
            }
            return [];
        };
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: true },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scanResults),
        );
        await bidder.addJob(
            makeJob("token-success", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );
        await bidder.addJob(
            makeJob("token-failure", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "2",
            }),
        );

        await bidder.scanOnce();

        assert.deepEqual(scanResults, [
            BIDDER_SCAN_RESULT.CompletedWithFailures,
        ]);
    });

    it("accounts for a scan refresh that coalesces behind active strategy work", async () => {
        const biddingService = new FakeBiddingService();
        const scanResults: BidderScanResult[] = [];
        let callCount = 0;
        let releaseFirstRefresh!: () => void;
        let reportFirstRefreshStarted!: () => void;
        let reportScanRefreshRequested!: () => void;
        const firstRefreshGate = new Promise<void>((resolve) => {
            releaseFirstRefresh = resolve;
        });
        const firstRefreshStarted = new Promise<void>((resolve) => {
            reportFirstRefreshStarted = resolve;
        });
        const scanRefreshRequested = new Promise<void>((resolve) => {
            reportScanRefreshRequested = resolve;
        });
        biddingService.activeOffersImpl = async () => {
            callCount += 1;
            if (callCount === 1) {
                reportFirstRefreshStarted();
                await firstRefreshGate;
                return [];
            }
            throw new Error("coalesced strategy unavailable");
        };
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: true },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scanResults, {
                onRefreshRequested: (input) => {
                    if (input.trigger === BIDDER_REFRESH_TRIGGER.FullScan) {
                        reportScanRefreshRequested();
                    }
                },
            }),
        );
        await bidder.addJob(
            makeJob("token-1", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );

        const activeRefresh = bidder.refreshJob("token-1");
        await firstRefreshStarted;
        const scan = bidder.scanOnce();
        await scanRefreshRequested;
        releaseFirstRefresh();
        await Promise.all([activeRefresh, scan]);

        assert.equal(callCount, 2);
        assert.deepEqual(scanResults, [
            BIDDER_SCAN_RESULT.CompletedWithFailures,
        ]);
    });

    it("keeps scan work fail-open when observability callbacks throw", async () => {
        const biddingService = new FakeBiddingService();
        const scanResults: BidderScanResult[] = [];
        let strategyCalls = 0;
        biddingService.activeOffersImpl = async () => {
            strategyCalls += 1;
            return [];
        };
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: true },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scanResults, {
                onJobInventoryChanged: () => {
                    throw new Error("inventory observer unavailable");
                },
                onRefreshRequested: () => {
                    throw new Error("request observer unavailable");
                },
                onRefreshStarted: () => {
                    throw new Error("start observer unavailable");
                },
                onRefreshFinished: () => {
                    throw new Error("finish observer unavailable");
                },
                onRefreshPressureChanged: () => {
                    throw new Error("pressure observer unavailable");
                },
                onScanFinished: (input) => {
                    scanResults.push(input.result);
                    throw new Error("scan observer unavailable");
                },
            }),
        );
        await bidder.addJob(
            makeJob("token-1", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );

        await bidder.scanOnce();

        assert.equal(strategyCalls, 1);
        assert.deepEqual(scanResults, [BIDDER_SCAN_RESULT.Success]);
    });

    it("reports scan failure when orchestration throws before a strategy completes", async () => {
        const scanResults: BidderScanResult[] = [];
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scanResults),
        );
        await bidder.addJob(
            makeJob("token-1", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );
        (bidder as any).refreshJobForScan = async () => {
            throw new Error("scan orchestration unavailable");
        };

        await assert.rejects(
            () => bidder.scanOnce(),
            /scan orchestration unavailable/,
        );

        assert.deepEqual(scanResults, [BIDDER_SCAN_RESULT.Failure]);
    });

    it("serializes overlapping refreshes for the same job even when global concurrency is higher", async () => {
        const biddingService = new FakeBiddingService();
        let inFlight = 0;
        let maxInFlight = 0;

        biddingService.activeOffersImpl = async (job: BidderJob) => {
            if (job.id !== "token-hit") {
                return [];
            }

            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 20));
            inFlight--;
            return [];
        };

        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
            maxConcurrentJobs: 2,
        });

        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        await Promise.all([
            bidder.refreshJob("token-hit"),
            bidder.refreshJob("token-hit"),
        ]);

        assert.equal(maxInFlight, 1);
    });

    it("stops refresh admission and waits for active strategy work to settle", async () => {
        const biddingService = new FakeBiddingService();
        let releaseRefresh!: () => void;
        let markRefreshStarted!: () => void;
        const refreshStarted = new Promise<void>((resolve) => {
            markRefreshStarted = resolve;
        });
        const refreshGate = new Promise<void>((resolve) => {
            releaseRefresh = resolve;
        });
        let callCount = 0;
        biddingService.activeOffersImpl = async () => {
            callCount += 1;
            markRefreshStarted();
            await refreshGate;
            return [];
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });
        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        const refresh = bidder.refreshJob("token-hit");
        await refreshStarted;
        let stopped = false;
        const stop = bidder.stop().then(() => {
            stopped = true;
        });
        await Promise.resolve();

        assert.equal(stopped, false);
        releaseRefresh();
        await Promise.all([refresh, stop]);
        await bidder.refreshJob("token-hit");
        assert.equal(stopped, true);
        assert.equal(callCount, 1);
    });

    it("keeps the admitted runtime override stable while shutdown drains strategy work", async () => {
        const biddingService = new FakeBiddingService();
        let releaseOfferRead!: () => void;
        let markOfferReadStarted!: () => void;
        const offerReadStarted = new Promise<void>((resolve) => {
            markOfferReadStarted = resolve;
        });
        const offerReadGate = new Promise<void>((resolve) => {
            releaseOfferRead = resolve;
        });
        biddingService.activeOffersImpl = async () => {
            markOfferReadStarted();
            await offerReadGate;
            return [];
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });
        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        const activation = bidder.activateJob("token-hit", {
            floor: 4n,
            ceiling: 4n,
            ttlMs: 100_000,
        });
        await offerReadStarted;
        const stop = bidder.stop();

        releaseOfferRead();
        await Promise.all([activation, stop]);

        assert.deepEqual(biddingService.placedAmounts, [4n]);
        assert.equal((bidder as any).runtimeOverrides.size, 0);
    });

    it("discards scan waiters and coalesced reruns when shutdown begins", async () => {
        const service = new FakeBiddingService();
        const jobIds = ["active", "waiting-a", "waiting-b"];
        const startedJobs: string[] = [];
        const scanResults: BidderScanResult[] = [];
        const pressure: Array<{
            active: number;
            waiting: number;
            pending: number;
        }> = [];
        let release!: () => void;
        let markStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            markStarted = resolve;
        });
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        service.activeOffersImpl = async (job) => {
            startedJobs.push(job.id);
            markStarted();
            await gate;
            return [];
        };
        const bidder = new Bidder(
            service as any,
            "0xmaker",
            1000,
            { dryRun: false, maxConcurrentJobs: 1 },
            undefined,
            undefined,
            undefined,
            makeScanObservability(scanResults, {
                onRefreshPressureChanged: (input) => pressure.push(input),
            }),
        );
        for (const [index, id] of jobIds.entries()) {
            await bidder.addJob(
                makeJob(id, "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: String(index + 1),
                }),
            );
        }

        bidder.start();
        await started;
        const overlappingScan = bidder.scanOnce();
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.deepEqual(pressure.at(-1), {
            active: 1,
            waiting: 2,
            pending: 3,
        });
        const stop = bidder.stop();
        release();
        await Promise.all([stop, overlappingScan]);

        assert.deepEqual(startedJobs, [jobIds[0]]);
        assert.deepEqual(service.placedAmounts, [1n]);
        assert.deepEqual(service.canceledOrderIds, []);
        assert.deepEqual(scanResults, [
            BIDDER_SCAN_RESULT.Stopped,
            BIDDER_SCAN_RESULT.Stopped,
        ]);
        assert.deepEqual(pressure.at(-1), {
            active: 0,
            waiting: 0,
            pending: 0,
        });
    });

    it.each([
        BIDDER_REFRESH_TRIGGER.Internal,
        BIDDER_REFRESH_TRIGGER.RuntimeActivation,
    ])(
        "discards %s work waiting on the same job's command mutex",
        async (trigger) => {
            const service = new FakeBiddingService();
            const jobId = "command-active";
            let calls = 0;
            let release!: () => void;
            let markStarted!: () => void;
            const started = new Promise<void>((resolve) => {
                markStarted = resolve;
            });
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            service.activeOffersImpl = async () => {
                calls += 1;
                markStarted();
                await gate;
                return [];
            };
            const bidder = new Bidder(service as any, "0xmaker", 1000, {
                dryRun: false,
                maxConcurrentJobs: 1,
            });
            await bidder.addJob(
                makeJob(jobId, "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: "1",
                }),
            );

            const command = bidder.refreshJobForCommand(jobId);
            await started;
            const background =
                trigger === BIDDER_REFRESH_TRIGGER.RuntimeActivation
                    ? bidder.activateJob(jobId, {
                          floor: 1n,
                          ceiling: 2n,
                          ttlMs: 100_000,
                      })
                    : bidder.refreshJob(jobId);
            await new Promise<void>((resolve) => setImmediate(resolve));
            const stop = bidder.stop();
            release();
            await Promise.all([command, background, stop]);

            assert.equal(calls, 1);
            assert.deepEqual(service.placedAmounts, [1n]);
        },
    );

    it("finishes an admitted command waiting on a running background refresh", async () => {
        const service = new FakeBiddingService();
        const jobId = "background-active";
        let calls = 0;
        let release!: () => void;
        let markStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            markStarted = resolve;
        });
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        service.activeOffersImpl = async () => {
            calls += 1;
            markStarted();
            await gate;
            return [];
        };
        const bidder = new Bidder(service as any, "0xmaker", 1000, {
            dryRun: true,
            maxConcurrentJobs: 1,
        });
        await bidder.addJob(
            makeJob(jobId, "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );

        const background = bidder.refreshJob(jobId);
        await started;
        const command = bidder.refreshJobForCommand(jobId);
        await new Promise<void>((resolve) => setImmediate(resolve));
        const stop = bidder.stop();
        release();
        await Promise.all([background, command, stop]);

        assert.equal(calls, 2);
    });

    it("admits durable-command strategy work while background admission is closed", async () => {
        const service = new FakeBiddingService();
        const jobId = "command-during-drain";
        let calls = 0;
        service.activeOffersImpl = async () => {
            calls += 1;
            return [];
        };
        const bidder = new Bidder(service as any, "0xmaker", 1000, {
            dryRun: true,
        });
        await bidder.addJob(
            makeJob(jobId, "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );

        bidder.closeBackgroundRefreshAdmission();
        await bidder.refreshJob(jobId);
        assert.equal(calls, 0);
        await bidder.refreshJobForCommand(jobId);
        assert.equal(calls, 1);
        await bidder.stop();
        await assert.rejects(bidder.refreshJobForCommand(jobId));
        assert.equal(calls, 1);
    });

    it("collapses overlapping refresh requests for the same job into a single pending rerun", async () => {
        const biddingService = new FakeBiddingService();
        let callCount = 0;
        const requestOutcomes: string[] = [];
        const pressure: Array<{
            active: number;
            waiting: number;
            pending: number;
        }> = [];
        const observability: BidderObservabilityPort = {
            onJobInventoryChanged: () => undefined,
            onScanFinished: () => undefined,
            onRefreshRequested: (input) => requestOutcomes.push(input.outcome),
            onRefreshStarted: () => undefined,
            onRefreshFinished: () => undefined,
            onRefreshPressureChanged: (input) => pressure.push(input),
            onMarketActionFinished: () => undefined,
        };

        biddingService.activeOffersImpl = async (job: BidderJob) => {
            if (job.id !== "token-hit") {
                return [];
            }

            callCount++;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return [];
        };

        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            {
                dryRun: true,
                maxConcurrentJobs: 2,
            },
            undefined,
            undefined,
            undefined,
            observability,
        );

        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        await Promise.all([
            bidder.refreshJob("token-hit"),
            bidder.refreshJob("token-hit"),
            bidder.refreshJob("token-hit"),
        ]);

        assert.equal(callCount, 2);
        assert.deepEqual(requestOutcomes, [
            BIDDER_REFRESH_REQUEST_OUTCOME.Started,
            BIDDER_REFRESH_REQUEST_OUTCOME.Coalesced,
            BIDDER_REFRESH_REQUEST_OUTCOME.Coalesced,
        ]);
        assert.ok(pressure.some((state) => state.active === 1));
        assert.ok(pressure.some((state) => state.pending === 1));
        assert.deepEqual(pressure.at(-1), {
            active: 0,
            waiting: 0,
            pending: 0,
        });
    });

    it("reports command strategy timing after active collection work and its pending rerun", async () => {
        const biddingService = new FakeBiddingService();
        let callCount = 0;
        let reportFirstRefreshStarted!: () => void;
        let releaseFirstRefresh!: () => void;
        const firstRefreshStarted = new Promise<void>((resolve) => {
            reportFirstRefreshStarted = resolve;
        });
        const firstRefreshGate = new Promise<void>((resolve) => {
            releaseFirstRefresh = resolve;
        });
        biddingService.activeOffersImpl = async () => {
            callCount += 1;
            if (callCount === 1) {
                reportFirstRefreshStarted();
                await firstRefreshGate;
            }
            return [];
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });
        await bidder.addJob(
            makeJob("collection-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            }),
        );

        const activeRefresh = bidder.refreshJob("collection-hit");
        await firstRefreshStarted;
        const pendingRerun = bidder.refreshJob("collection-hit");
        const strategyStartedAtMs: number[] = [];
        const commandRefresh = bidder.refreshJobForCommand(
            "collection-hit",
            (startedAtMs) => strategyStartedAtMs.push(startedAtMs),
        );
        await Promise.resolve();

        assert.deepEqual(strategyStartedAtMs, []);
        releaseFirstRefresh();
        await Promise.all([activeRefresh, pendingRerun, commandRefresh]);

        assert.equal(callCount, 3);
        assert.equal(strategyStartedAtMs.length, 1);
        assert.ok(Number.isFinite(strategyStartedAtMs[0]));
    });

    it("keeps command strategy work fail-open when its timing observer throws", async () => {
        const biddingService = new FakeBiddingService();
        let strategyCalls = 0;
        biddingService.activeOffersImpl = async () => {
            strategyCalls += 1;
            return [];
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });
        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        await bidder.refreshJobForCommand("token-hit", () => {
            throw new Error("strategy timing observer unavailable");
        });

        assert.equal(strategyCalls, 1);
    });

    it("uses the token index and does not do live warm-up during item-scope refresh", async () => {
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: true,
        });

        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );
        await bidder.addJob(
            makeJob("token-other", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "999",
            }),
        );

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.ItemReceivedBid,
                Scope.Item,
                "terraforms",
                "123",
                6n,
            ),
        );

        assert.deepEqual(biddingService.tokenOfferLookupJobIds, []);
    });

    it("only refreshes the exact token job for item bids when the price gate passes", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
        );
        const refreshedJobIds: string[] = [];

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                5n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-miss",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "999" },
                5n,
            ),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.ItemReceivedBid,
                Scope.Item,
                "terraforms",
                "123",
                6n,
            ),
        );

        assert.deepEqual(refreshedJobIds, ["token-hit"]);
    });

    it("refreshes same-collection token jobs for collection offers when the price gate passes", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
        );
        const refreshedJobIds: string[] = [];

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                5n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-price-skip",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "456" },
                7n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-other-collection",
                "digidaigaku",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                1n,
            ),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.CollectionOffer,
                Scope.Collection,
                "terraforms",
                "",
                6n,
            ),
        );

        assert.deepEqual(refreshedJobIds, ["token-hit"]);
    });

    it("does not pre-schedule every broad-event match while one token job is running", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
        );
        const refreshedJobIds: string[] = [];
        let releaseFirstRefresh!: () => void;
        const firstRefreshGate = new Promise<void>((resolve) => {
            releaseFirstRefresh = resolve;
        });

        await bidder.addJob(
            makeJob(
                "token-one",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                5n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-two",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "456" },
                5n,
            ),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
            if (refreshedJobIds.length === 1) {
                await firstRefreshGate;
            }
        };

        const refreshPromise = bidder.refreshMatchingJobs(
            makeEvent(
                Type.CollectionOffer,
                Scope.Collection,
                "terraforms",
                "",
                6n,
            ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));

        assert.deepEqual(refreshedJobIds, ["token-one"]);

        releaseFirstRefresh();
        await refreshPromise;

        assert.deepEqual(refreshedJobIds, ["token-one", "token-two"]);
    });

    it("refreshes maker WETH balance into the cache and clamps job ceiling to that cached balance", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [
            { id: "0xother", price: 8n, maker: "0xother" },
        ];
        const makerWethBalanceService = new FakeMakerWethBalanceService(5n);
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            makerWethBalanceService as any,
        );

        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        await (bidder as any).refreshCachedMakerWethBalance();
        await bidder.refreshJob("token-hit");

        assert.equal(makerWethBalanceService.calls, 1);
        assert.deepEqual(biddingService.placedAmounts, [5n]);
    });

    describe.each([
        BIDDER_REFRESH_TRIGGER.FullScan,
        BIDDER_REFRESH_TRIGGER.UserCommand,
    ])("WETH balance failures during %s", (trigger) => {
        it("uses the configured ceiling when the first balance read fails", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.activeOffers = [
                { id: "other", price: parseEther("1.4"), maker: "0xother" },
            ];
            const balances = new FakeMakerWethBalanceService(0n);
            balances.error = new Error("WETH balance read failed");
            const balanceReads: boolean[] = [];
            const decisions: string[] = [];
            const scanResults: BidderScanResult[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun: false },
                undefined,
                balances,
                undefined,
                makeScanObservability(scanResults, {
                    onDecision: ({ decision }) => decisions.push(decision),
                    onWorkStarted: (stage) => (succeeded) => {
                        if (stage === BIDDING_WORK_STAGE.BalanceRead) {
                            balanceReads.push(succeeded);
                        }
                    },
                }),
            );
            const job = makeJob(
                "balance-failure",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            if (trigger === BIDDER_REFRESH_TRIGGER.FullScan) {
                await bidder.scanOnce();
            } else {
                await bidder.refreshJobForCommand(job.id);
            }

            assert.equal(balances.calls, 1);
            assert.deepEqual(balanceReads, [false]);
            assert.deepEqual(decisions, [BIDDER_DECISION.Place]);
            assert.deepEqual(service.placedAmounts, [parseEther("1.4")]);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.currentPrice, parseEther("1.4"));
            assert.equal(
                job.state.bidPosition,
                TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw,
            );
            assert.deepEqual(job.state.bidConstraints, [
                TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
            ]);
            assert.deepEqual(
                scanResults,
                trigger === BIDDER_REFRESH_TRIGGER.FullScan
                    ? [BIDDER_SCAN_RESULT.Success]
                    : [],
            );
        });

        it.each([
            {
                name: "keeps the cached ceiling then raises it on recovery",
                cachedBalance: "1.3516563",
                initialPrice: "1.35",
                recoveredBalance: "1.3916563",
                recoveredPrice: "1.39",
                failedDecision: BIDDER_DECISION.MaintainCapped,
                recoveredDecision: BIDDER_DECISION.AdjustUp,
                recoveredPosition:
                    TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
                recoveredConstraints: [
                    TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
                ],
            },
            {
                name: "keeps the cached ceiling then lowers it on recovery",
                cachedBalance: "1.3516563",
                initialPrice: "1.35",
                recoveredBalance: "1.3116563",
                recoveredPrice: "1.31",
                failedDecision: BIDDER_DECISION.MaintainCapped,
                recoveredDecision: BIDDER_DECISION.AdjustDown,
                recoveredPosition:
                    TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
                recoveredConstraints: [
                    TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
                ],
            },
            {
                name: "preserves a cached zero balance until recovery",
                cachedBalance: "0",
                initialPrice: undefined,
                recoveredBalance: "2",
                recoveredPrice: "1.39",
                failedDecision: BIDDER_DECISION.ZeroCeiling,
                recoveredDecision: BIDDER_DECISION.Place,
                recoveredPosition:
                    TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
                recoveredConstraints: [],
            },
        ])("$name", async (scenario) => {
            const service = new FakeOpenSeaBiddingService();
            const competitor = {
                id: "other",
                price: parseEther("1.38"),
                maker: "0xother",
            };
            service.activeOffers = [competitor];
            service.placedExpirationTime = Math.floor(Date.now() / 1000) + 3600;
            const balances = new FakeMakerWethBalanceService(
                parseEther(scenario.cachedBalance),
            );
            const balanceReads: boolean[] = [];
            const decisions: string[] = [];
            const snapshots: BiddingJobRuntimeStateSnapshot[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun: false },
                undefined,
                balances,
                {
                    persistJobRuntimeState: (snapshot) => {
                        snapshots.push(snapshot);
                    },
                    recordJobOfferCancellation: () => undefined,
                },
                makeScanObservability([], {
                    onDecision: ({ decision }) => decisions.push(decision),
                    onWorkStarted: (stage) => (succeeded) => {
                        if (stage === BIDDING_WORK_STAGE.BalanceRead) {
                            balanceReads.push(succeeded);
                        }
                    },
                }),
            );
            const job = makeJob(
                "balance-recovery",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);
            const refresh = () =>
                trigger === BIDDER_REFRESH_TRIGGER.FullScan
                    ? bidder.scanOnce()
                    : bidder.refreshJobForCommand(job.id);

            await refresh();

            const initialPrice =
                scenario.initialPrice === undefined
                    ? undefined
                    : parseEther(scenario.initialPrice);
            const initialAmounts =
                initialPrice === undefined ? [] : [initialPrice];
            assert.deepEqual(service.placedAmounts, initialAmounts);
            if (initialPrice !== undefined) {
                service.activeOffers = [
                    competitor,
                    {
                        id: "0xhash",
                        price: initialPrice,
                        maker: "0xmaker",
                        protocolAddress: "0xprotocol",
                        offerScope: "item",
                        expirationTime: service.placedExpirationTime,
                    },
                ];
            }

            balances.balance = parseEther("2");
            balances.error = new Error("WETH balance read failed");
            await refresh();

            assert.deepEqual(balanceReads, [true, false]);
            assert.deepEqual(service.placedAmounts, initialAmounts);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.currentPrice, initialPrice);
            assert.equal(decisions.at(-1), scenario.failedDecision);

            balances.balance = parseEther(scenario.recoveredBalance);
            balances.error = null;
            service.placedOrderHash = "0xrecovered";
            await refresh();

            assert.equal(balances.calls, 3);
            assert.deepEqual(balanceReads, [true, false, true]);
            assert.equal(decisions.at(-1), scenario.recoveredDecision);
            assert.deepEqual(service.placedAmounts, [
                ...initialAmounts,
                parseEther(scenario.recoveredPrice),
            ]);
            assert.deepEqual(
                service.canceledOrderIds,
                initialPrice === undefined ? [] : ["0xhash"],
            );
            assert.equal(job.state.activeOrderId, "0xrecovered");
            assert.equal(
                job.state.currentPrice,
                parseEther(scenario.recoveredPrice),
            );
            assert.equal(job.state.bidPosition, scenario.recoveredPosition);
            assert.deepEqual(
                job.state.bidConstraints,
                scenario.recoveredConstraints,
            );
            const persisted = snapshots.at(-1);
            assert.equal(persisted?.activeOrderId, "0xrecovered");
            assert.equal(
                persisted?.currentPriceWei,
                parseEther(scenario.recoveredPrice).toString(),
            );
            assert.equal(persisted?.bidPosition, scenario.recoveredPosition);
            assert.deepEqual(
                persisted?.bidConstraints,
                scenario.recoveredConstraints,
            );
            assert.equal(persisted?.lastError, null);
        });
    });

    it("ignores a hot event at the normalized balance ceiling and tracks that constraint", async () => {
        const service = new FakeOpenSeaBiddingService();
        let offerReads = 0;
        service.activeOffersImpl = async () => {
            offerReads++;
            return [{ id: "other", price: parseEther("1.31"), maker: "other" }];
        };
        const bidder = new Bidder(
            service as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            new FakeMakerWethBalanceService(parseEther("1.3016563")),
        );
        const job = makeJob(
            "price-ceiling",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            undefined,
            {
                floor: parseEther("1.3"),
                ceiling: parseEther("1.4"),
                delta: parseEther("0.01"),
            },
        );
        await bidder.addJob(job);
        await bidder.scanOnce();

        assert.deepEqual(service.placedAmounts, [parseEther("1.3")]);
        assert.deepEqual(job.state.bidConstraints, [
            TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
        ]);
        assert.equal(offerReads, 1);

        await bidder.refreshMatchingJobs(
            makeEvent(
                Type.ItemReceivedBid,
                Scope.Item,
                "terraforms",
                "123",
                parseEther("1.3"),
            ),
        );

        assert.equal(offerReads, 1);
        assert.deepEqual(service.placedAmounts, [parseEther("1.3")]);
    });

    it.each([false, true])(
        "normalizes command pricing with a runtime override=%s",
        async (withOverride) => {
            const service = new FakeOpenSeaBiddingService();
            service.activeOffers = [
                { id: "other", price: parseEther("1.31"), maker: "other" },
            ];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun: false },
                undefined,
                new FakeMakerWethBalanceService(parseEther("1.3016563")),
            );
            const job = makeJob(
                "command-price",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            try {
                await bidder.refreshJobForCommand(job.id);
                if (withOverride) {
                    await bidder.activateJob(job.id, {
                        floor: parseEther("1.305"),
                        ceiling: parseEther("1.3999"),
                        ttlMs: 100000,
                    });
                }

                assert.deepEqual(
                    service.placedAmounts,
                    withOverride
                        ? [parseEther("1.3"), parseEther("1.3")]
                        : [parseEther("1.3")],
                );
                assert.equal(job.state.currentPrice, parseEther("1.3"));
            } finally {
                await bidder.stop();
            }
        },
    );

    it("activates a runtime floor/ceiling override and refreshes immediately", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        await bidder.activateJob("token-hit", {
            floor: 4n,
            ceiling: 4n,
            ttlMs: 1000,
            reason: "approval activity",
        });

        assert.deepEqual(biddingService.placedAmounts, [4n]);
    });

    it("reverts to base config after a runtime override expires and refreshes again", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        await bidder.activateJob("token-hit", {
            floor: 4n,
            ceiling: 4n,
            ttlMs: 20,
            reason: "approval activity",
        });
        await new Promise((resolve) => setTimeout(resolve, 60));

        assert.deepEqual(biddingService.placedAmounts, [4n, 1n]);
    });

    it("rejects runtime override activation for an unknown job", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: false },
        );

        await assert.rejects(
            bidder.activateJob("missing-job", {
                floor: 1n,
                ceiling: 1n,
                ttlMs: 1000,
            }),
            /Cannot activate unknown job/,
        );
    });

    it("rejects runtime override activation when ttl is invalid", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: false },
        );
        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        await assert.rejects(
            bidder.activateJob("token-hit", {
                floor: 1n,
                ceiling: 1n,
                ttlMs: 0,
            }),
            /ttlMs must be > 0/,
        );
    });

    it("rejects runtime override activation when floor is above ceiling", async () => {
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: false },
        );
        await bidder.addJob(
            makeJob("token-hit", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            }),
        );

        await assert.rejects(
            bidder.activateJob("token-hit", {
                floor: 5n,
                ceiling: 4n,
                ttlMs: 1000,
            }),
            /Activation floor must be <= ceiling/,
        );
    });

    it("replaces an earlier runtime override and ignores the old expiry timer", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        await bidder.activateJob("token-hit", {
            floor: 4n,
            ceiling: 4n,
            ttlMs: 20,
            reason: "first override",
        });
        await bidder.activateJob("token-hit", {
            floor: 6n,
            ceiling: 6n,
            ttlMs: 60,
            reason: "second override",
        });

        await new Promise((resolve) => setTimeout(resolve, 35));
        assert.deepEqual(biddingService.placedAmounts, [4n, 6n]);

        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.deepEqual(biddingService.placedAmounts, [4n, 6n, 1n]);
    });

    it("still clamps a runtime override by the cached maker WETH balance", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        const makerWethBalanceService = new FakeMakerWethBalanceService(5n);
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            makerWethBalanceService as any,
        );

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        await (bidder as any).refreshCachedMakerWethBalance();
        await bidder.activateJob("token-hit", {
            floor: 7n,
            ceiling: 10n,
            ttlMs: 1000,
            reason: "weth clamp",
        });

        assert.deepEqual(biddingService.placedAmounts, [5n]);
    });

    it("runs runtime override activation immediately without waiting for the normal scan backlog", async () => {
        const biddingService = new FakeBiddingService();
        let releaseBlocker!: () => void;
        const blockerStarted = new Promise<void>((resolve) => {
            biddingService.activeOffersImpl = async (job: BidderJob) => {
                if (job.id === "blocker") {
                    resolve();
                    await new Promise<void>((blockerResolve) => {
                        releaseBlocker = blockerResolve;
                    });
                    return [];
                }

                if (
                    job.id === "target" &&
                    biddingService.placedAmounts.includes(4n)
                ) {
                    return [
                        {
                            id: "0xmine",
                            price: 4n,
                            maker: "0xmaker",
                            protocolAddress: "0xprotocol",
                            offerScope: "item",
                        },
                    ];
                }

                return [];
            };
        });

        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
            maxConcurrentJobs: 1,
        });

        await bidder.addJob(
            makeJob("blocker", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );
        await bidder.addJob(
            makeJob(
                "target",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "2" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        const scanPromise = bidder.scanOnce();
        await blockerStarted;

        const activationPromise = bidder.activateJob("target", {
            floor: 4n,
            ceiling: 4n,
            ttlMs: 100000,
            reason: "intent signal",
        });

        await Promise.race([
            activationPromise,
            new Promise((_, reject) =>
                setTimeout(
                    () => reject(new Error("Activation timed out")),
                    1000,
                ),
            ),
        ]);

        assert.deepEqual(biddingService.placedAmounts, [4n]);

        releaseBlocker();
        await scanPromise;
    });

    it("runs command refresh immediately without waiting for the normal scan backlog and uses fresh WETH balance", async () => {
        const biddingService = new FakeBiddingService();
        let releaseBlocker!: () => void;
        const blockerStarted = new Promise<void>((resolve) => {
            biddingService.activeOffersImpl = async (job: BidderJob) => {
                if (job.id === "blocker") {
                    resolve();
                    await new Promise<void>((blockerResolve) => {
                        releaseBlocker = blockerResolve;
                    });
                    return [];
                }

                if (
                    job.id === "target" &&
                    biddingService.placedAmounts.includes(4n)
                ) {
                    return [
                        {
                            id: "0xmine",
                            price: 4n,
                            maker: "0xmaker",
                            protocolAddress: "0xprotocol",
                            offerScope: "item",
                        },
                    ];
                }

                return [];
            };
        });
        const makerWethBalanceService = new FakeMakerWethBalanceService(4n);

        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            {
                dryRun: false,
                maxConcurrentJobs: 1,
            },
            undefined,
            makerWethBalanceService as any,
        );

        await bidder.addJob(
            makeJob("blocker", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "1",
            }),
        );
        await bidder.addJob(
            makeJob(
                "target",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "2" },
                undefined,
                { floor: 7n, ceiling: 10n, delta: 1n },
            ),
        );

        const scanPromise = bidder.scanOnce();
        await blockerStarted;

        const commandRefreshPromise = bidder.refreshJobForCommand("target");

        await Promise.race([
            commandRefreshPromise,
            new Promise((_, reject) =>
                setTimeout(
                    () => reject(new Error("Command refresh timed out")),
                    1000,
                ),
            ),
        ]);

        assert.deepEqual(biddingService.placedAmounts, [4n]);
        assert.equal(makerWethBalanceService.calls, 2);

        releaseBlocker();
        await scanPromise;
    });

    it("runs runtime override activation immediately after the same job finishes its current execution", async () => {
        const biddingService = new FakeBiddingService();
        let firstRun = true;
        let releaseFirstRun!: () => void;
        const firstRunStarted = new Promise<void>((resolve) => {
            biddingService.activeOffersImpl = async (job: BidderJob) => {
                if (job.id !== "target") {
                    return [];
                }

                if (firstRun) {
                    firstRun = false;
                    resolve();
                    await new Promise<void>((blockerResolve) => {
                        releaseFirstRun = blockerResolve;
                    });
                }

                return [];
            };
        });

        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
            maxConcurrentJobs: 1,
        });

        await bidder.addJob(
            makeJob(
                "target",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "2" },
                undefined,
                { floor: 1n, ceiling: 2n, delta: 1n },
            ),
        );

        const normalRefreshPromise = bidder.refreshJob("target");
        await firstRunStarted;

        const activationPromise = bidder.activateJob("target", {
            floor: 4n,
            ceiling: 4n,
            ttlMs: 100000,
            reason: "intent signal",
        });

        assert.deepEqual(biddingService.placedAmounts, []);

        releaseFirstRun();
        await activationPromise;
        await normalRefreshPromise;

        assert.deepEqual(biddingService.placedAmounts, [1n, 4n]);
    });

    it("clamps the effective floor to the cached WETH balance when balance is below the configured floor", async () => {
        const biddingService = new FakeBiddingService();
        const makerWethBalanceService = new FakeMakerWethBalanceService(5n);
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            makerWethBalanceService as any,
        );

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 10n, ceiling: 20n, delta: 1n },
            ),
        );

        await (bidder as any).refreshCachedMakerWethBalance();
        await bidder.refreshJob("token-hit");

        assert.equal(makerWethBalanceService.calls, 1);
        assert.deepEqual(biddingService.placedAmounts, [5n]);
    });

    it("persists the runtime bid decision when a new offer is placed", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [
            { id: "0xother", price: 25n, maker: "0xother", offerScope: "item" },
        ];
        const persistedStates: Array<{
            jobRevision: number;
            activeOrderId: string | null;
            activeOrderPlacedAt: string | null;
            activeOrderVerifiedAt: string | null;
            currentPriceWei: string | null;
            bidPosition: TradingBiddingJobRuntimeBidPosition | null;
            bidConstraints: TradingBiddingJobRuntimeConstraint[];
            competitorPriceWei: string | null;
        }> = [];
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            {
                dryRun: false,
            },
            undefined,
            undefined,
            {
                persistJobRuntimeState: (snapshot) => {
                    persistedStates.push({
                        jobRevision: snapshot.jobRevision,
                        activeOrderId: snapshot.activeOrderId,
                        activeOrderPlacedAt: snapshot.activeOrderPlacedAt,
                        activeOrderVerifiedAt: snapshot.activeOrderVerifiedAt,
                        currentPriceWei: snapshot.currentPriceWei,
                        bidPosition: snapshot.bidPosition,
                        bidConstraints: snapshot.bidConstraints,
                        competitorPriceWei: snapshot.competitorPriceWei,
                    });
                },
                recordJobOfferCancellation: () => undefined,
            },
        );

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                { floor: 1n, ceiling: 20n, delta: 1n },
            ),
        );

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, [20n]);
        const latestState = persistedStates.at(-1);
        assert.equal(typeof latestState?.activeOrderVerifiedAt, "string");
        assert.deepEqual(
            latestState
                ? { ...latestState, activeOrderVerifiedAt: null }
                : null,
            {
                jobRevision: 1,
                activeOrderId: "0xhash",
                activeOrderPlacedAt: "2026-05-17T00:00:00Z",
                activeOrderVerifiedAt: null,
                currentPriceWei: "20",
                bidPosition: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
                bidConstraints: [
                    TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
                ],
                competitorPriceWei: "25",
            },
        );
    });

    it("continues bid refresh when runtime persistence fails", async () => {
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            {
                dryRun: false,
            },
            undefined,
            undefined,
            {
                persistJobRuntimeState: () => {
                    throw new Error("runtime persistence unavailable");
                },
                recordJobOfferCancellation: () => undefined,
            },
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            undefined,
            { floor: 1n, ceiling: 20n, delta: 1n },
        );
        await bidder.addJob(job);

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, [1n]);
        assert.equal(job.state.activeOrderId, "0xhash");
    });

    it("surfaces placed-offer runtime persistence failures for command refresh", async () => {
        const biddingService = new FakeBiddingService();
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            {
                dryRun: false,
            },
            undefined,
            undefined,
            {
                persistJobRuntimeState: () => {
                    throw new Error("runtime persistence unavailable");
                },
                recordJobOfferCancellation: () => undefined,
            },
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            undefined,
            { floor: 1n, ceiling: 20n, delta: 1n },
        );
        await bidder.addJob(job);

        await assert.rejects(
            () => bidder.refreshJobForCommand("token-hit"),
            /runtime persistence unavailable/,
        );

        assert.deepEqual(biddingService.placedAmounts, [1n]);
        assert.equal(job.state.activeOrderId, "0xhash");
    });

    it("keeps normal bid refresh best-effort when placement fails", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.placeError = new Error("opensea placement unavailable");
        const persistedErrors: Array<string | null> = [];
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            {
                dryRun: false,
            },
            undefined,
            undefined,
            {
                persistJobRuntimeState: (snapshot) => {
                    persistedErrors.push(snapshot.lastError);
                },
                recordJobOfferCancellation: () => undefined,
            },
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            undefined,
            { floor: 1n, ceiling: 20n, delta: 1n },
        );
        await bidder.addJob(job);

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, []);
        assert.equal(job.state.activeOrderId, undefined);
        assert.deepEqual(persistedErrors, ["opensea placement unavailable"]);
    });

    it.each([
        {
            name: "lowers a winning collection bid to the minimum winning price",
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            } as const,
            offerScope: "collection" as const,
            ceiling: "1.4",
            ownPrice: "1.38",
            competitorPrice: "1.32",
            balance: "2",
            expectedPrice: "1.33",
            decision: BIDDER_DECISION.AdjustDown,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
            constraints: [],
        },
        {
            name: "lowers a winning collection bid to the configured floor",
            target: {
                type: BIDDER_TARGET_TYPE.Collection,
                quantity: 1,
            } as const,
            offerScope: "collection" as const,
            ceiling: "1.4",
            ownPrice: "1.38",
            competitorPrice: "1.1",
            balance: "2",
            expectedPrice: "1.3",
            decision: BIDDER_DECISION.AdjustDown,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
            constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Floor],
        },
        {
            name: "lowers a winning bid to the affordable ceiling even when it loses",
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" } as const,
            offerScope: "item" as const,
            ceiling: "1.4",
            ownPrice: "1.4",
            competitorPrice: "1.38",
            balance: "1.355555",
            expectedPrice: "1.35",
            decision: BIDDER_DECISION.AdjustDown,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
            constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling],
        },
        {
            name: "lowers a winning bid to a reduced configured ceiling even when it loses",
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" } as const,
            offerScope: "item" as const,
            ceiling: "1.355555",
            ownPrice: "1.4",
            competitorPrice: "1.38",
            balance: "2",
            expectedPrice: "1.35",
            decision: BIDDER_DECISION.AdjustDown,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
            constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling],
        },
        {
            name: "raises a losing bid to the affordable ceiling",
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" } as const,
            offerScope: "item" as const,
            ceiling: "1.4",
            ownPrice: "1.31",
            competitorPrice: "1.38",
            balance: "1.3516563",
            expectedPrice: "1.35",
            decision: BIDDER_DECISION.AdjustUp,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
            constraints: [TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling],
        },
        {
            name: "raises a losing item bid to meet OpenSea >= +1% minimum outbid over a competitor item offer",
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" } as const,
            offerScope: "item" as const,
            ceiling: "1.4",
            ownPrice: "1.31",
            competitorPrice: "1.32",
            balance: "2",
            expectedPrice: "1.34",
            decision: BIDDER_DECISION.AdjustUp,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
            constraints: [],
        },
    ])("$name and cancels the old bid after replacement", async (scenario) => {
        const service = new FakeOpenSeaBiddingService();
        const expirationTime = Math.floor(Date.now() / 1000) + 3600;
        service.placedExpirationTime = expirationTime;
        service.activeOffers = [
            {
                id: "0xmine",
                price: parseEther(scenario.ownPrice),
                maker: "0xmaker",
                protocolAddress: "0xold-protocol",
                offerScope: scenario.offerScope,
                // A live expiry ensures this exercises adjustment rather than renewal.
                expirationTime,
            },
            {
                id: "0xother",
                price: parseEther(scenario.competitorPrice),
                maker: "0xother",
                offerScope: scenario.offerScope,
            },
        ];
        const decisions: string[] = [];
        const actions: Array<
            Parameters<BidderObservabilityPort["onMarketActionFinished"]>[0]
        > = [];
        const snapshots: BiddingJobRuntimeStateSnapshot[] = [];
        const bidder = new Bidder(
            service as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            new FakeMakerWethBalanceService(parseEther(scenario.balance)),
            {
                persistJobRuntimeState: (snapshot) => {
                    snapshots.push(snapshot);
                },
                recordJobOfferCancellation: () => undefined,
            },
            makeScanObservability([], {
                onDecision: ({ decision }) => decisions.push(decision),
                onMarketActionFinished: (action) => actions.push(action),
            }),
        );
        const job = makeJob(
            "job-adjust",
            "terraforms",
            scenario.target,
            parseEther(scenario.ownPrice),
            {
                floor: parseEther("1.3"),
                ceiling: parseEther(scenario.ceiling),
                delta: parseEther("0.01"),
            },
        );
        job.state.activeOrderId = "0xmine";
        await bidder.addJob(job);

        await bidder.scanOnce();

        assert.deepEqual(decisions, [scenario.decision]);
        assert.deepEqual(service.placedAmounts, [
            parseEther(scenario.expectedPrice),
        ]);
        assert.deepEqual(service.canceledOrderIds, ["0xmine"]);
        assert.deepEqual(
            actions.map(({ action, succeeded }) => ({ action, succeeded })),
            [
                { action: BIDDER_MARKET_ACTION.PlaceOffer, succeeded: true },
                { action: BIDDER_MARKET_ACTION.CancelOffer, succeeded: true },
            ],
        );
        assert.equal(
            job.state.currentPrice,
            parseEther(scenario.expectedPrice),
        );
        assert.equal(job.state.activeOrderId, "0xhash");
        assert.equal(job.state.activeExpirationTimeMs, expirationTime * 1000);
        assert.equal(job.state.bidPosition, scenario.position);
        assert.deepEqual(job.state.bidConstraints, scenario.constraints);
        assert.equal(
            job.state.competitorPrice,
            parseEther(scenario.competitorPrice),
        );
        const persisted = snapshots.at(-1);
        assert.equal(persisted?.activeOrderId, "0xhash");
        assert.equal(
            persisted?.currentPriceWei,
            parseEther(scenario.expectedPrice).toString(),
        );
        assert.equal(persisted?.bidPosition, scenario.position);
        assert.deepEqual(persisted?.bidConstraints, scenario.constraints);
        assert.equal(
            persisted?.competitorPriceWei,
            parseEther(scenario.competitorPrice).toString(),
        );
    });

    it.each(["unknown", "within renewal window"])(
        "renews before adjusting a bid whose expiration is %s",
        async (expiration) => {
            const service = new FakeOpenSeaBiddingService();
            service.placedExpirationTime = Math.floor(Date.now() / 1000) + 3600;
            service.activeOffers = [
                {
                    id: "0xmine",
                    price: parseEther("1.38"),
                    maker: "0xmaker",
                    offerScope: "item",
                    expirationTime:
                        expiration === "unknown"
                            ? undefined
                            : Math.floor(Date.now() / 1000) + 1,
                },
                {
                    id: "0xother",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const decisions: string[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                1000,
                { dryRun: false },
                undefined,
                undefined,
                undefined,
                makeScanObservability([], {
                    onDecision: ({ decision }) => decisions.push(decision),
                }),
            );
            const job = makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJob(job.id);

            assert.deepEqual(decisions, [BIDDER_DECISION.Renew]);
            assert.deepEqual(service.placedAmounts, [parseEther("1.34")]);
            assert.deepEqual(service.canceledOrderIds, ["0xmine"]);
            assert.equal(job.state.activeOrderId, "0xhash");
            assert.equal(job.state.currentPrice, parseEther("1.34"));
            assert.equal(
                job.state.activeExpirationTimeMs,
                service.placedExpirationTime * 1000,
            );
        },
    );

    it("refreshes a matching maker bid when its expiration is within the poll window", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.placedExpirationTime =
            Math.floor(Date.now() / 1000) + 3600;
        biddingService.activeOffers = [
            {
                id: "0xmy-expiring-order",
                price: 6n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
                expirationTime: Math.floor((Date.now() + 1000) / 1000),
            },
            { id: "0xother", price: 5n, maker: "0xother", offerScope: "item" },
        ];
        const persistedStates: Array<{
            jobRevision: number;
            activeOrderId: string | null;
            currentPriceWei: string | null;
        }> = [];
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            5000,
            {
                dryRun: false,
            },
            undefined,
            undefined,
            {
                persistJobRuntimeState: (snapshot) => {
                    persistedStates.push({
                        jobRevision: snapshot.jobRevision,
                        activeOrderId: snapshot.activeOrderId,
                        currentPriceWei: snapshot.currentPriceWei,
                    });
                },
                recordJobOfferCancellation: () => undefined,
            },
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            undefined,
            { floor: 1n, ceiling: 20n, delta: 1n },
        );

        await bidder.addJob(job);

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, [6n]);
        assert.deepEqual(biddingService.canceledOrderIds, [
            "0xmy-expiring-order",
        ]);
        assert.equal(job.state.activeOrderId, "0xhash");
        assert.ok(job.state.activeExpirationTimeMs !== undefined);
        assert.deepEqual(persistedStates.at(-1), {
            jobRevision: 1,
            activeOrderId: "0xhash",
            currentPriceWei: "6",
        });
    });

    it("preserves a known expiration from state when market responses omit it for the same order", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [
            {
                id: "0xmine",
                price: 6n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
            { id: "0xother", price: 5n, maker: "0xother", offerScope: "item" },
        ];
        const bidder = new Bidder(biddingService as any, "0xmaker", 5000, {
            dryRun: false,
        });
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            6n,
        );
        const knownExpirationTimeMs = Date.now() + 60000;

        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";
        job.state.activeExpirationTimeMs = knownExpirationTimeMs;
        await bidder.addJob(job);

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, []);
        assert.equal(job.state.activeExpirationTimeMs, knownExpirationTimeMs);
    });

    it("keeps the highest maker bid, syncs job state to it, and cancels lower redundant maker bids", async () => {
        const biddingService = new FakeBiddingService();
        const futureExpirationTime = Math.floor(Date.now() / 1000) + 3600;
        biddingService.activeOffers = [
            {
                id: "0xmine-high",
                price: 6n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol-high",
                offerScope: "item",
                expirationTime: futureExpirationTime,
            },
            { id: "0xother", price: 5n, maker: "0xother", offerScope: "item" },
            {
                id: "0xmine-low",
                price: 4n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol-low",
                offerScope: "item",
                expirationTime: futureExpirationTime,
            },
        ];
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            4n,
        );
        job.state.activeOrderId = "0xmine-low";
        job.state.activeProtocolAddress = "0xprotocol-low";
        job.state.activeExpirationTimeMs = futureExpirationTime * 1000;
        await bidder.addJob(job);

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, []);
        assert.deepEqual(biddingService.canceledOrderIds, ["0xmine-low"]);
        assert.equal(job.state.activeOrderId, "0xmine-high");
        assert.equal(job.state.activeProtocolAddress, "0xprotocol-high");
        assert.equal(job.state.currentPrice, 6n);
    });

    it.each([
        {
            name: "losing at the ceiling",
            floor: "1.2",
            competitorPrice: "1.31",
            decision: BIDDER_DECISION.MaintainCapped,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Losing,
            constraint: TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
        },
        {
            name: "tied at the ceiling",
            floor: "1.2",
            competitorPrice: "1.3",
            decision: BIDDER_DECISION.MaintainCapped,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw,
            constraint: TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
        },
        {
            name: "winning at the ceiling",
            floor: "1.2",
            competitorPrice: "1.29",
            decision: BIDDER_DECISION.MaintainWinning,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
            constraint: TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
        },
        {
            name: "winning at both limits gives the floor constraint priority",
            floor: "1.3",
            competitorPrice: "1.29",
            decision: BIDDER_DECISION.MaintainWinning,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
            constraint: TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Floor,
        },
        {
            name: "tied at both limits gives the ceiling constraint priority",
            floor: "1.3",
            competitorPrice: "1.3",
            decision: BIDDER_DECISION.MaintainCapped,
            position: TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw,
            constraint: TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
        },
    ])("maintains and persists a bid $name", async (scenario) => {
        const biddingService = new FakeOpenSeaBiddingService();
        const futureExpirationTime = Math.floor(Date.now() / 1000) + 3600;
        biddingService.activeOffers = [
            {
                id: "0xmine",
                price: parseEther("1.3"),
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
                expirationTime: futureExpirationTime,
            },
            {
                id: "0xother",
                price: parseEther(scenario.competitorPrice),
                maker: "0xother",
                offerScope: "item",
            },
        ];
        const persistedStates: BiddingJobRuntimeStateSnapshot[] = [];
        const decisions: string[] = [];
        let effects = 0;
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            new FakeMakerWethBalanceService(parseEther("1.3016563")),
            {
                persistJobRuntimeState: (snapshot) => {
                    persistedStates.push(snapshot);
                },
                recordJobOfferCancellation: () => undefined,
            },
            makeScanObservability([], {
                onDecision: ({ decision }) => decisions.push(decision),
                onMarketActionFinished: () => {
                    effects++;
                },
            }),
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "6236" },
            undefined,
            {
                floor: parseEther(scenario.floor),
                ceiling: parseEther("1.4"),
                delta: parseEther("0.01"),
            },
        );
        job.state.activeOrderId = "0xmine";
        await bidder.addJob(job);

        await bidder.scanOnce();
        await bidder.scanOnce();

        assert.deepEqual(decisions, [scenario.decision, scenario.decision]);
        assert.deepEqual(biddingService.placedAmounts, []);
        assert.deepEqual(biddingService.canceledOrderIds, []);
        assert.equal(effects, 0);
        assert.equal(job.state.activeOrderId, "0xmine");
        assert.equal(job.state.currentPrice, parseEther("1.3"));
        assert.equal(job.state.bidPosition, scenario.position);
        assert.deepEqual(job.state.bidConstraints, [scenario.constraint]);
        const persisted = persistedStates.at(-1);
        assert.equal(persisted?.activeOrderId, "0xmine");
        assert.equal(persisted?.currentPriceWei, parseEther("1.3").toString());
        assert.equal(persisted?.bidPosition, scenario.position);
        assert.deepEqual(persisted?.bidConstraints, [scenario.constraint]);
        assert.equal(
            persisted?.competitorPriceWei,
            parseEther(scenario.competitorPrice).toString(),
        );
        const health = bidder.readPositionHealth();
        assert.equal(health.positions[scenario.position], 1);
        assert.equal(health.positions[BIDDER_OBSERVED_POSITION.Unobserved], 0);
        assert.equal(health.constraints[scenario.constraint], 1);
    });

    it("reuses an existing lower collection maker bid at the target price and cancels the higher stale bid", async () => {
        const biddingService = new FakeBiddingService();
        const futureExpirationTime = Math.floor(Date.now() / 1000) + 3600;
        biddingService.activeOffers = [
            {
                id: "0xmine-high",
                price: 6n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol-high",
                offerScope: "collection",
                expirationTime: futureExpirationTime,
            },
            {
                id: "0xmine-target",
                price: 4n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol-target",
                offerScope: "collection",
                expirationTime: futureExpirationTime,
            },
            {
                id: "0xother",
                price: 3n,
                maker: "0xother",
                offerScope: "collection",
            },
        ];
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });
        const job = makeJob(
            "collection-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Collection, quantity: 1 },
            6n,
        );
        job.state.activeOrderId = "0xmine-high";
        job.state.activeProtocolAddress = "0xprotocol-high";
        job.state.activeExpirationTimeMs = futureExpirationTime * 1000;
        await bidder.addJob(job);

        await bidder.refreshJob("collection-hit");

        assert.deepEqual(biddingService.placedAmounts, []);
        assert.deepEqual(biddingService.canceledOrderIds, ["0xmine-high"]);
        assert.equal(job.state.activeOrderId, "0xmine-target");
        assert.equal(job.state.activeProtocolAddress, "0xprotocol-target");
        assert.equal(job.state.currentPrice, 4n);
    });

    it("token jobs do not treat maker trait offers from other jobs as managed bids or cancel them", async () => {
        const biddingService = new FakeBiddingService();
        const futureExpirationTime = Math.floor(Date.now() / 1000) + 3600;
        biddingService.activeOffers = [
            { id: "0xother", price: 7n, maker: "0xother", offerScope: "trait" },
            {
                id: "0xmine-token",
                price: 5n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol-token",
                offerScope: "item",
                expirationTime: futureExpirationTime,
            },
            {
                id: "0xmine-trait",
                price: 3n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol-trait",
                offerScope: "trait",
                rawOrder: {
                    criteria: {
                        traits: [
                            { type: "Mode", value: "Terrain" },
                            { type: "Zone", value: "Mt Zuka" },
                        ],
                    },
                },
            },
        ];
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            undefined,
            { floor: 1n, ceiling: 5n, delta: 1n },
        );
        job.state.activeOrderId = "0xmine-token";
        job.state.activeProtocolAddress = "0xprotocol-token";
        job.state.activeExpirationTimeMs = futureExpirationTime * 1000;
        await bidder.addJob(job);

        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, []);
        assert.deepEqual(biddingService.canceledOrderIds, []);
        assert.equal(job.state.activeOrderId, "0xmine-token");
        assert.equal(job.state.activeProtocolAddress, "0xprotocol-token");
        assert.equal(job.state.currentPrice, 5n);
    });

    it("keeps own-order management exact when broader and extra trait buckets compete", async () => {
        const mode = { type: "Mode", value: "Terrain" };
        const zone = { type: "Zone", value: "Kairo" };
        const biome = { type: "Biome", value: "91" };
        const future = Math.floor(Date.now() / 1000) + 3600;
        for (const competitorPrice of [6n, 20n]) {
            const service = new FakeBiddingService();
            service.activeOffers = [
                {
                    id: "competitor",
                    maker: "other",
                    price: competitorPrice,
                    offerScope: "trait",
                    rawOrder: { criteria: { trait: mode } },
                },
                ...[
                    ["own-exact", [zone, biome]],
                    ["own-subset", [zone]],
                    ["own-extra", [mode]],
                ].map(([id, traits]) => ({
                    id,
                    maker: "0xmaker",
                    price: 3n,
                    protocolAddress: "0xprotocol",
                    expirationTime: future,
                    offerScope: "trait",
                    rawOrder: { criteria: { traits } },
                })),
            ];
            const job = makeJob(
                "trait-job",
                "fixture",
                {
                    type: BIDDER_TARGET_TYPE.Collection,
                    quantity: 1,
                    traits: [zone, biome],
                },
                undefined,
                { floor: 1n, ceiling: 10n, delta: 1n },
            );
            job.config.extraCompetitionTraits = [mode];
            const bidder = new Bidder(service as any, "0xmaker", 1000, {
                dryRun: false,
            });
            await bidder.addJob(job);
            await bidder.refreshJob(job.id);
            assert.ok(!service.canceledOrderIds.includes("own-subset"));
            assert.ok(!service.canceledOrderIds.includes("own-extra"));
            assert.ok(service.placedAmounts.every((amount) => amount <= 10n));
            if (competitorPrice === 6n) {
                assert.deepEqual(service.placedAmounts, [7n]);
                assert.deepEqual(service.canceledOrderIds, ["own-exact"]);
                assert.equal(
                    bidder.getSatisfiedRuntimeSnapshot({
                        ...job,
                        config: { ...job.config, extraCompetitionTraits: [] },
                    }),
                    null,
                );
            }
        }
    });

    it("never adopts or cancels a ranged maker offer as an exact trait job", async () => {
        const mode = { type: "Mode", value: "Terrain" };
        const future = Math.floor(Date.now() / 1000) + 3600;
        for (const traits of [[mode], [mode, { type: "Level", value: "1" }]]) {
            for (const hasExactOffer of [false, true]) {
                const service = new FakeBiddingService();
                service.activeOffers = [
                    {
                        id: "own-range",
                        maker: "0xmaker",
                        price: 3n,
                        protocolAddress: "0xprotocol",
                        expirationTime: future,
                        offerScope: "trait",
                        rawOrder: {
                            criteria: {
                                traits: [mode],
                                numeric_traits: [
                                    { type: "Level", min: 1, max: 2 },
                                ],
                            },
                        },
                    },
                    {
                        id: "competitor",
                        maker: "other",
                        price: 6n,
                        offerScope: "trait",
                        rawOrder: { criteria: { traits: [mode] } },
                    },
                ];
                if (hasExactOffer)
                    service.activeOffers.push({
                        id: "own-exact",
                        maker: "0xmaker",
                        price: 3n,
                        protocolAddress: "0xprotocol",
                        expirationTime: future,
                        offerScope: "trait",
                        rawOrder: { criteria: { traits } },
                    });
                const job = makeJob("exact-trait-job", "fixture", {
                    type: BIDDER_TARGET_TYPE.Collection,
                    quantity: 1,
                    traits,
                });
                const bidder = new Bidder(service as any, "0xmaker", 1000, {
                    dryRun: false,
                });
                await bidder.addJob(job);
                await bidder.refreshJob(job.id);
                assert.deepEqual(service.placedAmounts, [7n]);
                assert.deepEqual(
                    service.canceledOrderIds,
                    hasExactOffer ? ["own-exact"] : [],
                );
            }
        }
    });

    it("cancels maker bids when the effective ceiling collapses to zero", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [
            {
                id: "0xmine",
                price: 5n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
            { id: "0xother", price: 4n, maker: "0xother", offerScope: "item" },
        ];
        const makerWethBalanceService = new FakeMakerWethBalanceService(0n);
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            makerWethBalanceService as any,
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            5n,
        );
        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";
        await bidder.addJob(job);

        await (bidder as any).refreshCachedMakerWethBalance();
        await bidder.refreshJob("token-hit");

        assert.deepEqual(biddingService.placedAmounts, []);
        assert.deepEqual(biddingService.canceledOrderIds, ["0xmine"]);
        assert.equal(job.state.activeOrderId, undefined);
        assert.equal(job.state.activeProtocolAddress, undefined);
        assert.equal(job.state.currentPrice, undefined);
    });

    it("clears persisted runtime state when cancelling an unscheduled job declaration", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [
            {
                id: "0xmine",
                price: 5n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
        ];
        const persistedStates: Array<{
            jobRevision: number;
            activeOrderId: string | null;
            activeProtocolAddress: string | null;
            currentPriceWei: string | null;
            bidPosition: TradingBiddingJobRuntimeBidPosition | null;
            bidConstraints: TradingBiddingJobRuntimeConstraint[];
        }> = [];
        const recordedCancellations: Array<{
            jobRevision: number;
            orderId: string;
            priceWei: string | null;
            protocolAddress: string | null;
            makerAddress: string;
            completedAt: string | null;
            cancellationError: string | null;
        }> = [];
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            undefined,
            {
                persistJobRuntimeState: (snapshot) => {
                    persistedStates.push({
                        jobRevision: snapshot.jobRevision,
                        activeOrderId: snapshot.activeOrderId,
                        activeProtocolAddress: snapshot.activeProtocolAddress,
                        currentPriceWei: snapshot.currentPriceWei,
                        bidPosition: snapshot.bidPosition,
                        bidConstraints: snapshot.bidConstraints,
                    });
                },
                recordJobOfferCancellation: (snapshot) => {
                    recordedCancellations.push({
                        jobRevision: snapshot.jobRevision,
                        orderId: snapshot.orderId,
                        priceWei: snapshot.priceWei,
                        protocolAddress: snapshot.protocolAddress,
                        makerAddress: snapshot.makerAddress,
                        completedAt: snapshot.completedAt,
                        cancellationError: snapshot.cancellationError,
                    });
                },
            },
        );
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            5n,
        );
        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";
        job.state.bidPosition =
            TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning;
        job.state.bidConstraints = [
            TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
        ];

        const cancelled = await bidder.cancelActiveOffersForJob(job);

        assert.equal(cancelled, 1);
        assert.deepEqual(biddingService.canceledOrderIds, ["0xmine"]);
        assert.equal(job.state.activeOrderId, undefined);
        assert.equal(job.state.activeProtocolAddress, undefined);
        assert.equal(job.state.currentPrice, undefined);
        assert.deepEqual(persistedStates.at(-1), {
            jobRevision: 1,
            activeOrderId: null,
            activeProtocolAddress: null,
            currentPriceWei: null,
            bidPosition: null,
            bidConstraints: [],
        });
        assert.equal(recordedCancellations.at(0)?.orderId, "0xmine");
        assert.equal(recordedCancellations.at(0)?.jobRevision, 1);
        assert.equal(recordedCancellations.at(0)?.priceWei, "5");
        assert.equal(
            recordedCancellations.at(0)?.protocolAddress,
            "0xprotocol",
        );
        assert.equal(recordedCancellations.at(0)?.completedAt, null);
        const completedCancellation = recordedCancellations.at(-1);
        assert.equal(completedCancellation?.orderId, "0xmine");
        assert.equal(completedCancellation?.makerAddress, "0xmaker");
        assert.ok(completedCancellation?.completedAt);
        assert.equal(completedCancellation?.cancellationError, null);
    });

    it("cancels a tracked active order when scoped active offers omit it", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        biddingService.orderLookupResult = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                price: 5n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });
        const job = makeJob(
            "token-hit",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            5n,
        );
        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";

        const cancelled = await bidder.cancelActiveOffersForJob(job);

        assert.equal(cancelled, 1);
        assert.deepEqual(biddingService.canceledOrderIds, ["0xmine"]);
        assert.deepEqual(biddingService.orderLookups, [
            {
                orderHash: "0xmine",
                protocolAddress: "0xprotocol",
                collectionAddress: "0xcollection",
                tokenId: "123",
                collectionSlug: "terraforms",
            },
        ]);
        assert.equal(job.state.activeOrderId, undefined);
    });

    it("records failed cancellations without clearing tracked runtime state", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [
            {
                id: "0xmine",
                price: 5n,
                maker: "0xmaker",
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
        ];
        biddingService.cancelError = new Error("opensea cancel failed");
        const recordedCancellations: Array<{
            jobRevision: number;
            orderId: string;
            priceWei: string | null;
            completedAt: string | null;
            cancellationError: string | null;
        }> = [];
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            undefined,
            {
                persistJobRuntimeState: () => {},
                recordJobOfferCancellation: (snapshot) => {
                    recordedCancellations.push({
                        jobRevision: snapshot.jobRevision,
                        orderId: snapshot.orderId,
                        priceWei: snapshot.priceWei,
                        completedAt: snapshot.completedAt,
                        cancellationError: snapshot.cancellationError,
                    });
                },
            },
        );
        const job = makeJob(
            "token-cancel-fails",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            5n,
        );
        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";

        await assert.rejects(
            () => bidder.cancelActiveOffersForJob(job),
            /opensea cancel failed/,
        );

        assert.deepEqual(biddingService.canceledOrderIds, []);
        assert.equal(job.state.activeOrderId, "0xmine");
        assert.equal(job.state.activeProtocolAddress, "0xprotocol");
        assert.deepEqual(recordedCancellations, [
            {
                jobRevision: 1,
                orderId: "0xmine",
                priceWei: "5",
                completedAt: null,
                cancellationError: null,
            },
            {
                jobRevision: 1,
                orderId: "0xmine",
                priceWei: "5",
                completedAt: null,
                cancellationError: "opensea cancel failed",
            },
        ]);
    });

    it("treats an already-absent tracked active order as cancelled", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        const recordedCancellations: Array<{
            jobRevision: number;
            orderId: string;
            priceWei: string | null;
            protocolAddress: string | null;
            completedAt: string | null;
            cancellationError: string | null;
        }> = [];
        const bidder = new Bidder(
            biddingService as any,
            "0xmaker",
            1000,
            { dryRun: false },
            undefined,
            undefined,
            {
                persistJobRuntimeState: () => undefined,
                recordJobOfferCancellation: (snapshot) => {
                    recordedCancellations.push({
                        jobRevision: snapshot.jobRevision,
                        orderId: snapshot.orderId,
                        priceWei: snapshot.priceWei,
                        protocolAddress: snapshot.protocolAddress,
                        completedAt: snapshot.completedAt,
                        cancellationError: snapshot.cancellationError,
                    });
                },
            },
        );
        const job = makeJob(
            "token-missing",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            5n,
        );
        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";
        job.state.currentPrice = 5n;

        const cancelled = await bidder.cancelActiveOffersForJob(job);

        assert.equal(cancelled, 0);
        assert.deepEqual(biddingService.canceledOrderIds, []);
        assert.equal(job.state.activeOrderId, undefined);
        assert.equal(job.state.activeProtocolAddress, undefined);
        assert.deepEqual(recordedCancellations, [
            {
                jobRevision: 1,
                orderId: "0xmine",
                priceWei: "5",
                protocolAddress: "0xprotocol",
                completedAt: recordedCancellations[0]?.completedAt ?? null,
                cancellationError: null,
            },
        ]);
        assert.ok(recordedCancellations[0]?.completedAt);
    });

    it("keeps tracked active order retryable when recovery is inconclusive", async () => {
        const biddingService = new FakeBiddingService();
        biddingService.activeOffers = [];
        biddingService.orderLookupResult = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
            reason: BIDDING_ORDER_RECOVERY_REASON.DirectLookupFailed,
        };
        const bidder = new Bidder(biddingService as any, "0xmaker", 1000, {
            dryRun: false,
        });
        const job = makeJob(
            "token-inconclusive",
            "terraforms",
            { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            5n,
        );
        job.state.activeOrderId = "0xmine";
        job.state.activeProtocolAddress = "0xprotocol";
        job.state.currentPrice = 5n;

        await assert.rejects(
            () => bidder.cancelActiveOffersForJob(job),
            /Unable to prove tracked active order status/,
        );

        assert.deepEqual(biddingService.canceledOrderIds, []);
        assert.equal(job.state.activeOrderId, "0xmine");
        assert.equal(job.state.activeProtocolAddress, "0xprotocol");
    });

    it("refreshes only token jobs whose cached metadata matches every trait criterion", async () => {
        const tokenMetadataRepository = new FakeTokenMetadataRepository({
            "terraforms:123": [
                { type: "Biome", value: "53" },
                { type: "Chroma", value: "Flow" },
            ],
            "terraforms:456": [{ type: "Biome", value: "53" }],
            "terraforms:999": [
                { type: "Biome", value: "53" },
                { type: "Chroma", value: "Flow" },
            ],
        });
        const bidder = new Bidder(
            new FakeBiddingService() as any,
            "0xmaker",
            1000,
            { dryRun: true },
            tokenMetadataRepository,
        );
        const refreshedJobIds: string[] = [];

        await bidder.addJob(
            makeJob(
                "token-hit",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                5n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-metadata-miss",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "456" },
                5n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-no-metadata",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "789" },
                5n,
            ),
        );
        await bidder.addJob(
            makeJob(
                "token-price-skip",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "999" },
                7n,
            ),
        );

        bidder.refreshJob = async (jobId: string) => {
            refreshedJobIds.push(jobId);
        };

        await bidder.refreshMatchingJobs(
            makeEvent(Type.TraitOffer, Scope.Trait, "terraforms", "", 6n, [
                { type: "Biome", value: "53" },
                { type: "Chroma", value: "Flow" },
            ]),
        );

        assert.deepEqual(refreshedJobIds, ["token-hit"]);
    });

    describe("OpenSea Dec 2026 item outbid, dead-zone draw, anti-bait hold, and cooldown-safe renewal", () => {
        it("respects configured delta over collection/trait offers when no competitor item offer exists", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 13920;
            service.activeOffers = [
                {
                    id: "0xcollection-bid",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "collection",
                },
            ];
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
            });
            const job = makeJob(
                "token-over-collection",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJob(job.id);

            assert.deepEqual(service.placedAmounts, [parseEther("1.33")]);
            assert.equal(
                job.state.bidPosition,
                TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Winning,
            );
            assert.deepEqual(job.state.bidConstraints, []);
        });

        it("clamps dead-zone ceiling cases to legal draw at bestCompetitorItemOffer even when floor is inside dead zone", async () => {
            const service = new FakeOpenSeaBiddingService();
            const expirationTime = Math.floor(Date.now() / 1000) + 13920;
            service.placedExpirationTime = expirationTime;
            service.activeOffers = [
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
            });
            const job = makeJob(
                "token-dead-zone",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.33"),
                    ceiling: parseEther("1.33"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJob(job.id);

            assert.deepEqual(service.placedAmounts, [parseEther("1.32")]);
            assert.equal(
                job.state.bidPosition,
                TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw,
            );
            assert.deepEqual(job.state.bidConstraints, [
                TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
            ]);

            // Next scan sees our placed draw offer and maintains capped without churning.
            service.activeOffers = [
                {
                    id: "0xhash",
                    price: parseEther("1.32"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            await bidder.refreshJob(job.id);

            assert.deepEqual(service.placedAmounts, [parseEther("1.32")]);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(
                job.state.bidPosition,
                TRADING_BIDDING_JOB_RUNTIME_BID_POSITION.Draw,
            );
            assert.deepEqual(job.state.bidConstraints, [
                TRADING_BIDDING_JOB_RUNTIME_CONSTRAINT.Ceiling,
            ]);
        });

        it("preserves an existing own item offer already strictly leading bestCompetitorItemOffer without +1% churn", async () => {
            const service = new FakeOpenSeaBiddingService();
            const expirationTime = Math.floor(Date.now() / 1000) + 13920;
            service.activeOffers = [
                {
                    id: "0xmine",
                    price: parseEther("1.33"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
            });
            const job = makeJob(
                "token-existing-lead",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.33"),
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            job.state.activeOrderId = "0xmine";
            await bidder.addJob(job);

            await bidder.refreshJob(job.id);

            assert.deepEqual(service.placedAmounts, []);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.currentPrice, parseEther("1.33"));
        });

        it("holds an active token item bid within cap instead of stepping down to prevent 2h cooldown bait attacks", async () => {
            const service = new FakeOpenSeaBiddingService();
            const expirationTime = Math.floor(Date.now() / 1000) + 13920;
            service.activeOffers = [
                {
                    id: "0xmine",
                    price: parseEther("1.38"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime,
                },
                {
                    id: "0xbait",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const decisions: string[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                undefined,
                makeScanObservability([], {
                    onDecision: ({ decision }) => decisions.push(decision),
                }),
            );
            const job = makeJob(
                "token-anti-bait",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.38"),
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            job.state.activeOrderId = "0xmine";
            await bidder.addJob(job);

            await bidder.refreshJob(job.id);

            assert.deepEqual(decisions, [BIDDER_DECISION.MaintainWinning]);
            assert.deepEqual(service.placedAmounts, []);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.activeOrderId, "0xmine");
            assert.equal(job.state.currentPrice, parseEther("1.38"));
        });

        it("renews expiring ERC-721 item offers without cancelling the expiring twin and preserves it on subsequent scans", async () => {
            const service = new FakeOpenSeaBiddingService();
            const soonExpiry = Math.floor(Date.now() / 1000) + 45;
            const freshExpiry = Math.floor(Date.now() / 1000) + 13920;
            service.placedOrderHash = "0xrenewed";
            service.placedExpirationTime = freshExpiry;
            service.activeOffers = [
                {
                    id: "0xexpiring",
                    price: parseEther("1.38"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime: soonExpiry,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const decisions: string[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                undefined,
                makeScanObservability([], {
                    onDecision: ({ decision }) => decisions.push(decision),
                }),
            );
            const job = makeJob(
                "token-erc721-renew",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.38"),
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            job.state.activeOrderId = "0xexpiring";
            await bidder.addJob(job);

            // Scan 1: places renewed offer at 1.34 and lets 0xexpiring expire naturally (0 cancels).
            await bidder.refreshJob(job.id);
            assert.deepEqual(decisions, [BIDDER_DECISION.Renew]);
            assert.deepEqual(service.placedAmounts, [parseEther("1.34")]);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.activeOrderId, "0xrenewed");

            // Scan 2: while 0xexpiring is still alive (< 2m left), does NOT re-renew or cancel it.
            service.activeOffers = [
                {
                    id: "0xexpiring",
                    price: parseEther("1.38"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime: soonExpiry,
                },
                {
                    id: "0xrenewed",
                    price: parseEther("1.34"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime: freshExpiry,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            await bidder.refreshJob(job.id);
            assert.deepEqual(decisions, [
                BIDDER_DECISION.Renew,
                BIDDER_DECISION.MaintainWinning,
            ]);
            assert.deepEqual(service.placedAmounts, [parseEther("1.34")]);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.activeOrderId, "0xrenewed");

            // Equal-price twin test: tie-breaks by longest expiration so fresh offer stays tracked.
            service.activeOffers = [
                {
                    id: "0xexpiring-equal",
                    price: parseEther("1.34"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime: soonExpiry,
                },
                {
                    id: "0xrenewed",
                    price: parseEther("1.34"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime: freshExpiry,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            await bidder.refreshJob(job.id);
            assert.deepEqual(service.placedAmounts, [parseEther("1.34")]);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.activeOrderId, "0xrenewed");
        });

        it("still cancels immediately on renewal for ERC-1155 and over-cap ERC-721 item offers", async () => {
            const erc1155Service = new FakeOpenSeaBiddingService();
            const soonExpiry = Math.floor(Date.now() / 1000) + 45;
            erc1155Service.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 13920;
            erc1155Service.activeOffers = [
                {
                    id: "0xerc1155-old",
                    price: parseEther("1.34"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc1155",
                    expirationTime: soonExpiry,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const erc1155Bidder = new Bidder(
                erc1155Service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
            );
            const erc1155Job = makeJob(
                "token-erc1155-renew",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.34"),
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await erc1155Bidder.addJob(erc1155Job);
            await erc1155Bidder.refreshJob(erc1155Job.id);
            assert.deepEqual(erc1155Service.canceledOrderIds, [
                "0xerc1155-old",
            ]);

            // Over-ceiling ERC-721 expiring offer must cancel immediately to protect cap.
            const overCapService = new FakeOpenSeaBiddingService();
            overCapService.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 13920;
            overCapService.activeOffers = [
                {
                    id: "0xovercap-erc721",
                    price: parseEther("1.5"),
                    maker: "0xmaker",
                    offerScope: "item",
                    tokenStandard: "erc721",
                    expirationTime: soonExpiry,
                },
                {
                    id: "0xcomp-item",
                    price: parseEther("1.32"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            const overCapBidder = new Bidder(
                overCapService as any,
                "0xmaker",
                60_000,
                { dryRun: false },
            );
            const overCapJob = makeJob(
                "token-overcap-renew",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.5"),
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await overCapBidder.addJob(overCapJob);
            await overCapBidder.refreshJob(overCapJob.id);
            assert.deepEqual(overCapService.canceledOrderIds, [
                "0xovercap-erc721",
            ]);
        });

        it("recovers idempotently by adopting an existing active offer on ORDER_ALREADY_EXISTS", async () => {
            const service = new FakeOpenSeaBiddingService();
            const freshExpiry = Math.floor(Date.now() / 1000) + 13920;
            let reads = 0;
            service.activeOffersImpl = async () => {
                reads += 1;
                if (reads === 1) {
                    return [];
                }
                return [
                    {
                        id: "0xexisting-on-opensea",
                        price: parseEther("1.3"),
                        maker: "0xmaker",
                        protocolAddress: "0xseaport",
                        offerScope: "item",
                        tokenStandard: "erc721",
                        expirationTime: freshExpiry,
                    },
                ];
            };
            const duplicateErr = new Error(
                "Server Error: Order already exists",
            ) as Error & { statusCode?: number; codes?: string[] };
            duplicateErr.statusCode = 400;
            duplicateErr.codes = [OPEN_SEA_ERROR_CODE.OrderAlreadyExists];
            service.placeError = duplicateErr;

            const persisted: BiddingJobRuntimeStateSnapshot[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: (snapshot) => {
                        persisted.push(snapshot);
                    },
                    recordJobOfferCancellation: () => undefined,
                },
            );
            const job = makeJob(
                "token-duplicate",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.4"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJobForCommand(job.id);

            assert.equal(job.state.activeOrderId, "0xexisting-on-opensea");
            assert.equal(job.state.currentPrice, parseEther("1.3"));
            assert.equal(persisted.at(-1)?.lastError, null);
            assert.equal(
                persisted.at(-1)?.activeOrderId,
                "0xexisting-on-opensea",
            );
        });

        it("defers placement via OfferPolicyGate without failing commands or cancelling existing bids and resumes on band escape", async () => {
            const nowMs = Date.now();
            const gate = new OfferPolicyGate({ now: () => nowMs });
            const service = new FakeOpenSeaBiddingService();
            service.placedExpirationTime = Math.floor(nowMs / 1000) + 13920;
            const job = makeJob(
                "token-policy-gate",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.5"),
                    delta: parseEther("0.01"),
                },
            );
            gate.recordOrderCancelled({
                job,
                cancelledPriceWei: parseEther("1.3"),
            });

            const persisted: BiddingJobRuntimeStateSnapshot[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false, offerPolicyGate: gate },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: (snapshot) => {
                        persisted.push(snapshot);
                    },
                    recordJobOfferCancellation: () => undefined,
                },
            );
            await bidder.addJob(job);

            // Command refresh hits repost cooldown near 1.3 ETH -> deferred cleanly without throwing.
            await bidder.refreshJobForCommand(job.id);
            assert.deepEqual(service.placedAmounts, []);
            assert.equal(persisted.at(-1)?.lastError, null);
            assert.equal(
                persisted.at(-1)?.policyDeferral?.reason,
                TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
            );

            // Competitor raises to 1.35 ETH -> desired 1.37 ETH escapes ±1.1% band -> places immediately!
            service.activeOffers = [
                {
                    id: "0xcomp",
                    price: parseEther("1.35"),
                    maker: "0xother",
                    offerScope: "item",
                },
            ];
            await bidder.refreshJob(job.id);
            assert.deepEqual(service.placedAmounts, [parseEther("1.37")]);
            assert.equal(persisted.at(-1)?.policyDeferral, null);
        });

        it("re-evaluates once on BASIC_ITEM_OFFER_MIN_OUTBID_INCREMENT race and succeeds at updated price", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 13920;
            let reads = 0;
            service.activeOffersImpl = async () => {
                reads += 1;
                return [
                    {
                        id: reads === 1 ? "0xcomp-1" : "0xcomp-2",
                        price:
                            reads === 1
                                ? parseEther("1.3")
                                : parseEther("1.35"),
                        maker: "0xother",
                        offerScope: "item",
                    },
                ];
            };
            let placeCalls = 0;
            const origPlace = service.placeOffer.bind(service);
            service.placeOffer = async (j, amount) => {
                placeCalls += 1;
                if (placeCalls === 1) {
                    const err = new Error(
                        "Server Error: outbid increment too small",
                    ) as Error & { statusCode?: number; codes?: string[] };
                    err.statusCode = 400;
                    err.codes = [
                        OPEN_SEA_ERROR_CODE.BasicItemOfferMinOutbidIncrement,
                    ];
                    throw err;
                }
                return await origPlace(j, amount);
            };

            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
            });
            const job = makeJob(
                "token-race",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("1.3"),
                    ceiling: parseEther("1.5"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJobForCommand(job.id);

            assert.equal(reads, 2);
            assert.equal(placeCalls, 2);
            assert.deepEqual(service.placedAmounts, [parseEther("1.37")]);
            assert.equal(job.state.currentPrice, parseEther("1.37"));
        });

        it("gates hot-refresh events inside repost cooldown band and allows immediate refresh on band escape", async () => {
            const service = new FakeOpenSeaBiddingService();
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
            });
            const job = makeJob(
                "token-hot-defer",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.0"),
                {
                    floor: parseEther("1.0"),
                    ceiling: parseEther("2.0"),
                    delta: parseEther("0.01"),
                },
            );
            job.state.policyDeferral = {
                reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                until: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                blockedPriceWei: parseEther("1.05").toString(),
            };
            await bidder.addJob(job);

            const refreshed: string[] = [];
            bidder.refreshJob = async (jobId) => {
                refreshed.push(jobId);
            };

            // Event at 1.04 -> desired 1.05 -> inside cooldown band around 1.05 -> suppressed.
            await bidder.refreshMatchingJobs(
                makeEvent(
                    Type.ItemReceivedBid,
                    Scope.Item,
                    "terraforms",
                    "123",
                    parseEther("1.04"),
                ),
            );
            assert.deepEqual(refreshed, []);

            // Event at 1.10 -> desired 1.11 -> escapes ±1.1% band around 1.05 -> reacts immediately!
            await bidder.refreshMatchingJobs(
                makeEvent(
                    Type.ItemReceivedBid,
                    Scope.Item,
                    "terraforms",
                    "123",
                    parseEther("1.1"),
                ),
            );
            assert.deepEqual(refreshed, ["token-hot-defer"]);
        });

        it("defers < 5m strategy cancels for free offchain retry without failing the pass or repeating before eligibility", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 14_400;
            const placedAt = new Date().toISOString();
            const oldOrder: Order = {
                id: "0xold-recent",
                price: parseEther("1"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                placedAt,
                expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                offerScope: "item",
            };
            const competitorOrder: Order = {
                id: "0xcomp",
                price: parseEther("1.02"),
                maker: "0xcompetitor",
                offerScope: "item",
            };
            service.activeOffers = [oldOrder, competitorOrder];
            const cancelCalls: Array<{
                orderId: string;
                cancelOrigin?: string;
            }> = [];
            service.cancelOffer = async (
                _job: BidderJob,
                order: Order,
                context?: BiddingServiceCancelContext,
            ) => {
                cancelCalls.push({
                    orderId: order.id,
                    cancelOrigin: context?.cancelOrigin,
                });
                const err = new Error(
                    "Server Error: Orders created recently must be cancelled onchain",
                ) as Error & { statusCode?: number; codes?: string[] };
                err.statusCode = 400;
                err.codes = [OPEN_SEA_ERROR_CODE.ValidationError];
                throw err;
            };

            const cancellations: BiddingJobOfferCancellationSnapshot[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: () => undefined,
                    recordJobOfferCancellation: (snapshot) => {
                        cancellations.push(snapshot);
                    },
                },
            );
            const job = makeJob(
                "token-strategy-5m",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                undefined,
                {
                    floor: parseEther("0.9"),
                    ceiling: parseEther("2"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJobForCommand(job.id);
            assert.equal(cancelCalls.length, 1);
            assert.equal(
                cancelCalls[0]!.cancelOrigin,
                TRADING_BIDDING_CANCEL_ORIGIN.Strategy,
            );
            assert.ok(job.state.activeOrderId);
            const deferredRecord = cancellations.at(-1);
            assert.equal(
                deferredRecord?.cancelOrigin,
                TRADING_BIDDING_CANCEL_ORIGIN.Strategy,
            );
            assert.equal(deferredRecord?.completedAt, null);
            assert.ok(deferredRecord?.nextRetryAt);

            // Second scan while still inside the 5-minute window skips hammering offchain cancel for the same order.
            service.activeOffers = [
                oldOrder,
                competitorOrder,
                {
                    id: job.state.activeOrderId!,
                    price: job.state.currentPrice!,
                    maker: "0xmaker",
                    protocolAddress: "0xseaport",
                    expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                    offerScope: "item",
                },
            ];
            await bidder.scanOnce();
            assert.equal(cancelCalls.length, 1);
        });

        it("persists onchain tx hash on explicit command cancel and defers cleanly when onchain cancel is opted out", async () => {
            const service = new FakeOpenSeaBiddingService();
            const recentOrder: Order = {
                id: "0xrecent-explicit",
                price: parseEther("1"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                placedAt: new Date().toISOString(),
                expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                offerScope: "item",
            };
            service.activeOffers = [recentOrder];

            const txHash =
                "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
            const recordedOnchain: BiddingJobOfferCancellationSnapshot[] = [];
            service.cancelOffer = async (
                _job: BidderJob,
                _order: Order,
                context?: BiddingServiceCancelContext,
            ): Promise<BiddingCancelOfferResult> => {
                assert.equal(
                    context?.cancelOrigin,
                    TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
                );
                context?.onOnchainTxSubmitted?.(txHash);
                return {
                    method: TRADING_BIDDING_CANCELLATION_METHOD.Onchain,
                    onchainTxHash: txHash,
                };
            };

            const bidderOnchain = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: () => undefined,
                    recordJobOfferCancellation: (snapshot) => {
                        recordedOnchain.push(snapshot);
                    },
                },
            );
            const jobOnchain = makeJob("token-explicit-onchain", "terraforms", {
                type: BIDDER_TARGET_TYPE.Token,
                tokenId: "123",
            });
            jobOnchain.state.activeOrderId = recentOrder.id;
            await bidderOnchain.cancelActiveOffersForCommand(jobOnchain);
            assert.equal(recordedOnchain.length, 3);
            assert.equal(recordedOnchain[1]!.onchainTxHash, txHash);
            assert.equal(recordedOnchain[1]!.completedAt, null);
            assert.equal(
                recordedOnchain[2]!.cancellationMethod,
                TRADING_BIDDING_CANCELLATION_METHOD.Onchain,
            );
            assert.equal(recordedOnchain[2]!.onchainTxHash, txHash);
            assert.ok(recordedOnchain[2]!.completedAt);

            // Opt-out (maxGas=0) records deferred cancellation with nextRetryAt without throwing.
            const recordedDisabled: BiddingJobOfferCancellationSnapshot[] = [];
            service.cancelOffer = async () => {
                const err = new Error("Onchain cancel is disabled") as Error & {
                    code?: string;
                };
                err.code = BIDDING_ONCHAIN_CANCEL_ERROR_CODE.Disabled;
                throw err;
            };
            const bidderDisabled = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: () => undefined,
                    recordJobOfferCancellation: (snapshot) => {
                        recordedDisabled.push(snapshot);
                    },
                },
            );
            const jobDisabled = makeJob(
                "token-explicit-disabled",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            );
            jobDisabled.state.activeOrderId = recentOrder.id;
            await bidderDisabled.cancelActiveOffersForCommand(jobDisabled);
            const finalRow = recordedDisabled.at(-1);
            assert.equal(
                finalRow?.cancelOrigin,
                TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
            );
            assert.equal(finalRow?.completedAt, null);
            assert.ok(finalRow?.nextRetryAt);
        });

        it.each([false, true])(
            "hands gas-capped explicit cancellation to offchain recovery only after saving it (write fails: %s)",
            async (failWrite) => {
                const service = new FakeOpenSeaBiddingService();
                const placedAt = new Date().toISOString();
                const order: Order = {
                    id: "0xrecent-gas-capped",
                    price: parseEther("1"),
                    maker: "0xmaker",
                    protocolAddress: "0xseaport",
                    placedAt,
                    expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                    offerScope: "item",
                };
                service.activeOffers = [order];
                service.cancelError = Object.assign(
                    new Error("Estimated fee exceeds cap"),
                    {
                        code: BIDDING_ONCHAIN_CANCEL_ERROR_CODE.GasCapExceeded,
                    },
                );
                const recorded: BiddingJobOfferCancellationSnapshot[] = [];
                const bidder = new Bidder(
                    service as any,
                    order.maker,
                    60_000,
                    { dryRun: false },
                    undefined,
                    undefined,
                    {
                        persistJobRuntimeState: () => undefined,
                        recordJobOfferCancellation: (snapshot) => {
                            if (failWrite && snapshot.nextRetryAt)
                                throw new Error("retry record write failed");
                            recorded.push(snapshot);
                        },
                    },
                );
                const job = makeJob("gas-capped", "terraforms", {
                    type: BIDDER_TARGET_TYPE.Token,
                    tokenId: "123",
                });
                job.state.activeOrderId = order.id;
                if (failWrite) {
                    await assert.rejects(
                        bidder.cancelActiveOffersForCommand(job),
                    );
                    assert.equal(job.state.activeOrderId, order.id);
                    return;
                }
                await bidder.cancelActiveOffersForCommand(job);
                assert.equal(recorded.length, 2);
                const deferred = recorded.at(-1)!;
                assert.equal(deferred.orderId, order.id);
                assert.equal(deferred.completedAt, null);
                assert.equal(deferred.onchainTxHash, null);
                assert.equal(
                    deferred.cancellationError,
                    service.cancelError.message,
                );
                assert.equal(
                    deferred.nextRetryAt,
                    computeOffchainCancelEligibleAtIso(placedAt),
                );
            },
        );

        it("preserves tracked activeOrderPlacedAt on deferred strategy cancellations after AdjustUp replaces an order", async () => {
            const service = new FakeOpenSeaBiddingService();
            const oldPlacedAtMs = Date.now() - 2 * 60 * 1000;
            const oldPlacedAt = new Date(oldPlacedAtMs).toISOString();
            service.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 14_400;
            // Market response omits placedAt (matching OpenSea offers without created_date).
            service.activeOffers = [
                {
                    id: "0xold-order-no-placed-at",
                    price: parseEther("0.0007"),
                    maker: "0xmaker",
                    protocolAddress: "0xseaport",
                    expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                    offerScope: "item",
                },
            ];
            service.cancelOffer = async () => {
                throw new Error(
                    "Server Error: Orders created recently must be cancelled onchain",
                );
            };
            const recorded: BiddingJobOfferCancellationSnapshot[] = [];
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: () => undefined,
                    recordJobOfferCancellation: (snapshot) => {
                        recorded.push(snapshot);
                    },
                },
            );
            const job = makeJob(
                "token-adjust-up-preserve-placed-at",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "28689" },
            );
            job.config.floor = parseEther("0.0009");
            job.config.ceiling = parseEther("0.001");
            job.state.activeOrderId = "0xold-order-no-placed-at";
            job.state.activeOrderPlacedAt = oldPlacedAt;
            job.state.currentPrice = parseEther("0.0007");
            await bidder.addJob(job);

            await bidder.scanOnce();

            const deferred = recorded.at(-1);
            assert.equal(deferred?.orderId, "0xold-order-no-placed-at");
            assert.equal(deferred?.placedAt, oldPlacedAt);
            assert.ok(deferred?.nextRetryAt);
            const expectedRetryMs = oldPlacedAtMs + 5 * 60 * 1000 + 15_000;
            assert.equal(Date.parse(deferred!.nextRetryAt!), expectedRetryMs);
        });

        it("does not record a local 2h repost cooldown when AdjustUp cancels an old lower offer under a higher live bid", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.placedExpirationTime =
                Math.floor(Date.now() / 1000) + 14_400;
            service.activeOffers = [
                {
                    id: "0xold-lower",
                    price: parseEther("1.0"),
                    maker: "0xmaker",
                    protocolAddress: "0xseaport",
                    expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                    offerScope: "item",
                },
                {
                    id: "0xcomp",
                    price: parseEther("1.05"),
                    maker: "0xcompetitor",
                    offerScope: "item",
                },
            ];
            const gate = new OfferPolicyGate();
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
                offerPolicyGate: gate,
            });
            const job = makeJob(
                "token-adjust-up-no-cooldown",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("1.0"),
                {
                    floor: parseEther("0.9"),
                    ceiling: parseEther("2.0"),
                    delta: parseEther("0.01"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJobForCommand(job.id);

            // Placed higher offer first (>= 1.05 + 1% = 1.07 ETH) and cancelled 0xold-lower at 1.0 ETH.
            assert.equal(service.placedAmounts.length, 1);
            assert.deepEqual(service.canceledOrderIds, ["0xold-lower"]);

            // Local gate must NOT block 1.0 ETH because the cancel happened under a strictly higher live bid.
            assert.equal(
                gate.checkPlacement({
                    job,
                    desiredPriceWei: parseEther("1.0"),
                }).allowed,
                true,
            );
        });

        it("holds an already-winning own item offer instead of self-outbidding when a competitor bids below it", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.activeOffers = [
                {
                    id: "0xmy-winning",
                    price: parseEther("0.503"),
                    maker: "0xmaker",
                    protocolAddress: "0xseaport",
                    expirationTime: Math.floor(Date.now() / 1000) + 14_400,
                    offerScope: "item",
                },
                {
                    id: "0xcomp-lower",
                    price: parseEther("0.5"),
                    maker: "0xcompetitor",
                    offerScope: "item",
                },
            ];
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
            });
            const job = makeJob(
                "token-no-self-outbid",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
                parseEther("0.503"),
                {
                    floor: parseEther("0.4"),
                    ceiling: parseEther("0.55"),
                    delta: parseEther("0.001"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJobForCommand(job.id);

            assert.deepEqual(service.placedAmounts, []);
            assert.deepEqual(service.canceledOrderIds, []);
            assert.equal(job.state.activeOrderId, "0xmy-winning");
            assert.equal(job.state.currentPrice, parseEther("0.503"));
        });

        it("does not treat a token bid beating only a trait offer as a Dec 11 collection-offer first-bid exemption", async () => {
            const service = new FakeOpenSeaBiddingService();
            service.activeOffers = [
                {
                    id: "0xtrait-comp",
                    price: parseEther("0.0006"),
                    maker: "0xcompetitor",
                    offerScope: "trait",
                },
            ];
            // Standard itemHourlyLimit=1 proves whether the placement consumed the standard bucket.
            const gate = new OfferPolicyGate({
                itemHourlyLimit: 1,
                itemDailyLimit: 5,
            });
            const bidder = new Bidder(service as any, "0xmaker", 60_000, {
                dryRun: false,
                offerPolicyGate: gate,
            });
            const job = makeJob(
                "token-trait-not-exempt",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "42934" },
                undefined,
                {
                    floor: parseEther("0.0007"),
                    ceiling: parseEther("0.0008"),
                    delta: parseEther("0.0001"),
                },
            );
            await bidder.addJob(job);

            await bidder.refreshJobForCommand(job.id);

            assert.deepEqual(service.placedAmounts, [parseEther("0.0007")]);
            // Because trait-only competition is NOT Dec 11 exempt, the single standard hourly slot is now used.
            const nextStandardCheck = gate.checkPlacement({
                job: makeJob(
                    "token-other",
                    "terraforms",
                    { type: BIDDER_TARGET_TYPE.Token, tokenId: "99999" },
                    undefined,
                ),
                desiredPriceWei: parseEther("0.001"),
            });
            assert.equal(nextStandardCheck.allowed, false);
        });

        it("never re-adopts a retiring deferred-cancel order on Up->Down or Down->Up spec reversals inside 5m", async () => {
            const service = new FakeOpenSeaBiddingService();
            const nowMs = Date.now();
            const placedAt = new Date(nowMs - 30_000).toISOString();
            const expTime = Math.floor(nowMs / 1000) + 14_400;
            service.placedExpirationTime = expTime;

            const order0007: Order = {
                id: "0x0007-original",
                price: parseEther("0.0007"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                placedAt,
                expirationTime: expTime,
                offerScope: "item",
            };
            service.activeOffers = [order0007];
            let placedSeq = 0;
            service.placeOffer = async (_job, amount) => {
                placedSeq += 1;
                service.placedAmounts.push(amount);
                return {
                    orderHash: `0xplaced-${placedSeq}`,
                    protocolAddress: "0xseaport",
                    placedAt: new Date().toISOString(),
                    expirationTime: expTime,
                };
            };
            const retiredIds = new Set<string>();
            service.cancelOffer = async () => {
                const err = new Error(
                    "Server Error: Orders created recently must be cancelled onchain",
                ) as Error & { statusCode?: number; codes?: string[] };
                err.statusCode = 400;
                err.codes = [OPEN_SEA_ERROR_CODE.ValidationError];
                throw err;
            };

            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: () => undefined,
                    recordJobOfferCancellation: (snapshot) => {
                        retiredIds.add(snapshot.orderId);
                    },
                    listRetiredOfferOrderIds: (orderIds) =>
                        new Set(orderIds.filter((id) => retiredIds.has(id))),
                },
            );
            const job = makeJob(
                "token-reverse-up-down",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "28689" },
                undefined,
                {
                    floor: parseEther("0.0009"),
                    ceiling: parseEther("0.001"),
                    delta: parseEther("0.0001"),
                },
            );
            job.state.activeOrderId = order0007.id;
            job.state.activeOrderPlacedAt = placedAt;
            job.state.currentPrice = order0007.price;
            await bidder.addJob(job);

            // Step 1: Up to 0.0009 -> places 0.0009 and retires 0x0007-original into deferred cancel.
            await bidder.refreshJobForCommand(job.id);
            const order0009Id = job.state.activeOrderId!;
            assert.notEqual(order0009Id, order0007.id);
            assert.ok(retiredIds.has(order0007.id));

            // Both 0.0007 (retiring) and 0.0009 (active) remain visible on OpenSea during the 5m window.
            const order0009: Order = {
                id: order0009Id,
                price: parseEther("0.0009"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                placedAt: job.state.activeOrderPlacedAt,
                expirationTime: expTime,
                offerScope: "item",
            };
            service.activeOffers = [order0009, order0007];

            // Step 2: Reverse back down to 0.0007 ceiling/floor -> must NOT re-adopt retiring 0x0007-original.
            job.config.floor = parseEther("0.0007");
            job.config.ceiling = parseEther("0.0007");
            await bidder.refreshJobForCommand(job.id);
            const freshOrder0007Id = job.state.activeOrderId!;
            assert.notEqual(freshOrder0007Id, order0007.id);
            assert.notEqual(freshOrder0007Id, order0009Id);
            assert.ok(retiredIds.has(order0009Id));
            assert.equal(job.state.currentPrice, parseEther("0.0007"));

            // Step 3: Reverse back UP to floor 0.0008 / ceiling 0.0012 -> must NOT re-adopt retiring 0x0009 via AntiBaitHold.
            const freshOrder0007: Order = {
                id: freshOrder0007Id,
                price: parseEther("0.0007"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                placedAt: job.state.activeOrderPlacedAt,
                expirationTime: expTime,
                offerScope: "item",
            };
            service.activeOffers = [order0009, order0007, freshOrder0007];
            job.config.floor = parseEther("0.0008");
            job.config.ceiling = parseEther("0.0012");
            await bidder.refreshJobForCommand(job.id);
            assert.notEqual(job.state.activeOrderId, order0009Id);
            assert.equal(job.state.currentPrice, parseEther("0.0008"));

            // Explicit Pause/Archive command STILL cancels every live maker offer (including retiring ones).
            const latestOrder: Order = {
                id: job.state.activeOrderId!,
                price: parseEther("0.0008"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                placedAt: job.state.activeOrderPlacedAt,
                expirationTime: expTime,
                offerScope: "item",
            };
            service.activeOffers = [
                order0009,
                latestOrder,
                order0007,
                freshOrder0007,
            ];
            const explicitCancelledIds: string[] = [];
            service.cancelOffer = async (_job, order, ctx) => {
                assert.equal(
                    ctx?.cancelOrigin,
                    TRADING_BIDDING_CANCEL_ORIGIN.ExplicitCommand,
                );
                explicitCancelledIds.push(order.id);
            };
            await bidder.cancelActiveOffersForCommand(job);
            assert.deepEqual(
                explicitCancelledIds.sort(),
                [
                    order0007.id,
                    order0009.id,
                    freshOrder0007.id,
                    latestOrder.id,
                ].sort(),
            );
        });

        it("honors durable retired order IDs across restarts and blocks ORDER_ALREADY_EXISTS resurrection", async () => {
            const service = new FakeOpenSeaBiddingService();
            const expTime = Math.floor(Date.now() / 1000) + 14_400;
            const retiredOrder: Order = {
                id: "0xretired-before-restart",
                price: parseEther("0.001"),
                maker: "0xmaker",
                protocolAddress: "0xseaport",
                expirationTime: expTime,
                offerScope: "item",
            };
            service.activeOffers = [retiredOrder];
            let placeAttempts = 0;
            service.placeOffer = async () => {
                placeAttempts += 1;
                const err = new Error("Order already exists") as Error & {
                    statusCode?: number;
                    codes?: string[];
                };
                err.statusCode = 400;
                err.codes = [OPEN_SEA_ERROR_CODE.OrderAlreadyExists];
                throw err;
            };

            // Fresh Bidder with empty in-memory state; retirement comes solely from runtimeStatePort.
            const bidder = new Bidder(
                service as any,
                "0xmaker",
                60_000,
                { dryRun: false },
                undefined,
                undefined,
                {
                    persistJobRuntimeState: () => undefined,
                    recordJobOfferCancellation: () => undefined,
                    listRetiredOfferOrderIds: (orderIds) =>
                        new Set(
                            orderIds.filter((id) => id === retiredOrder.id),
                        ),
                },
            );
            const job = makeJob(
                "token-restart-retired",
                "terraforms",
                { type: BIDDER_TARGET_TYPE.Token, tokenId: "42934" },
                undefined,
                {
                    floor: parseEther("0.001"),
                    ceiling: parseEther("0.001"),
                    delta: parseEther("0.0001"),
                },
            );
            job.state.activeOrderId = retiredOrder.id;
            job.state.currentPrice = retiredOrder.price;
            await bidder.addJob(job);

            await assert.rejects(() => bidder.refreshJobForCommand(job.id));
            assert.equal(placeAttempts, 1);
            // Must NOT have resurrected the retired order into activeOrderId.
            assert.equal(job.state.activeOrderId, undefined);
        });
    });
});
