import { db } from "@artgod/shared/database";
import {
    type MarketWork,
    MARKET_WORK_STAGE,
} from "../../src/domain/orderbook.js";
import { preparePlacement } from "../../src/application/offchain/placement-terms.js";
import type { SqliteOrderbook } from "../../src/infra/offchain/sqlite-orderbook.js";
import type { TokenSetRegistryPort } from "../../src/ports/token-sets.js";

/** Snapshot identities for tests which interrupt or reorder processing. */
export function capturedMarketWork() {
    return db.raw
        .prepare(
            `SELECT change_id AS changeId,generation,collection_id AS collectionId,chain_id AS chainId
        FROM orderbook_changes JOIN orderbook_markets USING(market_id) ORDER BY change_id`,
        )
        .all() as MarketWork[];
}

export async function prepareAvailable(
    book: SqliteOrderbook,
    sets: TokenSetRegistryPort,
    weth: string,
    chainId = 1,
) {
    for (const work of book.due(MARKET_WORK_STAGE.Prepare, chainId)) {
        await preparePlacement(work, book, sets, weth);
    }
}
