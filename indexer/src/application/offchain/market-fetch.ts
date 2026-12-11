import { logger } from "@artgod/shared/utils";
import {
    MarketIntakePaused,
    ORDERBOOK_JOB,
    ORDERBOOK_POLICY as POLICY,
    ORDERBOOK_VENUE,
    type Market,
} from "../../domain/orderbook.js";
import type { QueuePort } from "../../ports/queue.js";
import { QUEUE_NAMES } from "../../domain/queues.js";
import type { JobEnvelope } from "../../domain/jobs.js";
import {
    BOOK_OPERATION,
    NOOP_ORDERBOOK_OBSERVER,
    type BookOperation,
} from "./orderbook-observability.js";
export const FETCH_STATUS = {
    Pending: "pending",
    Running: "running",
    Completed: "completed",
    Exhausted: "exhausted",
} as const;
export type FetchOutcome = {
    status: (typeof FETCH_STATUS)[keyof typeof FETCH_STATUS];
    nextEligibleAt: number;
};
export type MarketFetch = { fetchId: number; market: Market };
export type FetchClaim = MarketFetch & {
    attempt: number;
    expiresAt: number;
    eligibleAt?: number;
};
export interface MarketRunsPort {
    schedule(
        chainId: number,
        venue: string,
        now: number,
        collectionId?: number,
    ): MarketFetch[];
    claim(
        chainId: number,
        venue: string,
        id: number | undefined,
        now: number,
    ): FetchClaim | undefined;
    current(claim: FetchClaim, now: number): boolean;
    finish(
        claim: FetchClaim,
        now: number,
        interval: number,
        error?: string,
        paused?: boolean,
        retryAfterMs?: number,
    ): FetchOutcome | undefined;
}
export function fetchQueue(venue: string) {
    switch (venue) {
        case ORDERBOOK_VENUE.OpenSea:
            return QUEUE_NAMES.OpenSeaReconcile;
        case ORDERBOOK_VENUE.Vvv:
            return QUEUE_NAMES.VvvReconcile;
        default:
            throw new Error(`Unknown orderbook venue ${venue}`);
    }
}
export async function publishDueFetches(
    runs: MarketRunsPort,
    queue: Pick<QueuePort, "publish"> | undefined,
    chainId: number,
    venue: string,
    collectionId?: number,
    now = Date.now(),
) {
    for (const { fetchId, market } of runs.schedule(
        chainId,
        venue,
        now,
        collectionId,
    )) {
        const wake: JobEnvelope<{ fetchId: number }> = {
            queue: fetchQueue(venue),
            kind: ORDERBOOK_JOB.Fetch,
            payload: { fetchId },
            jobId: `fetch:${market.marketId}:${fetchId}`,
            scheduledAt: Date.now(),
            attempt: 0,
            chainId,
            collectionId: market.collectionId,
        };
        await queue?.publish(wake.queue, wake);
    }
}
export type MarketReader = (
    claim: FetchClaim,
    current: () => boolean,
    signal: AbortSignal,
    finish: () => void,
) => Promise<void>;

/** A source can attach diagnostics to the warning owned by the fetch attempt. */
export class MarketReadError extends Error {
    constructor(
        cause: unknown,
        readonly logFields: {
            operation: BookOperation;
            browserError?: string;
            httpStatus?: number;
            retryAfterMs?: number;
            vercelMitigated?: boolean;
            requestId?: string;
        },
    ) {
        super(cause instanceof Error ? cause.message : String(cause), {
            cause,
        });
        if (cause instanceof Error) this.name = cause.name;
    }
}

/** A wake, reconnect and idle check all compete for the same venue reader.
 * Wakes can be dropped while it is occupied because the run owns the obligation. */
