import { expect, it } from "vitest";
import { HttpTokenBucket } from "./http-token-bucket.js";

it("cancels a queued permit without waiting for or spending another caller's tokens", async () => {
    let now = 0;
    let resume!: () => void;
    const refill = new Promise<void>((resolve) => {
        resume = resolve;
    });
    const bucket = new HttpTokenBucket(
        [{ capacity: 2, requestsPerSecond: 2 }],
        () => now,
        () => {
            if (now > 0) throw new Error("cancelled request spent a permit");
            return refill;
        },
    );
    await bucket.wait([2]);
    const first = bucket.wait([1]);
    const controller = new AbortController();
    const cancelled = bucket.wait([1], controller.signal);
    const last = bucket.wait([1]);
    controller.abort(new Error("expired"));
    await expect(cancelled).rejects.toThrow("expired");
    now = 1000;
    resume();
    await Promise.all([first, last]);
});
