/** Stop admitting work on failure and drain in-flight handlers before releasing the caller's lease. */
export async function mapWithConcurrency<T>(
    items: readonly T[],
    concurrency: number,
    handler: (item: T, index: number) => Promise<void>,
): Promise<void> {
    let cursor = 0;
    let failure: { error: unknown } | undefined;
    async function work(): Promise<void> {
        while (!failure && cursor < items.length) {
            const index = cursor++;
            try {
                await handler(items[index]!, index);
            } catch (error) {
                failure ??= { error };
            }
        }
    }
    const workers = Math.min(items.length, Math.max(1, concurrency));
    await Promise.all(Array.from({ length: workers }, work));
    if (failure) throw failure.error;
}
