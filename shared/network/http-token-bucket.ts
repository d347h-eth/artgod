import { setTimeout as delay } from "node:timers/promises";

export type HttpTokenBucketConfig = {
    capacity: number;
    requestsPerSecond: number;
};

type Clock = () => number;
type Sleep = (milliseconds: number, signal?: AbortSignal) => Promise<void>;

/** Serializes request permits while keeping each configured bucket atomic. */
export class HttpTokenBucket {
    private readonly tokens: number[];
    private readonly lastRefillMs: number[];
    private queue: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly buckets: readonly HttpTokenBucketConfig[],
        private readonly now: Clock = Date.now,
        private readonly sleep: Sleep = sleepMs,
    ) {
        if (!buckets.length) {
            throw new Error("HTTP token bucket requires at least one limit");
        }
        for (const bucket of buckets) {
            if (
                !Number.isFinite(bucket.capacity) ||
                bucket.capacity < 1 ||
                !Number.isFinite(bucket.requestsPerSecond) ||
                bucket.requestsPerSecond < 0
            ) {
                throw new Error("Invalid HTTP token bucket limit");
            }
        }
        this.tokens = buckets.map((bucket) => bucket.capacity);
        this.lastRefillMs = buckets.map(() => this.now());
    }

    wait(costs: readonly number[], signal?: AbortSignal): Promise<void> {
        if (costs.length !== this.buckets.length) {
            throw new Error(
                "HTTP rate-limit costs do not match configured buckets",
            );
        }
        if (costs.some((cost) => !Number.isFinite(cost) || cost < 0)) {
            throw new Error("Invalid HTTP rate-limit cost");
        }
        if (signal?.aborted) return Promise.reject(signal.reason);
        if (costs.every((cost) => cost <= 0)) return Promise.resolve();

        const task = this.queue.then(() => this.acquire(costs, signal));
        this.queue = task.then(
            () => undefined,
            () => undefined,
        );
        if (!signal) return task;

        // A queued caller can time out before the previous permit is granted.
        // Its turn stays in the queue and skips the debit when reached.
        return new Promise<void>((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            task.then(resolve, reject).finally(() =>
                signal.removeEventListener("abort", abort),
            );
        });
    }

    private async acquire(
        costs: readonly number[],
        signal?: AbortSignal,
    ): Promise<void> {
        if (costs.some((cost, index) => cost > this.buckets[index]!.capacity)) {
            throw new Error("HTTP rate-limit cost exceeds bucket capacity");
        }
        while (true) {
            signal?.throwIfAborted();
            this.refill();
            if (costs.every((cost, index) => this.tokens[index]! >= cost)) {
                costs.forEach((cost, index) => {
                    this.tokens[index]! -= cost;
                });
                return;
            }

            const waitMs = Math.max(
                25,
                ...costs.map((cost, index) => {
                    const needed = Math.max(0, cost - this.tokens[index]!);
                    const rate = this.buckets[index]!.requestsPerSecond;
                    return needed === 0 || rate <= 0
                        ? 0
                        : (needed / rate) * 1000;
                }),
            );
            await this.sleep(Math.ceil(waitMs), signal);
        }
    }

    private refill(): void {
        const now = this.now();
        for (let index = 0; index < this.buckets.length; index += 1) {
            const bucket = this.buckets[index]!;
            const elapsed = Math.max(0, now - this.lastRefillMs[index]!);
            this.tokens[index] = Math.min(
                bucket.capacity,
                this.tokens[index]! +
                    (elapsed * bucket.requestsPerSecond) / 1000,
            );
            this.lastRefillMs[index] = now;
        }
    }
}

function sleepMs(milliseconds: number, signal?: AbortSignal): Promise<void> {
    return delay(milliseconds, undefined, { signal });
}
