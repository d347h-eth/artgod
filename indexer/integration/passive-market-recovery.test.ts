import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, open, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { AckPolicy, DeliverPolicy, createInbox, nanos } from "nats";
import { zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { db } from "@artgod/shared/database";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
} from "@artgod/shared/queue/nats-job-stream";
import { parseRequiredString } from "@artgod/shared/utils/env";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { createBackendApp } from "../../backend/src/index.js";
import { loadBackendConfig } from "../../backend/src/config.js";
import { createBaseEnv } from "../../backend/src/config.test-fixture.js";
import {
    createBlockspaceFixture,
    BLOCKSPACE_FIXTURE_SLUG,
} from "../../backend/src/testing/blockspace-fixture.js";
import {
    IsolatedNats,
    waitForFixture,
    stopFixtureChild,
} from "../tests/helpers/isolated-nats.js";
import { NatsJetStreamQueue } from "../src/infra/queue/nats.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { preparePlacement } from "../src/application/offchain/placement-terms.js";
import { normalizeOrderUpsert } from "../src/application/offchain/dispatch.js";
import {
    buildSeaportOrderComponents,
    buildSeaportTypedDataDomain,
    computeSeaportOrderHash,
    EIP_712_ORDER_TYPE,
} from "../src/application/offchain/seaport-protocol.js";
import {
    MARKET_WORK_STAGE,
    ORDERBOOK_POLICY,
    ORDERBOOK_VENUE,
} from "../src/domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
} from "../src/domain/offchain-jobs.js";
import { ORDER_UPDATE_REASON } from "../src/domain/order-jobs.js";
import { ORDER_SOURCE_SCOPE_KIND } from "../src/domain/orders.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";

