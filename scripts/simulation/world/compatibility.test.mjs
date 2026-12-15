import assert from "node:assert/strict";
import test from "node:test";
import { ViemRpcProvider } from "../../../indexer/src/infra/rpc/viem.ts";
import { handleOpenSeaEvent } from "../../../indexer/src/runtime/opensea-stream-event.ts";
import {
    normalizeOpenSeaMetadataRefresh,
    normalizeOpenSeaEvent,
    normalizeOpenSeaOrderUpdate,
} from "../../../indexer/src/application/offchain/opensea-normalize.ts";
import { placementTerms } from "../../../indexer/src/application/offchain/placement-terms.ts";
import { VvvListingsOrderbookSync } from "../../../indexer/src/application/offchain/vvv-listings-orderbook-sync.ts";
import { VvvListingsApiAdapter } from "../../../indexer/src/infra/offchain/vvv-listings-api.ts";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OFFCHAIN_ORDER_SOURCE,
} from "../../../indexer/src/domain/offchain-jobs.ts";
import {
    isErc721TokenAbsentError,
    ERC721_OWNERSHIP_ABI,
} from "../../../shared/evm/erc721-ownership.ts";
import { startWorldServer } from "./server.mjs";
import { multiVenueWorld } from "./vvv.mjs";
import { metadataStreamEvent, CONTRACT_ABI } from "./wire.mjs";
import { createSeaportOrderValidationFactory } from "../../../indexer/src/application/offchain/seaport-validation-batch.ts";
import { OPENSEA_REST_EVENT_TYPE } from "../../../indexer/src/domain/offchain-jobs.ts";
import {
    ORDER_STATUS,
    ORDER_SOURCE_STATUS,
} from "../../../indexer/src/domain/orders.ts";
import { createSimulationWorld } from "./world.mjs";
import { revalidationStreamEvent } from "./wire.mjs";

function rpc(server) {
    return new ViemRpcProvider({
        endpoints: [{ url: server.rpcUrl, weight: 1 }],
        logChunkSize: 100,
        retryPolicy: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
    });
}
async function stream(ledger, raw) {
    const seen = [],
        refresh = [],
        touched = [];
    const collections = [ledger.addresses.nft, ledger.addresses.buyer].map(
        (address, id) => ({
            id: id + 1,
            chainId: 1,
            address,
            openseaSlug: ledger.collectionSlug,
        }),
    );
    await handleOpenSeaEvent(
        { publish: (_q, job) => seen.push(job.payload) },
        {
            observeStream: (_market, payload) => seen.push(payload),
            bind: (binding) => ({ marketId: binding.collectionId }),
            refreshWhenReady: (id) => refresh.push(id),
        },
        { touchOpenSeaStreamEvent: (_chain, id) => touched.push(id) },
        ledger.collectionSlug,
        collections,
        raw,
    );
    assert.deepEqual(touched, [1]);
    return { seen, refresh };
}
const terms = (ledger, raw) =>
    placementTerms(
        {
            present: 1,
            raw_json: JSON.stringify(raw),
            observed_at: raw.receivedAt,
            contract: ledger.addresses.nft,
            chain_id: 1,
            native_id: raw.orderId,
            venue: raw.source,
        },
        {},
        ledger.addresses.weth,
    );

test("REST publishes only component identity and scoped signed stream upgrades verification", async (t) => {
    const server = await startWorldServer();
    t.after(() => server.close());
    const { ledger } = server.world;
    for (const [name, lane, eventType] of [
        ["listing", "listings", OPENSEA_REST_EVENT_TYPE.Listing],
        ["bid", "offers", OPENSEA_REST_EVENT_TYPE.ItemOffer],
    ]) {
        const id = ledger.orders[name].orderHash;
        const response = await fetch(
            `${server.url}/api/v2/${lane}/collection/${ledger.collectionSlug}/all`,
        );
        const [payload] = (await response.json())[lane];
        assert.equal(Object.hasOwn(payload.protocol_data, "signature"), false);
        if (name === "listing")
            assert.equal(payload.order_created_at, ledger.epochSeconds - 1);
        const rest = await terms(ledger, {
            source: OFFCHAIN_ORDER_SOURCE.OpenSea,
            chainId: 1,
            collectionId: 1,
            receivedAt: Date.now(),
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Snapshot,
            orderId: id,
            eventType,
            payload,
        });
        assert.equal(rest.componentHash, id);
        assert.equal(rest.verifiedHash, null);
        const { seen } = await stream(
            ledger,
            server.world.streamEventFor(name).payload,
        );
        assert.equal(seen.length, 1);
        assert.equal((await terms(ledger, seen[0])).verifiedHash, id);
    }
});

