import { setTimeout as sleep } from "node:timers/promises";
import {
    asRecord,
    tryParseAddress,
    tryParseHash,
} from "@artgod/shared/offchain/normalizer-utils";
import { HttpTokenBucket } from "@artgod/shared/network/http-token-bucket";
import { fetchWithHttpRequestTimeout } from "@artgod/shared/network/http-fetch-resilience";
import {
    BOOK_OPERATION,
    NOOP_ORDERBOOK_OBSERVER,
    type BookContext,
    type OrderbookObserver,
} from "../../application/offchain/orderbook-observability.js";
import {
    type VvvListing,
    type VvvListingsApiPort,
    type VvvListingsSnapshot,
} from "../../application/offchain/vvv-listings-orderbook-sync.js";
import { MarketReadError } from "../../application/offchain/market-fetch.js";
import { isReceivedSnapshotSecond } from "../../domain/offchain-jobs.js";
import { ORDERBOOK_POLICY } from "../../domain/orderbook.js";

const VVV_ORIGIN = "https://www.vvv.so";
const VVV_REQUESTS_PER_MINUTE = 60;
const VVV_LISTINGS_RATE_LIMIT = {
    capacity: 1,
    requestsPerSecond: VVV_REQUESTS_PER_MINUTE / 60,
};

type ListingsRateLimiter = Pick<HttpTokenBucket, "wait">;

/** Fetches VVV's one-call, current ETH artwork listings snapshot. */
export class VvvListingsApiAdapter implements VvvListingsApiPort {
    private readonly rateLimiter: ListingsRateLimiter;

    constructor(
        private readonly observer: OrderbookObserver = NOOP_ORDERBOOK_OBSERVER,
        private readonly fetchImpl: typeof fetch = fetch,
        rateLimiter?: ListingsRateLimiter,
    ) {
        this.rateLimiter =
            rateLimiter ?? new HttpTokenBucket([VVV_LISTINGS_RATE_LIMIT]);
    }

    async getListings(
        slug: string,
        context: BookContext,
        signal: AbortSignal,
    ): Promise<VvvListingsSnapshot> {
        await this.observer.measure(BOOK_OPERATION.VvvRateLimit, context, () =>
            this.rateLimiter.wait([1]),
        );
        return this.observer.measure(
            BOOK_OPERATION.VvvRequest,
            context,
            async () => {
                signal.throwIfAborted();
                const startedAt = performance.now();
                const url = new URL(
                    `/api/${encodeURIComponent(slug)}/listings`,
                    VVV_ORIGIN,
                );
                const response = await fetchWithHttpRequestTimeout(
                    this.fetchImpl,
                    url,
                    {
                        method: "GET",
                        headers: { Accept: "application/json" },
                        redirect: "error",
                        signal,
                    },
                    ORDERBOOK_POLICY.attemptMs,
                );
                const headersAt = performance.now();
                if (new URL(response.url || url.href).origin !== VVV_ORIGIN) {
                    await response.body?.cancel().catch(() => undefined);
                    throw new Error("VVV listings API changed origin");
                }
                if (!response.ok) {
                    const retryAfterMs =
                        response.status === 429
                            ? parseRetryAfter(
                                  response.headers.get("retry-after"),
                              )
                            : undefined;
                    const requestId = response.headers.get("x-vercel-id");
                    const mitigated =
                        response.headers.get("x-vercel-mitigated") ===
                        "challenge";
                    await response.body?.cancel().catch(() => undefined);
                    throw new MarketReadError(
                        new Error(
                            `VVV listings API returned HTTP ${response.status}`,
                        ),
                        {
                            operation: BOOK_OPERATION.VvvRequest,
                            httpStatus: response.status,
                            ...(retryAfterMs !== undefined
                                ? { retryAfterMs }
                                : {}),
                            ...(mitigated ? { vercelMitigated: true } : {}),
                            ...(requestId && isSafeRequestId(requestId)
                                ? { requestId }
                                : {}),
                        },
                    );
                }
                const parsed = await parseJsonResponse(response, signal);
                const parseStartedAt = performance.now();
                const snapshot = normalizeListingsResponse(parsed.value);
                return {
                    ...snapshot,
                    responseBytes: parsed.responseBytes,
                    headersMs: headersAt - startedAt,
                    bodyMs: parseStartedAt - headersAt,
                    parseMs: performance.now() - parseStartedAt,
                };
            },
        );
    }
}

