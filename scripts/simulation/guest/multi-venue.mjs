import assert from "node:assert/strict";
import {
    buildTokenCardPath,
    buildTokenDetailPath,
} from "../../../shared/http/collection-routes.ts";
import {
    ORDERBOOK_VENUE as VENUE,
    ORDER_SOURCE_STATUS,
    ORDER_STATUS,
} from "../../../shared/market-data/orders.ts";
import { ZERO_ADDRESS, revalidationStreamEvent } from "../world/wire.mjs";
import { assertDailyListing, readListingFeed } from "./listing-history.mjs";
import { vvvSnapshot } from "../world/vvv.mjs";
import { assertAsk, openSeaAsk } from "./http-projection.mjs";
import {
    assertOpenSeaPlacements,
    marketWorkDrained,
    placementFor,
} from "./market-state.mjs";

export function assertVvvListing(
    state,
    ledger,
    { undercut = false, empty = false } = {},
) {
    const [ask] = vvvSnapshot(ledger, { undercut }).listings;
    const row = placementFor(state, ask.orderHash, VENUE.Vvv);
    const book = state.markets.find((m) => m.market_id === row?.market_id);
    assert.equal(book?.contract, ledger.addresses.nft);
    assert.equal(book.venue, VENUE.Vvv);
    assert.equal(book.listing_baseline_at, ledger.epochSeconds);
    assert.equal(row.listing_posted_at, undercut ? ask.listedAt : null);
    assert.ok(book.successful_at > 0 && book.cutoff >= row.position);
    assert.equal(row.present, Number(!empty));
    assert.equal(row.price, empty ? null : ask.buyerPaysWei);
    assert.equal(
        row.seller_target,
        JSON.stringify([ask.seller, String(ask.tokenId)]),
    );
    assert.equal(row.restricted, 0);
    assert.equal(
        row.order_id,
        `${book.market_id}:${VENUE.Vvv}:${ask.orderHash}`,
    );
    assert.ok(
        row.settled_at > 0 &&
            row.raw_retained === 0 &&
            row.terms_retained === 0,
    );
    const order = state.orders.find((entry) => entry.id === row.order_id);
    assert.equal(order?.source, VENUE.Vvv);
    assert.equal(order.price, ask.priceWei);
    assert.equal(order.currency, ZERO_ADDRESS);
    assert.equal(
        order.source_status,
        empty ? ORDER_SOURCE_STATUS.Inactive : ORDER_SOURCE_STATUS.Active,
    );
    assert.equal(order.fillability_status, ORDER_STATUS.Fillable);
    assert.equal(order.execution_hash, null);
    assert.equal(order.validated_at, 0);
    assert.ok(
        !state.validationProofs.some((proof) => proof.order_id === order.id),
        "A venue-only listing cannot earn a local Seaport proof",
    );
    assert.equal(state.markets.length, 2);
    if (undercut) {
        const old = placementFor(
            state,
            vvvSnapshot(ledger).listings[0].orderHash,
            VENUE.Vvv,
        );
        assert.equal(old.present, 0);
        assert.equal(old.listing_posted_at, null);
        assert.equal(old.price, null);
        assert.equal(
            state.orders.find((row) => row.id === old.order_id)?.source_status,
            ORDER_SOURCE_STATUS.Inactive,
        );
    }
    assert.equal(state.orders.length, undercut ? 4 : 3);
    assert.equal(state.placements.length, undercut ? 4 : 3);
    return row;
}

/** One token, two independent venues. A completed omission must expose the
 * other listing even though the canonical OpenSea order still exists. */
