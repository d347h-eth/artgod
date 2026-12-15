import { VvvBrowserReader } from "../src/infra/offchain/vvv-browser.js";
import { processingTelemetry } from "./helpers/processing-observability.js";
import {
    BOOK_OPERATION,
    BOOK_RESULT,
} from "../src/application/offchain/orderbook-observability.js";
import {
    BOOK_METRIC,
    OrderbookTelemetry,
} from "../src/infra/observability/orderbook-telemetry.js";
import type { Browser } from "playwright-core";
import { insertFillFixture } from "@artgod/shared/testing/fills";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { zeroAddress, zeroHash, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { preparePlacement } from "../src/application/offchain/placement-terms.js";
import {
    EIP_712_ORDER_TYPE,
    SEAPORT_V16_ADDRESS,
    buildSeaportOrderComponents,
    buildSeaportTypedDataDomain,
    computeSeaportOrderHash,
} from "../src/application/offchain/seaport-protocol.js";
import {
    ORDERBOOK_VENUE,
    ORDERBOOK_POLICY,
    MARKET_WORK_STAGE,
} from "../src/domain/orderbook.js";
import type { SeaportOrderData } from "../src/domain/orders.js";
import { ORDER_UPDATE_REASON } from "../src/domain/order-jobs.js";
import {
    OPENSEA_REST_EVENT_TYPE,
    OFFCHAIN_OBSERVATION_CHANNEL,
} from "../src/domain/offchain-jobs.js";
const account = privateKeyToAccount(("0x" + "01".repeat(32)) as Hex),
    contract = "0x" + "1".repeat(40),
    weth = "0x" + "3".repeat(40),
    fee = "0x" + "4".repeat(40);
const secondExchange = "0x00000000006687982678b03100B9bDC8be440814",
    collectionId = 99;
const item = (itemType: string, token: string, amount: string, id = "0") => ({
    itemType,
    token,
    identifierOrCriteria: id,
    startAmount: amount,
    endAmount: amount,
});
let book: SqliteOrderbook,
    domain: SqliteOrdersDomain,
    sets: SqliteTokenSetRegistry;
beforeEach(async () => {
    setDbPath(await createTempDbPath());
    await createMigrationRunner().runMigrations();
    db.raw
        .prepare(
            "INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind,opensea_slug,bootstrap_anchor_block) VALUES(99,1,'local',?,'erc721','live','contract_all_tokens','project',1)",
        )
        .run(contract);
    db.raw
        .prepare(
            "INSERT INTO blocks(chain_id,block_number,block_hash,parent_hash,timestamp) VALUES(1,10,'block','parent',?)",
        )
        .run(Math.floor(Date.now() / 1000));
    book = new SqliteOrderbook();
    sets = new SqliteTokenSetRegistry();
    domain = new SqliteOrdersDomain(weth, async () => {
        throw Error("unexpected RPC");
    });
});
afterEach(() => {
    vi.useRealTimers();
    db.raw.close();
});
async function signed(
    side: "buy" | "sell",
    exchange = SEAPORT_V16_ADDRESS,
    salt = "1",
    restricted = false,
    quantity = "1",
) {
    const nft = item(quantity === "1" ? "2" : "3", contract, quantity, "42"),
        cash = item(
            "1",
            weth,
            side === "sell" ? "950000000000000000" : "91409500000000000",
        );
    const data: SeaportOrderData = {
        protocolAddress: exchange,
        signature: null,
        offerer: account.address.toLowerCase(),
        zone: zeroAddress,
        zoneHash: zeroHash,
        conduitKey: zeroHash,
        counter: "0",
        salt,
        orderType:
            quantity === "1"
                ? restricted
                    ? "2"
                    : "0"
                : restricted
                  ? "3"
                  : "1",
        startTime: "1700000000",
        endTime: "2100000000",
        totalOriginalConsiderationItems: side === "buy" ? "2" : "1",
        offer: [side === "sell" ? nft : cash],
        consideration:
            side === "sell"
                ? [{ ...cash, recipient: account.address }]
                : [
                      { ...nft, recipient: account.address },
                      { ...item("1", weth, "819000000000000"), recipient: fee },
                  ],
    };
    return signComponents(data);
}

async function signComponents(data: SeaportOrderData) {
    data.signature = await account.signTypedData({
        domain: buildSeaportTypedDataDomain(1, data.protocolAddress),
        types: EIP_712_ORDER_TYPE,
        primaryType: "OrderComponents",
        message: buildSeaportOrderComponents(data),
    });
    return { data, hash: computeSeaportOrderHash(data) };
}
async function baselineOpenSea() {
    const first = new SqliteOrderbook(() => Date.now() - 60000).beginRead({
        chainId: 1,
        collectionId,
        venue: ORDERBOOK_VENUE.OpenSea,
        slug: "project",
        contract,
    });
    await first.complete();
    first.close();
}
async function settle(
    venue: string,
    order: Awaited<ReturnType<typeof signed>>,
    side: "buy" | "sell",
    weak = false,
    available = true,
    outerPrice = "950000000000000000",
) {
    const { hash, data } = order,
        protocol = {
            parameters: data,
            signature: weak ? null : data.signature,
        };
    const vvv = venue === ORDERBOOK_VENUE.Vvv;
    const binding = {
        chainId: 1,
        collectionId,
        venue,
        slug: vvv ? "111k" : "project",
        contract,
    };
    const read = book.beginRead(binding);
    read.observe({
        source: venue,
        chainId: 1,
        collectionId,
        orderId: hash,
        channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
        receivedAt: Date.now(),
        dedupeKey: hash,
        eventType: vvv
            ? side === "sell"
                ? "listing"
                : "offer"
            : side === "sell"
              ? OPENSEA_REST_EVENT_TYPE.Listing
              : OPENSEA_REST_EVENT_TYPE.ItemOffer,
        payload: vvv
            ? {
                  hash,
                  side: side === "sell" ? "listing" : "offer",
                  status: "active",
                  fillable: available,
                  updatedAt: 1700000000000,
                  counterparty: fee,
                  order: protocol,
              }
            : {
                  order_hash: hash,
                  order_created_at: Math.floor(Date.now() / 1000) - 5,
                  chain: "ethereum",
                  protocol_data: protocol,
                  protocol_address: weak ? fee : data.protocolAddress,
                  remaining_quantity: 1,
                  price: {
                      currency: "WETH",
                      decimals: 18,
                      value: outerPrice,
                      current: { value: outerPrice },
                  },
              },
    });
    read.close();
    await settleLatestChange();
}
async function settleLatestChange() {
    const id = Number(
        db.raw
            .prepare("SELECT MAX(change_id) FROM orderbook_changes")
            .pluck()
            .get(),
    );
    const row = book.change(id, collectionId)!;
    const work = {
        changeId: id,
        generation: row.generation,
        collectionId,
        chainId: row.chain_id,
    };
    await preparePlacement(work, book, sets, weth);
    domain.settlePreparedPlacement(work, book);
}
async function withdrawOpenSea() {
    const empty = book.beginRead({
        chainId: 1,
        collectionId,
        venue: ORDERBOOK_VENUE.OpenSea,
        slug: "project",
        contract,
    });
    try {
        await empty.complete();
    } finally {
        empty.close();
    }
    await settleLatestChange();
}

it.each(["same day", "historical"])(
    "keeps the native hash and linked VVV price reference distinct (%s)",
    async (timing) => {
        // settle() posts five seconds before receipt. Straddle midnight in one run.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(
            Date.parse(
                timing === "historical"
                    ? "2026-12-13T00:00:02Z"
                    : "2026-12-13T00:00:10Z",
            ),
        );
        book = new SqliteOrderbook();
        await baselineOpenSea();
        await settle(
            ORDERBOOK_VENUE.OpenSea,
            await signed("buy", SEAPORT_V16_ADDRESS, "2"),
            "buy",
        );
        const order = await signed("sell");
        await settle(ORDERBOOK_VENUE.Vvv, order, "sell");
        expect(
            db.raw.prepare("SELECT count(*) FROM activities").pluck().get(),
        ).toBe(0);
        await settle(ORDERBOOK_VENUE.OpenSea, order, "sell");
        const applied = db.raw
            .prepare(
                "SELECT native_id,order_id,listing_posted_at FROM orderbook_placements WHERE listing_posted_at IS NOT NULL",
            )
            .get() as {
            native_id: string;
            order_id: string;
            listing_posted_at: number;
        };
        expect(applied.native_id).toBe(order.hash);
        expect(applied.order_id).not.toBe(order.hash);
        expect(applied.listing_posted_at).toBeGreaterThan(0);
        expect(
            db.raw
                .prepare(
                    "SELECT order_id,token_id,source_name,price,currency FROM activities",
                )
                .all(),
        ).toEqual([
            {
                token_id: "42",
                order_id: applied.order_id,
                source_name: ORDERBOOK_VENUE.OpenSea,
                price: "950000000000000000",
                currency: weth,
            },
        ]);
    },
);

