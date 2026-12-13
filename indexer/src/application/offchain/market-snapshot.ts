import {
    pacedMarketRead,
    type MarketBinding,
    type SourceIntake,
} from "../../domain/orderbook.js";
import {
    BOOK_OPERATION,
    type OrderbookObserver,
} from "./orderbook-observability.js";

/** Both readers publish positive observations as they arrive. Only a complete
 * source read can infer withdrawals and advance the committed cutoff. */
export async function collectMarketSnapshot(
    intake: SourceIntake,
    market: MarketBinding,
    fetchId: number,
    guard: () => boolean,
    signal: AbortSignal,
    finish: (() => void) | undefined,
    observer: OrderbookObserver,
    collect: (
        observe: ReturnType<typeof pacedMarketRead>["observe"],
    ) => Promise<void | number>,
) {
    const source = intake.beginRead(market, guard, finish);
    const read = pacedMarketRead(source, signal, (ms) =>
        observer.capacityWait(market.venue, ms),
    );
    const context = {
        venue: market.venue,
        collectionId: market.collectionId,
        fetchId,
        position: source.position,
    };
    try {
        return await observer.measure(
            BOOK_OPERATION.Snapshot,
            context,
            async () => {
                const sourceTime = await collect(read.observe);
                return observer.measure(BOOK_OPERATION.Finalize, context, () =>
                    read.complete(sourceTime ?? undefined),
                );
            },
        );
    } finally {
        read.close();
    }
}
