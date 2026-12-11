import { existsSync } from "node:fs";
import { resolveProjectPath } from "@artgod/shared/utils/paths";
import { type Browser, type Page, type Request } from "playwright-core";
import {
    asRecord,
    tryParseHash,
} from "@artgod/shared/offchain/normalizer-utils";
import {
    type Market,
    ORDERBOOK_POLICY,
    type SourceIntake,
} from "../../domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    type OffchainOrderRawPayload,
} from "../../domain/offchain-jobs.js";
import { collectMarketSnapshot } from "../../application/offchain/market-snapshot.js";
import {
    BOOK_FEED,
    BOOK_OPERATION,
    NOOP_ORDERBOOK_OBSERVER,
} from "../../application/offchain/orderbook-observability.js";
import {
    MarketReadError,
    type FetchClaim,
    type MarketReader,
} from "../../application/offchain/market-fetch.js";

const origin = "https://www.vvv.so";
type ReaderBrowser = Pick<Browser, "isConnected" | "newPage" | "close">;
/** @deprecated Runtime reconciliation uses VVV's listings API. Retained for existing packaged browser resources. */
export class VvvBrowserReader {
    private browser?: ReaderBrowser;
    private page?: Page;
    constructor(
        private readonly intake: SourceIntake,
        private readonly launch: () => Promise<ReaderBrowser> = async () => {
            const packaged = resolveProjectPath(
                `indexer/orderbook-browser/${process.platform}-${process.arch}`,
            );
            if (existsSync(packaged))
                process.env.PLAYWRIGHT_BROWSERS_PATH = packaged;
            return (await import("playwright-core")).chromium.launch({
                headless: true,
                timeout: ORDERBOOK_POLICY.attemptMs,
            });
        },
        private readonly observer = NOOP_ORDERBOOK_OBSERVER,
    ) {}
    readonly read: MarketReader = async (claim, current, signal, finish) => {
        const { market, fetchId } = claim;
        const stop = () => {
            void this.close();
        };
        signal.addEventListener("abort", stop, { once: true });
        try {
            await collectMarketSnapshot(
                this.intake,
                market,
                fetchId,
                current,
                signal,
                finish,
                this.observer,
                (observe) => this.collectPages(claim, current, signal, observe),
            );
        } finally {
            signal.removeEventListener("abort", stop);
        }
    };
    private async collectPages(
        { market, fetchId, attempt }: FetchClaim,
        current: () => boolean,
        signal: AbortSignal,
        observe: (raw: OffchainOrderRawPayload) => Promise<void>,
    ) {
        const ctx = {
            venue: market.venue,
            fetchId,
            attempt,
            marketId: market.marketId,
            collectionId: market.collectionId,
        };
        signal.throwIfAborted();
        if (!current()) throw new Error("Orderbook fetch claim expired");
        const browserPage = await this.observer.measure(
            BOOK_OPERATION.BrowserReady,
            ctx,
            () => this.readyPage(market, signal),
        );
        const path = `/api/${encodeURIComponent(market.slug)}/state?orders=1`;
        const orders = await this.observer.measure(
            BOOK_OPERATION.BrowserRead,
            ctx,
            async () => {
                // Chromium can report an aborted request even when this read returns a valid book.
                let browserError: string | undefined;
                const rememberFailure = (request: Request) => {
                    if (request.url() !== origin + path) return;
                    const reason = request.failure()?.errorText;
                    browserError = reason?.match(/^net::ERR_[A-Z0-9_]+\b/)?.[0];
                };
                browserPage.on("requestfailed", rememberFailure);
                try {
                    return await browserPage.evaluateHandle(fetchVvvState, {
                        path,
                        timeout: ORDERBOOK_POLICY.attemptMs,
                        chainId: market.chainId,
                        contract: market.contract,
                        maxBytes: ORDERBOOK_POLICY.maxResponseBytes,
                    });
                } catch (error) {
                    if (!browserError) throw error;
                    throw new MarketReadError(error, {
                        operation: BOOK_OPERATION.BrowserRead,
                        browserError,
                    });
                } finally {
                    browserPage.off("requestfailed", rememberFailure);
                }
            },
        );
        try {
            for (let offset = 0; ; offset += ORDERBOOK_POLICY.pageRows) {
                signal.throwIfAborted();
                if (!current())
                    throw new Error("Orderbook fetch claim expired");
                const pageCtx = {
                    ...ctx,
                    page: 1 + offset / ORDERBOOK_POLICY.pageRows,
                };
                const { page, response } = await this.observer.measure(
                    BOOK_OPERATION.BrowserTransfer,
                    pageCtx,
                    () =>
                        orders.evaluate(
                            ({ rows, response }, { from, count }) => ({
                                page: rows.slice(from, from + count),
                                response: from === 0 ? response : undefined,
                            }),
                            { from: offset, count: ORDERBOOK_POLICY.pageRows },
                        ),
                );
                if (response)
                    this.observer.responseBytes(
                        market.venue,
                        response.responseBytes,
                    );
                this.observer.rows(market.venue, BOOK_FEED.Orders, page.length);
                await this.observer.measure(
                    BOOK_OPERATION.Intake,
                    { ...pageCtx, ...response, rows: page.length },
                    async () => {
                        for (const entry of page) {
                            const body = asRecord(entry),
                                nativeId = tryParseHash(body.hash);
                            if (!nativeId)
                                throw new Error(
                                    "VVV order missing a venue identity",
                                );
                            await observe({
                                source: market.venue,
                                chainId: market.chainId,
                                collectionId: market.collectionId,
                                receivedAt: Date.now(),
                                channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                                orderId: nativeId,
                                dedupeKey: `${fetchId}:${nativeId}`,
                                eventType: String(body.side),
                                runId: fetchId,
                                payload: body,
                            });
                        }
                    },
                );
                if (page.length < ORDERBOOK_POLICY.pageRows) break;
            }
        } finally {
            await orders.dispose();
        }
    }
    private async readyPage(
        market: Market,
        signal: AbortSignal,
    ): Promise<Page> {
        if (!this.browser?.isConnected()) {
            const browser = await this.launch();
            if (signal.aborted) {
                await browser.close();
                signal.throwIfAborted();
            }
            this.browser = browser;
            this.page = undefined;
        }
        signal.throwIfAborted();
        if (this.page && !this.page.isClosed()) return this.page;

        const page = await this.browser.newPage();
        try {
            signal.throwIfAborted();
            const seed = await page.goto(
                `${origin}/api/${encodeURIComponent(market.slug)}/artists`,
                {
                    waitUntil: "domcontentloaded",
                    timeout: ORDERBOOK_POLICY.attemptMs,
                },
            );
            signal.throwIfAborted();
            if (!seed?.ok() || new URL(page.url()).origin !== origin)
                throw new Error(`VVV origin returned HTTP ${seed?.status()}`);
            // Only a page at the verified origin can service subsequent relative fetches.
            this.page = page;
            return page;
        } catch (error) {
            // A concurrent browser shutdown can already have disposed this page.
            await page.close().catch(() => {});
            throw error;
        }
    }
    async close() {
        const browser = this.browser;
        this.page = undefined;
        this.browser = undefined;
        await browser?.close();
    }
}

