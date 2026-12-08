import type {
    MarketChange,
    MarketWork,
    PlacementTerms,
} from "../domain/orderbook.js";

/** A stage works on an exact collection, observation and attempt. A stale
 * claim, settled observation or purged collection carries no work. */
export interface OrderbookChangePort {
    pendingChange(work: MarketWork): MarketChange | undefined;
    change(id: number, collectionId: number): MarketChange | undefined;
    saveTerms(change: MarketChange, terms: PlacementTerms): void;
}
