import { AsyncLocalStorage } from "node:async_hooks";
import type { JobEnvelope } from "../domain/jobs.js";
import {
    ORDERBOOK_JOB,
    ORDERBOOK_POLICY as policy,
} from "../domain/orderbook.js";
const deadlines = new AsyncLocalStorage<number>();

export function isMarketDelivery(job: JobEnvelope) {
    return job.kind === ORDERBOOK_JOB.Raw || job.kind === ORDERBOOK_JOB.Apply;
}
export function checkDeliveryDeadline() {
    const at = deadlines.getStore();
    if (at !== undefined && Date.now() >= at)
        throw new Error("Orderbook delivery deadline expired");
}
export async function withinDeliveryDeadline(
    job: JobEnvelope,
    run: () => Promise<void>,
) {
    if (!isMarketDelivery(job)) return run();
    const at = Math.min(
        Date.now() + policy.attemptMs,
        job.scheduledAt + policy.deadlineMs,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    await deadlines.run(at, async () => {
        checkDeliveryDeadline();
        try {
            await Promise.race([
                run(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () =>
                            reject(
                                new Error(
                                    "Orderbook delivery attempt timed out",
                                ),
                            ),
                        Math.max(1, at - Date.now()),
                    );
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    });
}
