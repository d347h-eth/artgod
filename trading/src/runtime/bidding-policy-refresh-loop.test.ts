import { afterEach, describe, expect, it, vi } from "vitest";
import { startBiddingPolicyRefreshLoop } from "./bidding-policy-refresh-loop.js";

afterEach(() => vi.useRealTimers());

describe("bidding policy recovery loop", () => {
    it("never overlaps recovery and joins the admitted read on shutdown", async () => {
        vi.useFakeTimers();
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        const refresh = vi.fn(() => pending);
        const onError = vi.fn();
        const loop = startBiddingPolicyRefreshLoop(refresh, 100, onError);
        await vi.advanceTimersByTimeAsync(500);
        expect(refresh).toHaveBeenCalledTimes(1);
        let stopped = false;
        const shutdown = loop.shutdown().then(() => {
            stopped = true;
        });
        await Promise.resolve();
        expect(stopped).toBe(false);
        release();
        await shutdown;
        await vi.advanceTimersByTimeAsync(500);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(onError).not.toHaveBeenCalled();
    });

    it("reports a failed read and schedules later reconciliation without clearing uncertainty", async () => {
        vi.useFakeTimers();
        const unavailable = new Error("Finalized chain evidence unavailable");
        const refresh = vi
            .fn()
            .mockRejectedValueOnce(unavailable)
            .mockResolvedValue(undefined);
        const onError = vi.fn();
        const loop = startBiddingPolicyRefreshLoop(refresh, 100, onError);
        await vi.advanceTimersByTimeAsync(200);
        expect(refresh).toHaveBeenCalledTimes(2);
        expect(onError).toHaveBeenCalledWith(unavailable);
        await loop.shutdown();
    });
});
