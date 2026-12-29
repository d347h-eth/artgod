import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { OPEN_SEA_ERROR_CODE } from "@artgod/shared/trading/open-sea-error-codes";
import {
    TRADING_BIDDING_CANCEL_ORIGIN,
    TRADING_JOB_TARGET_KIND,
} from "@artgod/shared/types";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../../domain/market/strategy/job.js";
import {
    BIDDING_ORDER_RECOVERY_REASON,
    BIDDING_ORDER_RECOVERY_STATUS,
    type BiddingOrderRecoveryResult,
    type BiddingService,
    type BiddingServiceCancelContext,
    type Order,
} from "./bidding-service.js";
import {
    FailedOfferCancellationReconciler,
    UNSETTLED_TERMINAL_CANCELLATION_ERROR,
    type CompletedOfferCancellation,
    type FailedOfferCancellationPolicyPort,
    type RecoverableOfferCancellationRecord,
    type FailedOfferCancellationRepositoryPort,
    type SettledCancellationPolicyContext,
} from "./failed-offer-cancellation-reconciler.js";
import { OfferPolicyGate } from "./offer-policy-gate.js";

const FAILED_CANCELLATION_RECORD = {
    jobId: "job-token",
    orderId: "0xmine",
    protocolAddress: "0xprotocol",
    placedAt: "2026-05-17T00:00:00Z",
    expirationTimeMs: 1,
    collectionAddress: "0xcollection",
    collectionSlug: "terraforms",
    tokenId: "123",
    cancellationError: "OpenSea unavailable",
    terminalCommandError: null,
    hasTerminalCommand: false,
} satisfies RecoverableOfferCancellationRecord;

class FakeFailedCancellationRepository implements FailedOfferCancellationRepositoryPort {
    completed: CompletedOfferCancellation[] = [];
    listCalls = 0;
    listGate: Promise<void> | undefined;

    constructor(
        private readonly records: RecoverableOfferCancellationRecord[],
    ) {}

    async listRecoverableOfferCancellations(params: {
        chainId: number;
        limit: number;
        retryCutoff: string;
    }): Promise<RecoverableOfferCancellationRecord[]> {
        this.listCalls += 1;
        if (this.listGate) await this.listGate;
        assert.equal(params.chainId, 1);
        assert.ok(params.retryCutoff);
        return this.records.slice(0, params.limit);
    }

    markOfferCancellationCompleted(
        cancellation: CompletedOfferCancellation,
    ): void {
        this.completed.push(cancellation);
    }

    markOfferCancellationFailed(_failure: {
        jobId: string;
        orderId: string;
        cancellationError: string;
    }): void {
        throw new Error("unused");
    }
}

class FakeBiddingService implements BiddingService {
    roundOfferPriceDown(): bigint {
        throw new Error("unused");
    }

    roundOfferPriceUp(): bigint {
        throw new Error("unused");
    }

    computeMinItemOutbidPrice(): bigint {
        throw new Error("unused");
    }

    lookups: RecoverableOfferCancellationRecord[] = [];
    result: BiddingOrderRecoveryResult = {
        status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
    };
    error: Error | null = null;
    cancelError: Error | null = null;
    cancelledOrders: Order[] = [];
    cancelContexts: Array<BiddingServiceCancelContext | undefined> = [];
    lookupGate: Promise<void> | undefined;

    async getActiveOffers(): Promise<Order[]> {
        return [];
    }

    async getActiveTokenOfferByMaker(): Promise<Order | null> {
        return null;
    }

    async getOrder(
        orderHash: string,
        protocolAddress?: string,
        collectionAddress?: string,
        tokenId?: string,
        collectionSlug?: string,
    ): Promise<BiddingOrderRecoveryResult> {
        this.lookups.push({
            jobId: FAILED_CANCELLATION_RECORD.jobId,
            orderId: orderHash,
            protocolAddress: protocolAddress ?? null,
            placedAt: FAILED_CANCELLATION_RECORD.placedAt,
            expirationTimeMs: FAILED_CANCELLATION_RECORD.expirationTimeMs,
            collectionAddress: collectionAddress ?? "",
            collectionSlug: collectionSlug ?? "",
            tokenId: tokenId ?? null,
            cancellationError: FAILED_CANCELLATION_RECORD.cancellationError,
            terminalCommandError:
                FAILED_CANCELLATION_RECORD.terminalCommandError,
            hasTerminalCommand: FAILED_CANCELLATION_RECORD.hasTerminalCommand,
        });
        if (this.lookupGate) await this.lookupGate;
        if (this.error) {
            throw this.error;
        }
        return this.result;
    }