export class VenueReader {
    private active?: AbortController;
    constructor(
        private readonly chainId: number,
        private readonly venue: string,
        private readonly runs: MarketRunsPort,
        private readonly read: MarketReader,
        private readonly interval: number,
        private readonly now = Date.now,
        private readonly observer = NOOP_ORDERBOOK_OBSERVER,
    ) {}
    async check(id?: number) {
        if (this.active) return;
        const claim = this.runs.claim(this.chainId, this.venue, id, this.now());
        if (!claim) return;
        const controller = new AbortController();
        this.active = controller;
        const timeout = setTimeout(
            () => controller.abort(new Error("Orderbook fetch timed out")),
            POLICY.fetchTimeoutMs,
        );
        const current = () =>
            !controller.signal.aborted && this.runs.current(claim, this.now());
        const context = {
            venue: this.venue,
            marketId: claim.market.marketId,
            collectionId: claim.market.collectionId,
            fetchId: claim.fetchId,
            attempt: claim.attempt,
            eligibleAt: claim.eligibleAt,
        };
        if (claim.eligibleAt !== undefined)
            this.observer.claimDelay(this.venue, this.now() - claim.eligibleAt);
        try {
            await this.observer.measure(
                BOOK_OPERATION.Fetch,
                context,
                async () => {
                    await Promise.race([
                        this.read(claim, current, controller.signal, () => {
                            if (
                                controller.signal.aborted ||
                                !this.runs.finish(
                                    claim,
                                    this.now(),
                                    this.interval,
                                )
                            )
                                throw new Error(
                                    "Orderbook fetch claim expired",
                                );
                        }),
                        new Promise<never>((_, reject) => {
                            controller.signal.addEventListener(
                                "abort",
                                () => reject(controller.signal.reason),
                                { once: true },
                            );
                        }),
                    ]);
                    if (current())
                        this.runs.finish(claim, this.now(), this.interval);
                },
            );
        } catch (error) {
            const failedAt = this.now();
            const outcome = this.runs.finish(
                claim,
                failedAt,
                this.interval,
                String(error),
                error instanceof MarketIntakePaused,
                error instanceof MarketReadError
                    ? error.logFields.retryAfterMs
                    : undefined,
            );
            logger.warn("Orderbook fetch failed", {
                ...context,
                ...(error instanceof MarketReadError ? error.logFields : {}),
                status: outcome?.status,
                nextEligibleAt: outcome?.nextEligibleAt,
                retryInMs: outcome && outcome.nextEligibleAt - failedAt,
                error: String(error),
            });
        } finally {
            clearTimeout(timeout);
            this.active = undefined;
        }
    }
    stop() {
        this.active?.abort(new Error("Orderbook reader stopped"));
    }
}

export function startVenueReaders(
    readers: ReadonlyMap<string, VenueReader>,
    subscribe: (
        venue: string,
        reader: VenueReader,
    ) => Promise<() => Promise<void>> | undefined,
    onReconnect: (wake: () => void) => () => void,
    idleMs: number = POLICY.idleMs,
    reconcileIntake?: (venue: string) => void,
) {
    const stops = new Map<string, () => Promise<void>>(),
        starting = new Map<string, Promise<void>>();
    let stopped = false;
    const recover = () => {
        if (stopped) return;
        for (const [venue, reader] of readers) {
            if (!stops.has(venue) && !starting.has(venue)) {
                const attempt = subscribe(venue, reader)
                    ?.then(async (stop) => {
                        if (stopped) await stop();
                        else stops.set(venue, stop);
                    })
                    .catch((error) =>
                        logger.warn("Orderbook subscription failed", {
                            venue,
                            error: String(error),
                        }),
                    )
                    .finally(() => starting.delete(venue));
                if (attempt) starting.set(venue, attempt);
            }
            void Promise.resolve()
                .then(() => {
                    reconcileIntake?.(venue);
                    return reader.check();
                })
                .catch((error) =>
                    logger.warn("Orderbook fetch recovery failed", {
                        venue,
                        error: String(error),
                    }),
                );
        }
    };
    const timer = setInterval(recover, idleMs);
    const unsubscribe = onReconnect(recover);
    recover();
    return async () => {
        stopped = true;
        clearInterval(timer);
        unsubscribe();
        for (const reader of readers.values()) reader.stop();
        await Promise.all([
            ...starting.values(),
            ...[...stops.values()].map((stop) => stop()),
        ]);
    };
}
