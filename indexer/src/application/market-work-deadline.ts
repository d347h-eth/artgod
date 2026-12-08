import { AsyncLocalStorage } from "node:async_hooks";
import { ORDERBOOK_POLICY as policy } from "../domain/orderbook.js";
export class MarketAttemptTimeout extends Error {}

const deadlines = new AsyncLocalStorage<number>();

export function checkMarketAttemptDeadline() {
    const at = deadlines.getStore();
    if (at !== undefined && Date.now() >= at)
        throw new MarketAttemptTimeout("Orderbook attempt deadline expired");
}
/** Waiting on disk during an outage does not spend a local attempt's time budget. */
export async function withinMarketAttempt(run: () => Promise<void>) {
    const at = Date.now() + policy.attemptMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await deadlines.run(at, async () => {
        checkMarketAttemptDeadline();
        try {
            await Promise.race([
                run(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () =>
                            reject(
                                new MarketAttemptTimeout(
                                    "Orderbook attempt timed out",
                                ),
                            ),
                        Math.max(1, at - Date.now()),
                    );
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    });
}
