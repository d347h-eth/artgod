import assert from "node:assert/strict";
import { createServer } from "node:http";
import { it } from "node:test";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { db } from "@artgod/shared/database";
import { initRuntimeApm } from "@artgod/shared/observability/apm";
import { createPrometheusMetrics } from "@artgod/shared/observability/metrics";
import { logger } from "@artgod/shared/utils";
import { createBlockspaceFixture } from "../../backend/src/testing/blockspace-fixture.js";
import {
    FETCH_STATUS,
    VenueReader,
} from "../src/application/offchain/market-fetch.js";
import {
    BOOK_OPERATION,
    BOOK_RESULT,
} from "../src/application/offchain/orderbook-observability.js";
import { ORDERBOOK_VENUE } from "../src/domain/orderbook.js";
import { VvvBrowserReader } from "../src/infra/offchain/vvv-browser.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { SqliteOpenSeaOrderbookRuns } from "../src/infra/offchain/sqlite-orderbook-runs.js";
import {
    BOOK_METRIC,
    OrderbookTelemetry,
} from "../src/infra/observability/orderbook-telemetry.js";

it("exports the actual SQLite fetch and Chromium phases for a successful read and a network failure", async (t) => {
    const exports: Buffer[] = [];
    const collector = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        exports.push(Buffer.concat(chunks));
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    collector.listen(0, "127.0.0.1");
    await once(collector, "listening");
    t.after(
        () => new Promise<void>((resolve) => collector.close(() => resolve())),
    );
    const address = collector.address();
    assert.ok(address && typeof address === "object");
    const apm = await initRuntimeApm({
        enabled: true,
        serviceNamespace: "orderbook.fixture",
        worker: "reader",
        chainId: 1,
        spanProfiles: { enabled: false },
        profiles: { enabled: false, pyroscopeUrl: "" },
        traces: {
            enabled: true,
            otlpHttpUrl: `http://127.0.0.1:${address.port}/v1/traces`,
        },
    });
    const metrics = await createPrometheusMetrics({
        collectProcessMetrics: false,
    });
    assert.ok(metrics);
    const observer = new OrderbookTelemetry(apm.apm, metrics);
    const fixture = await createBlockspaceFixture();
    t.after(() => fixture.close());
    const { address: contract } = db.raw
        .prepare("SELECT address FROM collections WHERE collection_id=?")
        .get(fixture.collectionId) as { address: string };
    const book = new SqliteOrderbook();
    const venue = ORDERBOOK_VENUE.Vvv;
    const market = book.bind({
        chainId: 1,
        collectionId: fixture.collectionId,
        venue,
        contract,
        slug: "111k",
    })!;
    const state = JSON.stringify({
        chainId: 1,
        contract,
        orders: [{ hash: "0x" + "1".repeat(64), side: "listing" }],
    });
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: "block" });
    let rejectState = false;
    await context.route("**/*", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/111k/artists")
            return route.fulfill({
                contentType: "application/json",
                body: "[]",
            });
        if (path === "/api/111k/state" && !rejectState)
            return route.fulfill({
                contentType: "application/json",
                body: state,
            });
        return route.abort("connectionreset");
    });
    const vvv = new VvvBrowserReader(
        book,
        async () => ({
            isConnected: () => browser.isConnected(),
            newPage: () => context.newPage(),
            close: () => browser.close(),
        }),
        observer,
    );
    const runs = new SqliteOpenSeaOrderbookRuns();
    const reader = new VenueReader(
        1,
        venue,
        runs,
        vvv.read,
        60_000,
        Date.now,
        observer,
    );
    const warnings = t.mock.method(logger, "warn", () => {});
    try {
        assert.equal(runs.schedule(1, venue, Date.now()).length, 1);
        await reader.check();
        assert.equal(book.diagnostics(market.marketId).pending, 1);
        rejectState = true;
        db.raw
            .prepare(
                "UPDATE orderbook_markets SET next_fetch_at=0 WHERE market_id=?",
            )
            .run(market.marketId);
        assert.equal(runs.schedule(1, venue, Date.now()).length, 1);
        await reader.check();
    } finally {
        await apm.stop();
    }
    const scrape = await metrics.metricsText();
    for (const result of [BOOK_RESULT.Success, BOOK_RESULT.Failed]) {
        const attempts = scrape
            .split("\n")
            .filter(
                (line) =>
                    line.startsWith(
                        "artgod_indexer_" + BOOK_METRIC.Duration + "_count{",
                    ) &&
                    line.includes(BOOK_OPERATION.Fetch) &&
                    line.includes(`result="${result}"`),
            );
        assert.equal(attempts.length, 1);
        assert.ok(attempts[0]!.endsWith(" 1"));
    }
    const bytes = scrape
        .split("\n")
        .find((line) =>
            line.startsWith("artgod_indexer_" + BOOK_METRIC.Bytes + "{"),
        );
    assert.ok(bytes?.endsWith(" " + Buffer.byteLength(state)));
    assert.ok(
        warnings.mock.calls.some(
            (call) =>
                call.arguments[1]?.browserError === "net::ERR_CONNECTION_RESET",
        ),
    );
    const persisted = db.raw
        .prepare(
            "SELECT run_id AS fetchId,retry_at AS nextEligibleAt,status FROM opensea_orderbook_runs WHERE market_id=? AND status=?",
        )
        .get(market.marketId, FETCH_STATUS.Pending) as {
        fetchId: number;
        nextEligibleAt: number;
        status: string;
    };
    assert.ok(
        warnings.mock.calls.some(
            (call) =>
                call.arguments[1]?.fetchId === persisted.fetchId &&
                call.arguments[1]?.nextEligibleAt ===
                    persisted.nextEligibleAt &&
                call.arguments[1]?.status === persisted.status,
        ),
    );
    const wire = Buffer.concat(exports);
    for (const name of [
        BOOK_OPERATION.Fetch,
        BOOK_OPERATION.Snapshot,
        BOOK_OPERATION.BrowserReady,
        BOOK_OPERATION.BrowserRead,
        BOOK_OPERATION.BrowserTransfer,
        BOOK_OPERATION.Intake,
        BOOK_OPERATION.Finalize,
    ])
        assert.ok(wire.includes(name), `Missing OTLP span ${name}`);
    assert.ok(!wire.includes(state));
    type Span = {
        name: string;
        traceId: string;
        spanId: string;
        parentSpanId?: string;
        attributes: {
            key: string;
            value: { intValue?: number | string; doubleValue?: number };
        }[];
    };
    type Batch = { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] };
    const spans = exports.flatMap((body) =>
        (JSON.parse(body.toString()) as Batch).resourceSpans.flatMap(
            (resource) => resource.scopeSpans.flatMap((scope) => scope.spans),
        ),
    );
    const attempts = spans.filter((s) => s.name === BOOK_OPERATION.Fetch);
    const snapshots = spans.filter((s) => s.name === BOOK_OPERATION.Snapshot);
    assert.equal(attempts.length, 2);
    assert.equal(snapshots.length, 2);
    const intake = spans.find((s) => s.name === BOOK_OPERATION.Intake);
    assert.ok(intake);
    for (const key of ["headersMs", "bodyMs", "parseMs", "responseBytes"]) {
        const value = intake.attributes.find((a) => a.key === key)?.value;
        const measured = Number(value?.intValue ?? value?.doubleValue);
        assert.ok(Number.isFinite(measured) && measured >= 0, key);
        if (key === "responseBytes")
            assert.equal(measured, Buffer.byteLength(state));
    }
    for (const snapshot of snapshots)
        assert.ok(
            attempts.some(
                (attempt) =>
                    attempt.traceId === snapshot.traceId &&
                    attempt.spanId === snapshot.parentSpanId,
            ),
        );
});
