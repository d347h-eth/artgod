import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, open, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { AckPolicy, DeliverPolicy, createInbox, nanos } from "nats";
import { zeroAddress } from "viem";
import { db } from "@artgod/shared/database";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
} from "@artgod/shared/queue/nats-job-stream";
import { parseRequiredString } from "@artgod/shared/utils/env";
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
import {
    ORDERBOOK_POLICY,
    ORDERBOOK_VENUE,
} from "../src/domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
} from "../src/domain/offchain-jobs.js";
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
        const fixture = await createBlockspaceFixture(),
            registry = new SqliteOrderbook();
        const id = fixture.collectionId,
            contract = "0x" + "1".repeat(40),
            slug = BLOCKSPACE_FIXTURE_SLUG;
        const config = createBaseEnv();
        const env = {
            ...process.env,
            ...parseEnv(
                await readFile(resolve("../.env.deploy.example"), "utf8"),
            ),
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
        const start = (name: string) => {
            const child = spawn(
                process.execPath,
                ["--import", "tsx", "src/runtime/" + name + ".ts"],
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
            const capture = (n: number) => {
                const hash = "0x" + n.toString(16).padStart(64, "0");
                const read = registry.beginRead(market);
                read.observe({
                    chainId: 1,
                    collectionId: id,
                    source: market.venue,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                    receivedAt: Date.now(),
                    orderId: hash,
                    dedupeKey: hash,
                    eventType: OPENSEA_REST_EVENT_TYPE.Listing,
                    payload: {
                        order_hash: hash,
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
            capture(129);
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
            start("domain-worker");
            await waitForFixture(
                () => pending() === 0,
                "independent settlement after domain restart",
            );
            assert.equal(await price(), "800");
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
