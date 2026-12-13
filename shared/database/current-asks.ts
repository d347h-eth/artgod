import { MARKET_DATA_STORAGE_POLICY as POLICY } from "../market-data/storage-policy.js";
import type Database from "better-sqlite3";
import {
    ORDER_STATUS,
    ORDER_SOURCE_STATUS,
    ORDER_SOURCE_SCOPE_KIND,
    ORDER_SIDE,
} from "../market-data/orders.js";

function eligibleAskSql(alias: string, currencyCount: number): string {
    if (!Number.isSafeInteger(currencyCount) || currencyCount < 1)
        throw new Error("Current asks require supported listing currencies");
    const p = alias ? `${alias}.` : "";
    return (
        `${p}source_scope_kind='${ORDER_SOURCE_SCOPE_KIND.Token}' AND ${p}side='${ORDER_SIDE.Sell}' AND ${p}source_status='${ORDER_SOURCE_STATUS.Active}' AND ${p}fillability_status='${ORDER_STATUS.Fillable}' AND ${p}token_id IS NOT NULL AND ${p}price IS NOT NULL AND ${p}price<>'' AND ${p}price NOT GLOB '*[^0-9]*' ` +
        `AND ${p}currency IN (${Array(currencyCount).fill("?").join(",")}) ` +
        `AND (${p}valid_from IS NULL OR ${p}valid_from<=?) AND (COALESCE(${p}valid_until,${p}confirmed_at/1000+${POLICY.unknownOrderLifetimeSeconds})>?)`
    );
}

/** Scope expressions are adapter-owned SQL, not request input. Bindings after
 * scope are currencies, current time for valid_from, then current time for expiry. */
export function currentAskRouteSql(scope: {
    chain: string;
    collection: string;
    token: string;
    maker?: string;
    currencyCount: number;
}): string {
    return (
        `SELECT ask.route_id FROM orderbook_routes ask WHERE ask.chain_id=${scope.chain} AND ask.route_collection_id=${scope.collection} AND ask.target_token=${scope.token} ` +
        (scope.maker ? `AND ask.target_seller=${scope.maker} ` : "") +
        `AND ${eligibleAskSql("ask", scope.currencyCount)} ` +
        `ORDER BY LENGTH(ask.price_norm),ask.price_norm,ask.market_id,ask.native_id LIMIT 1`
    );
}

export type CurrentAsk = {
    id: string;
    price: string;
    currency: string;
    quantity: string | null;
};

/** Shared best-ask selection for stored daily prices and collection cards. */
export class SqliteCurrentAsks {
    private readonly select: Database.Statement;
    private readonly placement: Database.Statement;
    constructor(
        conn: Database.Database,
        private readonly currencies: readonly string[],
    ) {
        this.placement = conn.prepare(
            `SELECT ask.token_id AS tokenId,ask.maker,ask.price,ask.currency,ask.quantity FROM orderbook_routes ask WHERE ask.market_id=? AND ask.native_id=? AND ${eligibleAskSql("ask", currencies.length)}`,
        );
        this.select = conn.prepare(
            "SELECT id,price,currency,quantity FROM orderbook_routes WHERE route_id=(" +
                currentAskRouteSql({
                    chain: "?",
                    collection: "?",
                    token: "?",
                    maker: "?",
                    currencyCount: currencies.length,
                }) +
                ")",
        );
    }

    /** A supported ask can create history even when a different route wins. */
    forPlacement(marketId: number, nativeId: string, now: number) {
        return this.placement.get(
            marketId,
            nativeId,
            ...this.currencies,
            now,
            now,
        ) as
            | (Omit<CurrentAsk, "id"> & { tokenId: string; maker: string })
            | undefined;
    }

    forSeller(
        chainId: number,
        collectionId: number,
        tokenId: string,
        maker: string,
        now: number,
    ): CurrentAsk | undefined {
        return this.select.get(
            chainId,
            collectionId,
            tokenId,
            maker,
            ...this.currencies,
            now,
            now,
        ) as CurrentAsk | undefined;
    }
}