async function parseJsonResponse(
    response: Response,
    signal: AbortSignal,
): Promise<{ value: unknown; responseBytes: number }> {
    if (!response.body)
        throw new Error("VVV returned an empty listings response");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let responseBytes = 0;
    try {
        while (true) {
            signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) break;
            responseBytes += chunk.value.byteLength;
            if (responseBytes > ORDERBOOK_POLICY.maxResponseBytes) {
                await reader.cancel();
                throw new Error(
                    "VVV listings response exceeded its read limit",
                );
            }
            body += decoder.decode(chunk.value, { stream: true });
        }
        body += decoder.decode();
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    }
    try {
        return { value: JSON.parse(body) as unknown, responseBytes };
    } catch {
        throw new Error("VVV listings API returned invalid JSON");
    }
}

function normalizeListingsResponse(
    value: unknown,
): Omit<
    VvvListingsSnapshot,
    "responseBytes" | "headersMs" | "bodyMs" | "parseMs"
> {
    const body = asRecord(value);
    if (!isReceivedSnapshotSecond(body.updatedAt, Date.now()))
        throw new Error(
            "VVV listings API returned an invalid updatedAt build time",
        );
    if (
        !isSafeInteger(body.chainId) ||
        !isSafeInteger(body.count) ||
        !Array.isArray(body.listings)
    ) {
        throw new Error("VVV listings API returned an incomplete snapshot");
    }
    const contract = tryParseAddress(body.contract);
    if (!contract || body.count !== body.listings.length) {
        throw new Error(
            "VVV listings API returned a mismatched snapshot count",
        );
    }
    const listings = body.listings.map(normalizeListing);
    return {
        chainId: body.chainId,
        contract,
        count: body.count,
        updatedAt: body.updatedAt,
        listings,
    };
}

function normalizeListing(value: unknown): VvvListing {
    const row = asRecord(value);
    const orderHash = tryParseHash(row.orderHash);
    const seller = tryParseAddress(row.seller);
    const priceWei = unsignedDecimal(row.priceWei);
    const buyerPaysWei = unsignedDecimal(row.buyerPaysWei);
    const tokenId =
        typeof row.tokenId === "number" &&
        Number.isSafeInteger(row.tokenId) &&
        row.tokenId >= 0
            ? String(row.tokenId)
            : null;
    if (
        !orderHash ||
        !seller ||
        !priceWei ||
        !buyerPaysWei ||
        !tokenId ||
        BigInt(buyerPaysWei) < BigInt(priceWei) ||
        !isUnixSeconds(row.listedAt) ||
        !isUnixSeconds(row.expiresAt) ||
        row.expiresAt <= row.listedAt
    ) {
        throw new Error("VVV listings API returned an invalid listing");
    }
    return {
        orderHash,
        tokenId,
        seller,
        priceWei,
        buyerPaysWei,
        listedAt: row.listedAt,
        expiresAt: row.expiresAt,
    };
}

function unsignedDecimal(value: unknown): string | null {
    return typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)
        ? value
        : null;
}

function isUnixSeconds(value: unknown): value is number {
    return isSafeInteger(value) && value > 0;
}

function isSafeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value);
}

function parseRetryAfter(value: string | null): number | undefined {
    if (!value) return undefined;
    const seconds = /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
    const delay =
        seconds === null ? Date.parse(value) - Date.now() : seconds * 1000;
    return Number.isSafeInteger(delay) ? Math.max(0, delay) : undefined;
}

function isSafeRequestId(value: string): boolean {
    return value.length <= 128 && /^[a-zA-Z0-9:._-]+$/.test(value);
}
