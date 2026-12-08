import { VvvBrowserReader } from "../src/infra/offchain/vvv-browser.js";
import type { Browser } from "playwright-core";
import { beforeEach, afterEach, it, expect } from "vitest";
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
afterEach(() => db.raw.close());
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
    data.signature = await account.signTypedData({
        domain: buildSeaportTypedDataDomain(1, exchange),
        types: EIP_712_ORDER_TYPE,
        primaryType: "OrderComponents",
        message: buildSeaportOrderComponents(data),
    });
    return { data, hash: computeSeaportOrderHash(data) };
}
async function settle(
    venue: string,
    order: Awaited<ReturnType<typeof signed>>,
    side: "buy" | "sell",
    weak = false,
    available = true,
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
                  chain: "ethereum",
                  protocol_data: protocol,
                  protocol_address: weak ? fee : data.protocolAddress,
                  remaining_quantity: 1,
                  price: {
                      currency: "WETH",
                      decimals: 18,
                      value: "950000000000000000",
                  },
              },
    });
    read.close();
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

it("compares the same per-NFT seller proceeds on both venues for a multi-unit cash offer", async () => {
    const order = await signed("buy", SEAPORT_V16_ADDRESS, "3", false, "2");
    await settle(ORDERBOOK_VENUE.Vvv, order, "buy");
    await settle(ORDERBOOK_VENUE.OpenSea, order, "buy");
    const rows = db.raw
        .prepare("SELECT price,quantity FROM orderbook_routes ORDER BY venue")
        .all();
    expect(rows).toEqual([
        { price: "45295250000000000", quantity: "2" },
        { price: "45295250000000000", quantity: "2" },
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
    const page = {
        isClosed: () => false,
        goto: async () => ({ ok: () => true }),
        url: () => "https://www.vvv.so/api/111k/artists",
        evaluateHandle: async () => ({
            evaluate: async (
                _fn: unknown,
                { from, count }: { from: number; count: number },
            ) => rows.slice(from, from + count),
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