it.each(["sell", "buy"] as const)(
    "restores a withdrawn verified %s price only for matching unsigned components and exchange",
    async (side) => {
        const venue = ORDERBOOK_VENUE.OpenSea;
        const order = await signed(side);
        await settle(venue, order, side);
        const placement = () =>
            db.raw
                .prepare(
                    "SELECT p.present,p.price,p.restricted,o.execution_hash FROM orderbook_placements p JOIN orders o ON o.id=p.order_id",
                )
                .get();
        const before = placement();
        expect(before).toMatchObject({
            present: 1,
            execution_hash: order.hash,
            price: expect.any(String),
        });
        await withdrawOpenSea();
        expect(placement()).toMatchObject({ present: 0, price: null });
        await settle(venue, order, side, true);
        expect(placement()).toMatchObject({ present: 1, price: null });
        const unsigned = { ...order, data: { ...order.data, signature: null } };
        await settle(
            venue,
            { ...unsigned, data: { ...unsigned.data, salt: "101" } },
            side,
        );
        expect(placement()).toMatchObject({ present: 1, price: null });
        // No second omission. The last sighting already marked the source present.
        await settle(venue, unsigned, side, false, true, "17");
        expect(placement()).toEqual(before);
        const changed = structuredClone(unsigned);
        const payment =
            side === "sell"
                ? changed.data.consideration[0]!
                : changed.data.offer[0]!;
        payment.startAmount = payment.endAmount = "1500000000000000000";
        await settle(venue, changed, side);
        expect(placement()).toEqual(before);
        await settle(venue, unsigned, side, false, true, "42");
        expect(placement()).toEqual(before);
    },
);

