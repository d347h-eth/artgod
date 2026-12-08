import { OFFCHAIN_JOB_KIND } from "../src/domain/offchain-jobs.js";
import Database from "better-sqlite3";
import { preparePlacement } from "../src/application/offchain/placement-terms.js";
import { MARKET_WORK_STAGE } from "../src/domain/orderbook.js";
import { capturedOpenSeaNumericStreamOffer } from "@artgod/shared/testing/opensea-offers";
import { TOKEN_SET_SCHEMA_KIND } from "@artgod/shared/types/token-sets";
import {
    getOpenSeaEventIdentifiers,
    OPENSEA_STREAM_EVENT_TYPE,
} from "@artgod/shared/opensea/payload";
import { logger } from "@artgod/shared/utils";
import fs from "node:fs/promises";
import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { db, setDbPath } from "@artgod/shared/database";
import {
    TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    TOKEN_ATTRIBUTE_SOURCE_KIND,
    type TokenAttributeSourceKind,
} from "@artgod/shared/types/token-attributes";
import { dispatchOffchainPayload } from "../src/application/offchain/dispatch.js";
import { getOpenSeaStreamDedupeKey } from "../src/application/offchain/opensea-stream-identity.js";
import { SqliteCollectionRegistry } from "../src/infra/collections/sqlite.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import { RevalidateMakerOrders } from "../src/application/orders/revalidate-maker.js";
import { FairOrderValidationAdmission } from "../src/infra/orders/fair-validation-admission.js";
import { SqliteMakerRevalidations } from "../src/infra/orders/sqlite-maker-revalidations.js";
import { SqliteOrderValidationDemand } from "../src/infra/orders/sqlite-order-validation-demand.js";
import { handleOpenSeaEvent } from "../src/runtime/opensea-stream-event.js";
import { warnStreamOutboxFailure } from "../src/infra/observability/opensea-stream-publications.js";
import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { drainQueueOutbox } from "../src/application/queue-outbox/drainer.js";
import {
    QUEUE_OUTBOX_STATUS,
    QUEUE_OUTBOX_RETRY_POLICY,
} from "../src/domain/queue-outbox.js";
import {
    ACTIVITY_JOB_KIND,
    type ActivityUpsertPayload,
} from "../src/domain/activity-jobs.js";
import type { OffchainOrderRawPayload } from "../src/domain/offchain-jobs.js";
import {
    OFFCHAIN_ORDER_SOURCE,
    OFFCHAIN_OBSERVATION_CHANNEL,
    OPENSEA_REST_EVENT_TYPE,
} from "../src/domain/offchain-jobs.js";
import { asRecord } from "@artgod/shared/offchain/normalizer-utils";
import {
    ORDER_JOB_KIND,
    type OrderUpsertPayload,
    type OrderUpdateByIdPayload,
    type OrderUpdateByMakerPayload,
} from "../src/domain/order-jobs.js";
import {
    ORDER_LOCAL_TOKEN_SET_STATUS,
    ORDER_SOURCE_SCOPE_KIND,
} from "../src/domain/orders.js";
import type { JobEnvelope } from "../src/domain/jobs.js";
import { QUEUE_NAMES, type QueueName } from "../src/domain/queues.js";
import { SqliteTokenSetRegistry } from "../src/infra/token-sets/sqlite.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { MARKET_DATA_STORAGE_POLICY as POLICY } from "@artgod/shared/market-data/storage-policy";
import { generateMerkleRoot } from "../src/application/token-sets/utils.js";
import type {
    QueuePort,
    QueueMessage,
    SubscribeOptions,
} from "../src/ports/queue.js";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { loadTestEnv } from "./helpers/test-env.js";
import { resolveFixturePath } from "./helpers/fixture-paths.js";

const CONTRACT = "0x4e1f41613c9084fdb9e34e11fae9412427480e56";
const MAKER = "0x255dcfa35b70fc60bfac74ffdfb4782b441a1963";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const SEAPORT = "0x0000000000000068f116a894984e2db1123eb395";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO_BYTES32 =
    "0x0000000000000000000000000000000000000000000000000000000000000000";
const MISMATCH_ROOT =
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FIXTURE_SYNTHETIC_TOKEN_ID = "synthetic-token-42";
const FIXTURE_EXTENSION_SOURCE_KEY = "fixture-extension";

