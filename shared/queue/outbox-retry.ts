/** Failed deliveries retain their original identity and wait outside the worker slot. */
export const OUTBOX_RETRY = {
    MaxAttempts: 5,
    RetryBaseDelayMs: 1_000,
    RetryMaxDelayMs: 60_000,
} as const;

export function outboxRetryDelayMs(
    attempts: number,
    base: number = OUTBOX_RETRY.RetryBaseDelayMs,
    max: number = OUTBOX_RETRY.RetryMaxDelayMs,
): number {
    return Math.min(max, base * 2 ** Math.max(0, attempts - 1));
}