it("never prices a zero-consideration sale from the outer REST price, even after withdrawal", async () => {
    const { data } = await signed("sell");
    data.consideration = [];
    data.totalOriginalConsiderationItems = "0";
    const order = await signComponents(data);
    const quote = () =>
        db.raw
            .prepare(
                "SELECT p.present,p.price,o.price AS gross,o.execution_hash FROM orderbook_placements p JOIN orders o ON o.id=p.order_id",
            )
            .get();
    await settle(ORDERBOOK_VENUE.OpenSea, order, "sell");
    const first = quote();
    await withdrawOpenSea();
    await settle(
        ORDERBOOK_VENUE.OpenSea,
        { ...order, data: { ...data, signature: null } },
        "sell",
        false,
        true,
        "123",
    );
    expect(quote()).toEqual({
        present: 1,
        price: null,
        gross: null,
        execution_hash: order.hash,
    });
    expect(first).toEqual(quote());
    expect(
        db.raw.prepare("SELECT count(*) FROM orderbook_routes").pluck().get(),
    ).toBe(0);
});

it("does not publish an unsigned offer in a different currency as a WETH bid via its outer price", async () => {
    const { data } = await signed("buy");
    data.offer[0]!.token = fee;
    data.consideration = data.consideration.slice(0, 1);
    data.totalOriginalConsiderationItems = "1";
    data.signature = null;
    const order = { data, hash: computeSeaportOrderHash(data) };
    await settle(ORDERBOOK_VENUE.OpenSea, order, "buy", false, true, "123");
    expect(
        db.raw.prepare("SELECT present,price FROM orderbook_placements").get(),
    ).toEqual({ present: 1, price: null });
    expect(
        db.raw.prepare("SELECT count(*) FROM orderbook_routes").pluck().get(),
    ).toBe(0);
});

