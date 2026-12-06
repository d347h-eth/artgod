import { resolveNatsJobStreamName } from "@artgod/shared/queue/nats-job-stream";
import {
    getOpenSeaEventIdentifiers,
    OPENSEA_STREAM_EVENT_TYPE,
} from "@artgod/shared/opensea/payload";
import { createHash } from "node:crypto";
import { publishDueFetches } from "../src/application/offchain/market-fetch.js";
import { SqliteOpenSeaOrderbookRuns } from "../src/infra/offchain/sqlite-orderbook-runs.js";
import { it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp } from "node:fs/promises";
import { resolve, join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { zeroAddress } from "viem";
import { db, setDbPath } from "@artgod/shared/database";
import { parseRequiredString } from "@artgod/shared/utils/env";
import { createBackendApp } from "../../backend/src/index.js";
import { createBaseEnv } from "../../backend/src/config.test-fixture.js";
import { loadBackendConfig } from "../../backend/src/config.js";
import {
    createBlockspaceFixture,
    BLOCKSPACE_FIXTURE_SLUG,
} from "../../backend/src/testing/blockspace-fixture.js";
import {
    IsolatedNats,
    waitForFixture,
} from "../tests/helpers/isolated-nats.js";
import { NatsJetStreamQueue } from "../src/infra/queue/nats.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import {
    drainQueueOutbox,
    startQueueOutboxDrainer,
} from "../src/application/queue-outbox/drainer.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { forwardPlacement } from "../src/application/offchain/placement-terms.js";
import { OpenSeaOrderbookSync } from "../src/application/offchain/opensea-orderbook-sync.js";
import { SqliteCollectionRegistry } from "../src/infra/collections/sqlite.js";
import { runWorker } from "../src/application/worker-runner.js";
import {
    ORDERBOOK_JOB,
    ORDERBOOK_POLICY,
    ORDERBOOK_VENUE,
    observeWithCapacity,
    type ChangeRef,
} from "../src/domain/orderbook.js";
import { DEAD_LETTER_ARCHIVE_KIND } from "../src/domain/dead-letter.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
} from "../src/domain/offchain-jobs.js";
import { OPENSEA_ORDERBOOK_RUN_KIND } from "../src/domain/opensea-jobs.js";

import { inspectOrderProcessing } from "../scripts/order-processing-inspection.js";
import { handleOpenSeaEvent } from "../src/runtime/opensea-stream-event.js";
import { SqliteActivityDomain } from "../src/infra/domain/activities.js";
import type { ActivityUpsertPayload } from "../src/domain/activity-jobs.js";
import type { OrderUpdateByMakerPayload } from "../src/domain/order-jobs.js";
import { MAKER_REVALIDATION_STATUS } from "../src/domain/maker-revalidation.js";
import { RevalidateMakerOrders } from "../src/application/orders/revalidate-maker.js";
import { FairOrderValidationAdmission } from "../src/infra/orders/fair-validation-admission.js";
import { SqliteMakerRevalidations } from "../src/infra/orders/sqlite-maker-revalidations.js";
import { SqliteOrderValidationDemand } from "../src/infra/orders/sqlite-order-validation-demand.js";
import { QUEUE_OUTBOX_STATUS } from "../src/domain/queue-outbox.js";