describe("offchain dispatch", () => {
    loadTestEnv();

    beforeAll(async () => {
        const dbPath = await createTempDbPath();
        setDbPath(dbPath);
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
    });

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-01-25T23:22:00Z"));
        db.exec(
            [
                "DELETE FROM orders;",
                "DELETE FROM collection_trait_stats;",
                "DELETE FROM token_sets_tokens;",
                "DELETE FROM token_sets;",
                "DELETE FROM token_attributes;",
                "DELETE FROM attributes;",
                "DELETE FROM attribute_keys;",
                "DELETE FROM tokens;",
                "DELETE FROM nft_balances;",
                "DELETE FROM collections;",
            ].join("\n"),
        );
    });
    afterEach(() => vi.useRealTimers());

    describe("OpenSea stream intake and publication", () => {
        beforeEach(() => db.exec("DELETE FROM queue_outbox"));
        afterEach(() => vi.restoreAllMocks());

        async function streamFixture(
            eventType: string,
            limits?: { newOrders: number; total: number },
        ) {
            const event = await readFixture(eventType + ".json");
            const identifiers = getOpenSeaEventIdentifiers(event);
            if (!identifiers.contract) throw new Error("Missing fixture NFT");
            const slug = "stream-log-fixture";
            const id = ensureCollection(1, identifiers.contract);
            const collections = new SqliteCollectionRegistry();
            collections.setOpenSeaSlug(1, id, slug);
            const collection = collections.getCollection(1, id)!;
            const book = new SqliteOrderbook(Date.now, limits);
            const broker = new QueueCapture();
            const receive = (next = event) =>
                handleOpenSeaEvent(
                    broker,
                    book,
                    collections,
                    slug,
                    [collection],
                    next,
                );
            return { broker, book, receive, event, identifiers, id, slug };
        }

        it("identifies an inline stream publication retained during broker startup", async () => {
            const { event, id, identifiers } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemSold,
            );
            const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
            const raw = {
                source: OFFCHAIN_ORDER_SOURCE.OpenSea,
                channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                dedupeKey: "startup-sale",
                payload: event,
            };
            const job = {
                jobId: "raw-startup-sale",
                kind: OFFCHAIN_JOB_KIND.OrderRaw,
                queue: QUEUE_NAMES.OffchainOrdersRaw,
                payload: raw,
                scheduledAt: Date.now(),
                attempt: 0,
                chainId: 1,
                collectionId: id,
            };
            warnStreamOutboxFailure(job, new Error("broker unavailable"), 1);
            warnStreamOutboxFailure(job, new Error("broker unavailable"), 2);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0]?.[1]).toMatchObject({
                ...identifiers,
                sourceEventKey: "startup-sale",
                destinationQueue: QUEUE_NAMES.OffchainOrdersRaw,
                destinationWorker: "indexer-offchain-ingest-worker",
                collectionId: id,
            });
        });

        it.each([
            [OPENSEA_STREAM_EVENT_TYPE.ItemListed, QUEUE_NAMES.ActivityUpsert],
            [
                OPENSEA_STREAM_EVENT_TYPE.ItemSold,
                QUEUE_NAMES.OrdersUpdateByToken,
            ],
        ])(
            "recovers the %s follow-up after repeated broker rejection and restart",
            async (eventType, destination) => {
                const { broker, receive, event, identifiers, id, slug } =
                    await streamFixture(eventType);
                const warn = vi
                    .spyOn(logger, "warn")
                    .mockImplementation(() => {});
                await receive();
                vi.setSystemTime(Date.now() + 1000);
                await receive();
                expect(broker.published).toHaveLength(0);
                const outbox = new SqliteQueueOutbox();
                const pending = outbox.listDue(Date.now(), 10);
                expect(pending.map((r) => r.queueName).sort()).toEqual([
                    destination,
                ]);
                const side = pending.find((r) => r.queueName === destination)!;
                expect(side.retryPolicy).toBe(
                    QUEUE_OUTBOX_RETRY_POLICY.Required,
                );
                const job = JSON.parse(side.jobJson);
                const failing = {
                    publish: async (queue: QueueName, message: JobEnvelope) => {
                        if (queue === destination)
                            throw new Error("broker unavailable");
                        await broker.publish(queue, message);
                    },
                };
                for (let attempt = 1; attempt <= 6; ++attempt) {
                    await drainQueueOutbox(outbox, failing, {
                        onPublishFailure: warnStreamOutboxFailure,
                    });
                    const row = db.raw
                        .prepare(
                            "SELECT status,attempts,next_attempt_at FROM queue_outbox WHERE job_id=?",
                        )
                        .get(job.jobId);
                    expect(row).toMatchObject({
                        status: QUEUE_OUTBOX_STATUS.FailedRetry,
                        attempts: attempt,
                    });
                    vi.setSystemTime(
                        (row as { next_attempt_at: number }).next_attempt_at,
                    );
                }
                expect(broker.published).toHaveLength(0);
                expect(warn).toHaveBeenCalledWith(
                    "OpenSea stream event handling failed",
                    expect.objectContaining({
                        source: OFFCHAIN_ORDER_SOURCE.OpenSea,
                        channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
                        sourceWorker: "indexer-opensea-stream-worker",
                        publishingWorker: "indexer-domain-worker",
                        slug,
                        chainId: 1,
                        collectionId: id,
                        eventType,
                        sourceEventKey: getOpenSeaStreamDedupeKey(
                            event,
                            Date.now(),
                        ),
                        ...identifiers,
                        destinationQueue: destination,
                        destinationWorker: "indexer-domain-worker",
                        jobKind: job.kind,
                        jobId: job.jobId,
                        error: "Error: broker unavailable",
                    }),
                );
                expect(warn.mock.calls[0]![1]).not.toHaveProperty("payload");
                setDbPath(db.raw.name);
                await drainQueueOutbox(new SqliteQueueOutbox(), broker);
                expect(
                    broker.published.filter((x) => x.queue === destination),
                ).toEqual([job]);
                expect(
                    db.raw
                        .prepare("SELECT COUNT(*) FROM queue_outbox")
                        .pluck()
                        .get(),
                ).toBe(0);
            },
        );

        it("keeps the existing raw JetStream route and its warning for metadata", async () => {
            const { broker, receive, identifiers } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemMetadataUpdated,
            );
            const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
            vi.spyOn(broker, "publish").mockRejectedValueOnce(
                new Error("broker unavailable"),
            );
            await receive();
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                "OpenSea stream event handling failed",
                expect.objectContaining({
                    ...identifiers,
                    destinationQueue: QUEUE_NAMES.OffchainOrdersRaw,
                    destinationWorker: "indexer-offchain-ingest-worker",
                    error: "Error: broker unavailable",
                }),
            );
        });

        it("rolls back a price if its activity cannot be queued in the same commit", async () => {
            const { broker, receive } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemListed,
            );
            const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
            db.raw.exec(
                `CREATE TRIGGER reject_activity BEFORE INSERT ON queue_outbox WHEN NEW.queue_name='${QUEUE_NAMES.ActivityUpsert}' BEGIN SELECT RAISE(ABORT,'storage unavailable'); END`,
            );
            await receive();
            expect(broker.published).toHaveLength(0);
            expect(
                db.raw
                    .prepare("SELECT COUNT(*) FROM queue_outbox")
                    .pluck()
                    .get(),
            ).toBe(0);
            expect(
                db.raw
                    .prepare("SELECT COUNT(*) FROM orderbook_changes")
                    .pluck()
                    .get(),
            ).toBe(0);
            expect(warn.mock.calls[0]![1]).not.toHaveProperty(
                "destinationQueue",
            );
            db.raw.exec("DROP TRIGGER reject_activity");
            await receive();
            expect(
                new SqliteQueueOutbox().listDue(Date.now(), 10),
            ).toHaveLength(1);
        });

        it("retains distinct listing activities through a stall, coalesces duplicates, and drains successive pages", async () => {
            const { receive, event, id, broker } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemListed,
                { newOrders: 1, total: 1 },
            );
            for (let i = 1; i <= 128; i++) {
                const listing = structuredClone(event);
                asRecord(listing.payload).order_hash =
                    "0x" + i.toString(16).padStart(64, "0");
                await receive(listing);
                await receive(listing);
            }
            expect(
                db.raw
                    .prepare("SELECT COUNT(*) FROM orderbook_changes")
                    .pluck()
                    .get(),
            ).toBe(1);
            const outbox = new SqliteQueueOutbox();
            const pending = outbox.listDue(Date.now(), 130);
            expect(
                pending.filter(
                    (row) => row.queueName === QUEUE_NAMES.ActivityUpsert,
                ),
            ).toHaveLength(128);
            expect(await drainQueueOutbox(outbox, broker)).toBe(100);
            expect(await drainQueueOutbox(outbox, broker)).toBe(28);
            expect(outbox.listDue(Date.now(), 10)).toHaveLength(0);
            db.raw
                .prepare("DELETE FROM collections WHERE collection_id=?")
                .run(id);
            await receive();
            expect(outbox.listDue(Date.now(), 10)).toHaveLength(0);
        });

        it("retains two distinct sales on the same order in the same second", async () => {
            const { receive, event } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemSold,
            );
            await receive();
            const second = structuredClone(event);
            asRecord(asRecord(second.payload).transaction).hash =
                "0x" + "9".repeat(64);
            await receive(second);
            asRecord(second.payload).event_timestamp = new Date(
                Date.now() + 1000,
            ).toISOString();
            await receive(second);
            const jobs = new SqliteQueueOutbox()
                .listDue(Date.now(), 10)
                .filter(
                    (row) => row.queueName === QUEUE_NAMES.OrdersUpdateByToken,
                );
            expect(jobs).toHaveLength(2);
        });

        it("does not start a seller recheck from an accepted broker job after its local collection is purged", async () => {
            const { receive, id, broker } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemSold,
            );
            await receive();
            await drainQueueOutbox(new SqliteQueueOutbox(), broker);
            const job = broker.published.find(
                (job) => job.queue === QUEUE_NAMES.OrdersUpdateByToken,
            )!;
            db.raw
                .prepare("DELETE FROM collections WHERE collection_id=?")
                .run(id);
            const orders = new SqliteOrdersDomain(WETH, async () => {
                throw Error("unexpected RPC");
            });
            const store = new SqliteMakerRevalidations(
                orders,
                new SqliteOrderValidationDemand(orders),
            );
            const consumer = new RevalidateMakerOrders({
                store,
                admission: new FairOrderValidationAdmission(1),
                createSnapshot: async () => {
                    throw Error("unexpected validation after purge");
                },
            });
            await consumer.execute({
                jobId: job.jobId,
                payload: job.payload as OrderUpdateByMakerPayload,
                requiredAt: job.scheduledAt,
            });
            expect(
                db.raw
                    .prepare(
                        "SELECT count(*) FROM maker_order_revalidation_runs WHERE source_job_id=?",
                    )
                    .pluck()
                    .get(job.jobId),
            ).toBe(0);
        });

        it("keeps an identified withdrawal if the source cannot identify the seller to recheck", async () => {
            const { receive, event } = await streamFixture(
                OPENSEA_STREAM_EVENT_TYPE.ItemSold,
            );
            delete asRecord(event.payload).maker;
            const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
            await receive();
            expect(
                new SqliteQueueOutbox()
                    .listDue(Date.now(), 10)
                    .map((row) => row.queueName),
            ).toEqual([]);
            expect(
                db.raw
                    .prepare("SELECT present FROM orderbook_changes")
                    .pluck()
                    .all(),
            ).toEqual([0]);
            expect(warn.mock.calls[0]?.[1]).toMatchObject({
                eventType: OPENSEA_STREAM_EVENT_TYPE.ItemSold,
            });
        });
    });

    it("persists captured numeric stream criteria as an attribute order even without local membership", async () => {
        const { event, expected } = capturedOpenSeaNumericStreamOffer;
        vi.setSystemTime(new Date(event.sent_at));
        const record = event.payload;
        const contract = record.asset_contract_criteria.address;
        const collectionId = ensureCollection(1, contract);
        const queue = new QueueCapture();
        const payload: OffchainOrderRawPayload = {
            source: OFFCHAIN_ORDER_SOURCE.OpenSea,
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Stream,
            dedupeKey: record.order_hash,
            eventType: OPENSEA_STREAM_EVENT_TYPE.TraitOffer,
            orderId: record.order_hash,
            sourceEventAt: Math.floor(
                Date.parse(record.event_timestamp) / 1000,
            ),
            payload: event,
        };
        await dispatchOffchainPayload(
            queue,
            new SqliteTokenSetRegistry(),
            payload,
        );
        expect(queue.published).toHaveLength(1);
        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.queue).toBe(QUEUE_NAMES.OrdersUpsert);
        const schema = {
            kind: TOKEN_SET_SCHEMA_KIND.Attribute,
            data: {
                collection: contract,
                attributes: [
                    {
                        key: expected.traits[0].type,
                        min: expected.traits[0].min,
                        max: expected.traits[0].max,
                    },
                ],
            },
        };
        expect(upsert.payload.sourceScopeKind).toBe(
            ORDER_SOURCE_SCOPE_KIND.Attribute,
        );
        expect(upsert.payload.sourceSchema).toEqual(schema);
        expect(upsert.payload.localTokenSetStatus).toBe(
            ORDER_LOCAL_TOKEN_SET_STATUS.Unresolved,
        );
        const orders = new SqliteOrdersDomain(WETH, async () => {
            throw new Error("Unexpected validation during order upsert");
        });
        await orders.handleOrderUpsert(upsert.payload);
        const row = db
            .prepare(
                "SELECT source_scope_kind, source_schema_json, price, source_criteria_root, token_set_id FROM orders WHERE id = ?",
            )
            .get(record.order_hash) as {
            source_scope_kind: string;
            source_schema_json: string;
            price: string;
            source_criteria_root: string;
            token_set_id: string | null;
        };
        expect(row.source_scope_kind).toBe(ORDER_SOURCE_SCOPE_KIND.Attribute);
        expect(JSON.parse(row.source_schema_json)).toEqual(schema);
        expect(row.price).toBe(expected.unitPriceWei);
        expect(row.source_criteria_root).not.toBe(ZERO_BYTES32);
        expect(row.token_set_id).toBeNull();

        const rejectedQueue = new QueueCapture();
        const invalidEvent = structuredClone(event);
        invalidEvent.payload.numeric_trait_criteria_list[0].min_value = 6;
        await expect(
            dispatchOffchainPayload(
                rejectedQueue,
                new SqliteTokenSetRegistry(),
                { ...payload, payload: invalidEvent },
            ),
        ).rejects.toThrow();
        expect(rejectedQueue.published).toHaveLength(0);
    });

    it("retries the same collection offer after contention writing its token set", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        seedBalance(1, collectionId, CONTRACT, "10");
        db.raw
            .prepare(
                "UPDATE collections SET opensea_slug=slug WHERE collection_id=?",
            )
            .run(collectionId);
        const collection = new SqliteCollectionRegistry().getCollection(
            1,
            collectionId,
        )!;
        const market = {
            chainId: 1,
            collectionId,
            contract: CONTRACT,
            slug: collection.openseaSlug!,
            venue: OFFCHAIN_ORDER_SOURCE.OpenSea,
        };
        const payload = buildRestCollectionOfferRecord();
        const orderId = String(payload.order_hash);
        const raw: OffchainOrderRawPayload = {
            source: market.venue,
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Reconcile,
            eventType: OPENSEA_REST_EVENT_TYPE.CollectionOffer,
            orderId,
            dedupeKey: orderId,
            payload,
        };
        const book = new SqliteOrderbook();
        const sets = new SqliteTokenSetRegistry();
        const read = book.beginRead(market);
        read.observe(raw);
        await read.complete();
        read.close();
        const stage = MARKET_WORK_STAGE.Prepare;
        const work = book.claim(stage, book.due(stage, 1)[0]!)!;
        const lock = new Database(db.raw.name, { fileMustExist: true });
        const timeout = db.raw.pragma("busy_timeout", { simple: true });
        let error: unknown;
        try {
            db.raw.pragma("busy_timeout = 5");
            lock.exec("BEGIN IMMEDIATE");
            error = await preparePlacement(work, book, sets, WETH).catch(
                (err) => err,
            );
        } finally {
            lock.close();
            db.raw.pragma(`busy_timeout = ${timeout}`);
        }
        expect(error).toMatchObject({ code: "SQLITE_BUSY" });
        book.failAttempt(stage, work, error);
        expect(
            book.change(work.changeId, collectionId)?.quarantined_at,
        ).toBeNull();
        expect(book.due(stage, 1)).toHaveLength(0);
        vi.setSystemTime(Date.now() + 60_000);
        const retry = book.claim(stage, book.due(stage, 1)[0]!)!;
        expect(retry.changeId).toBe(work.changeId);
        await preparePlacement(retry, book, sets, WETH);
        expect(
            book.change(work.changeId, collectionId)?.terms_json,
        ).toBeTruthy();
    });

    it("persists REST collection offers even when source criteria root is zero", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        seedBalance(1, collectionId, CONTRACT, "10");
        seedBalance(1, collectionId, CONTRACT, "11");

        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "snapshot",
            dedupeKey: "snapshot:test:collection-offer",
            eventType: "rest.offer.collection",
            orderId:
                "0xefa9f7ca972850e136c27f8599f4cc3a3acd853b90a7cd280392e4e9f83db92e",
            runId: 1,
            sourceEventAt: 1772907789,
            payload: buildRestCollectionOfferRecord(),
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId: payload.orderId,
        });
        expect(queue.published).toHaveLength(1);

        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.queue).toBe(QUEUE_NAMES.OrdersUpsert);
        expect(upsert.kind).toBe(ORDER_JOB_KIND.Upsert);
        expect(upsert.payload.sourceScopeKind).toBe("collection");
        expect(upsert.payload.sourceCriteriaRoot).toBe(ZERO_BYTES32);
        expect(upsert.payload.localTokenSetStatus).toBe("resolved");
        expect(upsert.payload.tokenSetId).not.toBeNull();
        expect(upsert.payload.rawSourceKind).toBe("rest");
        expect(upsert.payload.rawPayload).toEqual(
            buildRestCollectionOfferRecord(),
        );
    });

    it("persists exact token zero and never publishes a partially parsed trait scope", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        const queue = new QueueCapture();
        const record = buildRestCollectionOfferRecord();
        record.criteria = null;
        const parameters = asRecord(asRecord(record.protocol_data).parameters);
        const consideration = parameters.consideration as Record<
            string,
            unknown
        >[];
        consideration[0].itemType = 2;
        consideration[0].identifierOrCriteria = "0";
        const payload: OffchainOrderRawPayload = {
            source: OFFCHAIN_ORDER_SOURCE.OpenSea,
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: OFFCHAIN_OBSERVATION_CHANNEL.Snapshot,
            dedupeKey: "token-zero",
            eventType: OPENSEA_REST_EVENT_TYPE.ItemOffer,
            orderId: record.order_hash as string,
            runId: 1,
            sourceEventAt: Math.floor(Date.now() / 1000),
            payload: record,
        };
        await dispatchOffchainPayload(
            queue,
            new SqliteTokenSetRegistry(),
            payload,
        );
        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.payload.tokenId).toBe("0");
        expect(upsert.payload.sourceScopeKind).toBe(
            ORDER_SOURCE_SCOPE_KIND.Token,
        );
        const orders = new SqliteOrdersDomain(WETH, async () => {
            throw new Error("Unexpected validation during order upsert");
        });
        await orders.handleOrderUpsert(upsert.payload);
        expect(
            db
                .prepare(
                    "SELECT token_id, source_scope_kind FROM orders WHERE id = ?",
                )
                .get(payload.orderId),
        ).toEqual({
            token_id: "0",
            source_scope_kind: ORDER_SOURCE_SCOPE_KIND.Token,
        });

        for (const criteria of [
            { traits: [{ type: "Mode", value: "Terrain" }, "malformed"] },
            {
                traits: [{ type: "Mode", value: "Terrain" }],
                numeric_traits: [{ type: "Level", min: 1 }],
            },
            {
                numeric_traits: [
                    { type: "Level", min: 1, max: 2, value: "10" },
                ],
            },
            {
                numericTraits: [
                    {
                        type: "Level",
                        min: 1,
                        max: 2,
                        traitValue: { unexpected: 1 },
                    },
                ],
            },
            { numericTraits: [{ type: "Level", value: [10] }] },
        ]) {
            const rejectedQueue = new QueueCapture();
            await expect(
                dispatchOffchainPayload(
                    rejectedQueue,
                    new SqliteTokenSetRegistry(),
                    {
                        ...payload,
                        eventType: OPENSEA_REST_EVENT_TYPE.TraitOffer,
                        payload: {
                            ...buildRestNumericTraitOfferRecord(),
                            criteria,
                        },
                    },
                ),
            ).rejects.toThrow();
            expect(rejectedQueue.published).toHaveLength(0);
        }
    });

    it("keeps both string and numeric constraints when dispatching a REST offer", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        const queue = new QueueCapture();
        const record = buildRestNumericTraitOfferRecord();
        record.criteria = {
            contract: { address: CONTRACT },
            traits: [{ type: "Mode", value: "Terrain" }],
            numeric_traits: [{ type: "Level", min: 1, max: 2 }],
            encoded_token_ids: "1:2",
        };
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "snapshot",
            dedupeKey: "snapshot:test:ranged-trait-offer",
            eventType: "rest.offer.collection",
            orderId: String(record.order_hash),
            runId: 1,
            sourceEventAt: 1773545938,
            payload: record,
        };
        await dispatchOffchainPayload(
            queue,
            new SqliteTokenSetRegistry(),
            payload,
        );
        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.payload.sourceScopeKind).toBe("attribute");
        expect(upsert.payload.sourceEncodedTokenIds).toBe("1:2");
        expect(upsert.payload.sourceSchema).toEqual({
            kind: "attribute",
            data: {
                collection: CONTRACT,
                attributes: [
                    { key: "Level", min: 1, max: 2 },
                    { key: "Mode", value: "Terrain" },
                ],
            },
        });
    });

    it("persists REST numeric-trait offers through shared OpenSea bidding parser semantics", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "snapshot",
            dedupeKey: "snapshot:test:numeric-trait-offer",
            eventType: "rest.offer.collection",
            orderId:
                "0xe42d30d10b52ac6e813d3ecb2e14bf79ccc61db4c65fc89d70cacb2ae9cfae52",
            runId: 1,
            sourceEventAt: 1773545938,
            payload: buildRestNumericTraitOfferRecord(),
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId: payload.orderId,
        });
        expect(queue.published).toHaveLength(1);

        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.payload.sourceScopeKind).toBe("attribute");
        expect(upsert.payload.sourceEncodedTokenIds).toBe("30,314,5108:5109");
        expect(upsert.payload.quantity).toBe("2");
        expect(upsert.payload.price).toBe("310000000000000000");
        expect(upsert.payload.sourceSchema).toEqual({
            kind: "attribute",
            data: {
                collection: CONTRACT,
                attributes: [{ key: "Biome", value: "42" }],
            },
        });
        expect(upsert.payload.localTokenSetStatus).toBe("unresolved");
        expect(upsert.payload.rawSourceKind).toBe("rest");
    });

    it("resolves REST trait offers without extension-owned attribute membership", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        seedAttribute(1, collectionId, CONTRACT, "Biome", "42");
        linkToken(1, collectionId, CONTRACT, "10", [["Biome", "42"]]);
        linkToken(1, collectionId, CONTRACT, "11", [["Biome", "42"]], {
            sourceKind: TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
            sourceKey: FIXTURE_EXTENSION_SOURCE_KEY,
        });
        linkToken(
            1,
            collectionId,
            CONTRACT,
            FIXTURE_SYNTHETIC_TOKEN_ID,
            [["Biome", "42"]],
            {
                sourceKind: TOKEN_ATTRIBUTE_SOURCE_KIND.CollectionExtension,
                sourceKey: FIXTURE_EXTENSION_SOURCE_KEY,
            },
        );

        const criteriaRoot = generateMerkleRoot(["10"]);
        const restOffer = withRestOfferCriteriaRoot(
            buildRestNumericTraitOfferRecord(),
            criteriaRoot,
        );
        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "snapshot",
            dedupeKey: "snapshot:test:trait-offer-extension-attributes",
            eventType: "rest.offer.trait",
            orderId:
                "0xe42d30d10b52ac6e813d3ecb2e14bf79ccc61db4c65fc89d70cacb2ae9cfae52",
            runId: 1,
            sourceEventAt: 1773545938,
            payload: restOffer,
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId: payload.orderId,
        });
        expect(queue.published).toHaveLength(1);

        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.payload.sourceScopeKind).toBe(
            ORDER_SOURCE_SCOPE_KIND.Attribute,
        );
        expect(upsert.payload.localTokenSetStatus).toBe(
            ORDER_LOCAL_TOKEN_SET_STATUS.Resolved,
        );
        expect(upsert.payload.tokenSetId).not.toBeNull();

        const rows = db
            .prepare<{
                chainId: number;
                collectionId: number;
                tokenSetId: string;
            }>(
                "SELECT token_id FROM token_sets_tokens " +
                    "WHERE chain_id = @chainId AND collection_id = @collectionId AND token_set_id = @tokenSetId " +
                    "ORDER BY token_id ASC",
            )
            .all({
                chainId: 1,
                collectionId,
                tokenSetId: upsert.payload.tokenSetId,
            }) as Array<{ token_id: string }>;
        expect(rows.map((row) => row.token_id)).toEqual(["10"]);
    });

    it("persists encoded token-set offers without collapsing them to collection scope", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "snapshot",
            dedupeKey: "snapshot:test:token-set-offer",
            eventType: "rest.offer.collection",
            orderId:
                "0x111d30d10b52ac6e813d3ecb2e14bf79ccc61db4c65fc89d70cacb2ae9cfae52",
            runId: 1,
            sourceEventAt: 1773545938,
            payload: buildRestTokenSetOfferRecord(),
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId: payload.orderId,
        });
        expect(queue.published).toHaveLength(1);

        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.payload.sourceScopeKind).toBe("token_set");
        expect(upsert.payload.sourceEncodedTokenIds).toBe("30,314,5108:5109");
        expect(upsert.payload.sourceSchema).toBeNull();
        expect(upsert.payload.localTokenSetStatus).toBe("unresolved");
    });

    it("persists trait offers with local token-set mismatch instead of dropping them", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        seedAttribute(1, collectionId, CONTRACT, "Zone", "Mori");
        linkToken(1, collectionId, CONTRACT, "1", [["Zone", "Mori"]]);
        linkToken(1, collectionId, CONTRACT, "2", [["Zone", "Mori"]]);

        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "stream",
            dedupeKey: "stream:test:trait-offer-mismatch",
            eventType: "trait_offer",
            orderId:
                "0xa8f60585a1aa2f7c78c1b64cc3583405d04eb288e01aebb1a76f4191525e2a87",
            runId: null,
            sourceEventAt: Math.floor(Date.now() / 1000),
            payload: buildStreamTraitOfferEnvelope(MISMATCH_ROOT),
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId: payload.orderId,
        });
        expect(queue.published).toHaveLength(1);

        const upsert = queue.published[0] as JobEnvelope<OrderUpsertPayload>;
        expect(upsert.payload.sourceScopeKind).toBe("attribute");
        expect(upsert.payload.sourceCriteriaRoot).toBe(MISMATCH_ROOT);
        expect(upsert.payload.localTokenSetStatus).toBe("mismatch");
        expect(upsert.payload.tokenSetId).toBeNull();
        expect(upsert.payload.tokenSetSchemaHash).toBeNull();
        expect(upsert.payload.rawSourceKind).toBe("stream");
    });

    it("publishes a listing activity upsert for stream item_listed", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const fixture = await readFixture("item_listed.json");
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "stream",
            dedupeKey: "stream:test:item-listed",
            eventType: "item_listed",
            orderId: null,
            runId: null,
            sourceEventAt: Math.floor(Date.now() / 1000),
            payload: fixture,
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId:
                "0x27c086e5028d11931d7fa0bc47762dbf22d3cee845d2cc9191d7686f0a2bcc9b",
        });

        const activityJob = queue.published.find(
            (job) => job.kind === ACTIVITY_JOB_KIND.Upsert,
        ) as JobEnvelope<ActivityUpsertPayload> | undefined;
        expect(activityJob).toBeDefined();
        expect(activityJob?.queue).toBe(QUEUE_NAMES.ActivityUpsert);
        expect(activityJob?.payload.kind).toBe("listing_created");
        expect(activityJob?.payload.scopeKind).toBe("token");
        expect(activityJob?.payload.tokenId).toBe("2522");
        expect(activityJob?.payload.side).toBe("sell");
    });

    it("updates cancelled orders without producing unused cancellation history", async () => {
        const collectionId = ensureCollection(1, CONTRACT);
        const queue = new QueueCapture();
        const tokenSets = new SqliteTokenSetRegistry();
        const fixture = await readFixture("item_cancelled.json");
        const validUntil = Math.floor(Date.now() / 1000) + 600;
        fixture.payload.expiration_date = new Date(
            validUntil * 1000,
        ).toISOString();
        const orderId =
            "0xe7385bf786154848873d89e0b4e2e03406e396ee9d3cb4da47f801f719c0a792";
        const payload: OffchainOrderRawPayload = {
            source: "opensea",
            chainId: 1,
            collectionId,
            receivedAt: Date.now(),
            channel: "stream",
            dedupeKey: "stream:test:item-cancelled",
            eventType: "item_cancelled",
            orderId,
            runId: null,
            sourceEventAt: 1_650_559_606,
            payload: fixture,
        };

        const result = await dispatchOffchainPayload(queue, tokenSets, payload);

        expect(result).toEqual({
            handled: true,
            upsertedOrderId: null,
        });

        const activityJob = queue.published.find(
            (job) => job.kind === ACTIVITY_JOB_KIND.Upsert,
        ) as JobEnvelope<ActivityUpsertPayload> | undefined;
        expect(activityJob).toBeUndefined();
        const update = queue.published.find(
            (job) => job.kind === ORDER_JOB_KIND.UpdateById,
        ) as JobEnvelope<OrderUpdateByIdPayload> | undefined;
        expect(update?.payload).toMatchObject({
            orderId,
            observedAt: payload.sourceEventAt,
            validUntil,
        });
        expect(update).toBeDefined();
        expect(update?.queue).toBe(QUEUE_NAMES.OrderLifecycle);
        const domain = new SqliteOrdersDomain(WETH, async () => {
            throw new Error("A cancellation must not validate an absent order");
        });
        await domain.handleOrderUpdateById(update!.payload);
        expect(
            db
                .prepare(
                    "SELECT valid_until,expires_at FROM market_order_retirements WHERE order_id=?",
                )
                .get(orderId),
        ).toEqual({
            valid_until: validUntil,
            expires_at: validUntil + POLICY.orderReorgGraceSeconds,
        });
    });

    it.each(["item_sold", "item_transferred"])(
        "routes %s token work independently from broad maker scans",
        async (eventType) => {
            const collectionId = ensureCollection(1, CONTRACT);
            const queue = new QueueCapture();
            const fixture = await readFixture(`${eventType}.json`);
            await dispatchOffchainPayload(queue, new SqliteTokenSetRegistry(), {
                source: "opensea",
                chainId: 1,
                collectionId,
                receivedAt: Date.now(),
                channel: "stream",
                dedupeKey: `fixture:${eventType}`,
                eventType,
                orderId: null,
                runId: null,
                sourceEventAt: Math.floor(Date.now() / 1000),
                payload:
                    eventType === "item_transferred"
                        ? fixture.payload
                        : fixture,
            });
            expect(
                queue.published.find(
                    (job) => job.kind === ORDER_JOB_KIND.UpdateByMaker,
                )?.queue,
            ).toBe(QUEUE_NAMES.OrdersUpdateByToken);
            if (eventType === "item_sold")
                expect(
                    queue.published.find(
                        (job) => job.kind === ORDER_JOB_KIND.UpdateById,
                    )?.queue,
                ).toBe(QUEUE_NAMES.OrderLifecycle);
        },
    );
});