it("links verified copies, keeps exchanges separate and preserves a fill under weaker later evidence", async () => {
    const first = await signed("sell");
    await settle(ORDERBOOK_VENUE.OpenSea, first, "sell");
    await settle(ORDERBOOK_VENUE.Vvv, first, "sell");
    expect(
        db.raw
            .prepare(
                "SELECT count(DISTINCT order_id) FROM orderbook_placements",
            )
            .pluck()
            .get(),
    ).toBe(1);
    const second = await signed("sell", secondExchange);
    expect(second.hash).toBe(first.hash);
    await settle(ORDERBOOK_VENUE.OpenSea, second, "sell");
    expect(
        db.raw
            .prepare(
                "SELECT count(DISTINCT order_id) FROM orderbook_placements",
            )
            .pluck()
            .get(),
    ).toBe(2);
    await domain.handleOrderUpdateById({
        chainId: 1,
        collectionId,
        reason: ORDER_UPDATE_REASON.Fill,
        orderId: first.hash,
        protocolAddress: SEAPORT_V16_ADDRESS,
        blockNumber: 10,
        blockHash: "block",
    });
    await settle(ORDERBOOK_VENUE.Vvv, first, "sell", true);
    expect(
        db.raw
            .prepare(
                "SELECT venue FROM orderbook_routes WHERE fillability_status='fillable'",
            )
            .pluck()
            .all(),
    ).toEqual([ORDERBOOK_VENUE.OpenSea]);
});
it("retains a matching protocol cancellation observed before either venue lists", async () => {
    await baselineOpenSea();
    const order = await signed("sell");
    await domain.handleOrderUpdateById({
        chainId: 1,
        reason: ORDER_UPDATE_REASON.Cancel,
        orderId: order.hash,
        protocolAddress: SEAPORT_V16_ADDRESS,
        blockNumber: 10,
        blockHash: "block",
    });
    await settle(ORDERBOOK_VENUE.Vvv, order, "sell");
    await settle(ORDERBOOK_VENUE.OpenSea, order, "sell");
    expect(
        db.raw.prepare("SELECT count(*) FROM activities").pluck().get(),
    ).toBe(0);
    expect(
        db.raw
            .prepare(
                "SELECT count(*) FROM orderbook_routes WHERE fillability_status='fillable'",
            )
            .pluck()
            .get(),
    ).toBe(0);
    expect(
        db.raw
            .prepare(
                "SELECT count(*) FROM orders WHERE fillability_status='cancelled'",
            )
            .pluck()
            .get(),
    ).toBe(1);
});
it("keeps a cancelled source-only order retired across weaker data without applying that cancellation to another exchange", async () => {
    const order = await signed("buy");
    order.data.signature = null;
    await settle(ORDERBOOK_VENUE.OpenSea, order, "buy");
    await domain.handleOrderUpdateById({
        chainId: 1,
        collectionId,
        reason: ORDER_UPDATE_REASON.Cancel,
        orderId: order.hash,
        blockNumber: 10,
        blockHash: "block",
        protocolAddress: SEAPORT_V16_ADDRESS,
    });
    const visible = () =>
        db.raw
            .prepare(
                "SELECT protocol_address FROM orderbook_routes WHERE fillability_status='fillable'",
            )
            .pluck()
            .all();
    await settle(
        ORDERBOOK_VENUE.OpenSea,
        { ...order, data: { ...order.data, salt: "1234567" } },
        "buy",
        true,
    );
    expect(visible()).toEqual([]);
    const independent = await signed("buy", secondExchange);
    expect(independent.hash).toBe(order.hash);
    await settle(ORDERBOOK_VENUE.OpenSea, independent, "buy");
    expect(visible()).toEqual([secondExchange.toLowerCase()]);
});
it.each(["before", "after"] as const)(
    "applies exchange cancellations %s an unsigned OpenSea sighting without linking its execution",
    async (timing) => {
        const order = await signed("buy");
        const unsigned = { ...order, data: { ...order.data, signature: null } };
        const cancel = (protocolAddress: string, orderId = order.hash) =>
            domain.handleOrderUpdateById({
                chainId: 1,
                orderId,
                protocolAddress,
                blockNumber: 10,
                blockHash: "block",
                reason: ORDER_UPDATE_REASON.Cancel,
            });
        if (timing === "before") await cancel(SEAPORT_V16_ADDRESS);
        await settle(ORDERBOOK_VENUE.OpenSea, unsigned, "buy");
        const stored = () =>
            db.raw
                .prepare(
                    "SELECT fillability_status,execution_hash FROM orders WHERE id=?",
                )
                .get(order.hash);
        if (timing === "after") {
            await cancel(secondExchange);
            expect(stored()).toEqual({
                fillability_status: "fillable",
                execution_hash: null,
            });
            await cancel(SEAPORT_V16_ADDRESS);
        }
        expect(stored()).toEqual({
            fillability_status: "cancelled",
            execution_hash: null,
        });
        const fabricated = {
            ...unsigned,
            hash: ("0x" + "7".repeat(64)) as typeof order.hash,
        };
        await settle(ORDERBOOK_VENUE.OpenSea, fabricated, "buy");
        await cancel(SEAPORT_V16_ADDRESS, fabricated.hash);
        expect(
            db.raw
                .prepare("SELECT fillability_status FROM orders WHERE id=?")
                .pluck()
                .get(fabricated.hash),
        ).toBe("fillable");
    },
);

