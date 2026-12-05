import { existsSync } from "node:fs";
import { resolveProjectPath } from "@artgod/shared/utils/paths";
import { type Browser, type Page } from "playwright-core";
import {
    asRecord,
    tryParseHash,
} from "@artgod/shared/offchain/normalizer-utils";
import {
    observeWithCapacity,
    ORDERBOOK_POLICY,
    type SourceIntake,
} from "../../domain/orderbook.js";
import { OFFCHAIN_OBSERVATION_CHANNEL } from "../../domain/offchain-jobs.js";
import type { MarketReader } from "../../application/offchain/market-fetch.js";

const origin = "https://www.vvv.so";
export class VvvBrowserReader {
    private browser?: Browser;
    private page?: Page;
    constructor(
        private readonly intake: SourceIntake,
        private readonly launch: () => Promise<Browser> = async () => {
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
    ) {}
    readonly read: MarketReader = async (
        { market, fetchId },
        current,
        signal,
        finish,
    ) => {
        const read = this.intake.beginRead(market, current, finish);
        const stop = () => {
            void this.close();
        };
        signal.addEventListener("abort", stop, { once: true });
        try {
            signal.throwIfAborted();
            if (!current()) throw new Error("Orderbook fetch claim expired");
            if (!this.browser?.isConnected()) {
                this.browser = await this.launch();
                this.page = undefined;
            }
            signal.throwIfAborted();
            if (!this.page || this.page.isClosed()) {
                this.page = await this.browser.newPage();
                const seed = await this.page.goto(
                    `${origin}/api/${encodeURIComponent(market.slug)}/artists`,
                    {
                        waitUntil: "domcontentloaded",
                        timeout: ORDERBOOK_POLICY.attemptMs,
                    },
                );
                if (!seed?.ok() || new URL(this.page.url()).origin !== origin) {
                    await this.page.close();
                    this.page = undefined;
                    throw new Error(
                        `VVV origin returned HTTP ${seed?.status()}`,
                    );
                }
            }
            const orders = await this.page.evaluateHandle(
                async ({ path, timeout, chainId, contract, maxBytes }) => {
                    const response = await fetch(path, {
                        headers: { Accept: "application/json" },
                        cache: "no-store",
                        signal: AbortSignal.timeout(timeout),
                    });
                    if (!response.ok)
                        throw new Error(
                            `VVV orderbook returned HTTP ${response.status}`,
                        );
                    if (!response.body)
                        throw new Error("VVV returned an empty response");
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
                            throw new Error(
                                "VVV response exceeded its read limit",
                            );
                        }
                        text += decoder.decode(chunk.value, { stream: true });
                    }
                    const state = JSON.parse(text + decoder.decode());
                    if (
                        Number(state.chainId) !== chainId ||
                        String(state.contract).toLowerCase() !== contract ||
                        !Array.isArray(state.orders)
                    )
                        throw new Error(
                            "VVV returned an incomplete or mismatched orderbook",
                        );
                    return state.orders as unknown[];
                },
                {
                    path: `/api/${encodeURIComponent(market.slug)}/state?orders=1`,
                    timeout: ORDERBOOK_POLICY.attemptMs,
                    chainId: market.chainId,
                    contract: market.contract,
                    maxBytes: 64 * 1024 * 1024,
                },
            );
            try {
                for (let offset = 0; ; offset += ORDERBOOK_POLICY.pageRows) {
                    signal.throwIfAborted();
                    if (!current())
                        throw new Error("Orderbook fetch claim expired");
                    const page = await orders.evaluate(
                        (rows, { from, count }) =>
                            rows.slice(from, from + count),
                        { from: offset, count: ORDERBOOK_POLICY.pageRows },
                    );
                    for (const entry of page) {
                        const body = asRecord(entry),
                            nativeId = tryParseHash(body.hash);
                        if (!nativeId)
                            throw new Error(
                                "VVV order missing a venue identity",
                            );
                        await observeWithCapacity(
                            read,
                            {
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
                            },
                            signal,
                        );
                    }
                    if (page.length < ORDERBOOK_POLICY.pageRows) break;
                }
            } finally {
                await orders.dispose();
            }
            await read.complete();
        } finally {
            signal.removeEventListener("abort", stop);
            read.close();
        }
    };
    async close() {
        const browser = this.browser;
        this.page = undefined;
        this.browser = undefined;
        await browser?.close();
    }
}
