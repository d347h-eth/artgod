import { setImmediate as yieldTurn } from "node:timers/promises";
import { logger } from "@artgod/shared/utils";
import {
    ORDERBOOK_POLICY,
    type MarketWork,
    type DueMarketWork,
    type MarketWorkStage,
} from "../../domain/orderbook.js";
import { withinMarketAttempt } from "../market-work-deadline.js";
import {
    BOOK_OPERATION,
    NOOP_ORDERBOOK_OBSERVER,
} from "./orderbook-observability.js";

type MarketWorkStore = {
    due(stage: MarketWorkStage, chainId: number): DueMarketWork[];
    claim(stage: MarketWorkStage, work: MarketWork): MarketWork | undefined;
    failAttempt(stage: MarketWorkStage, work: MarketWork, error: unknown): void;
};

/** A bounded page yields after each observation so a lifecycle job can run
 * between commits. A due row is its own wake after process or broker failure. */
export function startOrderbookWork(
    stage: MarketWorkStage,
    chainId: number,
    store: MarketWorkStore,
    handle: (work: MarketWork) => void | Promise<void>,
    observer = NOOP_ORDERBOOK_OBSERVER,
) {
    let stopped = false;
    let resume: (() => void) | undefined;
    const run = async () => {
        let scanFailed = false;
        while (!stopped) {
            let pauseMs: number = ORDERBOOK_POLICY.workPollMs;
            try {
                const page = store.due(stage, chainId);
                for (const candidate of page) {
                    if (stopped) break;
                    const work = store.claim(stage, candidate);
                    if (!work) continue;
                    try {
                        const {
                            venue,
                            marketId,
                            position,
                            observedAt,
                            deliveredAt,
                        } = candidate;
                        observer.changeAge(
                            venue,
                            stage,
                            Date.now() - deliveredAt,
                        );
                        await observer.measure(
                            BOOK_OPERATION[stage],
                            {
                                venue,
                                marketId,
                                position,
                                observedAt,
                                collectionId: work.collectionId,
                                changeId: work.changeId,
                                generation: work.generation,
                            },
                            () => withinMarketAttempt(async () => handle(work)),
                        );
                    } catch (error) {
                        store.failAttempt(stage, work, error);
                    }
                    await yieldTurn();
                }
                scanFailed = false;
                if (page.length) continue;
            } catch (error) {
                if (!scanFailed)
                    logger.warn("Orderbook work scan failed", {
                        chainId,
                        stage,
                        error: String(error),
                    });
                scanFailed = true;
                pauseMs = ORDERBOOK_POLICY.idleMs;
            }
            if (!stopped)
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, pauseMs);
                    resume = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                });
        }
    };
    const active = run();
    return async () => {
        stopped = true;
        resume?.();
        await active;
    };
}