it.each(["before", "after"] as const)(
    "recognizes a captured full fill %s an unsigned OpenSea sighting",
    async (timing) => {
        const order = await signed("buy");
        order.data.signature = null;
        const recordFill = async () => {
            const execution = insertFillFixture({
                chainId: 1,
                collectionId,
                contract,
                tokenId: "42",
                txHash: "filled",
                logIndex: 1,
                blockNumber: 10,
                blockTimestamp: Math.floor(Date.now() / 1000),
                orderId: order.hash,
                blockHash: "block",
            });
            db.raw
                .prepare(
                    "UPDATE fill_executions SET protocol_address=? WHERE id=?",
                )
                .run(SEAPORT_V16_ADDRESS, execution);
            await domain.handleOrderUpdateById({
                chainId: 1,
                collectionId,
                orderId: order.hash,
                reason: ORDER_UPDATE_REASON.Fill,
                blockHash: "block",
                blockNumber: 10,
                protocolAddress: SEAPORT_V16_ADDRESS,
            });
        };
        if (timing === "before") await recordFill();
        await settle(ORDERBOOK_VENUE.OpenSea, order, "buy");
        if (timing === "after") await recordFill();
        expect(
            db.raw
                .prepare(
                    "SELECT fillability_status,execution_hash FROM orders WHERE id=?",
                )
                .get(order.hash),
        ).toEqual({ fillability_status: "filled", execution_hash: null });
    },
);

it("exposes the original inline bid and seller proceeds at the same per-NFT scale", async () => {
    const order = await signed("buy", SEAPORT_V16_ADDRESS, "3", false, "2");
    const gross = "45704750000000000",
        net = "45295250000000000";
    await domain.handleOrderUpsert({
        chainId: 1,
        collectionId,
        orderId: order.hash,
        kind: "seaport",
        side: "buy",
        source: ORDERBOOK_VENUE.OpenSea,
        sourceScopeKind: "token",
        maker: order.data.offerer,
        contract,
        tokenId: "42",
        quantity: "2",
        currency: weth,
        price: gross,
        seaportData: order.data,
        observedAt: Math.floor(Date.now() / 1000),
    });
    const prices = () =>
        db.raw
            .prepare(
                "SELECT gross_price AS gross,price AS proceeds FROM orderbook_routes WHERE id=?",
            )
            .get(order.hash);
    expect(prices()).toEqual({ gross, proceeds: net });
});

