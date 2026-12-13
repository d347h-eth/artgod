import { NOOP_APM, type ApmPort } from "@artgod/shared/observability/apm";
import {
    noopMetrics,
    type Metrics,
} from "@artgod/shared/observability/metrics";
import { PROCESSING_DURATION_BUCKETS_SECONDS } from "./domain-processing-metric-contract.js";
import {
    type MarketWorkStage,
    MarketIntakePaused,
    ORDERBOOK_VENUE,
} from "../../domain/orderbook.js";
import { observeBestEffort } from "../../application/processing-observability.js";
import {
    BOOK_FEED,
    BOOK_BACKLOG,
    BOOK_RESULT,
    BOOK_OPERATION,
    type ListingOutcome,
    type BookHealth,
    type BookResult,
    type BookFeed,
    type BookOperation,
    type BookContext,
    type OrderbookObserver,
} from "../../application/offchain/orderbook-observability.js";

export const BOOK_METRIC = {
    Duration: "orderbook_operation_duration_seconds",
    FetchStarted: "orderbook_fetch_started_timestamp_seconds",
    Rows: "orderbook_source_rows_total",
    Bytes: "orderbook_response_bytes_total",
    ClaimDelay: "orderbook_fetch_claim_delay_seconds",
    CapacityWait: "orderbook_capacity_wait_seconds_total",
    ChangeAge: "orderbook_change_age_at_claim_seconds",
    Listings: "orderbook_snapshot_listings_total",
    Settlement: "orderbook_intake_to_settlement_seconds",
    Outstanding: "orderbook_outstanding_changes",
    Oldest: "orderbook_oldest_outstanding_seconds",
    Freshness: "orderbook_oldest_snapshot_age_seconds",
    Unread: "orderbook_markets_awaiting_first_snapshot",
    Sampled: "orderbook_health_sample_timestamp_seconds",
} as const;
const durations = { buckets: PROCESSING_DURATION_BUCKETS_SECONDS };
const ages = {
    buckets: [...PROCESSING_DURATION_BUCKETS_SECONDS, 900, 3600, 21600, 86400],
};
const venues = new Set<string>(Object.values(ORDERBOOK_VENUE));

/** Numeric identities correlate independent SQLite workers in Tempo. Only finite
 * venue, operation, feed and outcome names may become Prometheus labels. */
export class OrderbookTelemetry implements OrderbookObserver {
    constructor(
        private readonly apm: ApmPort = NOOP_APM,
        private readonly metrics: Metrics = noopMetrics,
    ) {}

    get metricsEnabled() {
        return this.metrics !== noopMetrics;
    }

    async measure<T>(
        operation: BookOperation,
        ctx: BookContext,
        work: () => Promise<T>,
    ): Promise<T> {
        if (this.apm === NOOP_APM && !this.metricsEnabled) return work();
        const start = performance.now();
        const venue = this.venue(ctx.venue);
        if (operation === BOOK_OPERATION.Fetch)
            observeBestEffort(() =>
                this.metrics.gauge(
                    BOOK_METRIC.FetchStarted,
                    Date.now() / 1000,
                    { venue },
                ),
            );
        let result: BookResult = BOOK_RESULT.Failed;
        // A tracer can fail before or after entering its callback. Reuse the
        // original promise so diagnostic failure can never repeat a market write.
        let pending: Promise<T> | undefined;
        const run = async () => work();
        const once = () => (pending ??= run());
        try {
            let value: T;
            try {
                value = await this.apm.withSpan(operation, ctx, async () => {
                    try {
                        return await once();
                    } catch (error) {
                        // SDK exceptions can contain the request URL or response body.
                        throw new Error(
                            error instanceof MarketIntakePaused
                                ? BOOK_RESULT.Paused
                                : BOOK_RESULT.Failed,
                        );
                    }
                });
            } catch {
                value = await once();
            }
            result = BOOK_RESULT.Success;
            return value;
        } catch (error) {
            if (error instanceof MarketIntakePaused)
                result = BOOK_RESULT.Paused;
            throw error;
        } finally {
            if (operation === BOOK_OPERATION.Fetch)
                observeBestEffort(() =>
                    this.metrics.gauge(BOOK_METRIC.FetchStarted, 0, { venue }),
                );
            this.duration(operation, ctx, start, result);
        }
    }

