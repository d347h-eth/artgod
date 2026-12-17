import { setTimeout as sleepMs } from "node:timers/promises";
import {
    type OpenSeaHttpRateLimiterConfig,
    type OpenSeaHttpRetryPolicy,
} from "../config/opensea-http.js";
import { logger } from "../utils/logger.js";
import { HttpTokenBucket } from "./http-token-bucket.js";

export type OpenSeaApiRetryOptions<T> = {
    component: string;
    action: string;
    retryPolicy: OpenSeaHttpRetryPolicy;
    call: () => Promise<T>;
    shouldRetry?: (error: unknown) => boolean;
    onRetryScheduled?: (context: {
        attempt: number;
        delayMs: number;
        error: unknown;
    }) => void;
    sleep?: (ms: number) => Promise<void>;
    signal?: AbortSignal;
};

// Token-bucket limiter shared by OpenSea REST adapters.
export class OpenSeaApiRateLimiter {
    private readonly buckets: HttpTokenBucket;

    constructor(config: OpenSeaHttpRateLimiterConfig) {
        this.buckets = new HttpTokenBucket([
            {
                capacity: Math.max(1, config.getMax),
                requestsPerSecond: Math.max(0, config.getRefillPerSecond),
            },
            {
                capacity: Math.max(1, config.postMax),
                requestsPerSecond: Math.max(0, config.postRefillPerSecond),
            },
        ]);
    }

    async wait(
        getCost: number,
        postCost: number,
        signal?: AbortSignal,
    ): Promise<void> {
        return this.buckets.wait([getCost, postCost], signal);
    }
}

// Retries OpenSea REST calls with bounded exponential backoff and jitter.
export async function retryOpenSeaApiCall<T>(
    options: OpenSeaApiRetryOptions<T>,
): Promise<T> {
    const sleep =
        options.sleep ??
        ((ms: number) => sleepMs(ms, undefined, { signal: options.signal }));
    const maxAttempts = Math.max(1, options.retryPolicy.maxAttempts);
    let attempt = 0;
    let lastError: unknown;

    while (attempt < maxAttempts) {
        options.signal?.throwIfAborted();
        try {
            return await options.call();
        } catch (error) {
            lastError = error;
            attempt += 1;
            if (
                options.signal?.aborted ||
                attempt >= maxAttempts ||
                options.shouldRetry?.(error) === false
            ) {
                break;
            }
            const delayMs = getOpenSeaApiRetryDelayMs(
                attempt,
                options.retryPolicy,
            );
            logger.warn("OpenSea API call failed; retrying", {
                component: options.component,
                action: options.action,
                attempt,
                delayMs,
                error: String(error),
            });
            options.onRetryScheduled?.({ attempt, delayMs, error });
            await sleep(delayMs);
        }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

// Computes jittered bounded exponential backoff for OpenSea API retries.
export function getOpenSeaApiRetryDelayMs(
    attempt: number,
    policy: OpenSeaHttpRetryPolicy,
): number {
    const baseDelay = Math.min(
        policy.maxDelayMs,
        policy.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)),
    );
    const jitter = baseDelay * policy.jitterRatio * (Math.random() * 2 - 1);
    return Math.max(0, baseDelay + jitter);
}