it("prices cash by net seller proceeds, keeps gross funding and derives restrictions only from signed data", async () => {
    const open = await signed("buy");
    await settle(ORDERBOOK_VENUE.Vvv, open, "buy");
    expect(
        db.raw.prepare("SELECT price,restricted FROM orderbook_routes").get(),
    ).toEqual({ price: "90590500000000000", restricted: 0 });
    expect(db.raw.prepare("SELECT price FROM orders").pluck().get()).toBe(
        "91409500000000000",
    );
    const restricted = await signed("buy", SEAPORT_V16_ADDRESS, "2", true);
    await settle(ORDERBOOK_VENUE.Vvv, restricted, "buy");
    await settle(ORDERBOOK_VENUE.Vvv, restricted, "buy", true);
    expect(
        db.raw
            .prepare("SELECT count(*) FROM orderbook_routes WHERE restricted=1")
            .pluck()
            .get(),
    ).toBe(1);
});

it("settles a fillability revision with the same venue timestamp without reopening a completed proof", async () => {
    const order = await signed("sell");
    await settle(ORDERBOOK_VENUE.Vvv, order, "sell");
    db.raw.prepare("UPDATE orders SET validated_at=123").run();
    db.raw.prepare("UPDATE order_validation_demand SET pending=0").run();
    await settle(ORDERBOOK_VENUE.Vvv, order, "sell", false, false);
    expect(
        db.raw.prepare("SELECT present,price FROM orderbook_placements").get(),
    ).toEqual({ present: 1, price: null });
    expect(
        db.raw.prepare("SELECT count(*) FROM orderbook_routes").pluck().get(),
    ).toBe(0);
    await settle(ORDERBOOK_VENUE.Vvv, order, "sell");
    await settle(ORDERBOOK_VENUE.OpenSea, order, "sell");
    expect(
        db.raw.prepare("SELECT count(*) FROM orderbook_routes").pluck().get(),
    ).toBe(2);
    expect(
        db.raw.prepare("SELECT validated_at FROM orders").pluck().all(),
    ).toEqual([123]);
    expect(
        db.raw
            .prepare(
                "SELECT count(*) FROM order_validation_demand WHERE pending=1",
            )
            .pluck()
            .get(),
    ).toBe(0);
});

it("merges provisional OpenSea hydration without stranding chain-triggered validation", async () => {
    const order = await signed("sell");
    await settle(ORDERBOOK_VENUE.OpenSea, order, "sell", true);
    db.raw
        .prepare(
            "UPDATE order_validation_demand SET minimum_block=10,pending=1 WHERE order_id=?",
        )
        .run(order.hash);
    await settle(ORDERBOOK_VENUE.Vvv, order, "sell");
    expect(db.raw.prepare("SELECT count(*) FROM orders").pluck().get()).toBe(2);
    await settle(ORDERBOOK_VENUE.OpenSea, order, "sell");
    expect(db.raw.prepare("SELECT count(*) FROM orders").pluck().get()).toBe(1);
    expect(
        db.raw
            .prepare(
                "SELECT count(DISTINCT order_id) FROM orderbook_placements",
            )
            .pluck()
            .get(),
    ).toBe(1);
    expect(
        db.raw
            .prepare(
                "SELECT minimum_block FROM order_validation_demand WHERE pending=1",
            )
            .pluck()
            .all(),
    ).toEqual([10]);
});

it("exposes the same gross bid and seller proceeds on both venues for a multi-unit cash offer", async () => {
    const order = await signed("buy", SEAPORT_V16_ADDRESS, "3", false, "2");
    await settle(ORDERBOOK_VENUE.Vvv, order, "buy");
    await settle(ORDERBOOK_VENUE.OpenSea, order, "buy");
    const rows = db.raw
        .prepare(
            "SELECT venue,gross_price,price,quantity FROM orderbook_routes ORDER BY venue",
        )
        .all();
    const unitPrices = {
        gross_price: "45704750000000000",
        price: "45295250000000000",
        quantity: "2",
    };
    expect(rows).toEqual([
        { venue: ORDERBOOK_VENUE.OpenSea, ...unitPrices },
        { venue: ORDERBOOK_VENUE.Vvv, ...unitPrices },
    ]);
});