export async function exerciseVenueSelection({
    world,
    pushStreamEvent,
    setVvvListing,
    api,
    listingId,
    listingOrigin,
    observe,
    eventually,
    origin,
    collectionApi,
    fetchJson,
}) {
    const { ledger } = world;
    const listing = ledger.orders.listing;
    const [vvv] = vvvSnapshot(ledger).listings;
    const primary = openSeaAsk(ledger);
    const fallback = {
        price: vvv.buyerPaysWei,
        currency: ZERO_ADDRESS,
        venue: VENUE.Vvv,
        nativeId: vvv.orderHash,
        href: "https://www.vvv.so/111k/floor?item=1",
    };
    assert.ok(
        BigInt(vvv.priceWei) < BigInt(primary.price) &&
            BigInt(primary.price) < BigInt(fallback.price),
    );
    const routes = {
        chainRef: "ethereum",
        collectionRef: ledger.collectionSlug,
        tokenRef: listing.tokenId,
    };
    const evidence = [];
    let fixed;
    let priorPosition = 0;
    const check = async (expected, present, afterSequence, transition) => {
        const [expectedVvv] = vvvSnapshot(ledger, {
            undercut: !!transition,
        }).listings;
        let current;
        await eventually(
            () => {
                current = observe();
                const row = placementFor(current, listing.orderHash);
                return (
                    marketWorkDrained(current) &&
                    current.pendingDemand.length === 0 &&
                    row?.present === Number(present) &&
                    (transition
                        ? row.position >= priorPosition
                        : row.position > priorPosition) &&
                    placementFor(current, expectedVvv.orderHash, VENUE.Vvv)
                        ?.present === Number(!transition?.empty)
                );
            },
            `both venues settle before selecting ${expected.venue}`,
            90_000,
        );
        const secondary = assertVvvListing(current, ledger, transition);
        if (transition) {
            assert.ok(
                world.trace.some(
                    (row) =>
                        row.type === "vvv-listings" &&
                        row.sequence > afterSequence &&
                        (transition.empty
                            ? row.snapshot.count === 0
                            : row.snapshot.listings[0]?.orderHash ===
                              expectedVvv.orderHash),
                ),
            );
        } else {
            fixed ??= secondary;
            assert.deepEqual(
                secondary,
                fixed,
                "OpenSea churn cannot rewrite VVV's listing",
            );
        }
        assertOpenSeaPlacements(
            current,
            ledger,
            present
                ? {}
                : { [listing.orderHash]: ORDER_SOURCE_STATUS.Inactive },
        );
        const os = placementFor(current, listing.orderHash);
        if (!transition && afterSequence !== undefined) {
            const read = world.trace.filter(
                (row) =>
                    row.type === "market-page" && row.sequence > afterSequence,
            );
            const listings = read.find(
                (row) =>
                    row.lane === "listings" &&
                    row.identities.includes(listing.orderHash) === present,
            );
            assert.ok(
                listings &&
                    read.some(
                        (row) =>
                            row.lane === "offers" &&
                            row.sequence > listings.sequence &&
                            row.identities.includes(
                                ledger.orders.bid.orderHash,
                            ),
                    ),
                "The actual reader must visit both feeds after the external transition",
            );
            const market = current.markets.find(
                (m) => m.market_id === os.market_id,
            );
            assert.ok(
                market.cutoff >= os.position,
                "The completed OpenSea poll must cover the change",
            );
        }
        priorPosition = os.position;
        const order = current.orders.find(
            (row) => row.id === listing.orderHash,
        );
        assert.equal(order.execution_hash, listing.orderHash);
        assert.equal(
            order.source_status,
            present ? ORDER_SOURCE_STATUS.Active : ORDER_SOURCE_STATUS.Inactive,
        );
        assert.equal(order.fillability_status, ORDER_STATUS.Fillable);
        const collection = await fetchJson(collectionApi);
        const card = await fetchJson(origin + buildTokenCardPath(routes));
        const detail = await fetchJson(origin + buildTokenDetailPath(routes));
        const token = collection.tokens.items.find(
            (item) => item.tokenId === listing.tokenId,
        );
        for (const surface of [token, card.token, detail.token]) {
            assert.equal(surface.tokenId, listing.tokenId);
            assertAsk(surface, expected);
        }
        assert.equal(
            os.listing_posted_at,
            null,
            "Returning baseline inventory is not a snapshot introduction",
        );
        // Price follows the currently eligible route. The earlier VVV posting
        // corrects the original stream provenance even after VVV withdraws.
        if (transition) {
            assert.ok(
                expectedVvv.listedAt > ledger.epochSeconds &&
                    expectedVvv.listedAt < listingOrigin.postedAt,
            );
        }
        const recordedOrigin = transition
            ? { venue: VENUE.Vvv, postedAt: expectedVvv.listedAt }
            : listingOrigin;
        const daily = assertDailyListing({
            state: current,
            ledger,
            origin: recordedOrigin,
            priorId: listingId,
            quote: {
                ...expected,
                orderId:
                    expected.venue === VENUE.Vvv
                        ? secondary.order_id
                        : listing.orderHash,
            },
            feed: await readListingFeed(api, ledger, fetchJson),
        });
        evidence.push({
            daily,
            listingOrigin: recordedOrigin,
            openSea: os,
            vvv: secondary,
            winner: token.listingRoute,
            price: token.listingPrice,
            currency: token.listingCurrency,
        });
    };
    await check(primary, true);
    assert.ok(
        world.trace.some((row) => row.type === "vvv-listings"),
        "The production reader must reach the VVV wire",
    );
    // The initial snapshot schedules its next fetch using the original
    // 15-minute interval. An ordinary revalidation notice for the unaffected
    // bid requests a new read without directly changing the listing.
    for (const present of [false, true]) {
        world.setMarket({ listings: present ? [listing.raw] : [] });
        const afterSequence = world.trace.at(-1).sequence;
        assert.ok(
            pushStreamEvent(
                revalidationStreamEvent(
                    ledger,
                    ledger.orders.bid,
                    Math.floor(Date.now() / 1000),
                ),
            ) > 0,
        );
        await check(present ? primary : fallback, present, afterSequence);
    }
    const [cheaper] = vvvSnapshot(ledger, { undercut: true }).listings;
    assert.ok(BigInt(cheaper.buyerPaysWei) < BigInt(primary.price));
    for (const empty of [false, true]) {
        const transition = { undercut: true, empty };
        setVvvListing(transition);
        await check(
            empty
                ? primary
                : {
                      ...fallback,
                      nativeId: cheaper.orderHash,
                      price: cheaper.buyerPaysWei,
                  },
            true,
            world.trace.at(-1).sequence,
            transition,
        );
    }
    return evidence;
}