    async placeOffer(): Promise<{
        orderHash: string;
        protocolAddress: string;
        placedAt: string;
        expirationTime?: number;
    }> {
        throw new Error("unused");
    }

    async cancelOffer(): Promise<void> {
        throw new Error("unused");
    }

    async cancelRecoveredOrder(
        order: Order,
        context?: BiddingServiceCancelContext,
    ): Promise<void> {
        this.cancelledOrders.push(order);
        this.cancelContexts.push(context);
        if (this.cancelError) {
            throw this.cancelError;
        }
    }
}

function createReconciler(
    repository: FailedOfferCancellationRepositoryPort,
    biddingService: BiddingService,
    dryRun: boolean,
    policyPort?: FailedOfferCancellationPolicyPort,
): FailedOfferCancellationReconciler {
    return new FailedOfferCancellationReconciler(
        repository,
        biddingService,
        {
            chainId: 1,
            batchSize: 10,
            cancellationRetryMs: 300_000,
            dryRun,
        },
        policyPort,
    );
}

describe("FailedOfferCancellationReconciler", () => {
    it("does not read a batch after admission closes", async () => {
        const repository = new FakeFailedCancellationRepository([
            FAILED_CANCELLATION_RECORD,
        ]);
        const biddingService = new FakeBiddingService();
        const reconciler = createReconciler(repository, biddingService, false);

        reconciler.closeAdmission();

        assert.equal(await reconciler.reconcileFailedCancellations(), 0);
        assert.equal(repository.listCalls, 0);
        assert.deepEqual(biddingService.lookups, []);
    });

    it("does not admit records from a batch read that settles after Stop", async () => {
        const repository = new FakeFailedCancellationRepository([
            FAILED_CANCELLATION_RECORD,
        ]);
        let releaseBatch!: () => void;
        repository.listGate = new Promise<void>((resolve) => {
            releaseBatch = resolve;
        });
        const biddingService = new FakeBiddingService();
        const reconciler = createReconciler(repository, biddingService, false);

        const reconciliation = reconciler.reconcileFailedCancellations();
        assert.equal(repository.listCalls, 1);
        reconciler.closeAdmission();
        releaseBatch();

        assert.equal(await reconciliation, 0);
        assert.deepEqual(biddingService.lookups, []);
        assert.deepEqual(repository.completed, []);
    });

    it("settles the admitted record but does not admit the next record after Stop", async () => {
        const firstRecord = {
            ...FAILED_CANCELLATION_RECORD,
            expirationTimeMs: Date.now() + 60_000,
        };
        const repository = new FakeFailedCancellationRepository([
            firstRecord,
            { ...firstRecord, orderId: "0xnext" },
        ]);
        const biddingService = new FakeBiddingService();
        const order: Order = {
            id: firstRecord.orderId,
            maker: "0xmaker",
            price: 1n,
            protocolAddress: "0xprotocol",
        };
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order,
        };
        let releaseLookup!: () => void;
        biddingService.lookupGate = new Promise<void>((resolve) => {
            releaseLookup = resolve;
        });
        const reconciler = createReconciler(repository, biddingService, false);

        const reconciliation = reconciler.reconcileFailedCancellations();
        await Promise.resolve();
        assert.equal(biddingService.lookups.length, 1);
        reconciler.closeAdmission();
        releaseLookup();

        assert.equal(await reconciliation, 1);
        assert.deepEqual(
            biddingService.cancelledOrders.map((cancelled) => cancelled.id),
            [order.id],
        );
        assert.deepEqual(
            biddingService.lookups.map((record) => record.orderId),
            [firstRecord.orderId],
        );
        assert.deepEqual(
            repository.completed.map((record) => record.orderId),
            [firstRecord.orderId],
        );
        assert.equal(await reconciler.reconcileFailedCancellations(), 0);
        assert.equal(repository.listCalls, 1);
    });

    it("marks failed cancellation completed when OpenSea proves the order is gone", async () => {
        const repository = new FakeFailedCancellationRepository([
            FAILED_CANCELLATION_RECORD,
        ]);
        const biddingService = new FakeBiddingService();
        const reconciler = createReconciler(repository, biddingService, true);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 1);
        assert.equal(repository.completed.length, 1);
        assert.equal(repository.completed[0]?.jobId, "job-token");
        assert.equal(repository.completed[0]?.orderId, "0xmine");
        assert.ok(repository.completed[0]?.completedAt);
        assert.deepEqual(biddingService.lookups, [FAILED_CANCELLATION_RECORD]);
        assert.deepEqual(biddingService.cancelledOrders, []);
    });

    it("leaves expired failed cancellation open when OpenSea still shows an active order", async () => {
        const repository = new FakeFailedCancellationRepository([
            FAILED_CANCELLATION_RECORD,
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1n,
                offerScope: "item",
            },
        };
        const reconciler = createReconciler(repository, biddingService, false);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.deepEqual(repository.completed, []);
        assert.deepEqual(biddingService.cancelledOrders, []);
    });

    it("keeps an active unexpired cancellation unresolved in dry-run after lookup", async () => {
        const repository = new FakeFailedCancellationRepository([
            {
                ...FAILED_CANCELLATION_RECORD,
                expirationTimeMs: Date.now() + 60_000,
            },
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1n,
                protocolAddress: "0xprotocol",
            },
        };
        const reconciler = createReconciler(repository, biddingService, true);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.equal(biddingService.lookups.length, 1);
        assert.equal(biddingService.lookups[0]?.orderId, "0xmine");
        assert.deepEqual(biddingService.cancelledOrders, []);
        assert.deepEqual(repository.completed, []);
    });

    it("retries active failed cancellation before the stored expiration threshold", async () => {
        const repository = new FakeFailedCancellationRepository([
            {
                ...FAILED_CANCELLATION_RECORD,
                expirationTimeMs: Date.now() + 60_000,
            },
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1n,
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
        };
        const reconciler = createReconciler(repository, biddingService, false);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 1);
        assert.equal(repository.completed.length, 1);
        assert.equal(repository.completed[0]?.orderId, "0xmine");
        assert.equal(biddingService.cancelledOrders.length, 1);
        assert.equal(
            biddingService.cancelledOrders[0]?.protocolAddress,
            "0xprotocol",
        );
    });

    it("keeps failed cancellation visible when slow cancellation retry fails", async () => {
        const restoredFailures: Array<{
            jobId: string;
            orderId: string;
            cancellationError: string;
        }> = [];
        const repository = new (class extends FakeFailedCancellationRepository {
            override markOfferCancellationFailed(failure: {
                jobId: string;
                orderId: string;
                cancellationError: string;
            }): void {
                restoredFailures.push(failure);
            }
        })([
            {
                ...FAILED_CANCELLATION_RECORD,
                expirationTimeMs: Date.now() + 60_000,
            },
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1n,
                protocolAddress: "0xprotocol",
                offerScope: "item",
            },
        };
        biddingService.cancelError = new Error("OpenSea cancel failed");
        const reconciler = createReconciler(repository, biddingService, false);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.equal(biddingService.cancelledOrders.length, 1);
        assert.deepEqual(restoredFailures, [
            {
                jobId: "job-token",
                orderId: "0xmine",
                cancellationError: "OpenSea cancel failed",
            },
        ]);
    });

    it("restores terminal command failure when an unresolved cancellation has no error", async () => {
        const restoredFailures: Array<{
            jobId: string;
            orderId: string;
            cancellationError: string;
        }> = [];
        const repository = new (class extends FakeFailedCancellationRepository {
            override markOfferCancellationFailed(failure: {
                jobId: string;
                orderId: string;
                cancellationError: string;
            }): void {
                restoredFailures.push(failure);
            }
        })([
            {
                ...FAILED_CANCELLATION_RECORD,
                cancellationError: null,
                terminalCommandError: "Unable to confirm tracked active offer",
                hasTerminalCommand: true,
            },
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1n,
                offerScope: "item",
            },
        };
        const reconciler = createReconciler(repository, biddingService, true);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.deepEqual(restoredFailures, [
            {
                jobId: "job-token",
                orderId: "0xmine",
                cancellationError: "Unable to confirm tracked active offer",
            },
        ]);
    });

    it("restores a generic failure when a terminal command left the cancellation unsettled", async () => {
        const restoredFailures: Array<{
            jobId: string;
            orderId: string;
            cancellationError: string;
        }> = [];
        const repository = new (class extends FakeFailedCancellationRepository {
            override markOfferCancellationFailed(failure: {
                jobId: string;
                orderId: string;
                cancellationError: string;
            }): void {
                restoredFailures.push(failure);
            }
        })([
            {
                ...FAILED_CANCELLATION_RECORD,
                cancellationError: null,
                terminalCommandError: null,
                hasTerminalCommand: true,
            },
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
            reason: BIDDING_ORDER_RECOVERY_REASON.DirectLookupFailed,
        };
        const reconciler = createReconciler(repository, biddingService, true);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.deepEqual(restoredFailures, [
            {
                jobId: "job-token",
                orderId: "0xmine",
                cancellationError: UNSETTLED_TERMINAL_CANCELLATION_ERROR,
            },
        ]);
    });

    it("leaves failed cancellation open when OpenSea recovery is inconclusive", async () => {
        const repository = new FakeFailedCancellationRepository([
            FAILED_CANCELLATION_RECORD,
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Inconclusive,
            reason: BIDDING_ORDER_RECOVERY_REASON.DirectLookupFailed,
        };
        const reconciler = createReconciler(repository, biddingService, true);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.deepEqual(repository.completed, []);
    });

    it("continues after one failed lookup and completes later proven-absent rows", async () => {
        const records = [
            { ...FAILED_CANCELLATION_RECORD, orderId: "0xfirst" },
            { ...FAILED_CANCELLATION_RECORD, orderId: "0xsecond" },
        ];
        const repository = new FakeFailedCancellationRepository(records);
        const biddingService = new FakeBiddingService();
        let callCount = 0;
        biddingService.getOrder = async () => {
            callCount += 1;
            if (callCount === 1) {
                throw new Error("OpenSea unavailable");
            }
            return {
                status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
            };
        };
        const reconciler = createReconciler(repository, biddingService, true);

        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 1);
        assert.deepEqual(
            repository.completed.map((item) => item.orderId),
            ["0xsecond"],
        );
    });

    it("always retries background cancellations offchain (strategy origin) and schedules nextRetryAt on 5m window error", async () => {
        const failedUpdates: Array<{
            jobId: string;
            orderId: string;
            cancellationError: string;
            nextRetryAt?: string | null;
        }> = [];
        const repository = new (class extends FakeFailedCancellationRepository {
            override markOfferCancellationFailed(failure: {
                jobId: string;
                orderId: string;
                cancellationError: string;
                nextRetryAt?: string | null;
            }): void {
                failedUpdates.push(failure);
            }
        })([
            {
                ...FAILED_CANCELLATION_RECORD,
                placedAt: new Date().toISOString(),
                expirationTimeMs: Date.now() + 600_000,
            },
        ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1n,
                protocolAddress: "0xprotocol",
                placedAt: new Date().toISOString(),
            },
        };
        const err = new Error(
            "Server Error: Orders created recently must be cancelled onchain",
        ) as Error & { statusCode?: number; codes?: string[] };
        err.statusCode = 400;
        err.codes = [OPEN_SEA_ERROR_CODE.ValidationError];
        biddingService.cancelError = err;

        const reconciler = createReconciler(repository, biddingService, false);
        const completedCount = await reconciler.reconcileFailedCancellations();

        assert.equal(completedCount, 0);
        assert.equal(
            biddingService.cancelContexts[0]?.cancelOrigin,
            TRADING_BIDDING_CANCEL_ORIGIN.Strategy,
        );
        assert.equal(failedUpdates.length, 1);
        assert.ok(failedUpdates[0]!.nextRetryAt);
    });

    it("notifies OfferPolicyGate when settling a deferred downward cancel, skips cooldown when superseded, and ignores natural expiry", async () => {
        const nowMs = Date.now();
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const tokenJob: BidderJob = {
            id: "job-token",
            revision: 1,
            network: "eth",
            tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
            collectionId: 1,
            collectionAddress: "0xcollection",
            collectionSlug: "terraforms",
            target: { type: BIDDER_TARGET_TYPE.Token, tokenId: "123" },
            config: {
                floor: 1_000_000_000_000_000n,
                ceiling: 2_000_000_000_000_000n,
                delta: 100_000_000_000_000n,
            },
            state: {},
        };

        const policyPort: FailedOfferCancellationPolicyPort = {
            recordSettledOfferCancellation: (event) => {
                gate.recordTargetOrderCancelled(event);
            },
        };

        // 1. Superseded by a strictly higher live offer -> NO 2h repost cooldown recorded.
        const supersededRepo =
            new (class extends FakeFailedCancellationRepository {
                resolveSettledCancellationPolicyContext(): SettledCancellationPolicyContext {
                    return {
                        targetKind: TRADING_JOB_TARGET_KIND.Token,
                        hasStrictlyHigherLiveOwnOffer: true,
                    };
                }
            })([
                {
                    ...FAILED_CANCELLATION_RECORD,
                    expirationTimeMs: nowMs + 600_000,
                },
            ]);
        const biddingService = new FakeBiddingService();
        biddingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.Active,
            order: {
                id: "0xmine",
                maker: "0xmaker",
                price: 1_000_000_000_000_000n,
                protocolAddress: "0xprotocol",
            },
        };
        const supersededReconciler = createReconciler(
            supersededRepo,
            biddingService,
            false,
            policyPort,
        );
        assert.equal(
            await supersededReconciler.reconcileFailedCancellations(),
            1,
        );
        assert.equal(
            gate.checkPlacement({
                job: tokenJob,
                desiredPriceWei: 1_000_000_000_000_000n,
            }).allowed,
            true,
        );

        // 2. InactiveOrMissing (natural expiry / fill) -> NO 2h repost cooldown recorded.
        const missingRepo =
            new (class extends FakeFailedCancellationRepository {
                resolveSettledCancellationPolicyContext(): SettledCancellationPolicyContext {
                    return {
                        targetKind: TRADING_JOB_TARGET_KIND.Token,
                        hasStrictlyHigherLiveOwnOffer: false,
                    };
                }
            })([FAILED_CANCELLATION_RECORD]);
        const missingService = new FakeBiddingService();
        missingService.result = {
            status: BIDDING_ORDER_RECOVERY_STATUS.InactiveOrMissing,
        };
        const missingReconciler = createReconciler(
            missingRepo,
            missingService,
            false,
            policyPort,
        );
        assert.equal(await missingReconciler.reconcileFailedCancellations(), 1);
        assert.equal(
            gate.checkPlacement({
                job: tokenJob,
                desiredPriceWei: 1_000_000_000_000_000n,
            }).allowed,
            true,
        );

        // 3. Deferred downward / paused cancel settled actively -> 2h repost cooldown recorded immediately.
        const downwardRepo =
            new (class extends FakeFailedCancellationRepository {
                resolveSettledCancellationPolicyContext(): SettledCancellationPolicyContext {
                    return {
                        targetKind: TRADING_JOB_TARGET_KIND.Token,
                        hasStrictlyHigherLiveOwnOffer: false,
                    };
                }
            })([
                {
                    ...FAILED_CANCELLATION_RECORD,
                    expirationTimeMs: nowMs + 600_000,
                },
            ]);
        const downwardReconciler = createReconciler(
            downwardRepo,
            biddingService,
            false,
            policyPort,
        );
        assert.equal(
            await downwardReconciler.reconcileFailedCancellations(),
            1,
        );
        const check = gate.checkPlacement({
            job: tokenJob,
            desiredPriceWei: 1_000_000_000_000_000n,
        });
        assert.equal(check.allowed, false);
        if (!check.allowed) {
            assert.equal(check.deferral.reason, "repost_cooldown");
            assert.equal(check.deferral.blockedPriceWei, "1000000000000000");
        }
    });
});