// Playwright serializes this function into the browser. Keep it self-contained.
async function fetchVvvState({
    path,
    timeout,
    chainId,
    contract,
    maxBytes,
}: {
    path: string;
    timeout: number;
    chainId: number;
    contract: string;
    maxBytes: number;
}) {
    const started = performance.now();
    const response = await fetch(path, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(timeout),
    });
    const headersAt = performance.now();
    if (!response.ok)
        throw new Error(`VVV orderbook returned HTTP ${response.status}`);
    if (!response.body) throw new Error("VVV returned an empty response");
    // Limit decompressed bytes, including chunked responses. Keep the full
    // array in the browser so only one page crosses into the worker at a time.
    const reader = response.body.getReader(),
        decoder = new TextDecoder();
    let bytes = 0,
        text = "";
    for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) {
            await reader.cancel();
            throw new Error("VVV response exceeded its read limit");
        }
        text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const parseAt = performance.now();
    const state = JSON.parse(text);
    const parseMs = performance.now() - parseAt;
    if (
        Number(state.chainId) !== chainId ||
        String(state.contract).toLowerCase() !== contract ||
        !Array.isArray(state.orders)
    )
        throw new Error("VVV returned an incomplete or mismatched orderbook");
    return {
        rows: state.orders as unknown[],
        response: {
            responseBytes: bytes,
            headersMs: headersAt - started,
            bodyMs: parseAt - headersAt,
            parseMs,
        },
    };
}