class QueueCapture implements QueuePort {
    readonly published: Array<JobEnvelope<unknown>> = [];

    async publish<TPayload>(
        queue: QueueName,
        message: JobEnvelope<TPayload>,
    ): Promise<void> {
        expect(message.queue).toBe(queue);
        this.published.push(message as JobEnvelope<unknown>);
    }

    async subscribe<TPayload>(
        _queue: QueueName,
        _handler: (message: QueueMessage<TPayload>) => Promise<void>,
        _options: SubscribeOptions,
    ): Promise<() => Promise<void>> {
        throw new Error("not implemented");
    }

    async close(): Promise<void> {}
}

function buildRestCollectionOfferRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        order_hash:
            "0xefa9f7ca972850e136c27f8599f4cc3a3acd853b90a7cd280392e4e9f83db92e",
        protocol_address: SEAPORT,
        protocol_data: {
            parameters: {
                offerer: MAKER,
                offer: [
                    {
                        itemType: 1,
                        token: WETH,
                        identifierOrCriteria: "0",
                        startAmount: "157000000000000000",
                        endAmount: "157000000000000000",
                    },
                ],
                consideration: [
                    {
                        itemType: 4,
                        token: CONTRACT,
                        identifierOrCriteria: "0",
                        startAmount: "1",
                        endAmount: "1",
                        recipient: MAKER,
                    },
                    {
                        itemType: 1,
                        token: WETH,
                        identifierOrCriteria: "0",
                        startAmount: "1570000000000000",
                        endAmount: "1570000000000000",
                        recipient: "0x0000a26b00c1f0df003000390027140000faa719",
                    },
                ],
                startTime: "1772907789",
                endTime: "1772908389",
                orderType: 2,
                zone: "0x000056f7000000ece9003ca63978907a00ffd100",
                zoneHash: ZERO_BYTES32,
                salt: "1",
                conduitKey:
                    "0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000",
                totalOriginalConsiderationItems: 2,
                counter: "0x0",
            },
            signature: null,
        },
        price: {
            value: "157000000000000000",
        },
        criteria: {
            contract: {
                address: CONTRACT,
            },
        },
    };
}

