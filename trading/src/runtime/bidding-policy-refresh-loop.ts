export type BiddingPolicyRefreshLoop = { shutdown(): Promise<void> };

/** One bounded refresh at a time; shutdown joins its last reconciliation before process exit. */
export function startBiddingPolicyRefreshLoop(
    refresh: () => Promise<void>,
    pollMs: number,
    onError: (error: unknown) => void,
): BiddingPolicyRefreshLoop {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = Promise.resolve();
    const schedule = () => {
        if (stopped) return;
        timer = setTimeout(() => {
            inFlight = refresh().catch(onError).finally(schedule);
        }, pollMs);
    };
    schedule();
    return {
        async shutdown() {
            stopped = true;
            clearTimeout(timer);
            await inFlight;
        },
    };
}