it(
    "recovers stream activity, seller recheck and both price changes through JetStream after a publisher restart",
    { timeout: 30000 },
    async () => {
        const binary = parseRequiredString(
            process.env.OPENSEA_RECONCILE_TEST_NATS_BINARY,
            "OPENSEA_RECONCILE_TEST_NATS_BINARY",
        );
        const dir = resolve("../tmp/market-queue");
        await mkdir(dir, { recursive: true });
        const artifacts = await mkdtemp(join(dir, "stream-restart-"));
        const broker = await IsolatedNats.start(
            binary,
            artifacts,
            join(artifacts, "store"),
        );
        const fixture = await createBlockspaceFixture();
        const settings = {
            natsUrl: broker.url,
            streamPrefix: "stream-restart",
        };
        const stops: Array<() => Promise<void>> = [];
        let queue: NatsJetStreamQueue | undefined;
        try {
            const closed = await NatsJetStreamQueue.connect(settings);
            await closed.close();
            const events = await Promise.all(
                [
                    OPENSEA_STREAM_EVENT_TYPE.ItemListed,
                    OPENSEA_STREAM_EVENT_TYPE.ItemSold,
                ].map(async (name) =>
                    JSON.parse(
                        await readFile(
                            resolve(
                                "tests/fixtures/opensea-event-payloads",
                                name + ".json",
                            ),
                            "utf8",
                        ),
                    ),
                ),
            );
            const { contract, tokenId } = getOpenSeaEventIdentifiers(events[0]);
            db.raw
                .prepare(
                    "UPDATE collections SET address=?,opensea_slug=? WHERE collection_id=?",
                )
                .run(contract, BLOCKSPACE_FIXTURE_SLUG, fixture.collectionId);
            const registry = new SqliteCollectionRegistry();
            const collection = registry.getCollection(1, fixture.collectionId)!;
            const intake = new SqliteOrderbook();
            for (const event of events)
                for (let copy = 0; copy < 2; copy++)
                    await handleOpenSeaEvent(
                        closed,
                        intake,
                        registry,
                        BLOCKSPACE_FIXTURE_SLUG,
                        [collection],
                        event,
                    );
            const outbox = new SqliteQueueOutbox();
            const captured = outbox.listDue(Date.now(), 10);
            assert.equal(captured.length, 4);
            const outstanding = () =>
                inspectOrderProcessing({
                    databasePath: fixture.path,
                    chainId: 1,
                    limit: 10,
                    counts: true,
                }).counts?.requiredStreamPublications as Array<{
                    destinationQueue: string;
                    jobs: number;
                    envelopeBytes: number;
                    oldestAgeMs: number;
                }>;
            const required = outstanding();
            assert.deepEqual(
                required.map((row) => row.destinationQueue),
                [QUEUE_NAMES.ActivityUpsert, QUEUE_NAMES.OrdersUpdateByToken],
            );
            assert.ok(
                required.every(
                    (row) =>
                        row.jobs === 1 &&
                        row.envelopeBytes > 0 &&
                        row.oldestAgeMs >= 0,
                ),
            );

            const seller = captured.find(
                (row) => row.queueName === QUEUE_NAMES.OrdersUpdateByToken,
            )!;
            const sellerId = JSON.parse(seller.jobJson).jobId;
            await drainQueueOutbox(outbox, closed, { retryBaseDelayMs: 5 });
            assert.equal(
                db.raw
                    .prepare("SELECT COUNT(*) FROM queue_outbox WHERE status=?")
                    .pluck()
                    .get(QUEUE_OUTBOX_STATUS.FailedRetry),
                4,
            );

            setDbPath(fixture.path);
            queue = await NatsJetStreamQueue.connect(settings);
            const liveQueue = queue;
            const book = new SqliteOrderbook(),
                sets = new SqliteTokenSetRegistry();
            const weth = createBaseEnv().WETH_ADDRESS!;
            const orders = new SqliteOrdersDomain(weth, async () => {
                throw Error("unexpected validation RPC");
            });
            const activities = new SqliteActivityDomain([zeroAddress, weth]);
            const maker = new RevalidateMakerOrders({
                store: new SqliteMakerRevalidations(
                    orders,
                    new SqliteOrderValidationDemand(orders),
                ),
                admission: new FairOrderValidationAdmission(1),
                createSnapshot: async () => {
                    throw Error(
                        "unexpected RPC for a seller with no remaining candidate",
                    );
                },
            });
            const worker = (
                route: (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES],
            ) => ({
                queue: route,
                consumerName: "fixture-" + route,
                maxInFlight: 1,
            });
            stops.push(
                await runWorker<ChangeRef>(
                    queue,
                    worker(QUEUE_NAMES.OffchainOrdersRaw),
                    (job) => forwardPlacement(job, book, sets, liveQueue, weth),
                ),
            );
            for (const route of [
                QUEUE_NAMES.OrdersUpsert,
                QUEUE_NAMES.OrderLifecycle,
            ] as const)
                stops.push(
                    await runWorker<ChangeRef>(
                        queue,
                        worker(route),
                        async (job) => {
                            orders.settlePlacement(job, book);
                        },
                    ),
                );
            stops.push(
                await runWorker<ActivityUpsertPayload>(
                    queue,
                    worker(QUEUE_NAMES.ActivityUpsert),
                    (job) => activities.handleActivityUpsert(job.payload),
                ),
            );
            stops.push(
                await runWorker<OrderUpdateByMakerPayload>(
                    queue,
                    worker(QUEUE_NAMES.OrdersUpdateByToken),
                    (job, origin) =>
                        maker.execute({
                            jobId: job.jobId,
                            payload: job.payload,
                            requiredAt: job.scheduledAt,
                            origin,
                        }),
                ),
            );
            stops.push(startQueueOutboxDrainer(new SqliteQueueOutbox(), queue));
            const applied = db.raw
                .prepare(
                    "SELECT COUNT(*) FROM orderbook_changes WHERE settled_at IS NOT NULL",
                )
                .pluck();
            const history = db.raw
                .prepare(
                    "SELECT COUNT(*) FROM activities WHERE collection_id=? AND token_id=?",
                )
                .pluck();
            const status = db.raw
                .prepare(
                    "SELECT status FROM maker_order_revalidation_runs WHERE source_job_id=?",
                )
                .pluck();
            await waitForFixture(
                () =>
                    applied.get() === 2 &&
                    history.get(collection.id, tokenId) === 1 &&
                    status.get(sellerId) ===
                        MAKER_REVALIDATION_STATUS.Completed,
                "two settled prices, one listing activity and the seller recheck",
            );
            assert.deepEqual(outstanding(), []);
            assert.equal(
                db.raw
                    .prepare(
                        "SELECT COUNT(*) FROM queue_outbox WHERE disposable=1",
                    )
                    .pluck()
                    .get(),
                0,
            );
        } finally {
            for (const stop of stops.reverse()) await stop();
            await queue?.close();
            await broker.stop();
            fixture.close();
        }
    },
);

