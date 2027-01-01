import { strict as assert } from "node:assert";
import { describe, it, vi } from "vitest";
import { OPEN_SEA_OFFER_DURATION_BOUNDS } from "@artgod/shared/config/bidding";
import { OPEN_SEA_ERROR_CATEGORY } from "@artgod/shared/trading/open-sea-error-codes";
import {
    OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME,
    OPEN_SEA_OFFER_DURATION_ORDER_TYPE,
    OpenSeaOfferDurationPolicy,
} from "./open-sea-offer-duration-policy.js";

describe("OpenSeaOfferDurationPolicy", () => {
    it.each(Object.values(OPEN_SEA_OFFER_DURATION_ORDER_TYPE))(
        "keeps the previous safe limits when %s bounds are outside the static range or leave no signing time",
        async (type) => {
            const policy = new OpenSeaOfferDurationPolicy({
                itemOfferExpirationSeconds: 7200,
                collectionTraitOfferExpirationSeconds: 1800,
            });
            const { ItemMinSeconds, CollectionTraitMinSeconds, MaxSeconds } =
                OPEN_SEA_OFFER_DURATION_BOUNDS;
            const minimum =
                type === OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer
                    ? ItemMinSeconds
                    : CollectionTraitMinSeconds;
            const previous = policy.snapshot()[type];
            for (const [minDurationSeconds, maxDurationSeconds] of [
                [MaxSeconds * 2, MaxSeconds * 3],
                [minimum, MaxSeconds + 1],
                [minimum - 1, MaxSeconds],
                [minimum + 0.1, MaxSeconds],
                [MaxSeconds, MaxSeconds],
            ]) {
                await policy.syncFromOpenSea(
                    async () => ({
                        minDurationSeconds,
                        maxDurationSeconds,
                        presetDurationsSeconds: [],
                    }),
                    [type],
                );
                assert.deepEqual(policy.snapshot()[type], previous);
            }
        },
    );

    it("applies separate configured expirations and enforces static signing headroom", () => {
        const policy = new OpenSeaOfferDurationPolicy({
            itemOfferExpirationSeconds: 3600,
            collectionTraitOfferExpirationSeconds: 1800,
        });

        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            ),
            3900,
        );
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer,
            ),
            1800,
        );
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer,
            ),
            1800,
        );
    });

    it("tightens effective bounds when OpenSea duration_limits sync raises minimum or lowers maximum", async () => {
        const policy = new OpenSeaOfferDurationPolicy({
            itemOfferExpirationSeconds: 5000,
            collectionTraitOfferExpirationSeconds: 2000,
        });

        await policy.syncFromOpenSea(async (orderType) => {
            if (orderType === OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer) {
                return {
                    minDurationSeconds: 7200,
                    maxDurationSeconds: 86_400,
                    presetDurationsSeconds: [7200, 14400],
                };
            }
            return {
                minDurationSeconds: 900,
                maxDurationSeconds: 1500,
                presetDurationsSeconds: [900],
            };
        });

        // 7200 + 300 signing headroom
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            ),
            7500,
        );
        // 1500 - 60 safety margin
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer,
            ),
            1440,
        );
    });

    it("keeps current bounds when duration_limits sync fails transiently", async () => {
        const policy = new OpenSeaOfferDurationPolicy({
            itemOfferExpirationSeconds: 7200,
            collectionTraitOfferExpirationSeconds: 1800,
        });

        await policy.syncFromOpenSea(async () => {
            throw new Error("OpenSea unreachable");
        });

        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            ),
            7200,
        );
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.TraitOffer,
            ),
            1800,
        );
    });

    it("reactively bumps duration on TOO_SOON and lowers duration on TOO_DISTANT with refresh cooldown", async () => {
        let nowMs = 1_000_000;
        const policy = new OpenSeaOfferDurationPolicy({
            itemOfferExpirationSeconds: 3900,
            collectionTraitOfferExpirationSeconds: 15_552_000,
            now: () => nowMs,
        });

        let fetchCount = 0;
        const fetcher = async () => {
            fetchCount += 1;
            return {
                minDurationSeconds: 3600,
                maxDurationSeconds: 15_552_000,
                presetDurationsSeconds: [3600],
            };
        };

        const shouldRetrySoon = await policy.handleDurationRejection({
            orderType: OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            category: OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon,
            attemptedDurationSeconds: 3900,
            fetcher,
        });
        assert.equal(shouldRetrySoon, true);
        assert.equal(fetchCount, 1);
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            ),
            4200,
        );

        // Within 60s cooldown, reactive refresh does not re-fetch duration_limits.
        nowMs += 10_000;
        const shouldRetrySoon2 = await policy.handleDurationRejection({
            orderType: OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            category: OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon,
            attemptedDurationSeconds: 4200,
            fetcher,
        });
        assert.equal(shouldRetrySoon2, true);
        assert.equal(fetchCount, 1);
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            ),
            4500,
        );

        const shouldRetryDistant = await policy.handleDurationRejection({
            orderType: OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer,
            category: OPEN_SEA_ERROR_CATEGORY.ExpirationTooDistant,
            attemptedDurationSeconds: 15_551_940,
        });
        assert.equal(shouldRetryDistant, true);
        assert.equal(
            policy.resolveEffectiveDurationSeconds(
                OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer,
            ),
            15_548_340,
        );
    });

    it("schedules and cleanly stops periodic duration_limits sync", async () => {
        vi.useFakeTimers();
        try {
            const policy = new OpenSeaOfferDurationPolicy({
                itemOfferExpirationSeconds: 7200,
                collectionTraitOfferExpirationSeconds: 3600,
            });
            const calls: string[] = [];
            const stop = policy.startPeriodicSync(async (orderType) => {
                calls.push(orderType);
                return {
                    minDurationSeconds: 3600,
                    maxDurationSeconds: 15_552_000,
                    presetDurationsSeconds: [3600],
                };
            }, 60_000);

            await vi.advanceTimersByTimeAsync(60_000);
            assert.deepEqual(calls, [
                "item_offer",
                "collection_offer",
                "trait_offer",
            ]);

            stop();
            await vi.advanceTimersByTimeAsync(120_000);
            assert.equal(calls.length, 3);
        } finally {
            vi.useRealTimers();
        }
    });

    it("emits effective duration and sync/reactive event callbacks for observability", async () => {
        const effectiveObservations: Array<{
            orderType: string;
            effectiveSeconds: number;
        }> = [];
        const eventObservations: Array<{
            orderType: string;
            outcome: string;
        }> = [];
        const policy = new OpenSeaOfferDurationPolicy({
            itemOfferExpirationSeconds: 5000,
            collectionTraitOfferExpirationSeconds: 2000,
            observability: {
                onOfferDurationEffective: (input) => {
                    effectiveObservations.push(input);
                },
                onOfferDurationEvent: (input) => {
                    eventObservations.push(input);
                },
            },
        });

        assert.deepEqual(effectiveObservations, [
            { orderType: "item_offer", effectiveSeconds: 5000 },
            { orderType: "collection_offer", effectiveSeconds: 2000 },
            { orderType: "trait_offer", effectiveSeconds: 2000 },
        ]);

        await policy.syncFromOpenSea(async (orderType) => {
            if (orderType === OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer) {
                return {
                    minDurationSeconds: 7200,
                    maxDurationSeconds: 15_552_000,
                    presetDurationsSeconds: [7200],
                };
            }
            if (
                orderType === OPEN_SEA_OFFER_DURATION_ORDER_TYPE.CollectionOffer
            ) {
                return {
                    minDurationSeconds: 0,
                    maxDurationSeconds: 0,
                    presetDurationsSeconds: [],
                };
            }
            throw new Error("boom");
        });

        await policy.handleDurationRejection({
            orderType: OPEN_SEA_OFFER_DURATION_ORDER_TYPE.ItemOffer,
            category: OPEN_SEA_ERROR_CATEGORY.ExpirationTooSoon,
            attemptedDurationSeconds: 7260,
        });

        assert.ok(
            effectiveObservations.some(
                (entry) =>
                    entry.orderType === "item_offer" &&
                    entry.effectiveSeconds === 7500,
            ),
        );
        assert.ok(
            effectiveObservations.some(
                (entry) =>
                    entry.orderType === "item_offer" &&
                    entry.effectiveSeconds === 7560,
            ),
        );
        assert.deepEqual(eventObservations, [
            {
                orderType: "item_offer",
                outcome: OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncUpdated,
            },
            {
                orderType: "collection_offer",
                outcome: OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncInvalid,
            },
            {
                orderType: "trait_offer",
                outcome: OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.SyncFailed,
            },
            {
                orderType: "item_offer",
                outcome: OPEN_SEA_OFFER_DURATION_EVENT_OUTCOME.ReactiveAdjusted,
            },
        ]);
    });
});
