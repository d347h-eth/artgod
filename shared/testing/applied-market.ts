import { db } from "../database/db.js";
import { ORDERBOOK_VENUE } from "../market-data/orders.js";

// Read-model fixtures insert canonical rows directly. Apply the corresponding
// venue observation explicitly so tests exercise the same projection as an upgrade.
export function seedAppliedMarketOrder(id: string, seenAt?: number) {
    const row = db.raw
        .prepare(
            `SELECT o.chain_id,o.collection_id,o.contract_address,o.price,o.maker,o.side,o.token_id,
        COALESCE(c.opensea_slug,c.slug) AS slug, o.source_status,o.observed_at, o.updated_at
        FROM orders o JOIN collections c USING(collection_id) WHERE o.id=?`,
        )
        .get(id) as {
        chain_id: number;
        collection_id: number;
        contract_address: string;
        price: string | null;
        maker: string;
        side: string;
        token_id: string | null;
        slug: string;
        source_status: string;
        observed_at: number;
        updated_at: string;
    };
    const venue = ORDERBOOK_VENUE.OpenSea;
    db.raw
        .prepare(
            "INSERT OR IGNORE INTO orderbook_markets(collection_id,chain_id,venue,slug,contract) VALUES(?,?,?,?,?)",
        )
        .run(
            row.collection_id,
            row.chain_id,
            venue,
            row.slug,
            row.contract_address.toLowerCase(),
        );
    db.raw
        .prepare(
            `INSERT INTO orderbook_placements(market_id,collection_id,native_id,order_id,position,present,confirmed_at,observed_at,price,fingerprint,seller_target)
        SELECT market_id,collection_id,?,?,0,?,?,?,?, '',? FROM orderbook_markets WHERE collection_id=? AND venue=? AND slug=? AND contract=?`,
        )
        .run(
            id,
            id,
            Number(row.source_status === "active"),
            seenAt ?? row.observed_at * 1000,
            seenAt ?? row.observed_at * 1000,
            row.price,
            row.side === "sell" && row.token_id !== null
                ? JSON.stringify([row.maker, row.token_id])
                : null,
            row.collection_id,
            venue,
            row.slug,
            row.contract_address.toLowerCase(),
        );
}
