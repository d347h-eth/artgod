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
import { OfferPolicyGate } from "./offer-policy-gate.js";

function makeTokenJob(tokenId: string = "123"): BidderJob {
    return {
        id: `token-${tokenId}`,
        revision: 1,
        network: "eth",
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

    it("paces exempt first item bids over collection offers at 60s per NFT", () => {
        let nowMs = 1_700_000_000_000;
        const gate = new OfferPolicyGate({ now: () => nowMs });
        const job = makeTokenJob("77");

        gate.recordPlacementSuccess({ job });

        const paced = gate.checkPlacement({
            job,
            desiredPriceWei: parseEther("1.1"),
            isFirstItemBidOverCollection: true,
        });
        assert.equal(paced.allowed, false);
        assert.equal(
            paced.deferral.reason,
            TRADING_BIDDING_POLICY_DEFERRAL_REASON.RateLimited,
        );

        nowMs += 60_000;
        assert.equal(
            gate.checkPlacement({
                job,
                desiredPriceWei: parseEther("1.1"),
                isFirstItemBidOverCollection: true,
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
});