function buildRestNumericTraitOfferRecord(): Record<string, unknown> {
    return {
        status: "ACTIVE",
        order_hash:
            "0xe42d30d10b52ac6e813d3ecb2e14bf79ccc61db4c65fc89d70cacb2ae9cfae52",
        protocol_address: SEAPORT,
        protocol_data: {
            parameters: {
                offerer: MAKER,
                offer: [
                    {
                        itemType: 1,
                        token: WETH,
                        identifierOrCriteria: "0",
                        startAmount: "620000000000000000",
                        endAmount: "620000000000000000",
                    },
                ],
                consideration: [
                    {
                        itemType: 4,
                        token: CONTRACT,
                        identifierOrCriteria:
                            "113703377976973476812273708665395356499261988770439230068849221413098206214838",
                        startAmount: "2",
                        endAmount: "2",
                        recipient: MAKER,
                    },
                    {
                        itemType: 1,
                        token: WETH,
                        identifierOrCriteria: "0",
                        startAmount: "6200000000000000",
                        endAmount: "6200000000000000",
                        recipient: "0x0000a26b00c1f0df003000390027140000faa719",
                    },
                ],
                startTime: "1773545938",
                endTime: "1789097938",
                orderType: 3,
                zone: "0x000056f7000000ece9003ca63978907a00ffd100",
                zoneHash: ZERO_BYTES32,
                salt: "3",
                conduitKey:
                    "0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000",
                totalOriginalConsiderationItems: 2,
                counter: "0x0",
            },
            signature: null,
        },
        remaining_quantity: 2,
        price: {
            value: "620000000000000000",
        },
        criteria: {
            contract: {
                address: CONTRACT,
            },
            numeric_traits: [{ type: "Biome", min: 42, max: 42 }],
            encoded_token_ids: "30,314,5108:5109",
        },
    };
}