it(
    "starts the real SQLite workers without a broker and recovers interrupted raw and prepared work",
    { timeout: 60000 },
    async () => {
        const directory = resolve("../tmp/market-queue");
        await mkdir(directory, { recursive: true });
        const artifacts = await mkdtemp(join(directory, "offline-"));
        const log = await open(join(artifacts, "workers.log"), "w");
        const unavailable = createServer((socket) => socket.destroy());
        await new Promise<void>((ready, reject) => {
            unavailable.once("error", reject);
            unavailable.listen(0, "127.0.0.1", ready);
        });
        const port = (unavailable.address() as { port: number }).port;
        const fixture = await createBlockspaceFixture();
        // Keep both receipts recent for the real worker processes, while the
        // fixture advances exactly one source second beyond the empty book.
        const posted = Math.floor(Date.now() / 1000);
        let intakeMs = (posted - 1) * 1000;
        const registry = new SqliteOrderbook(() => intakeMs);
        const id = fixture.collectionId,
            contract = "0x" + "1".repeat(40),
            slug = BLOCKSPACE_FIXTURE_SLUG;
        const config = createBaseEnv();
        const env = {
            ...process.env,
            ...parseEnv(
                await readFile(resolve("../.env.deploy.example"), "utf8"),
            ),
            [RUNTIME_SECURITY.env.runtimeMode]:
                RUNTIME_SECURITY.modes.development,
            NATS_URL: "nats://127.0.0.1:" + port,
            ARTGOD_DB_PATH: fixture.path,
            ARTGOD_WORKSPACE_ROOT: resolve(".."),
            PUBLIC_APP_COLLECTION_REF: slug,
            OPENSEA_INTEGRATION_MODE: "disabled",
            OPENSEA_API_KEY: "",
            RPC_URL_LIST: JSON.stringify([
                { url: "http://127.0.0.1:9", weight: 1 },
            ]),
            COMMON_MEDIA_CACHE_DIR: join(artifacts, "media"),
            INDEXER_METRICS_ENABLED: "false",
            INDEXER_APM_ENABLED: "false",
        };
        const app = createBackendApp(
            loadBackendConfig({
                ...config,
                ARTGOD_DB_PATH: fixture.path,
                BACKEND_QUERY_CACHE_PROVIDER: "disabled",
            }),
        );
        const workers: ChildProcess[] = [];
        const start = (name: string, ...extraNodeArgs: string[]) => {
            const child = spawn(
                process.execPath,
                [
                    "--import",
                    "tsx",
                    ...extraNodeArgs,
                    "src/runtime/" + name + ".ts",
                ],
                { env, stdio: ["ignore", log.fd, log.fd] },
            );
            workers.push(child);
            return child;
        };
        const market = {
            chainId: 1,
            collectionId: id,
            venue: ORDERBOOK_VENUE.OpenSea,
            slug,
            contract,
        };
        const price = async () => {
            const res = await app.inject({
                url: "/api/ethereum/" + slug + "/1/card",
            });
            assert.equal(res.statusCode, 200, res.body);
            return res.json().token.listingPrice;
        };
        try {
            db.raw
                .prepare(
                    "UPDATE collections SET opensea_slug=? WHERE collection_id=?",
                )
                .run(slug, id);
            db.raw
                .prepare(
                    "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,'1')",
                )
                .run(id, contract);
            const capture = (n: number, postedAt?: number) => {
                const hash = "0x" + n.toString(16).padStart(64, "0");
                const read = registry.beginRead(market);
                read.observe({
                    chainId: 1,
                    collectionId: id,
                    source: market.venue,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                    receivedAt: intakeMs,
                    orderId: hash,
                    dedupeKey: hash,
                    eventType: OPENSEA_REST_EVENT_TYPE.Listing,
                    payload: {
                        order_hash: hash,
                        order_created_at: postedAt,
                        price: { current: { value: "800" } },
                        protocol_data: {
                            parameters: {
                                offerer: "0x" + "2".repeat(40),
                                startTime: "1",
                                endTime: "2100000000",
                                offer: [
                                    {
                                        itemType: 2,
                                        token: contract,
                                        identifierOrCriteria: "1",
                                    },
                                ],
                                consideration: [
                                    {
                                        itemType: 0,
                                        token: zeroAddress,
                                        startAmount: "800",
                                    },
                                ],
                            },
                        },
                    },
                });
                read.close();
            };
            for (let n = 1; n <= 128; n++) capture(n);
            const empty = registry.beginRead(market);
            await empty.complete();
            empty.close();
            const pending = () =>
                db.raw
                    .prepare(
                        "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                    )
                    .pluck()
                    .get();
            const domain = start("domain-worker");
            await waitForFixture(
                () => pending() === 0,
                "withdrawals and 128 superseded listings with ingest offline",
            );
            assert.equal(await price(), null);
            await stopFixtureChild(domain);
            const expiredAt =
                Date.now() - ORDERBOOK_POLICY.receiptLifetimeMs - 60_000;
            const aged = db.raw
                .prepare(
                    `UPDATE orderbook_changes SET settled_at=?
                WHERE change_id IN (SELECT change_id FROM orderbook_changes WHERE settled_at IS NOT NULL ORDER BY change_id LIMIT 40)`,
                )
                .run(expiredAt);
            assert.equal(aged.changes, 40);
            assert.equal(
                db.raw
                    .prepare(
                        "SELECT listing_baseline_at FROM orderbook_markets WHERE collection_id=? AND venue=?",
                    )
                    .pluck()
                    .get(id, market.venue),
                posted - 1,
            );
            intakeMs = posted * 1000;
            capture(129, posted);
            const ingest = start("offchain-ingest-worker");
            await waitForFixture(
                () =>
                    !!db.raw
                        .prepare(
                            "SELECT 1 FROM orderbook_changes WHERE settled_at IS NULL AND terms_json IS NOT NULL",
                        )
                        .get(),
                "prepared terms with domain offline",
            );
            await stopFixtureChild(ingest);
            const restarted = start(
                "domain-worker",
                "--import",
                "./tests/helpers/fast-market-maintenance.mjs",
            );
            await waitForFixture(
                () => pending() === 0,
                "independent settlement after domain restart",
            );
            assert.equal(await price(), "800");
            assert.deepEqual(
                db.raw
                    .prepare(
                        "SELECT occurred_at,price,source_name FROM activities WHERE collection_id=? AND listing_day IS NOT NULL",
                    )
                    .all(id),
                [
                    {
                        occurred_at: posted,
                        price: "800",
                        source_name: market.venue,
                    },
                ],
            );
            await waitForFixture(
                () =>
                    !db.raw
                        .prepare(
                            "SELECT 1 FROM orderbook_changes WHERE settled_at=? LIMIT 1",
                        )
                        .get(expiredAt),
                "expired receipts pruned while the local broker is unavailable",
                5000,
            );
            assert.ok(
                db.raw
                    .prepare(
                        "SELECT 1 FROM orderbook_changes WHERE settled_at>? LIMIT 1",
                    )
                    .get(expiredAt),
            );
            await stopFixtureChild(restarted);
            assert.equal(restarted.exitCode, 0, "offline shutdown completed");
            assert.equal(
                db.raw
                    .prepare("SELECT count(*) FROM queue_outbox")
                    .pluck()
                    .get(),
                0,
            );
        } finally {
            await Promise.all(workers.map((child) => stopFixtureChild(child)));
            await new Promise<void>((done) => unavailable.close(() => done()));
            await app.close();
            await log.close();
            fixture.close();
        }
    },
);
it(
    "archives malformed stream side jobs before allowing the next activity and seller check",
    { timeout: 30000 },
    async () => {
        const directory = await mkdtemp(
            join(resolve("../tmp/market-queue"), "malformed-"),
        );
        const broker = await IsolatedNats.start(
            parseRequiredString(
                process.env.OPENSEA_RECONCILE_TEST_NATS_BINARY,
                "OPENSEA_RECONCILE_TEST_NATS_BINARY",
            ),
            directory,
            join(directory, "store"),
        );
        const fixture = await createBlockspaceFixture(),
            prefix = "stream-side-custody";
        const queue = await NatsJetStreamQueue.connect({
            natsUrl: broker.url,
            streamPrefix: prefix,
        });
        try {
            const nc = broker.connection,
                manager = await nc.jetstreamManager(),
                stream = resolveNatsJobStreamName(prefix);
            for (const lane of [
                QUEUE_NAMES.ActivityUpsert,
                QUEUE_NAMES.OrdersUpdateByToken,
            ]) {
                const consumer = "custody-" + lane,
                    subject = resolveNatsJobSubject(prefix, lane),
                    inbox = createInbox();
                await manager.consumers.add(stream, {
                    durable_name: consumer,
                    deliver_subject: inbox,
                    filter_subject: subject,
                    ack_policy: AckPolicy.Explicit,
                    deliver_policy: DeliverPolicy.All,
                    ack_wait: nanos(30000),
                    max_ack_pending: 1,
                });
                // Prime the durable to its final attempt without waiting four operator retry intervals.
                const prime = nc.subscribe(inbox, {
                    max: ORDERBOOK_POLICY.attempts - 1,
                });
                const bytes = Buffer.from("invalid JSON for " + lane);
                const publication = await nc
                    .jetstream()
                    .publish(subject, bytes);
                for await (const delivery of prime)
                    delivery.respond(Buffer.from("-NAK"));
                await nc.flush();
                let ran = false;
                const stop = await queue.subscribe(
                    lane,
                    async (message) => {
                        const archived = db.raw
                            .prepare(
                                "SELECT original_bytes FROM queue_failure_archives WHERE sequence=?",
                            )
                            .pluck()
                            .get(publication.seq);
                        assert.deepEqual(archived, bytes);
                        await message.ack();
                        ran = true;
                    },
                    {
                        consumerName: consumer,
                        maxInFlight: 1,
                        ackWaitMs: 30000,
                    },
                );
                try {
                    await queue.publish(lane, {
                        chainId: 1,
                        kind: "fixture.ready",
                        queue: lane,
                        jobId: "ready-" + lane,
                        attempt: 0,
                        scheduledAt: Date.now(),
                        payload: {},
                    });
                    await waitForFixture(
                        () => ran,
                        "valid side job after durable archive",
                    );
                } finally {
                    await stop();
                }
            }
        } finally {
            await queue.close();
            await broker.stop();
            fixture.close();
        }
    },
);

it("quotes the captured gross bid and ranks its seller proceeds on inline and fresh reads, then honors its exchange cancellation", async () => {
    const parsed = JSON.parse(
        await readFile(
            parseRequiredString(
                process.env.ORDERBOOK_OPENSEA_CAPTURE,
                "ORDERBOOK_OPENSEA_CAPTURE",
            ),
            "utf8",
        ),
    );
    const offer = parsed.offers.find(
        (o: {
            criteria?: unknown;
            protocol_data: {
                parameters: { consideration: { itemType: number }[] };
            };
        }) =>
            !o.criteria &&
            Number(o.protocol_data.parameters.consideration[0].itemType) === 2,
    );
    assert.ok(offer && !offer.protocol_data.signature);
    const parameters = offer.protocol_data.parameters,
        nft = parameters.consideration[0],
        contract = nft.token.toLowerCase(),
        token = String(nft.identifierOrCriteria);
    const gross = BigInt(parameters.offer[0].startAmount),
        fee = parameters.consideration
            .filter((i: { itemType: number }) => Number(i.itemType) < 2)
            .reduce(
                (a: bigint, i: { startAmount: string }) =>
                    a + BigInt(i.startAmount),
                0n,
            );
    assert.ok(fee > 1n);
    const net = gross - fee,
        competitor = gross - fee / 2n;
    const fixture = await createBlockspaceFixture(),
        env = createBaseEnv(),
        id = fixture.collectionId,
        slug = BLOCKSPACE_FIXTURE_SLUG;
    const app = createBackendApp(
        loadBackendConfig({
            ...env,
            ARTGOD_DB_PATH: fixture.path,
            BACKEND_QUERY_CACHE_PROVIDER: "disabled",
        }),
    );
    const time = (Number(parameters.startTime) + 60) * 1000;
    mock.method(Date, "now", () => time);
    try {
        db.raw
            .prepare(
                "UPDATE collections SET address=?,opensea_slug=? WHERE collection_id=?",
            )
            .run(contract, slug, id);
        db.raw
            .prepare(
                "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,?)",
            )
            .run(id, contract, token);
        db.raw
            .prepare(
                "INSERT INTO blocks(chain_id,block_number,block_hash,parent_hash,timestamp) VALUES(1,101,'block101','parent100',?)",
            )
            .run(time / 1000);
        const sets = new SqliteTokenSetRegistry(),
            orders = new SqliteOrdersDomain(env.WETH_ADDRESS!, async () => {
                throw Error("unexpected validation");
            });
        const raw = {
            source: ORDERBOOK_VENUE.OpenSea,
            chainId: 1,
            collectionId: id,
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
            eventType: OPENSEA_REST_EVENT_TYPE.ItemOffer,
            receivedAt: time,
            orderId: offer.order_hash,
            dedupeKey: offer.order_hash,
            payload: offer,
        };
        const payload = normalizeOrderUpsert(
            sets,
            raw,
            time,
            env.WETH_ADDRESS!,
        )!;
        await orders.handleOrderUpsert(payload);
        const alternateId = "fee-free-competitor";
        const alternate = {
            ...payload,
            orderId: alternateId,
            price: competitor.toString(),
            seaportData: {
                ...payload.seaportData!,
                offer: payload.seaportData!.offer.map((i) => ({
                    ...i,
                    startAmount: competitor.toString(),
                    endAmount: competitor.toString(),
                })),
                consideration: payload.seaportData!.consideration.filter(
                    (i) => Number(i.itemType) >= 2,
                ),
            },
        };
        await orders.handleOrderUpsert(alternate);
        async function bids() {
            const res = await app.inject({
                url: "/api/ethereum/" + slug + "/" + token + "/bidding/bids",
            });
            assert.equal(res.statusCode, 200, res.body);
            return res
                .json()
                .bidBook.bids.map(
                    (b: {
                        orderId: string;
                        price: { wei: string };
                        sellerProceedsWei: string;
                    }) => [b.orderId, b.price.wei, b.sellerProceedsWei],
                );
        }
        const expected = [
            [alternateId, competitor.toString(), competitor.toString()],
            [offer.order_hash, gross.toString(), net.toString()],
        ];
        const signer = privateKeyToAccount(("0x" + "35".repeat(32)) as Hex);
        const maker = signer.address.toLowerCase();
        const privateTerms = {
            ...payload.seaportData!,
            offerer: maker,
            zone: maker,
            consideration: payload.seaportData!.consideration.map((item) =>
                item.itemType === "2"
                    ? {
                          ...item,
                          itemType: "4",
                          identifierOrCriteria: "0",
                          recipient: maker,
                      }
                    : item,
            ),
        };
        privateTerms.signature = await signer.signTypedData({
            domain: buildSeaportTypedDataDomain(
                1,
                privateTerms.protocolAddress,
            ),
            types: EIP_712_ORDER_TYPE,
            primaryType: "OrderComponents",
            message: buildSeaportOrderComponents(privateTerms),
        });
        const privateBid = {
            ...payload,
            maker,
            tokenId: null,
            sourceScopeKind: ORDER_SOURCE_SCOPE_KIND.Collection,
            orderId: computeSeaportOrderHash(privateTerms),
            seaportData: privateTerms,
            rawPayload: undefined,
        };
        await orders.handleOrderUpsert(privateBid);
        assert.deepEqual(
            await bids(),
            expected,
            "a private inline offer is excluded from the seller quote",
        );
        const collectionBook = await app.inject({
            url: "/api/ethereum/" + slug + "/bidding/bids?bid_scope=collection",
        });
        assert.equal(collectionBook.statusCode, 200, collectionBook.body);
        assert.ok(
            collectionBook
                .json()
                .bidBook.bids.some(
                    (b: { orderId: string }) =>
                        b.orderId === privateBid.orderId,
                ),
        );
        const book = new SqliteOrderbook();
        const read = book.beginRead({
            chainId: 1,
            collectionId: id,
            venue: ORDERBOOK_VENUE.OpenSea,
            slug,
            contract,
        });
        read.observe(raw);
        read.close();
        for (const candidate of book.due(MARKET_WORK_STAGE.Prepare, 1))
            await preparePlacement(
                book.claim(MARKET_WORK_STAGE.Prepare, candidate)!,
                book,
                sets,
                env.WETH_ADDRESS!,
            );
        for (const candidate of book.due(MARKET_WORK_STAGE.Settle, 1))
            orders.settlePreparedPlacement(
                book.claim(MARKET_WORK_STAGE.Settle, candidate)!,
                book,
            );
        assert.deepEqual(await bids(), expected);
        await orders.handleOrderUpdateById({
            chainId: 1,
            collectionId: id,
            orderId: offer.order_hash,
            reason: ORDER_UPDATE_REASON.Cancel,
            blockNumber: 101,
            blockHash: "block101",
            protocolAddress: offer.protocol_address,
        });
        assert.deepEqual(await bids(), expected.slice(0, 1));
        console.log(
            JSON.stringify({
                token,
                gross: gross.toString(),
                proceeds: net.toString(),
                competingProceeds: competitor.toString(),
                cancelledOfferRemoved: true,
            }),
        );
    } finally {
        mock.restoreAll();
        await app.close();
        fixture.close();
    }
});
