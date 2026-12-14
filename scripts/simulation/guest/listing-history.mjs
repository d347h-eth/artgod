import assert from "node:assert/strict";
import {
    ACTIVITY_FEED_FILTER_KIND,
    ACTIVITY_FEED_QUERY_PARAMS,
    ACTIVITY_KIND,
    ACTIVITY_SOURCE_KIND,
    ACTIVITY_SCOPE_KIND,
} from "../../../shared/types/activity-feed.ts";
import { ORDER_SIDE } from "../../../shared/market-data/orders.ts";
import { assertSimulationProperty } from "./oracle-assertions.mjs";

// These two-token worlds have a single seller and at most one listing day.
// Expectation comes from the external posting and price winner, never the DB.
export function assertDailyListing({
    state,
    ledger,
    origin,
    quote,
    priorId,
    feed,
}) {
    return assertSimulationProperty("daily-listing-history", () => {
        const rows = state.activities.filter(
            (row) => row.kind === ACTIVITY_KIND.ListingCreated,
        );
        if (!origin) {
            assert.deepEqual(
                rows,
                [],
                "Baseline inventory cannot create listing history",
            );
            return;
        }
        const { tokenId, maker } = ledger.orders.listing;
        const { venue, postedAt } = origin;
        const { price, currency, orderId } = quote;
        assert.equal(
            rows.length,
            1,
            "Expected one daily listing across all introductions and replays",
        );
        const [row] = rows;
        assert.ok(Number.isSafeInteger(row.id) && row.id > 0);
        if (priorId !== undefined)
            assert.equal(
                row.id,
                priorId,
                "A price change or replay must preserve the daily row",
            );
        const day = Math.floor(postedAt / 86400);
        assert.deepEqual(row, {
            id: row.id,
            kind: ACTIVITY_KIND.ListingCreated,
            block_number: null,
            token_id: tokenId,
            order_id: orderId,
            occurred_at: postedAt,
            listing_day: day,
            source_kind: ACTIVITY_SOURCE_KIND.Offchain,
            source_name: venue,
            maker,
            price,
            currency,
            amount: "1",
        });
        if (feed !== undefined) {
            assert.equal(feed.token.tokenId, tokenId);
            const entries = feed.activities.items.filter(
                (item) => item.kind === ACTIVITY_KIND.ListingCreated,
            );
            assert.equal(
                entries.length,
                1,
                "Token activity must retain exactly one daily listing",
            );
            const expected = {
                id: row.id,
                scopeKind: ACTIVITY_SCOPE_KIND.Token,
                contract: ledger.addresses.nft,
                tokenId,
                maker,
                orderId,
                price,
                currency,
                amount: "1",
                side: ORDER_SIDE.Sell,
                occurredAt: postedAt,
                sourceKind: ACTIVITY_SOURCE_KIND.Offchain,
                sourceName: venue,
                blockNumber: null,
                isCollapsed: true,
                collapsedWindowStartUtc: day * 86400,
            };
            for (const [field, value] of Object.entries(expected))
                assert.equal(
                    entries[0][field],
                    value,
                    `Daily listing HTTP ${field}`,
                );
        }
        return row;
    });
}

export async function readListingFeed(api, ledger, fetchJson) {
    const url = new URL(`${api}/${ledger.orders.listing.tokenId}/activity`);
    url.searchParams.set(
        ACTIVITY_FEED_QUERY_PARAMS.Kind,
        ACTIVITY_FEED_FILTER_KIND.Listings,
    );
    return fetchJson(url.href);
}
