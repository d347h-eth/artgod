import assert from "node:assert/strict";
import test from "node:test";
import { createBaselineLedger } from "../world/ledger.mjs";
import { assertDailyListing } from "./listing-history.mjs";
import {
    ACTIVITY_KIND,
    ACTIVITY_SCOPE_KIND,
    ACTIVITY_SOURCE_KIND,
} from "../../../shared/types/activity-feed.ts";
import {
    ORDER_SIDE,
    ORDERBOOK_VENUE,
} from "../../../shared/market-data/orders.ts";

const ledger = createBaselineLedger({ epochSeconds: 1794096030 });
function fixture() {
    const { maker, tokenId, orderHash } = ledger.orders.listing;
    const postedAt = 1794096031;
    const origin = { venue: ORDERBOOK_VENUE.Vvv, postedAt };
    const quote = {
        price: "1000000000000000000",
        currency: ledger.addresses.weth,
        orderId: orderHash,
    };
    const row = {
        id: 12,
        kind: ACTIVITY_KIND.ListingCreated,
        block_number: null,
        token_id: tokenId,
        order_id: orderHash,
        occurred_at: postedAt,
        listing_day: 20765,
        source_kind: ACTIVITY_SOURCE_KIND.Offchain,
        source_name: ORDERBOOK_VENUE.Vvv,
        maker,
        price: quote.price,
        currency: quote.currency,
        amount: "1",
    };
    const item = {
        id: 12,
        kind: ACTIVITY_KIND.ListingCreated,
        tokenId,
        scopeKind: ACTIVITY_SCOPE_KIND.Token,
        contract: ledger.addresses.nft,
        maker,
        amount: "1",
        sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
        sourceName: origin.venue,
        occurredAt: postedAt,
        blockNumber: null,
        side: ORDER_SIDE.Sell,
        isCollapsed: true,
        collapsedWindowStartUtc: 1794096000,
        ...quote,
    };
    return {
        state: { activities: [row] },
        ledger,
        origin,
        quote,
        priorId: 12,
        feed: { token: { tokenId }, activities: { items: [item] } },
    };
}
test("the daily listing keeps the posting source even when another venue quotes the best price", () => {
    const sample = fixture();
    assert.equal(assertDailyListing(sample).id, 12);
    assert.throws(
        () => assertDailyListing({ state: sample.state, ledger }),
        /Baseline inventory/,
    );
    for (const corrupt of [
        (f) => f.state.activities.push(f.state.activities[0]),
        (f) => f.state.activities[0].listing_day++,
        (f) => f.state.activities[0].occurred_at++,
        (f) => f.state.activities[0].id++,
        (f) => (f.state.activities[0].order_id = "other"),
        (f) =>
            (f.feed.activities.items[0].sourceName = ORDERBOOK_VENUE.OpenSea),
        (f) => (f.feed.activities.items[0].price = "969000000000000000"),
        (f) => f.feed.activities.items[0].id++,
        (f) => (f.feed.activities.items = []),
    ]) {
        const f = fixture();
        corrupt(f);
        assert.throws(() => assertDailyListing(f), {
            property: "daily-listing-history",
        });
    }
});
