import { COLLECTION_TOKEN_SCOPE_KIND } from "@artgod/shared/collections/token-scope";
import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { parseEther } from "viem";
import { OPEN_SEA_ERROR_CODE } from "@artgod/shared/trading/open-sea-error-codes";
import { OPEN_SEA_REPOST_COOLDOWN_MS } from "@artgod/shared/trading/open-sea-offer-price";
import { TRADING_BIDDING_POLICY_DEFERRAL_REASON } from "@artgod/shared/types";
import {
    BIDDER_TARGET_TYPE,
    type BidderJob,
} from "../../../domain/market/strategy/job.js";
import {
    DEFAULT_OFFER_POLICY_GATE_LIMITS,
    OfferPolicyGate,
} from "./offer-policy-gate.js";

function makeTokenJob(tokenId: string = "123"): BidderJob {
    return {
        id: `token-${tokenId}`,
        revision: 1,
        network: "eth",
        tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
        collectionId: 1,
        collectionAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        collectionSlug: "terraforms",
        target: { type: BIDDER_TARGET_TYPE.Token, tokenId },
        config: {
            floor: parseEther("1"),
            ceiling: parseEther("2"),
            delta: parseEther("0.01"),
        },
        state: {},
    };
}

function makeCollectionJob(withTrait = false): BidderJob {
    return {
        id: withTrait ? "trait-job" : "collection-job",
        revision: 1,
        network: "eth",
        tokenScopeKind: COLLECTION_TOKEN_SCOPE_KIND.AllContractTokens,
        collectionId: 1,
        collectionAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        collectionSlug: "terraforms",
        target: {
            type: BIDDER_TARGET_TYPE.Collection,
            quantity: 1,
            ...(withTrait ? { traits: [{ type: "Zone", value: "1" }] } : {}),
        },
        config: {
            floor: parseEther("1"),
            ceiling: parseEther("2"),
            delta: parseEther("0.01"),
        },
        state: {},
    };
}