function buildRestTokenSetOfferRecord(): Record<string, unknown> {
    return {
        ...buildRestNumericTraitOfferRecord(),
        order_hash:
            "0x111d30d10b52ac6e813d3ecb2e14bf79ccc61db4c65fc89d70cacb2ae9cfae52",
        criteria: {
            contract: {
                address: CONTRACT,
            },
            encoded_token_ids: "30,314,5108:5109",
        },
    };
}

function withRestOfferCriteriaRoot(
    record: Record<string, unknown>,
    criteriaRoot: string,
): Record<string, unknown> {
    const protocolData = record.protocol_data as {
        parameters: { consideration: Array<Record<string, unknown>> };
    };
    const considerationItem = protocolData.parameters.consideration[0];
    if (!considerationItem) {
        throw new Error("missing consideration item");
    }
    considerationItem.identifierOrCriteria = criteriaRoot;
    return record;
}

async function readFixture(file: string): Promise<Record<string, unknown>> {
    const fixturePath = resolveFixturePath(
        import.meta.url,
        "opensea-event-payloads",
        file,
    );
    const raw = await fs.readFile(fixturePath, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
}

function buildStreamTraitOfferEnvelope(
    criteriaRoot: string,
): Record<string, unknown> {
    return {
        event_type: "trait_offer",
        payload: {
            collection: {
                slug: "terraforms",
            },
            maker: {
                address: MAKER,
            },
            base_price: "381000000000000000",
            payment_token: {
                address: WETH,
            },
            created_date: "2026-03-05T22:04:06.000Z",
            expiration_date: "2026-03-08T07:00:00.000Z",
            order_hash:
                "0xa8f60585a1aa2f7c78c1b64cc3583405d04eb288e01aebb1a76f4191525e2a87",
            protocol_address: SEAPORT,
            event_timestamp: "2026-03-05T22:04:06.000Z",
            asset_contract_criteria: {
                address: CONTRACT,
            },
            trait_criteria: {
                trait_type: "Zone",
                trait_name: "Mori",
            },
            trait_criteria_list: [
                {
                    trait_type: "Zone",
                    trait_name: "Mori",
                },
            ],
            protocol_data: {
                parameters: {
                    offerer: MAKER,
                    offer: [
                        {
                            itemType: 1,
                            token: WETH,
                            identifierOrCriteria: "0",
                            startAmount: "381000000000000000",
                            endAmount: "381000000000000000",
                        },
                    ],
                    consideration: [
                        {
                            itemType: 4,
                            token: CONTRACT,
                            identifierOrCriteria: criteriaRoot,
                            startAmount: "1",
                            endAmount: "1",
                            recipient: MAKER,
                        },
                    ],
                    startTime: "1772748246",
                    endTime: "1772953200",
                    orderType: 2,
                    zone: ZERO_ADDRESS,
                    zoneHash: ZERO_BYTES32,
                    salt: "2",
                    conduitKey:
                        "0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000",
                    totalOriginalConsiderationItems: 1,
                    counter: "0",
                },
                signature:
                    "0x25add8eee522a1b508de05cc55c958dee10c435b007a1a542b3da01a95b718b57dd5fb58a6126ef8a523fab09509b385771b33f5bce39447da822a5a4f73466f1c",
            },
        },
    };
}

function seedAttribute(
    chainId: number,
    collectionId: number,
    contractAddress: string,
    key: string,
    value: string,
): void {
    db.prepare<{
        chainId: number;
        collectionId: number;
        contractAddress: string;
        key: string;
    }>(
        "INSERT OR IGNORE INTO attribute_keys (chain_id, collection_id, contract_address, key) VALUES (@chainId, @collectionId, @contractAddress, @key)",
    ).run({ chainId, collectionId, contractAddress, key });

    const keyRow = db
        .prepare<{
            chainId: number;
            collectionId: number;
            key: string;
        }>(
            "SELECT id FROM attribute_keys WHERE chain_id = @chainId AND collection_id = @collectionId AND key = @key",
        )
        .get({ chainId, collectionId, key }) as { id: number };

    db.prepare<{
        chainId: number;
        collectionId: number;
        contractAddress: string;
        attributeKeyId: number;
        value: string;
    }>(
        "INSERT OR IGNORE INTO attributes (chain_id, collection_id, contract_address, attribute_key_id, value) VALUES (@chainId, @collectionId, @contractAddress, @attributeKeyId, @value)",
    ).run({
        chainId,
        collectionId,
        contractAddress,
        attributeKeyId: keyRow.id,
        value,
    });
}

function linkToken(
    chainId: number,
    collectionId: number,
    contractAddress: string,
    tokenId: string,
    pairs: Array<[string, string]>,
    source: {
        sourceKind: TokenAttributeSourceKind;
        sourceKey: string;
    } = {
        sourceKind: TOKEN_ATTRIBUTE_SOURCE_KIND.Metadata,
        sourceKey: TOKEN_ATTRIBUTE_METADATA_SOURCE_KEY,
    },
): void {
    db.prepare(
        "INSERT OR IGNORE INTO tokens (chain_id, collection_id, contract_address, token_id) VALUES (@chainId, @collectionId, @contractAddress, @tokenId)",
    ).run({ chainId, collectionId, contractAddress, tokenId });

    for (const [key, value] of pairs) {
        const keyRow = db
            .prepare<{
                chainId: number;
                collectionId: number;
                key: string;
            }>(
                "SELECT id FROM attribute_keys WHERE chain_id = @chainId AND collection_id = @collectionId AND key = @key",
            )
            .get({ chainId, collectionId, key }) as { id: number };

        const attrRow = db
            .prepare<{
                chainId: number;
                collectionId: number;
                attributeKeyId: number;
                value: string;
            }>(
                "SELECT id FROM attributes WHERE chain_id = @chainId AND collection_id = @collectionId AND attribute_key_id = @attributeKeyId AND value = @value",
            )
            .get({
                chainId,
                collectionId,
                attributeKeyId: keyRow.id,
                value,
            }) as { id: number };

        db.prepare(
            "INSERT OR IGNORE INTO token_attributes " +
                "(chain_id, collection_id, contract_address, token_id, attribute_id, source_kind, source_key) " +
                "VALUES (@chainId, @collectionId, @contractAddress, @tokenId, @attributeId, @sourceKind, @sourceKey)",
        ).run({
            chainId,
            collectionId,
            contractAddress,
            tokenId,
            attributeId: attrRow.id,
            sourceKind: source.sourceKind,
            sourceKey: source.sourceKey,
        });
    }
}

function seedBalance(
    chainId: number,
    collectionId: number,
    contract: string,
    tokenId: string,
): void {
    db.prepare(
        "INSERT OR REPLACE INTO nft_balances " +
            "(chain_id, collection_id, contract_address, token_id, owner, amount, last_block_number, last_block_hash, " +
            "last_block_timestamp, last_tx_hash, last_log_index) " +
            "VALUES (@chainId, @collectionId, @contract, @tokenId, @owner, @amount, @blockNumber, @blockHash, @blockTimestamp, @txHash, @logIndex)",
    ).run({
        chainId,
        collectionId,
        contract,
        tokenId,
        owner: MAKER,
        amount: "1",
        blockNumber: 1,
        blockHash: "0xhash",
        blockTimestamp: 1,
        txHash: "0xtx",
        logIndex: 0,
    });
}

function ensureCollection(chainId: number, contractAddress: string): number {
    const existing = db
        .prepare<
            [number, string]
        >("SELECT collection_id FROM collections WHERE chain_id = ? AND lower(address) = ? LIMIT 1")
        .get(chainId, contractAddress.toLowerCase()) as
        | { collection_id: number }
        | undefined;
    if (existing) {
        return existing.collection_id;
    }

    const inserted = db
        .prepare<
            [number, string, string]
        >("INSERT INTO collections " + "(chain_id, slug, address, standard, status, token_scope_kind, scope_start_token_id, scope_total_supply) " + "VALUES (?, ?, ?, 'erc721', 'live', 'contract_all_tokens', NULL, NULL)")
        .run(
            chainId,
            `fixture-${contractAddress.slice(2, 10).toLowerCase()}`,
            contractAddress.toLowerCase(),
        );
    return Number(inserted.lastInsertRowid);
}