it("continues across VVV browser pages to accept a fillability correction while new introductions are paused", async () => {
    book = new SqliteOrderbook(Date.now, { newOrders: 1, total: 3 });
    const order = await signed("sell");
    await settle(ORDERBOOK_VENUE.Vvv, order, "sell");
    const market = book.bind({
        venue: ORDERBOOK_VENUE.Vvv,
        chainId: 1,
        collectionId,
        slug: "111k",
        contract,
    })!;
    const quote = () =>
        db.raw
            .prepare("SELECT price FROM orderbook_routes WHERE native_id=?")
            .pluck()
            .get(order.hash);
    expect(quote()).toBeTruthy();
    const pending = book.beginRead(market);
    pending.observe({
        source: market.venue,
        chainId: 1,
        collectionId,
        channel: "reconcile",
        eventType: "listing",
        dedupeKey: "pending",
        receivedAt: Date.now(),
        orderId: "pending",
        payload: {},
    });
    pending.close();
    const newOrder = { hash: "0x" + "7".repeat(64), side: "listing" };
    const correction = {
        hash: order.hash,
        side: "listing",
        fillable: false,
        status: "active",
        order: { parameters: order.data, signature: order.data.signature },
    };
    const rows = [
        ...Array.from({ length: ORDERBOOK_POLICY.pageRows }, () => newOrder),
        correction,
    ];
    const telemetry = await processingTelemetry();
    const bytes = Buffer.byteLength(JSON.stringify(rows));
    const response = {
        responseBytes: bytes,
        headersMs: 20,
        bodyMs: 100,
        parseMs: 5,
    };
    const page = {
        on() {},
        off() {},
        isClosed: () => false,
        goto: async () => ({ ok: () => true }),
        url: () => "https://www.vvv.so/api/111k/artists",
        evaluateHandle: async () => ({
            evaluate: async (
                slice: (
                    state: { rows: typeof rows; response: typeof response },
                    input: { from: number; count: number },
                ) => unknown,
                input: { from: number; count: number },
            ) => slice({ rows, response }, input),
            dispose: async () => {},
        }),
    };
    const reader = new VvvBrowserReader(
        book,
        async () =>
            ({
                isConnected: () => true,
                newPage: async () => page,
                close: async () => {},
            }) as unknown as Browser,
        new OrderbookTelemetry(telemetry.apm, telemetry.metrics),
    );
    try {
        await expect(
            reader.read(
                {
                    market,
                    attempt: 1,
                    expiresAt: Date.now() + 60000,
                    fetchId: 1,
                },
                () => true,
                new AbortController().signal,
                () => {
                    throw Error("incomplete read finished");
                },
            ),
        ).rejects.toThrow("waiting for settlement");
        expect(
            await telemetry.value(BOOK_METRIC.Rows, { venue: market.venue }),
        ).toBe(rows.length);
        expect(await telemetry.value(BOOK_METRIC.Bytes)).toBe(bytes);
        expect(await telemetry.value(BOOK_METRIC.CapacityWait)).toBeGreaterThan(
            0,
        );
        expect(
            await telemetry.value(BOOK_METRIC.Duration + "_count", {
                operation: BOOK_OPERATION.Snapshot,
                result: BOOK_RESULT.Paused,
            }),
        ).toBe(1);
        expect(
            telemetry.apm.spans.filter(
                (s) => s.name === BOOK_OPERATION.BrowserTransfer,
            ),
        ).toHaveLength(2);
        expect(
            db.raw
                .prepare(
                    "SELECT cutoff FROM orderbook_markets WHERE market_id=?",
                )
                .pluck()
                .get(market.marketId),
        ).toBe(0);
        const work = book.due(MARKET_WORK_STAGE.Prepare, 1).at(-1)!;
        await preparePlacement(work, book, sets, weth);
        domain.settlePreparedPlacement(work, book);
        expect(quote()).toBeUndefined();
    } finally {
        await reader.close();
    }
});