test("the 111K listings reader consumes the VVV wire through production intake", async (t) => {
    const server = await startWorldServer({
        scenario: multiVenueWorld({
            providers: { default: { branch: "B", head: 105 } },
        }),
    });
    t.after(() => server.close());
    const { ledger } = server.world;
    const seen = [];
    let complete = false;
    const api = new VvvListingsApiAdapter(undefined, async (url, opts) => {
        const { request } = await import("node:http");
        const target = new URL(url);
        return new Promise((resolve, reject) => {
            const outgoing = request(
                new URL(target.pathname, server.url),
                {
                    ...opts,
                    headers: { ...opts.headers, host: target.host },
                },
                (res) =>
                    resolve(
                        new Response(res, {
                            status: res.statusCode,
                            headers: res.headers,
                        }),
                    ),
            );
            outgoing.on("error", reject);
            outgoing.end();
        });
    });
    const sync = new VvvListingsOrderbookSync(api, {
        beginRead: () => ({
            position: 1,
            observe: (raw) => seen.push(raw),
            complete: () => {
                complete = true;
            },
            close() {},
        }),
    });
    await sync.read(
        {
            market: {
                venue: OFFCHAIN_ORDER_SOURCE.Vvv,
                marketId: 1,
                collectionId: 1,
                chainId: 1,
                contract: ledger.addresses.nft,
                slug: "111k",
            },
            fetchId: 1,
            attempt: 1,
        },
        () => true,
        new AbortController().signal,
    );
    assert.ok(complete);
    assert.equal(seen.length, 1);
    assert.equal((await terms(ledger, seen[0])).price, "1014900000000000000");
});

test("the cancellation fixture reaches the production lifecycle normalizer without fabricating protocol state", () => {
    const world = createSimulationWorld({ epochSeconds: 1_800_000_000 });
    const event = world.cancellationEventFor("bid", {
        observedAt: 1_800_000_001,
    });
    const result = normalizeOpenSeaOrderUpdate(event.payload);
    assert.equal(result.orderId, world.ledger.orders.bid.orderHash);
    assert.equal(result.sourceStatus, ORDER_SOURCE_STATUS.Cancelled);
    assert.equal(result.validUntil, 1_800_086_400);
    assert.equal(
        world.ledger.stateAt("A", 103).statuses.has(result.orderId),
        false,
    );
});