it(
    "replays captured VVV alongside a held OpenSea cursor through JetStream to public prices",
    { timeout: 180000 },
    async () => {
        const binary = parseRequiredString(
            process.env.OPENSEA_RECONCILE_TEST_NATS_BINARY,
            "OPENSEA_RECONCILE_TEST_NATS_BINARY",
        );
        const path = parseRequiredString(
            process.env.ORDERBOOK_VVV_CAPTURE,
            "ORDERBOOK_VVV_CAPTURE",
        );
        const capture = JSON.parse(await readFile(path, "utf8"));
        const orders = capture.orders
            .filter(
                (r: { side: string; fillable: boolean }) =>
                    r.side === "listing" && r.fillable,
            )
            .slice(0, 2316);
        assert.equal(orders.length, 2316);
        const artifactDir = resolve("../tmp/market-queue");
        await mkdir(artifactDir, { recursive: true });
        const artifacts = await mkdtemp(join(artifactDir, "run-"));
        const broker = await IsolatedNats.start(
            binary,
            artifacts,
            join(artifacts, "store"),
        );
        const queue = await NatsJetStreamQueue.connect({
            natsUrl: broker.url,
            streamPrefix: "market-qualification",
        });
        const fixture = await createBlockspaceFixture(),
            env = createBaseEnv();
        const app = createBackendApp(
            loadBackendConfig({
                ...env,
                ARTGOD_DB_PATH: fixture.path,
                BACKEND_QUERY_CACHE_PROVIDER: "disabled",
            }),
        );
        const book = new SqliteOrderbook(() => Date.now(), {
            newOrders: Number(process.env.ORDERBOOK_MEASURE_LIMIT || 128),
            total: 2 * Number(process.env.ORDERBOOK_MEASURE_LIMIT || 128),
        });
        const sets = new SqliteTokenSetRegistry(),
            domain = new SqliteOrdersDomain(env.WETH_ADDRESS!, async () => {
                throw Error("Unexpected RPC");
            });
        const stops: Array<() => Promise<void>> = [];
        let stopPublisher: (() => Promise<void>) | undefined;
        try {
            const collectionId = fixture.collectionId,
                contract = String(capture.contract).toLowerCase(),
                tokenId = String(orders[0].giveTokens[0]);
            db.raw
                .prepare(
                    "UPDATE collections SET address=?,opensea_slug=? WHERE collection_id=?",
                )
                .run(contract, BLOCKSPACE_FIXTURE_SLUG, collectionId);
            db.raw
                .prepare(
                    "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,?)",
                )
                .run(collectionId, contract, tokenId);
            const collection = new SqliteCollectionRegistry().getCollection(
                1,
                collectionId,
            )!;
            const publicPrice = async () => {
                const response = await app.inject({
                    url: `/api/ethereum/${BLOCKSPACE_FIXTURE_SLUG}/${tokenId}/card`,
                });
                assert.equal(response.statusCode, 200, response.body);
                return response.json().token;
            };
            const wall = Date.now.bind(Date),
                start = wall();
            let epoch = Math.max(
                ...orders.map((o: { createdAt: number }) => o.createdAt),
            );
            const vvvEpoch = epoch;
            mock.method(Date, "now", () => epoch + wall() - start);
            let rawCount = 0,
                applied = 0,
                peakPending = 0,
                normalizationsDuringBacklog = 0,
                fetchDuringBacklog = false;
            const backlog = () =>
                Number(
                    db.raw
                        .prepare(
                            "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                        )
                        .pluck()
                        .get(),
                );
            stops.push(
                await runWorker(
                    queue,
                    {
                        queue: QUEUE_NAMES.VvvReconcile,
                        consumerName: "fixture-fetch",
                        maxInFlight: 1,
                    },
                    async () => {
                        fetchDuringBacklog = backlog() > 0;
                    },
                ),
            );
            let stalledCollection: number | undefined,
                held: Promise<void> | undefined;
            const rawLane = await runWorker<ChangeRef>(
                queue,
                {
                    queue: QUEUE_NAMES.OffchainOrdersRaw,
                    consumerName: "raw",
                    maxInFlight: 1,
                },
                async (job) => {
                    await forwardPlacement(
                        job,
                        book,
                        sets,
                        queue,
                        env.WETH_ADDRESS!,
                    );
                    rawCount++;
                    if (backlog() > 100) normalizationsDuringBacklog++;
                },
            );
            stops.push(rawLane);
            for (const lane of [
                QUEUE_NAMES.OrdersUpsert,
                QUEUE_NAMES.OrderLifecycle,
            ])
                stops.push(
                    await runWorker<ChangeRef>(
                        queue,
                        {
                            queue: lane,
                            consumerName: lane,
                            maxInFlight: 1,
                            maxAttempts: 1,
                            deadLetterQueue: QUEUE_NAMES.DeadLetter,
                        },
                        async (job) => {
                            if (job.jobId === "large-inline")
                                throw new Error("oversized failure envelope");
                            if (job.collectionId === stalledCollection && held)
                                await held;
                            domain.settlePlacement(job, book);
                            applied++;
                        },
                    ),
                );
            let ackBeforeBookkeeping = false;
            stopPublisher = startQueueOutboxDrainer(new SqliteQueueOutbox(), {
                onPublicationWake: (wake) => queue.onPublicationWake(wake),
                publish: async (name, job) => {
                    const stamp = await queue.publish(name, job);
                    if (
                        !ackBeforeBookkeeping &&
                        job.kind === ORDERBOOK_JOB.Raw
                    ) {
                        await waitForFixture(
                            () => applied > 0,
                            "settlement before publication bookkeeping",
                        );
                        await waitForFixture(
                            async () =>
                                (await queue.getReplayBoundary("raw"))
                                    .ackFloor >= stamp.sequence,
                            "raw broker ACK before publisher confirmation",
                        );
                        ackBeforeBookkeeping = true;
                    }
                    return stamp;
                },
            });
            let releaseOffers!: () => void;
            const offers = new Promise<void>((resolve) => {
                releaseOffers = resolve;
            });
            const hash = "0x" + "7".repeat(64),
                maker = "0x" + "2".repeat(40);
            const sync = new OpenSeaOrderbookSync(
                {
                    forEachListing: async (_slug, _contract, accept) =>
                        accept({
                            orderId: hash,
                            eventType: OPENSEA_REST_EVENT_TYPE.Listing,
                            sourceEventAt: null,
                            payload: {
                                order_hash: hash,
                                price: {
                                    current: { value: "1000000000000000000" },
                                },
                                protocol_data: {
                                    parameters: {
                                        offerer: maker,
                                        startTime: "1",
                                        endTime: "2100000000",
                                        offer: [
                                            {
                                                itemType: 2,
                                                token: contract,
                                                identifierOrCriteria: tokenId,
                                            },
                                        ],
                                        consideration: [
                                            {
                                                itemType: 0,
                                                token: zeroAddress,
                                                startAmount:
                                                    "1000000000000000000",
                                            },
                                        ],
                                    },
                                },
                            },
                        }),
                    forEachOffer: async () => {
                        await offers;
                        throw Error("Held cursor failed");
                    },
                },
                book,
            );
            const began = performance.now();
            const crawl = sync
                .syncCollection(
                    collection,
                    OPENSEA_ORDERBOOK_RUN_KIND.Reconcile,
                    1,
                )
                .catch((e) => e);
            await waitForFixture(
                async () =>
                    (await publicPrice()).listingPrice ===
                    "1000000000000000000",
                "early OpenSea price",
            );
            const firstMs = Math.round(performance.now() - began);
            releaseOffers();
            assert.ok((await crawl) instanceof Error);
            assert.equal(
                db.raw
                    .prepare(
                        "SELECT cutoff FROM orderbook_markets WHERE venue=?",
                    )
                    .pluck()
                    .get(ORDERBOOK_VENUE.OpenSea),
                0,
            );
            const binding = {
                chainId: 1,
                collectionId,
                venue: ORDERBOOK_VENUE.Vvv,
                slug: "111k",
                contract,
            };
            const read = book.beginRead(binding);
            const burstStart = performance.now();
            const firstCapturedPrice = waitForFixture(
                async () =>
                    (await publicPrice()).listingRoute?.venue ===
                    ORDERBOOK_VENUE.Vvv,
                "first captured VVV public price",
                120000,
            ).then(() => Math.round(performance.now() - burstStart));
            try {
                for (const [index, o] of orders.entries()) {
                    await observeWithCapacity(read, {
                        chainId: 1,
                        collectionId,
                        source: binding.venue,
                        orderId: o.hash,
                        channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                        receivedAt: Date.now(),
                        dedupeKey: o.hash,
                        eventType: o.side,
                        payload: o,
                    });
                    if (index === 200)
                        await publishDueFetches(
                            new SqliteOpenSeaOrderbookRuns(),
                            queue,
                            1,
                            binding.venue,
                        );
                    if (index % ORDERBOOK_POLICY.pageRows === 0) {
                        peakPending = Math.max(peakPending, backlog());
                        await yieldTurn();
                    }
                }
                await read.complete();
            } finally {
                read.close();
            }
            await waitForFixture(
                () => backlog() === 0,
                "settlement of all captured orders",
                120000,
            );
            const allMs = Math.round(performance.now() - burstStart),
                winner = await publicPrice();
            assert.equal(winner.listingRoute.venue, ORDERBOOK_VENUE.Vvv);
            assert.ok(normalizationsDuringBacklog > 0);
            assert.ok(ackBeforeBookkeeping);
            assert.ok(fetchDuringBacklog);
            console.log(
                JSON.stringify({
                    deployment:
                        "Linux local JetStream, captured VVV, fixture OpenSea",
                    orders: orders.length,
                    firstOpenSeaMs: firstMs,
                    allVvvMs: allMs,
                    firstVvvMs: await firstCapturedPrice,
                    rawCount,
                    applied,
                    peakPending,
                    normalizationsDuringBacklog,
                    ackBeforeBookkeeping,
                    fetchDuringBacklog,
                    winner: winner.listingPrice,
                }),
            );
            const osPath = parseRequiredString(
                process.env.ORDERBOOK_OPENSEA_CAPTURE,
                "ORDERBOOK_OPENSEA_CAPTURE",
            );
            const captured = JSON.parse(await readFile(osPath, "utf8"));
            const osContract = String(
                captured.classifications[0].nftItems[0].token,
            ).toLowerCase();
            const osCollection = Number(
                db.raw
                    .prepare(
                        "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,'captured-opensea',?,'erc721','live','contract_all_tokens','captured-opensea')",
                    )
                    .run(osContract).lastInsertRowid,
            );
            const collectionRecord =
                new SqliteCollectionRegistry().getCollection(1, osCollection)!;
            epoch =
                1000 *
                Math.max(
                    ...captured.offers.map(
                        (o: {
                            protocol_data: {
                                parameters: { startTime: string };
                            };
                        }) => Number(o.protocol_data.parameters.startTime),
                    ),
                );
            let osPeak = 0;
            const osSync = new OpenSeaOrderbookSync(
                {
                    forEachListing: async () => {},
                    forEachOffer: async (_, __, accept) => {
                        for (const [
                            index,
                            offer,
                        ] of captured.offers.entries()) {
                            const criteria = offer.criteria;
                            const eventType = !criteria
                                ? OPENSEA_REST_EVENT_TYPE.ItemOffer
                                : criteria.trait || criteria.traits?.length
                                  ? OPENSEA_REST_EVENT_TYPE.TraitOffer
                                  : OPENSEA_REST_EVENT_TYPE.CollectionOffer;
                            await accept({
                                eventType,
                                orderId: offer.order_hash,
                                sourceEventAt: null,
                                payload: offer,
                            });
                            if (index % 100 === 0) {
                                osPeak = Math.max(osPeak, backlog());
                                await yieldTurn();
                            }
                        }
                    },
                },
                book,
            );
            const firstOfferToken = String(
                captured.classifications[0].nftItems[0].identifierOrCriteria,
            );
            db.raw
                .prepare(
                    "INSERT INTO tokens(chain_id,collection_id,contract_address,token_id) VALUES(1,?,?,?)",
                )
                .run(osCollection, osContract, firstOfferToken);
            const osStart = performance.now();
            const publicOffer = async () => {
                const result = await app.inject({
                    url: `/api/ethereum/captured-opensea/${firstOfferToken}/bidding/bids`,
                });
                assert.equal(result.statusCode, 200, result.body);
                return result
                    .json()
                    .bidBook.bids.some(
                        (b: { route?: { venue: string } }) =>
                            b.route?.venue === ORDERBOOK_VENUE.OpenSea,
                    );
            };
            const firstCapturedOffer = waitForFixture(
                publicOffer,
                "first captured public OpenSea token offer",
                120000,
            ).then(() => Math.round(performance.now() - osStart));
            await osSync.syncCollection(
                collectionRecord,
                OPENSEA_ORDERBOOK_RUN_KIND.Reconcile,
                2,
            );
            await waitForFixture(
                () => backlog() === 0,
                "captured OpenSea settlement",
                120000,
            );
            console.log(
                JSON.stringify({
                    deployment: "Linux local JetStream, captured OpenSea",
                    offers: captured.offers.length,
                    firstOpenSeaOfferMs: await firstCapturedOffer,
                    ms: Math.round(performance.now() - osStart),
                    peakPending: osPeak,
                    retainedChanges: db.raw
                        .prepare(
                            "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL",
                        )
                        .pluck()
                        .get(),
                }),
            );
            // Stop only the upsert applying the first order for this collection.
            // Raw ingest continues to normalize; unrelated lifecycle work stays live.
            epoch = vvvEpoch + 2000;
            const stressId = Number(
                db.raw
                    .prepare(
                        "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,'stall',?,'erc721','live','contract_all_tokens','stall')",
                    )
                    .run(contract).lastInsertRowid,
            );
            const stress = {
                chainId: 1,
                collectionId: stressId,
                venue: ORDERBOOK_VENUE.OpenSea,
                contract,
                slug: "stall",
            };
            const sample = (n: number, revision = 0) => {
                const id = "0x" + (100000 + n).toString(16).padStart(64, "0"),
                    amount = String(800 + revision);
                return {
                    chainId: 1,
                    collectionId: stressId,
                    source: stress.venue,
                    orderId: id,
                    receivedAt: Date.now(),
                    dedupeKey: id,
                    channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
                    eventType: OPENSEA_REST_EVENT_TYPE.Listing,
                    payload: {
                        order_hash: id,
                        price: { current: { value: amount } },
                        protocol_data: {
                            parameters: {
                                offerer: maker,
                                startTime: "1",
                                endTime: "2100000000",
                                offer: [
                                    {
                                        itemType: 2,
                                        token: contract,
                                        identifierOrCriteria: String(n),
                                    },
                                ],
                                consideration: [
                                    {
                                        itemType: 0,
                                        token: zeroAddress,
                                        startAmount: amount,
                                    },
                                ],
                            },
                        },
                    },
                };
            };
            const pageLimit = Number(
                process.env.ORDERBOOK_MEASURE_LIMIT || 128,
            );
            stalledCollection = stressId;
            let resume!: () => void;
            held = new Promise((resolve) => {
                resume = resolve;
            });
            const stalled = book.beginRead(stress);
            try {
                for (let n = 0; n < pageLimit; n++) stalled.observe(sample(n));
                assert.throws(
                    () => stalled.observe(sample(pageLimit)),
                    /waiting for settlement/,
                );
                for (let revision = 1; revision <= pageLimit; revision++)
                    stalled.observe(sample(0, revision));
                for (let duplicate = 0; duplicate < 4096; duplicate++)
                    stalled.observe(sample(0, pageLimit));
                assert.throws(
                    () => stalled.observe(sample(0, pageLimit + 1)),
                    /waiting for settlement/,
                );
                await waitForFixture(
                    () =>
                        Number(
                            db.raw
                                .prepare(
                                    "SELECT count(*) FROM orderbook_changes WHERE settled_at IS NULL AND terms_json IS NOT NULL",
                                )
                                .pluck()
                                .get(),
                        ) ===
                        2 * pageLimit,
                    "normalized stalled book",
                );
                const counts = db.raw
                    .prepare(
                        "SELECT COUNT(*) AS changes,COUNT(DISTINCT native_id) AS distinctIds,SUM(length(raw_json)) AS rawBytes,SUM(length(terms_json)) AS normalizedBytes FROM orderbook_changes WHERE settled_at IS NULL",
                    )
                    .get();
                const brokerState = (
                    await (
                        await broker.connection.jetstreamManager()
                    ).streams.info(
                        resolveNatsJobStreamName("market-qualification"),
                    )
                ).state;
                assert.equal(
                    db.raw
                        .prepare(
                            "SELECT cutoff FROM orderbook_markets WHERE collection_id=?",
                        )
                        .pluck()
                        .get(stressId),
                    0,
                );
                book.observeStream(
                    {
                        chainId: 1,
                        collectionId,
                        venue: ORDERBOOK_VENUE.OpenSea,
                        contract,
                        slug: BLOCKSPACE_FIXTURE_SLUG,
                    },
                    {
                        chainId: 1,
                        collectionId,
                        source: ORDERBOOK_VENUE.OpenSea,
                        orderId: hash,
                        dedupeKey: "withdraw",
                        eventType: OPENSEA_STREAM_EVENT_TYPE.OrderInvalidation,
                        channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                        receivedAt: Date.now(),
                        payload: {},
                    },
                );
                await waitForFixture(
                    () =>
                        db.raw
                            .prepare(
                                "SELECT present FROM orderbook_placements WHERE native_id=?",
                            )
                            .pluck()
                            .get(hash) === 0,
                    "independent withdrawal during upsert stall",
                );
                console.log(
                    JSON.stringify({
                        deployment: "JetStream stalled Orders upsert",
                        counts,
                        brokerMessages: brokerState.messages,
                        brokerBytes: brokerState.bytes,
                        pendingOutbox: db.raw
                            .prepare(
                                "SELECT count(*) FROM queue_outbox WHERE status IN ('pending','failed_retry')",
                            )
                            .pluck()
                            .get(),
                    }),
                );
            } finally {
                stalled.close();
                stalledCollection = undefined;
                resume();
            }
            const catchup = performance.now(),
                retry = book.beginRead(stress);
            try {
                for (let n = 0; n < 2 * pageLimit; n++)
                    await observeWithCapacity(
                        retry,
                        sample(n, n === 0 ? pageLimit : 0),
                    );
                await retry.complete();
            } finally {
                retry.close();
            }
            await waitForFixture(
                () => backlog() === 0,
                "catch up with continuing arrivals",
            );
            console.log(
                JSON.stringify({
                    deployment: "JetStream resumed Orders",
                    additionalOrders: pageLimit,
                    catchupMs: Math.round(performance.now() - catchup),
                }),
            );
            const max = broker.connection.info!.max_payload;
            const inline = {
                jobId: "large-inline",
                kind: "legacy-fixture",
                queue: QUEUE_NAMES.OrdersUpsert,
                payload: "",
                chainId: 1,
                collectionId,
                attempt: 0,
                scheduledAt: Date.now(),
            };
            inline.payload = "x".repeat(
                max - Buffer.byteLength(JSON.stringify(inline)) - 96,
            );
            const digest = createHash("sha256")
                .update(JSON.stringify(inline))
                .digest("hex");
            const publication = await queue.publish(inline.queue, inline);
            await waitForFixture(
                () =>
                    !!db.raw
                        .prepare(
                            "SELECT 1 FROM queue_failure_archives WHERE digest=?",
                        )
                        .get(digest),
                "durable original broker bytes",
            );
            await waitForFixture(
                async () =>
                    (await queue.getReplayBoundary(QUEUE_NAMES.OrdersUpsert))
                        .ackFloor >= publication.sequence,
                "original acknowledged after custody",
            );
            const stored = db.raw
                .prepare(
                    "SELECT original_bytes FROM queue_failure_archives WHERE digest=?",
                )
                .pluck()
                .get(digest) as Buffer;
            assert.equal(
                createHash("sha256").update(stored).digest("hex"),
                digest,
            );
            console.log(
                JSON.stringify({
                    archive: DEAD_LETTER_ARCHIVE_KIND,
                    bytes: stored.length,
                    brokerLimit: max,
                    originalDigestVerified: true,
                }),
            );
        } finally {
            mock.restoreAll();
            await stopPublisher?.();
            for (const stop of stops.reverse()) await stop();
            await app.close();
            fixture.close();
            await queue.close();
            await broker.stop();
        }
    },
);

it(
    "lets ready lifecycle work proceed while two unverifiable legacy originals remain in broker custody",
    { timeout: 30000 },
    async () => {
        const binary = parseRequiredString(
            process.env.OPENSEA_RECONCILE_TEST_NATS_BINARY,
            "OPENSEA_RECONCILE_TEST_NATS_BINARY",
        );
        const dir = resolve("../tmp/market-queue");
        await mkdir(dir, { recursive: true });
        const artifacts = await mkdtemp(join(dir, "custody-"));
        const fixture = await createBlockspaceFixture();
        const broker = await IsolatedNats.start(
            binary,
            artifacts,
            join(artifacts, "store"),
        );
        const prefix = "failed-custody",
            queue = await NatsJetStreamQueue.connect({
                natsUrl: broker.url,
                streamPrefix: prefix,
            });
        const lane = QUEUE_NAMES.OrderLifecycle,
            events: string[] = [];
        const stop = await runWorker(
            queue,
            {
                queue: lane,
                consumerName: "one-handler",
                maxInFlight: 1,
                maxAttempts: 1,
                deadLetterQueue: QUEUE_NAMES.DeadLetter,
                retryDelayMs: 1800,
            },
            async (job) => {
                events.push(job.jobId);
                if (job.jobId !== "ready")
                    throw new Error("terminal inline failure");
            },
        );
        try {
            db.raw.exec(
                "CREATE TRIGGER broken_custody BEFORE INSERT ON queue_failure_archives BEGIN SELECT RAISE(ABORT,'storage unavailable'); END;",
            );
            const make = (id: string) => ({
                jobId: id,
                kind: "legacy-fixture",
                queue: lane,
                chainId: 1,
                attempt: 0,
                scheduledAt: Date.now(),
                payload: "",
            });
            const origins = [];
            for (const id of ["held-a", "held-b"]) {
                const job = make(id);
                job.payload = "x".repeat(
                    broker.connection.info!.max_payload -
                        Buffer.byteLength(JSON.stringify(job)) -
                        96,
                );
                origins.push(await queue.publish(lane, job));
            }
            await queue.publish(lane, make("ready"));
            await waitForFixture(() => events.length > 0, "first failure");
            await new Promise((resolve) => setTimeout(resolve, 450));
            const readyBeforeRepair = events.includes("ready");
            const manager = await broker.connection.jetstreamManager();
            for (const origin of origins)
                assert.ok(
                    (
                        await manager.streams.getMessage(
                            resolveNatsJobStreamName(prefix),
                            { seq: origin.sequence },
                        )
                    ).data.length > 0,
                );
            db.raw.exec("DROP TRIGGER broken_custody");
            await waitForFixture(
                () =>
                    events.includes("ready") &&
                    db.raw
                        .prepare("SELECT count(*) FROM queue_failure_archives")
                        .pluck()
                        .get() === 2,
                "two durable repaired archives",
                20000,
            );
            console.log(
                JSON.stringify({
                    deployment: "real JetStream retained legacy custody",
                    readyBeforeRepair,
                    originals: origins.map((o) => o.sequence),
                }),
            );
            assert.ok(
                readyBeforeRepair,
                "unrelated lifecycle delivery waited for an unverifiable original",
            );
        } finally {
            await stop();
            await queue.close();
            await broker.stop();
            fixture.close();
        }
    },
);
