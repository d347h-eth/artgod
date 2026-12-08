import { db } from "@artgod/shared/database";
import {
    ORDERBOOK_VENUE,
    type MarketBinding,
    type Market,
} from "../../domain/orderbook.js";

export function bindMarket(binding: MarketBinding): Market | undefined {
    const collection = db.raw
        .prepare(
            "SELECT address,opensea_slug FROM collections WHERE chain_id=? AND collection_id=?",
        )
        .get(binding.chainId, binding.collectionId) as
        | { address: string; opensea_slug: string | null }
        | undefined;
    if (
        !collection ||
        collection.address.toLowerCase() !== binding.contract.toLowerCase() ||
        (binding.venue === ORDERBOOK_VENUE.OpenSea &&
            binding.slug !== collection.opensea_slug)
    )
        return;
    const key = { ...binding, contract: binding.contract.toLowerCase() };
    const find = db.raw
        .prepare(`SELECT market_id,refresh_ms FROM orderbook_markets WHERE collection_id=@collectionId
            AND chain_id=@chainId AND venue=@venue AND slug=@slug AND contract=@contract`);
    let row = find.get(key) as
        | { market_id: number; refresh_ms: number }
        | undefined;
    if (!row) {
        db.raw
            .prepare(
                `INSERT INTO orderbook_markets(chain_id,collection_id,venue,slug,contract)
                VALUES(@chainId,@collectionId,@venue,@slug,@contract) ON CONFLICT DO NOTHING`,
            )
            .run(key);
        row = find.get(key) as { market_id: number; refresh_ms: number };
    }
    if (binding.refreshMs && binding.refreshMs !== row.refresh_ms)
        db.raw
            .prepare(
                "UPDATE orderbook_markets SET refresh_ms=? WHERE market_id=?",
            )
            .run(binding.refreshMs, row.market_id);
    return {
        ...key,
        marketId: row.market_id,
        refreshMs: binding.refreshMs ?? row.refresh_ms,
    };
}