describe("OfferPolicyGate", () => {
    it("enforces 2h repost cooldown inside ±1.1% band and allows immediate escape outside the band", () => {
        let nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const job = makeTokenJob("123");

        gate.recordOrderCancelled({
            job,
            cancelledPriceWei: parseEther("1"),
        });

        const insideBand = gate.checkPlacement({
            job,
            desiredPriceWei: parseEther("1.01"),
        });
        assert.equal(insideBand.allowed, false);
        assert.equal(
            insideBand.deferral.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
        );
        assert.equal(
            insideBand.deferral.blockedPriceWei,
            parseEther("1").toString(),
        );

        // Escaping > 1.1% allows immediate placement even during the 2h cooldown.
        const escaped = gate.checkPlacement({
            job,
            desiredPriceWei: parseEther("1.02"),
        });
        assert.equal(escaped.allowed, true);

        // Different token is unaffected.
        assert.equal(
            gate.checkPlacement({
                job: makeTokenJob("456"),
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );

        // After 2h, same price is allowed again.
        nowMs += OPEN_SEA_REPOST_COOLDOWN_MS + 1;
        assert.equal(
            gate.checkPlacement({
                job,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );
    });

    it("tracks item and trait rolling rate limits separately while keeping collection offers exempt", () => {
        let nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({
            now: () => nowMs,
            itemHourlyLimit: 2,
            itemDailyLimit: 5,
            traitHourlyLimit: 1,
            traitDailyLimit: 5,
        });
        const itemJob = makeTokenJob("1");
        const traitJob = makeCollectionJob(true);
        const collectionJob = makeCollectionJob(false);

        gate.recordPlacementSuccess({ job: itemJob });
        gate.recordPlacementSuccess({ job: itemJob });

        const itemBlocked = gate.checkPlacement({
            job: itemJob,
            desiredPriceWei: parseEther("1"),
        });
        assert.equal(itemBlocked.allowed, false);
        assert.equal(
            itemBlocked.deferral.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
        );

        // Trait and collection scopes remain unblocked by item rate limit.
        assert.equal(
            gate.checkPlacement({
                job: traitJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );
        assert.equal(
            gate.checkPlacement({
                job: collectionJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );

        // Trait limit blocks trait offers without blocking collection offers.
        gate.recordPlacementSuccess({ job: traitJob });
        assert.equal(
            gate.checkPlacement({
                job: traitJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            false,
        );
        assert.equal(
            gate.checkPlacement({
                job: collectionJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );

        // Advancing 1 hour clears hourly bucket.
        nowMs += 60 * 60 * 1000 + 1;
        assert.equal(
            gate.checkPlacement({
                job: itemJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );
    });

    it("counts a second first-item bid on the same NFT within 60s toward standard limits without hard-blocking", () => {
        let nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({
            now: () => nowMs,
            itemHourlyLimit: 1,
            itemDailyLimit: 5,
            exemptFirstItemBidDailyLimit: 25_000,
        });
        const job = makeTokenJob("77");

        // First bid over collection offer uses the 25k/24h exempt bucket (does not consume standard 1/h).
        assert.equal(
            gate.checkPlacement({
                job,
                desiredPriceWei: parseEther("1.05"),
                isFirstItemBidOverCollection: true,
                isRateLimitExempt: true,
            }).allowed,
            true,
        );
        gate.recordPlacementSuccess({
            job,
            isFirstItemBidOverCollection: true,
            isRateLimitExempt: true,
        });

        // Second first-item bid on the same NFT within 60s is ALLOWED and consumes the standard 1/h slot.
        nowMs += 10_000;
        assert.equal(
            gate.checkPlacement({
                job,
                desiredPriceWei: parseEther("1.1"),
                isFirstItemBidOverCollection: true,
                isRateLimitExempt: true,
            }).allowed,
            true,
        );
        gate.recordPlacementSuccess({
            job,
            isFirstItemBidOverCollection: true,
            isRateLimitExempt: true,
        });

        // A third bid within 60s now hits the exhausted standard 1/h item cap.
        nowMs += 10_000;
        const blockedByStandardCap = gate.checkPlacement({
            job,
            desiredPriceWei: parseEther("1.15"),
            isFirstItemBidOverCollection: true,
            isRateLimitExempt: true,
        });
        assert.equal(blockedByStandardCap.allowed, false);
        assert.equal(
            blockedByStandardCap.deferral.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
        );

        // After 60s on that NFT, first-item-bid exemption resumes cleanly even while standard 1/h is full.
        nowMs += 60_000;
        assert.equal(
            gate.checkPlacement({
                job,
                desiredPriceWei: parseEther("1.15"),
                isFirstItemBidOverCollection: true,
                isRateLimitExempt: true,
            }).allowed,
            true,
        );
    });

    it("applies exponential backoff on OFFER_CREDITS_EXHAUSTED and resets on success", () => {
        let nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const job = makeTokenJob("1");
        const creditsErr = Object.assign(new Error("Offer credits exhausted"), {
            statusCode: 400,
            codes: [OPEN_SEA_ERROR_CODE.OfferCreditsExhausted],
        });

        const first = gate.recordPlacementRejection({
            job,
            amountWei: parseEther("1"),
            error: creditsErr,
        });
        assert.equal(
            first?.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted,
        );
        assert.equal(Date.parse(first!.until) - nowMs, 2 * 60 * 1000);

        nowMs += 2 * 60 * 1000;
        const second = gate.recordPlacementRejection({
            job,
            amountWei: parseEther("1"),
            error: creditsErr,
        });
        assert.equal(Date.parse(second!.until) - nowMs, 4 * 60 * 1000);

        // Recovery resets backoff exponent.
        nowMs += 4 * 60 * 1000;
        gate.recordPlacementSuccess({ job });
        const afterReset = gate.recordPlacementRejection({
            job,
            amountWei: parseEther("1"),
            error: creditsErr,
        });
        assert.equal(Date.parse(afterReset!.until) - nowMs, 2 * 60 * 1000);
    });

    it("clears MAX_ACTIVE_ORDERS_REACHED backoff after cancelling an order and seeds durable state across restart", () => {
        const nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const job = makeTokenJob("99");
        const maxActiveErr = Object.assign(new Error("Max active orders"), {
            statusCode: 400,
            codes: [OPEN_SEA_ERROR_CODE.MaxActiveOrdersReached],
        });

        const deferral = gate.recordPlacementRejection({
            job,
            amountWei: parseEther("1"),
            error: maxActiveErr,
        });
        assert.equal(
            deferral?.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders,
        );
        assert.equal(
            gate.checkPlacement({ job, desiredPriceWei: parseEther("1") })
                .allowed,
            false,
        );

        gate.recordOrderCancelled({
            job: makeCollectionJob(false),
            cancelledPriceWei: parseEther("1"),
        });
        assert.equal(
            gate.checkPlacement({ job, desiredPriceWei: parseEther("1") })
                .allowed,
            true,
        );

        // Fresh gate seeded from SQLite retains recent item cancellation cooldown.
        const restartedGate = new OfferPolicyGate({ now: () => nowMs });
        restartedGate.seedFromPersistedState({
            recentItemCancellations: [
                {
                    collectionAddress: job.collectionAddress,
                    tokenId: "99",
                    priceWei: parseEther("1.5").toString(),
                    completedAt: new Date(nowMs - 30 * 60 * 1000).toISOString(),
                },
            ],
            activeJobDeferrals: [],
        });
        const seededCheck = restartedGate.checkPlacement({
            job,
            desiredPriceWei: parseEther("1.5"),
        });
        assert.equal(seededCheck.allowed, false);
        assert.equal(
            seededCheck.deferral.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
        );
    });

    it("defaults to OpenSea's 1000/h & 5000/d caps and excludes rate-limit-exempt bids from standard buckets", () => {
        let nowMs = 1_700_000_000_000;
        assert.deepEqual(DEFAULT_OFFER_POLICY_GATE_LIMITS, {
            itemHourlyLimit: 1000,
            itemDailyLimit: 5000,
            traitHourlyLimit: 1000,
            traitDailyLimit: 5000,
            exemptFirstItemBidDailyLimit: 25_000,
        });

        const gate = new OfferPolicyGate({
            now: () => nowMs,
            itemHourlyLimit: 2,
            itemDailyLimit: 3,
            traitHourlyLimit: 1,
            traitDailyLimit: 2,
            exemptFirstItemBidDailyLimit: 2,
        });
        const itemJob = makeTokenJob("1");
        const traitJob = makeCollectionJob(true);

        // Rate-limit-exempt >=1% outbids never consume or trip the non-exempt 2/h bucket.
        for (let i = 0; i < 5; i += 1) {
            const job = makeTokenJob(String(i + 10));
            assert.equal(
                gate.checkPlacement({
                    job,
                    desiredPriceWei: parseEther("1.1"),
                    isRateLimitExempt: true,
                }).allowed,
                true,
            );
            gate.recordPlacementSuccess({ job, isRateLimitExempt: true });
        }
        assert.equal(
            gate.checkPlacement({
                job: itemJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );

        // Non-exempt daily limit still caps non-exempt bids while exempt >=1% outbids stay allowed.
        gate.recordPlacementSuccess({ job: itemJob });
        gate.recordPlacementSuccess({ job: itemJob });
        nowMs += 60 * 60 * 1000 + 1;
        gate.recordPlacementSuccess({ job: itemJob });
        assert.equal(
            gate.checkPlacement({
                job: itemJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            false,
        );
        assert.equal(
            gate.checkPlacement({
                job: itemJob,
                desiredPriceWei: parseEther("1.2"),
                isRateLimitExempt: true,
            }).allowed,
            true,
        );

        // Dec 11 exempt first item bids have their own separate 24h cap (25k default).
        gate.recordPlacementSuccess({
            job: makeTokenJob("200"),
            isFirstItemBidOverCollection: true,
        });
        gate.recordPlacementSuccess({
            job: makeTokenJob("201"),
            isFirstItemBidOverCollection: true,
        });
        const exemptCapped = gate.checkPlacement({
            job: makeTokenJob("202"),
            desiredPriceWei: parseEther("1"),
            isFirstItemBidOverCollection: true,
        });
        assert.equal(exemptCapped.allowed, false);
        assert.equal(
            exemptCapped.deferral.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
        );

        // Exempt trait >=1% outbids do not trip the non-exempt trait bucket.
        gate.recordPlacementSuccess({ job: traitJob, isRateLimitExempt: true });
        assert.equal(
            gate.checkPlacement({
                job: traitJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );
    });

    it("skips 2h repost cooldown when cancelling an old offer superseded by a strictly higher live own offer", () => {
        const nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const job = makeTokenJob("55");

        gate.recordOrderCancelled({
            job,
            cancelledPriceWei: parseEther("1"),
            hasStrictlyHigherLiveOwnOffer: true,
        });

        assert.equal(
            gate.checkPlacement({
                job,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            true,
        );
    });

    it("handles OpenSea rate-limit/cooldown rejections, competitive-trait scope, and all persisted deferral seed types", () => {
        const nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const tokenJob = makeTokenJob("7");
        const competitiveTraitJob: BidderJob = {
            ...makeCollectionJob(true),
            id: "comp-trait",
            target: {
                type: BIDDER_TARGET_TYPE.CompetitiveTrait,
                quantity: 1,
                targetTrait: { type: "Zone", value: "1" },
                competitorTraits: [{ type: "Zone", value: "2" }],
            },
        };

        const cooldownRejection = gate.recordPlacementRejection({
            job: tokenJob,
            amountWei: parseEther("1"),
            error: Object.assign(new Error("Repost cooldown"), {
                statusCode: 400,
                codes: [OPEN_SEA_ERROR_CODE.BasicItemOfferRepostCooldown],
            }),
        });
        assert.equal(
            cooldownRejection?.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
        );

        const traitRateErr = gate.recordPlacementRejection({
            job: competitiveTraitJob,
            amountWei: parseEther("1"),
            error: Object.assign(new Error("Trait rate limit"), {
                statusCode: 429,
                retryAfter: 120,
                codes: [OPEN_SEA_ERROR_CODE.TraitOfferCreateRateLimited],
            }),
        });
        assert.equal(
            traitRateErr?.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
        );
        assert.equal(Date.parse(traitRateErr!.until) - nowMs, 120_000);
        assert.equal(
            gate.checkPlacement({
                job: competitiveTraitJob,
                desiredPriceWei: parseEther("1"),
            }).allowed,
            false,
        );

        // Non-policy error returns null.
        assert.equal(
            gate.recordPlacementRejection({
                job: tokenJob,
                amountWei: parseEther("1"),
                error: new Error("Random network error"),
            }),
            null,
        );

        // Seed all persisted deferral types and ignore malformed/expired rows.
        const seeded = new OfferPolicyGate({ now: () => nowMs });
        const futureIso = new Date(nowMs + 30 * 60 * 1000).toISOString();
        const pastIso = new Date(nowMs - 60 * 1000).toISOString();
        seeded.seedFromPersistedState({
            recentItemCancellations: [
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: "7",
                    priceWei: "invalid",
                    completedAt: futureIso,
                },
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: "7",
                    priceWei: parseEther("1").toString(),
                    completedAt: "not-a-date",
                },
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: "7",
                    priceWei: parseEther("1").toString(),
                    completedAt: new Date(
                        nowMs - OPEN_SEA_REPOST_COOLDOWN_MS - 1000,
                    ).toISOString(),
                },
            ],
            activeJobDeferrals: [
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: "7",
                    targetKind: "token",
                    hasTraits: false,
                    deferral: {
                        reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                        until: pastIso,
                        blockedPriceWei: parseEther("1").toString(),
                    },
                },
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: "8",
                    targetKind: "token",
                    hasTraits: false,
                    deferral: {
                        reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RepostCooldown,
                        until: futureIso,
                        blockedPriceWei: parseEther("2").toString(),
                    },
                },
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: null,
                    targetKind: "collection",
                    hasTraits: true,
                    deferral: {
                        reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
                        until: futureIso,
                        blockedPriceWei: null,
                    },
                },
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: null,
                    targetKind: "collection",
                    hasTraits: false,
                    deferral: {
                        reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.MaxActiveOrders,
                        until: futureIso,
                        blockedPriceWei: null,
                    },
                },
                {
                    collectionAddress: tokenJob.collectionAddress,
                    tokenId: null,
                    targetKind: "collection",
                    hasTraits: false,
                    deferral: {
                        reason: TRADING_BIDDING_POLICY_DEFERRAL_REASON.CreditsExhausted,
                        until: futureIso,
                        blockedPriceWei: null,
                    },
                },
            ],
        });
        assert.equal(
            seeded.checkPlacement({
                job: makeTokenJob("8"),
                desiredPriceWei: parseEther("2"),
            }).allowed,
            false,
        );
    });
});