    rows(venue: string, feed: BookFeed, count: number) {
        observeBestEffort(() =>
            this.metrics.increment(BOOK_METRIC.Rows, count, {
                venue: this.venue(venue),
                feed,
            }),
        );
    }

    streamPrice(ctx: BookContext, commit: () => boolean): void {
        if (this.apm === NOOP_APM && !this.metricsEnabled) {
            commit();
            return;
        }
        const start = performance.now();
        let result: BookResult = BOOK_RESULT.Failed;
        let deferred: boolean | undefined;
        let failure: { error: unknown } | undefined;
        try {
            try {
                this.apm.withSyncSpan(BOOK_OPERATION.Stream, ctx, () => {
                    try {
                        deferred = commit();
                    } catch (error) {
                        failure = { error };
                        throw new Error(BOOK_RESULT.Failed);
                    }
                });
            } catch {
                if (failure) throw failure.error;
                if (deferred === undefined) deferred = commit();
            }
            result = deferred ? BOOK_RESULT.Paused : BOOK_RESULT.Success;
        } finally {
            this.duration(BOOK_OPERATION.Stream, ctx, start, result);
        }
    }

    capacityWait(venue: string, elapsedMs: number) {
        observeBestEffort(() =>
            this.metrics.increment(BOOK_METRIC.CapacityWait, elapsedMs / 1000, {
                venue: this.venue(venue),
            }),
        );
    }

    responseBytes(venue: string, bytes: number) {
        observeBestEffort(() =>
            this.metrics.increment(BOOK_METRIC.Bytes, bytes, {
                venue: this.venue(venue),
            }),
        );
    }

    claimDelay(venue: string, elapsedMs: number) {
        observeBestEffort(() =>
            this.metrics.histogram(
                BOOK_METRIC.ClaimDelay,
                Math.max(0, elapsedMs) / 1000,
                { venue: this.venue(venue) },
                ages,
            ),
        );
    }

    changeAge(venue: string, stage: MarketWorkStage, elapsedMs: number) {
        observeBestEffort(() =>
            this.metrics.histogram(
                BOOK_METRIC.ChangeAge,
                Math.max(0, elapsedMs) / 1000,
                { venue: this.venue(venue), stage },
                ages,
            ),
        );
    }

    listing(venue: string, outcome: ListingOutcome) {
        observeBestEffort(() =>
            this.metrics.increment(BOOK_METRIC.Listings, 1, {
                venue: this.venue(venue),
                outcome,
            }),
        );
    }

    settled(venue: string, deliveredAt: number) {
        observeBestEffort(() =>
            this.metrics.histogram(
                BOOK_METRIC.Settlement,
                Math.max(0, Date.now() - deliveredAt) / 1000,
                { venue: this.venue(venue) },
                ages,
            ),
        );
    }

    health(venue: string, sample: BookHealth, now: number) {
        const labels = { venue: this.venue(venue) };
        const age = (time: number | null) =>
            time === null ? 0 : Math.max(0, now - time) / 1000;
        observeBestEffort(() => {
            for (const stage of Object.values(BOOK_BACKLOG)) {
                const row = sample.pending.find((row) => row.stage === stage);
                this.metrics.gauge(BOOK_METRIC.Outstanding, row?.count ?? 0, {
                    ...labels,
                    stage,
                });
                this.metrics.gauge(
                    BOOK_METRIC.Oldest,
                    age(row?.oldest ?? null),
                    { ...labels, stage },
                );
            }
            this.metrics.gauge(
                BOOK_METRIC.Freshness,
                age(sample.oldestSuccess),
                labels,
            );
            this.metrics.gauge(BOOK_METRIC.Unread, sample.unread, labels);
            this.metrics.gauge(BOOK_METRIC.Sampled, now / 1000, labels);
        });
    }

    private duration(
        operation: BookOperation,
        ctx: BookContext,
        start: number,
        result: BookResult,
    ) {
        observeBestEffort(() =>
            this.metrics.histogram(
                BOOK_METRIC.Duration,
                (performance.now() - start) / 1000,
                {
                    venue: this.venue(ctx.venue),
                    operation,
                    feed: ctx.feed ?? BOOK_FEED.Orders,
                    result,
                },
                durations,
            ),
        );
    }

    private venue(venue: string) {
        return venues.has(venue) ? venue : "other";
    }
}
