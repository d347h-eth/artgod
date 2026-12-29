import { describe, expect, it, vi } from "vitest";
import { logger } from "../utils/logger.js";
import {
    HTTP_RETRY_AFTER_CLAMPED,
    HTTP_REDIRECT_STATUS,
    HTTP_RETRY_AFTER_HEADER,
    MAX_HTTP_RETRY_AFTER_MS,
    readRetryAfterMs,
    HTTP_RETRYABLE_STATUS,
    fetchWithHttpResilience,
    fetchTokenMetadataResponse,
    getHttpFetchRetryDelayMs,
    HttpFetchRequestTimeoutError,
    HttpFetchRetryableStatusError,
    type HttpFetchResilienceConfig,
} from "./http-fetch-resilience.js";

const TEST_HTTP_FETCH_RESILIENCE: HttpFetchResilienceConfig = {
    requestTimeoutMs: 1000,
    retryPolicy: {
        maxAttempts: 3,
        baseDelayMs: 25,
        maxDelayMs: 60,
    },
};

describe("bounded Retry-After", () => {
    const read = (value: string) =>
        readRetryAfterMs(new Headers({ [HTTP_RETRY_AFTER_HEADER]: value }));

    it("preserves short delays and caps both epoch-like seconds and HTTP dates without logging header text", () => {
        const now = Date.UTC(2026, 11, 29);
        const clock = vi.spyOn(Date, "now").mockReturnValue(now);
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
        try {
            expect(read("2")).toBe(2000);
            expect(read("nonsense")).toBeUndefined();
            expect(read(new Date(now - 1000).toUTCString())).toBe(0);
            expect(
                read(new Date(now + MAX_HTTP_RETRY_AFTER_MS).toUTCString()),
            ).toBe(MAX_HTTP_RETRY_AFTER_MS);
            expect(warn).not.toHaveBeenCalled();
            for (const [header, requestedMs] of [
                ["1798550400", 1_798_550_400_000],
                [
                    new Date(now + 2 * MAX_HTTP_RETRY_AFTER_MS).toUTCString(),
                    2 * MAX_HTTP_RETRY_AFTER_MS,
                ],
            ] as const) {
                expect(read(header)).toBe(MAX_HTTP_RETRY_AFTER_MS);
                expect(warn).toHaveBeenLastCalledWith(
                    HTTP_RETRY_AFTER_CLAMPED,
                    { requestedMs, cappedMs: MAX_HTTP_RETRY_AFTER_MS },
                );
            }
            expect(read("9".repeat(400))).toBe(MAX_HTTP_RETRY_AFTER_MS);
            expect(warn).toHaveBeenLastCalledWith(HTTP_RETRY_AFTER_CLAMPED, {
                requestedMs: Number.MAX_SAFE_INTEGER,
                requestedMsOverflow: true,
                cappedMs: MAX_HTTP_RETRY_AFTER_MS,
            });
        } finally {
            clock.mockRestore();
            warn.mockRestore();
        }
    });
});

describe("metadata gateway redirects", () => {
    it.each([200, HTTP_REDIRECT_STATUS.Found])(
        "negotiates a headerless 302 once with the same URL and deadline (HTTP %i)",
        async (status) => {
            const input = "https://gateway.example/123";
            const redirect = Response.json(
                { location: "//untrusted.example/123" },
                { status: HTTP_REDIRECT_STATUS.Found },
            );
            const fetcher = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(redirect)
                .mockResolvedValueOnce(new Response("{}", { status }));
            vi.stubGlobal("fetch", fetcher);
            try {
                const response = await fetchTokenMetadataResponse({
                    input,
                    config: TEST_HTTP_FETCH_RESILIENCE,
                });
                expect(response.status).toBe(status);
                expect(fetcher).toHaveBeenCalledTimes(2);
                const [[, first], [url, next]] = fetcher.mock.calls;
                expect(redirect.bodyUsed).toBe(true);
                expect(url).toBe(input);
                expect(next?.signal).toBe(first?.signal);
                expect(new Headers(next?.headers).get("accept")).toBe("*/*");
            } finally {
                vi.unstubAllGlobals();
            }
        },
    );
});

describe("fetchWithHttpResilience", () => {
    it("retries failed fetch attempts with bounded exponential backoff", async () => {
        const sleeps: number[] = [];
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockRejectedValueOnce(new Error("network unavailable"))
            .mockResolvedValueOnce(
                new Response("retry", {
                    status: HTTP_RETRYABLE_STATUS.ServiceUnavailable,
                }),
            )
            .mockResolvedValueOnce(new Response("ok", { status: 200 }));

        const response = await fetchWithHttpResilience({
            input: "https://metadata.example/token/1",
            config: TEST_HTTP_FETCH_RESILIENCE,
            fetchImpl,
            sleep: async (ms) => {
                sleeps.push(ms);
            },
        });

        expect(await response.text()).toBe("ok");
        expect(fetchImpl).toHaveBeenCalledTimes(3);
        expect(sleeps).toEqual([25, 50]);
    });

    it("throws the final retryable status after attempts are exhausted", async () => {
        const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
            new Response("unavailable", {
                status: HTTP_RETRYABLE_STATUS.ServiceUnavailable,
            }),
        );

        await expect(
            fetchWithHttpResilience({
                input: "https://metadata.example/token/1",
                config: {
                    ...TEST_HTTP_FETCH_RESILIENCE,
                    retryPolicy: {
                        ...TEST_HTTP_FETCH_RESILIENCE.retryPolicy,
                        maxAttempts: 2,
                    },
                },
                fetchImpl,
                sleep: async () => {},
            }),
        ).rejects.toBeInstanceOf(HttpFetchRetryableStatusError);

        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("does not retry caller-aborted requests", async () => {
        const controller = new AbortController();
        controller.abort();
        const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
            throw init?.signal?.reason ?? new Error("aborted");
        });

        await expect(
            fetchWithHttpResilience({
                input: "https://metadata.example/token/1",
                init: { signal: controller.signal },
                config: TEST_HTTP_FETCH_RESILIENCE,
                fetchImpl,
                sleep: async () => {
                    throw new Error("sleep should not be called");
                },
            }),
        ).rejects.toThrow();

        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("reports request timeouts as typed errors", async () => {
        const fetchImpl = vi.fn<typeof fetch>(
            async (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener("abort", () => {
                        reject(new Error("aborted by timeout"));
                    });
                }),
        );

        await expect(
            fetchWithHttpResilience({
                input: "https://metadata.example/token/1",
                config: {
                    requestTimeoutMs: 1,
                    retryPolicy: {
                        maxAttempts: 1,
                        baseDelayMs: 0,
                        maxDelayMs: 0,
                    },
                },
                fetchImpl,
            }),
        ).rejects.toBeInstanceOf(HttpFetchRequestTimeoutError);
    });
});

describe("getHttpFetchRetryDelayMs", () => {
    it("caps exponential retry delay", () => {
        expect(
            getHttpFetchRetryDelayMs(4, {
                baseDelayMs: 100,
                maxDelayMs: 250,
            }),
        ).toBe(250);
    });
});
