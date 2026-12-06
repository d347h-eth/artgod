import type { OffchainOrderRawPayload } from "./offchain-jobs.js";
import type { OrderUpsertPayload } from "./order-jobs.js";
import type { JobEnvelope } from "./jobs.js";
import { QUEUE_NAMES } from "./queues.js";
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
export function isMarketDeliveryQueue(queue: string) {
    return (
        queue === QUEUE_NAMES.OffchainOrdersRaw ||
        queue === QUEUE_NAMES.OrdersUpsert ||
        queue === QUEUE_NAMES.OrderLifecycle
    );
}
export const ORDERBOOK_JOB = {
    Raw: "offchain.order.change",
    Apply: "orders.apply-placement",
    Fetch: "orderbook.fetch",
} as const;
export const ORDERBOOK_POLICY = {
    refreshMs: 15 * 60_000,
    attemptMs: 30_000,
    deadlineMs: 15 * 60_000,
    receiptLifetimeMs: 24 * 60 * 60_000,
    receiptsPerMarket: 100000,
    receiptsTotal: 200000,
    attempts: 5,
    pageRows: 100,
    fetchTimeoutMs: 5 * 60_000,
    idleMs: 5_000,
} as const;
export const MARKET_PENDING_LIMITS = { newOrders: 128, total: 256 } as const;
export type MarketPendingLimits = { newOrders: number; total: number };
export class MarketIntakePaused extends Error {
    constructor(readonly marketId: number) {
        super(`Market ${marketId} is waiting for settlement`);
        this.name = "MarketIntakePaused";
    }
}
export async function observeWithCapacity(
    read: SourceRead,
    raw: OffchainOrderRawPayload,
    signal?: AbortSignal,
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
            await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }
    }
}
export type ChangeRef = { changeId: number; generation: number };
export type PlacementTerms = {
    unavailable?: boolean;
    order: OrderUpsertPayload | null;
    price: string | null;
    restricted: boolean;
    verifiedHash: string | null;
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
export function changeEnvelope(
    change: MarketChange,
    normalized: boolean,
): JobEnvelope<ChangeRef> {
    const queue = !normalized
        ? QUEUE_NAMES.OffchainOrdersRaw
        : change.present || change.replacement_id
          ? QUEUE_NAMES.OrdersUpsert
          : QUEUE_NAMES.OrderLifecycle;
    return {
        kind: normalized ? ORDERBOOK_JOB.Apply : ORDERBOOK_JOB.Raw,
        queue,
        payload: { changeId: change.change_id, generation: change.generation },
        jobId: `${queue}:placement:${change.change_id}:${change.generation}`,
        chainId: change.chain_id,
        collectionId: change.collection_id,
        scheduledAt: change.delivered_at,
        attempt: 0,
    };
}
export type SourceRead = {
    observe(raw: OffchainOrderRawPayload): void;
    complete(): Promise<number>;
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