test("actual full snapshot validates signed untouched orders, protocol terminals and corrupt signatures", async (t) => {
    const server = await startWorldServer();
    t.after(() => server.close());
    const { world } = server;
    let port = rpc(server);
    const create = () =>
        createSeaportOrderValidationFactory({
            chainId: 1,
            rpc: port,
            conduits: {
                getConduit() {
                    throw new Error("Zero conduit key must not read registry");
                },
                upsertConduit() {
                    throw new Error("Zero conduit key must not write registry");
                },
                hasChannel() {
                    throw new Error("Zero conduit key must not read channel");
                },
                replaceChannels() {
                    throw new Error("Zero conduit key must not write channel");
                },
            },
            conduitController: world.ledger.addresses.conduitController,
        });
    let createSnapshot = create();
    const orders = [];
    for (const name of ["listing", "bid"]) {
        const normalized = normalizeOpenSeaEvent(
            world.streamEventFor(name).payload,
        );
        const order = {
            ...normalized,
            id: normalized.orderId,
            chainId: 1,
            collectionId: 1,
        };
        orders.push(order);
        const snapshot = await createSnapshot({
            chainId: 1,
            minimumBlock: null,
            candidates: [order],
        });
        assert.equal(
            (await snapshot.validate(order)).status,
            ORDER_STATUS.Fillable,
        );
        await snapshot.finish();
        const corrupted = structuredClone(order);
        corrupted.seaportData.signature = "0x00";
        const invalidSnapshot = await createSnapshot({
            chainId: 1,
            minimumBlock: null,
            candidates: [corrupted],
        });
        assert.equal(
            (await invalidSnapshot.validate(corrupted)).status,
            ORDER_STATUS.Invalid,
        );
        await invalidSnapshot.finish();
    }
    // A 0/0 untouched order must reach ownership/funding checks, rather than
    // being mistaken for a completed fill by the production validator.
    for (const [block, order, status] of [
        [104, orders[0], ORDER_STATUS.Filled, [true, false, 1n, 1n]],
        [105, orders[1], ORDER_STATUS.Cancelled, [false, false, 0n, 0n]],
    ]) {
        world.advanceHead(block);
        port = rpc(server);
        createSnapshot = create();
        const snapshot = await createSnapshot({
            chainId: 1,
            minimumBlock: null,
            candidates: [order],
        });
        assert.equal((await snapshot.validate(order)).status, status);
        await snapshot.finish();
        const read = world.trace.filter(
            (entry) =>
                entry.type === "read" &&
                entry.blockNumber === block &&
                (entry.functionName === "getOrderStatus" ||
                    entry.aggregateCalls?.some(
                        (leaf) => leaf.functionName === "getOrderStatus",
                    )),
        );
        assert.ok(read.length);
    }
    for (const method of ["ownerOf", "balanceOf", "allowance"])
        assert.ok(
            world.trace.some(
                (entry) =>
                    entry.functionName === method ||
                    entry.aggregateCalls?.some(
                        (leaf) => leaf.functionName === method,
                    ),
            ),
        );
});

test("Viem decodes absent ERC721 tokens directly and through deployless multicall and matches scripted leaves", async (t) => {
    const server = await startWorldServer({
        scenario: {
            scripts: [
                {
                    when: {
                        functionName: "getOrderStatus",
                        method: "eth_call",
                        occurrence: 1,
                    },
                },
            ],
        },
    });
    t.after(() => server.close());
    const port = rpc(server),
        { ledger } = server.world;
    const absent = {
        address: ledger.addresses.nft,
        functionName: "ownerOf",
        abi: ERC721_OWNERSHIP_ABI,
        args: [999n],
    };
    const block = {
        chainId: 1,
        blockHash: ledger.blockAt("A", 103).hash,
        blockNumber: 103,
    };
    await assert.rejects(
        port.readContractAtBlock({ ...absent, block }),
        (error) => isErc721TokenAbsentError(error, "999"),
    );
    const [a, b, c] = await port.readContracts({
        block,
        contracts: [
            absent,
            { ...absent, args: [1n] },
            {
                address: ledger.addresses.seaport,
                functionName: "getOrderStatus",
                abi: CONTRACT_ABI,
                args: [ledger.orders.bid.orderHash],
            },
        ],
    });
    assert.ok(isErc721TokenAbsentError(a.error, "999"));
    assert.equal(isErc721TokenAbsentError(a.error, "1"), false);
    assert.equal(b.value.toLowerCase(), ledger.addresses.seller);
    assert.deepEqual(c.value, [false, false, 0n, 0n]);
    assert.equal(server.world.snapshot().scripts[0].used, true);
});

test("revalidation refreshes only the scoped market and nested metadata travels through raw intake", async () => {
    const { ledger } = createSimulationWorld();
    const event = revalidationStreamEvent(
        ledger,
        ledger.orders.bid,
        ledger.epochSeconds,
    );
    assert.deepEqual(await stream(ledger, event.payload), {
        seen: [],
        refresh: [1],
    });
    const uri = "https://example.test/token";
    const metadata = metadataStreamEvent(ledger, "1", ledger.epochSeconds, uri);
    const { seen } = await stream(ledger, metadata.payload);
    assert.equal(
        normalizeOpenSeaMetadataRefresh(seen[0].payload).metadataUrl,
        uri,
    );
});
