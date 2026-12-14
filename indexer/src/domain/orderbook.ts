import { UnsupportedJob } from "./unsupported-job.js";
import type {
    OffchainOrderRawPayload,
    SnapshotListing,
} from "./offchain-jobs.js";
import type { OrderUpsertPayload } from "./order-jobs.js";
import type { JobEnvelope } from "./jobs.js";
import { ORDERBOOK_VENUE } from "@artgod/shared/market-data/orders";

export { ORDERBOOK_VENUE };
export type MarketBinding = {
    refreshMs?: number;
    chainId: number;
    collectionId: number;
    venue: string;
    slug: string;
    contract: string;
};
export type Market = MarketBinding & { marketId: number };
export const ORDERBOOK_JOB = {
    Raw: "offchain.order.change",
    Apply: "orders.apply-placement",
    Fetch: "orderbook.fetch",
} as const;
export const ORDERBOOK_POLICY = {
    refreshMs: 15 * 60_000,
    attemptMs: 30_000,
    stalledMs: 15 * 60_000,
    receiptLifetimeMs: 24 * 60 * 60_000,
    receiptsPerMarket: 100000,
    receiptsTotal: 200000,
    attempts: 5,
    pageRows: 100,
    maxResponseBytes: 64 * 1024 * 1024,
    fetchTimeoutMs: 5 * 60_000,
    idleMs: 5_000,
    workPollMs: 100,
} as const;
export const MARKET_PENDING_LIMITS = { newOrders: 128, total: 256 } as const;
export type MarketPendingLimits = { newOrders: number; total: number };
export class InvalidMarketEvidence extends Error {}
export class MarketIntakePaused extends Error {
    constructor(
        readonly marketId: number,
        readonly newOrderOnly = false,
    ) {
        super(`Market ${marketId} is waiting for settlement`);
        this.name = "MarketIntakePaused";
    }
}
/** A refused introduction makes this read incomplete. Later entries may still be
 * corrections or replacements which fit the market's reserved capacity. */
export function pacedMarketRead(
    read: SourceRead,
    signal: AbortSignal,
    waited?: (ms: number) => void,
) {
    let skipped: MarketIntakePaused | undefined;
    return {
        async observe(raw: OffchainOrderRawPayload) {
            signal.throwIfAborted();
            try {
                if (skipped) read.observe(raw);
                else await observeWithCapacity(read, raw, signal, waited);
            } catch (error) {
                if (
                    !(error instanceof MarketIntakePaused) ||
                    !error.newOrderOnly
                )
                    throw error;
                skipped = error;
            }
        },
        complete(sourceTime?: number) {
            if (skipped) throw skipped;
            return read.complete(sourceTime);
        },
        close: () => read.close(),
    };
}
export async function observeWithCapacity(
    read: SourceRead,
    raw: OffchainOrderRawPayload,
    signal?: AbortSignal,
    waited?: (ms: number) => void,
) {
    const until = Date.now() + 1000;
    for (;;) {
        signal?.throwIfAborted();
        try {
            read.observe(raw);
            return;
        } catch (error) {
            if (!(error instanceof MarketIntakePaused) || Date.now() >= until)
                throw error;
            const start = performance.now();
            await new Promise<void>((resolve) => setTimeout(resolve, 25));
            waited?.(performance.now() - start);
        }
    }
}
export type ChangeRef = { changeId: number; generation: number };
export type MarketWork = ChangeRef & { chainId: number; collectionId: number };
export type DueMarketWork = MarketWork & {
    venue: string;
    marketId: number;
    position: number;
    deliveredAt: number;
    observedAt: number;
};
export const MARKET_WORK_STAGE = {
    Prepare: "prepare",
    Settle: "settle",
} as const;
export type MarketWorkStage =
    (typeof MARKET_WORK_STAGE)[keyof typeof MARKET_WORK_STAGE];
/** SQLite already owns these previously published references, including after a
 * purge. Consume only correctly routed, identifiable notices as redundant wakes. */
export function isPreviousPriceNotice(
    job: JobEnvelope,
    kind: typeof ORDERBOOK_JOB.Raw | typeof ORDERBOOK_JOB.Apply,
    chainId: number,
) {
    if (job.kind !== kind) return false;
    const ref = job.payload as Partial<ChangeRef> | null;
    const validId = (id: unknown) =>
        typeof id === "number" && Number.isSafeInteger(id) && id > 0;
    if (
        job.chainId !== chainId ||
        !validId(job.collectionId) ||
        !validId(ref?.changeId) ||
        !validId(ref?.generation)
    )
        throw new UnsupportedJob("Invalid previous orderbook reference");
    return true;
}
export type PlacementTerms = {
    snapshotListing?: SnapshotListing;
    unavailable?: boolean;
    order: OrderUpsertPayload | null;
    price: string | null;
    restricted: boolean;
    verifiedHash: string | null;
    componentHash?: string | null;
};
export const UNPRICED_PLACEMENT: PlacementTerms = {
    order: null,
    price: null,
    restricted: false,
    verifiedHash: null,
};
export type MarketChange = {
    change_id: number;
    market_id: number;
    collection_id: number;
    chain_id: number;
    venue: string;
    contract: string;
    native_id: string;
    material_position: number;
    position: number;
    present: number;
    fingerprint: string;
    observed_at: number;
    confirmed_at: number;
    raw_json: string | null;
    terms_json: string | null;
    replacement_id: number | null;
    seller_target: string | null;
    generation: number;
    delivered_at: number;
    settled_at: number | null;
    quarantined_at: number | null;
};
export type SourceRead = {
    readonly position?: number;
    observe(raw: OffchainOrderRawPayload): void;
    /** Optional build time in Unix seconds for cached source snapshots. */
    complete(sourceTime?: number): Promise<number>;
    close(): void;
};
export interface SourceIntake {
    beginRead(
        binding: MarketBinding,
        guard?: () => boolean,
        finish?: () => void,
    ): SourceRead;
    /** Commit the optional event publication even if the price is unchanged or intake is paused. */
    observeStream(
        binding: MarketBinding,
        raw: OffchainOrderRawPayload,
        eventJob?: JobEnvelope,
    ): void;
}
