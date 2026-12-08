import { db } from "../database/db.js";
import { ORDERBOOK_VENUE } from "../market-data/orders.js";

/** Read-model fixtures can seed one or many applied orders without generating
 * per-order jobs or materializing an entire collection in JS. */
export function seedAppliedMarketOrders(
    collectionId: number,
    seenAt?: number,
    orderId?: string,
) {
    const params = {
        collectionId,
        venue: ORDERBOOK_VENUE.OpenSea,
        orderId: orderId ?? null,
        seenAt: seenAt ?? null,
    };
    db.raw
        .prepare(
            `INSERT OR IGNORE INTO orderbook_markets(collection_id,chain_id,venue,slug,contract)
        SELECT c.collection_id,c.chain_id,@venue,COALESCE(c.opensea_slug,c.slug),lower(c.address)
        FROM collections c WHERE c.collection_id=@collectionId`,
        )
        .run(params);
    db.raw
        .prepare(
            `INSERT INTO orderbook_placements(market_id,collection_id,native_id,order_id,position,present,confirmed_at,observed_at,price,fingerprint,seller_target)
        SELECT m.market_id,o.collection_id,o.id,o.id,0,o.source_status='active',
          COALESCE(@seenAt,o.observed_at*1000),COALESCE(@seenAt,o.observed_at*1000),o.price,'',
          CASE WHEN o.side='sell' AND o.token_id IS NOT NULL THEN json_array(o.maker,o.token_id) END
        FROM orders o JOIN collections c USING(collection_id,chain_id) JOIN orderbook_markets m USING(collection_id,chain_id)
        WHERE o.collection_id=@collectionId AND m.venue=@venue AND m.contract=lower(o.contract_address)
          AND m.slug=COALESCE(c.opensea_slug,c.slug) AND (@orderId IS NULL OR o.id=@orderId)
        ON CONFLICT(market_id,native_id) DO UPDATE SET order_id=excluded.order_id,present=excluded.present,
          confirmed_at=excluded.confirmed_at,observed_at=excluded.observed_at,price=excluded.price,seller_target=excluded.seller_target
        WHERE position=0`,
        )
        .run(params);
}
export function seedAppliedMarketOrder(id: string, seenAt?: number) {
    const row = db.raw
        .prepare("SELECT collection_id FROM orders WHERE id=?")
        .get(id) as { collection_id: number };
    seedAppliedMarketOrders(row.collection_id, seenAt, id);
}
