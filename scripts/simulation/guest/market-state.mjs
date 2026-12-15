import assert from "node:assert/strict";
import {
    ORDERBOOK_VENUE,
    ORDER_SOURCE_STATUS,
} from "../../../shared/market-data/orders.ts";
import { FETCH_STATUS } from "../../../indexer/src/application/offchain/market-fetch.ts";

/** Called inside the same read transaction as orders, demand, and chain state.
 * Unknown or quarantined work must not look like an empty successful queue. */
export function observeMarkets(database, chainId, collectionId) {
    const scope = [chainId, collectionId];
    return {
        markets: database
            .prepare(
                `SELECT market_id,venue,contract,slug,position,cutoff,listing_baseline_at,reset_at,confirmed_at,polled_at,successful_at,next_fetch_at,refresh_ms
             FROM orderbook_markets WHERE chain_id=? AND collection_id=? ORDER BY market_id`,
            )
            .all(...scope),
        pendingFetches: database
            .prepare(
                `SELECT r.run_id,r.market_id,r.status,r.attempt,r.retry_at,r.error_message
             FROM opensea_orderbook_runs r WHERE r.status<>? ORDER BY r.run_id LIMIT 32`,
            )
            .all(FETCH_STATUS.Completed),
        pendingChanges: database
            .prepare(
                `SELECT m.venue,c.market_id,c.change_id,c.native_id,c.position,c.present,c.generation,
                    c.observed_at,c.confirmed_at,c.retry_at,c.quarantined_at,c.last_error,
                    c.terms_json IS NOT NULL AS prepared,
                    CASE WHEN json_valid(c.raw_json) THEN json_extract(c.raw_json,'$.channel') END AS channel,
                    CASE WHEN json_valid(c.raw_json) THEN json_extract(c.raw_json,'$.sourceEventAt') END AS source_event_at
             FROM orderbook_changes c LEFT JOIN orderbook_markets m USING(market_id)
             WHERE c.settled_at IS NULL ORDER BY c.change_id LIMIT 32`,
            )
            .all(),
        dirtyReceipts: database
            .prepare(
                `SELECT change_id FROM orderbook_changes WHERE settled_at IS NOT NULL AND
           (raw_json IS NOT NULL OR terms_json IS NOT NULL OR quarantined_at IS NOT NULL OR parked<>0)
           ORDER BY change_id LIMIT 10`,
            )
            .all(),
        placements: database
            .prepare(
                `SELECT m.venue,p.market_id,p.native_id,p.order_id,p.position,p.change_id,p.present,
                    p.collection_id,p.restricted,p.seller_target,p.listing_posted_at,p.price,p.confirmed_at,p.observed_at,p.material_position,
                    c.settled_at,c.raw_json IS NOT NULL AS raw_retained,c.terms_json IS NOT NULL AS terms_retained
             FROM orderbook_placements p LEFT JOIN orderbook_markets m USING(market_id)
             LEFT JOIN orderbook_changes c ON c.change_id=p.change_id AND c.market_id=p.market_id
                  AND c.native_id=p.native_id AND c.position=p.position AND c.present=p.present
             ORDER BY m.market_id,p.native_id`,
            )
            .all(),
    };
}

export function placementFor(state, nativeId, venue = ORDERBOOK_VENUE.OpenSea) {
    const matches = state.placements.filter(
        (row) => row.native_id === nativeId && row.venue === venue,
    );
    assert.ok(
        matches.length <= 1,
        "A fixture order must have one placement per venue",
    );
    return matches[0];
}

export function marketWorkDrained(state) {
    return (
        state.pendingChanges.length === 0 && state.pendingFetches.length === 0
    );
}

// REST confirmation can advance a market-wide cutoff without rewriting any
// order or placement. A stream timestamp is in whole seconds, unlike SQLite.
export function latestConfirmation(state, orderId) {
    const placement = placementFor(state, orderId);
    if (!placement) return 0;
    const market = state.markets.find(
        (row) => row.market_id === placement.market_id,
    );
    assert.ok(market);
    return Math.max(
        placement.observed_at,
        placement.confirmed_at,
        placement.position <= market.cutoff ? market.confirmed_at : 0,
    );
}

// Independent quote for the fixture's one-unit, fixed WETH offer. Signed
// consideration contains the NFT first and any required fees after it.
export function expectedBidProceeds(bid) {
    const [nft, ...fees] = bid.components.consideration;
    assert.equal(nft.itemType, 2);
    const [payment] = bid.components.offer;
    let net = BigInt(payment.startAmount);
    for (const fee of fees) {
        assert.equal(fee.itemType, 1);
        assert.equal(fee.token, payment.token);
        net -= BigInt(fee.startAmount);
    }
    return String(net);
}

export function assertOpenSeaPlacements(state, ledger, expectedSourceStatuses) {
    const matches = state.markets.filter(
        (row) => row.venue === ORDERBOOK_VENUE.OpenSea,
    );
    assert.equal(matches.length, 1);
    const [book] = matches;
    assert.equal(book.contract, ledger.addresses.nft);
    assert.equal(book.slug, ledger.collectionSlug);
    assert.ok(book.successful_at > 0 && book.cutoff > 0);
    assert.deepEqual(state.dirtyReceipts, []);
    for (const market of state.markets) {
        assert.ok(market.confirmed_at > 0);
        assert.equal(market.reset_at, 0);
    }
    for (const placement of state.placements) {
        assert.equal(placement.collection_id, state.collectionId);
        assert.ok(
            state.markets.some((m) => m.market_id === placement.market_id),
        );
        assert.equal(placement.restricted, 0);
    }
    assert.equal(
        state.placements.filter((row) => row.venue === book.venue).length,
        Object.keys(ledger.orders).length + Number(!!ledger.expiringOrder),
    );
    for (const [name, order] of Object.entries(ledger.orders)) {
        const row = placementFor(state, order.orderHash);
        assert.equal(row?.market_id, book.market_id);
        assert.equal(row.order_id, order.orderHash);
        const present =
            (expectedSourceStatuses[order.orderHash] ??
                ORDER_SOURCE_STATUS.Active) === ORDER_SOURCE_STATUS.Active;
        assert.equal(row.present, Number(present));
        assert.equal(
            row.seller_target,
            name === "listing"
                ? JSON.stringify([order.maker, order.tokenId])
                : null,
        );
        const price =
            name === "bid"
                ? expectedBidProceeds(order)
                : String(order.components.consideration[0].startAmount);
        assert.equal(row.price, present ? price : null);
        assert.ok(row.settled_at > 0 && row.confirmed_at > 0);
        assert.equal(row.raw_retained, 0);
        assert.equal(row.terms_retained, 0);
    }
}
