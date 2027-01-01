import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { JetStreamManager } from "nats";
import { zeroAddress } from "viem";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    SYNC_WORK_CLASS,
    decodeSyncWorkClass,
} from "@artgod/shared/types/sync-work-class";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
} from "@artgod/shared/queue/nats-job-stream";
import { buildSyncFollowUps } from "../../src/application/sync-range-processing.js";
import {
    drainQueueOutbox,
    startQueueOutboxDrainer,
} from "../../src/application/queue-outbox/drainer.js";
import { RevalidateMakerOrders } from "../../src/application/orders/revalidate-maker.js";
import { runWorker } from "../../src/application/worker-runner.js";
import {
    DOMAIN_JOB_KIND,
    type DomainSyncPayload,
} from "../../src/domain/domain-jobs.js";
import type { JobEnvelope, QueuePublication } from "../../src/domain/jobs.js";
import { MAKER_REVALIDATION_STATUS } from "../../src/domain/maker-revalidation.js";
import {
    COLLECTION_SCOPED_MAKER_TRIGGER_REASON,
    GLOBAL_MAKER_TRIGGER_REASON,
    MAKER_TRIGGER_SCOPE,
} from "../../src/domain/maker-triggers.js";
import { natsJobConsumerName } from "../../src/domain/nats-consumers.js";
import {
    ORDER_JOB_KIND,
    type OrderUpdateByMakerPayload,
} from "../../src/domain/order-jobs.js";
import {
    QUEUE_OUTBOX_RETRY_POLICY,
    QUEUE_OUTBOX_STATUS,
} from "../../src/domain/queue-outbox.js";
import { QUEUE_NAMES } from "../../src/domain/queues.js";
import { BACKFILL_ORDER_MAINTENANCE_POLICY } from "../../src/domain/sync-jobs.js";
import { SYNC_WORK_COMPLETION } from "../../src/domain/sync-work.js";
import { SqliteCollectionRegistry } from "../../src/infra/collections/sqlite.js";
import { SqliteActivityDomain } from "../../src/infra/domain/activities.js";
import { SqliteOrdersDomain } from "../../src/infra/domain/orders.js";
import { FairOrderValidationAdmission } from "../../src/infra/orders/fair-validation-admission.js";
import { SqliteMakerRevalidations } from "../../src/infra/orders/sqlite-maker-revalidations.js";
import { SqliteOrderValidationDemand } from "../../src/infra/orders/sqlite-order-validation-demand.js";
import { NatsJetStreamQueue } from "../../src/infra/queue/nats.js";
import { SqliteQueueOutbox } from "../../src/infra/queue/sqlite-queue-outbox.js";
import { SqliteCanonicalChecks } from "../../src/infra/storage/sqlite-canonical-checks.js";
import { SqliteReorgRecoveries } from "../../src/infra/storage/sqlite-reorg-recoveries.js";
import { SqliteSyncGapStore } from "../../src/infra/storage/sqlite-sync-gaps.js";
import { SqliteSyncRangeCommit } from "../../src/infra/storage/sqlite-sync-range-commit.js";
import type { QueuePort } from "../../src/ports/queue.js";
import {
    FINALIZED_SYNC_CHECK_POLICY,
    syncBlockFixture,
} from "../../tests/helpers/chain-fixture.js";
import {
    emptyOnChainData,
    loadCollection,
    transferFixture,
} from "../../tests/helpers/ownership-fixture.js";

/** Exercises the existing global publisher under the installed domain identity.
 * The caller has already installed its private native bootstrap in this child.
 */
export async function verifyDomainOutboxPublication(input: {
    fixtureDirectory: string;
    natsUrl: string;
    prefix: string;
    chain: string;
    manager: JetStreamManager;
}): Promise<void> {
    assert.equal(
        Number(input.chain),
        1,
        "The maintained ownership fixture requires chain 1",
    );
    const fixtureId = `runtime-outbox-${randomUUID()}`;
    const databasePath = path.join(
        input.fixtureDirectory,
        `${fixtureId}.sqlite`,
    );
    const stream = resolveNatsJobStreamName(input.prefix);
    const workClasses = [SYNC_WORK_CLASS.Main, SYNC_WORK_CLASS.GapRepair];
    const queues = [
        QUEUE_NAMES.ActivityDomain,
        QUEUE_NAMES.OrdersDomain,
        QUEUE_NAMES.MetadataDomain,
        QUEUE_NAMES.OrdersUpdateByMaker,
    ];
    const queueConfig = { natsUrl: input.natsUrl, streamPrefix: input.prefix };
    let queue = await NatsJetStreamQueue.connect(queueConfig);
    const stops: Array<() => Promise<void>> = [];
    let stopDrainer: (() => Promise<void>) | undefined;
    try {
        setDbPath(databasePath);
        await createMigrationRunner().runMigrations();
        db.exec(
            "CREATE TABLE runtime_outbox_probe_receipts (job_id TEXT PRIMARY KEY, queue_name TEXT NOT NULL, work_class TEXT NOT NULL, stream_sequence INTEGER NOT NULL, deliveries INTEGER NOT NULL)",
        );
        const fixture = transferFixture();
        const outbox = new SqliteQueueOutbox();
        const commit = new SqliteSyncRangeCommit({
            storage: fixture.storage,
            outbox,
            gaps: new SqliteSyncGapStore(),
            recoveries: new SqliteReorgRecoveries(
                fixture.storage,
                new SqliteCanonicalChecks(),
            ),
            collections: new SqliteCollectionRegistry(),
        });
        for (const [index, workClass] of workClasses.entries()) {
            const height = 101 + index;
            const data = emptyOnChainData();
            data.collectionScoped.nftTransferEvents.push(
                fixture.transfer(
                    height,
                    1,
                    index === 0
                        ? zeroAddress
                        : "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    index === 0
                        ? "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                        : "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                ),
            );
            const trigger = {
                maker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                blockNumber: height,
                blockHash: syncBlockFixture(height).hash,
                txHash: fixture.transfer(height, 2, zeroAddress, zeroAddress)
                    .txHash,
            };
            data.collectionScoped.makerTriggers.push({
                ...trigger,
                collectionId: fixture.collectionId,
                contract: fixture.contract,
                logIndex: 2,
                reason: COLLECTION_SCOPED_MAKER_TRIGGER_REASON.NftApprovalForAll,
            });
            data.global.makerTriggers.push({
                ...trigger,
                logIndex: 3,
                reason: GLOBAL_MAKER_TRIGGER_REASON.Erc20Balance,
            });
            const collections = [loadCollection(1, fixture.collectionId)];
            const result = {
                canonicalCheck: FINALIZED_SYNC_CHECK_POLICY,
                checkpoint: fixture.storage.captureSyncCheckpoint(1),
                blocks: [syncBlockFixture(height)],
                data,
                collections,
            };
            const mode = "backfill";
            const followUps = buildSyncFollowUps(
                1,
                collections,
                { fromBlock: height, toBlock: height },
                [
                    {
                        fanoutId: `${fixtureId}:${workClass}`,
                        sourceJobId: `${fixtureId}:${workClass}`,
                        sourceKind: fixtureId,
                        collectionId: fixture.collectionId,
                    },
                ],
                mode,
                data,
                BACKFILL_ORDER_MAINTENANCE_POLICY.CurrentState,
            ).map((followUp) => ({
                ...followUp,
                job: { ...followUp.job, workClass },
            }));
            assert.equal(followUps.length, 5);
            commit.commitSyncRange({
                result,
                mode,
                followUps,
                completion: { kind: SYNC_WORK_COMPLETION.Unmanaged },
            });
        }
        const makerRuns: string[] = [];
        const makerStore = createMakerStore();
        for (const workClass of workClasses) {
            for (const scope of [
                MAKER_TRIGGER_SCOPE.Collection,
                MAKER_TRIGGER_SCOPE.Global,
            ]) {
                const attribution = {
                    chainId: 1,
                    maker: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    workClass,
                };
                const payload: OrderUpdateByMakerPayload =
                    scope === MAKER_TRIGGER_SCOPE.Collection
                        ? {
                              ...attribution,
                              scope,
                              collectionId: fixture.collectionId,
                              contract: fixture.contract,
                              reason: COLLECTION_SCOPED_MAKER_TRIGGER_REASON.NftApprovalForAll,
                          }
                        : {
                              ...attribution,
                              scope,
                              reason: GLOBAL_MAKER_TRIGGER_REASON.Erc20Balance,
                          };
                const now = Date.now();
                const run = makerStore.admit({
                    jobId: `${fixtureId}:${scope}:${workClass}`,
                    payload,
                    now,
                });
                // Main's current-order validation deliberately promotes a raw
                // background hint; the durable continuation must stay main.
                assert.equal(
                    decodeSyncWorkClass(run.payload.workClass),
                    SYNC_WORK_CLASS.Main,
                );
                makerStore.scheduleWakeup(run, now);
                makerRuns.push(run.runId);
            }
        }
        const expected = new Map(
            outbox
                .listDue(Date.now(), 100)
                .map((row) => [
                    row.jobId,
                    JSON.parse(row.jobJson) as JobEnvelope,
                ]),
        );
        assert.equal(expected.size, 14);
        assert.equal(count("nft_transfer_events"), 2);
        assert.equal(count("activities"), 0);
        const lostJob = [...expected.values()].find(
            (job) =>
                job.queue === QUEUE_NAMES.ActivityDomain &&
                job.workClass === SYNC_WORK_CLASS.Main,
        )!;
        let acceptedBeforeLoss: QueuePublication | undefined;
        // The real broker accepts this publication. The adapter response is
        // deliberately discarded before the real drainer can settle SQLite.
        const loseAcknowledgement: Pick<QueuePort, "publish"> = {
            async publish(name, job) {
                const publication = await queue.publish(name, job);
                if (job.jobId === lostJob.jobId) {
                    acceptedBeforeLoss = publication;
                    throw new Error(
                        "Fixture discarded accepted publication acknowledgement",
                    );
                }
                return publication;
            },
        };
        assert.equal(
            await drainQueueOutbox(outbox, loseAcknowledgement, {
                retryBaseDelayMs: 0,
            }),
            expected.size - 1,
        );
        assert(acceptedBeforeLoss);
        const retained = db
            .prepare("SELECT status, attempts FROM queue_outbox WHERE job_id=?")
            .get(lostJob.jobId) as { status: string; attempts: number };
        assert.equal(retained.status, QUEUE_OUTBOX_STATUS.FailedRetry);
        assert.equal(retained.attempts, 1);
        assert.equal(countOutbox(QUEUE_OUTBOX_RETRY_POLICY.Required), 1);
        assert.equal(
            countOutbox(
                QUEUE_OUTBOX_RETRY_POLICY.Bounded,
                QUEUE_OUTBOX_STATUS.Sent,
            ),
            4,
        );
        const beforeRetry = await input.manager.streams.info(stream);

        // Close and reopen both production adapters. This proves retained
        // intent survives a database/connection restart, not a process crash.
        await queue.close();
        setDbPath(databasePath);
        queue = await NatsJetStreamQueue.connect(queueConfig);
        let retriedPublication: QueuePublication | undefined;
        stopDrainer = startQueueOutboxDrainer(
            new SqliteQueueOutbox(),
            {
                async publish(name, job) {
                    retriedPublication = await queue.publish(name, job);
                    return retriedPublication;
                },
            },
            { pollMs: 20 },
        );
        await waitFor(
            () => countOutbox(QUEUE_OUTBOX_RETRY_POLICY.Required) === 0,
            "reopened drainer must settle retained required publication",
        );
        await stopDrainer();
        stopDrainer = undefined;
        assert.deepEqual(retriedPublication, acceptedBeforeLoss);
        const afterRetry = await input.manager.streams.info(stream);
        assert.equal(afterRetry.state.messages, beforeRetry.state.messages);
        assert.equal(afterRetry.state.last_seq, beforeRetry.state.last_seq);

        const activity = new SqliteActivityDomain([zeroAddress]);
        const store = createMakerStore();
        const maker = new RevalidateMakerOrders({
            store,
            admission: new FairOrderValidationAdmission(1),
            createSnapshot: async () => {
                throw new Error(
                    "Empty-order fixture must never request blockchain validation",
                );
            },
        });
        for (const queueName of queues) {
            stops.push(
                await runWorker(
                    queue,
                    {
                        queue: queueName,
                        consumerName: natsJobConsumerName(
                            queueName,
                            input.chain,
                        ),
                        acceptGapWork: true,
                        maxInFlight: 1,
                        ackWaitMs: 30_000,
                    },
                    async (job, origin) => {
                        // Other assertions share this disposable stream. Only the
                        // exact persisted jobs from this scenario enter its projections.
                        const seeded = expected.get(job.jobId);
                        if (!seeded) return;
                        assert.equal(job.queue, seeded.queue);
                        assert.equal(
                            decodeSyncWorkClass(job.workClass),
                            decodeSyncWorkClass(seeded.workClass),
                        );
                        assert(origin);
                        if (queueName === QUEUE_NAMES.ActivityDomain) {
                            assert.equal(
                                job.kind,
                                DOMAIN_JOB_KIND.ActivitySync,
                            );
                            await activity.handleDomainSync({
                                ...(job.payload as DomainSyncPayload),
                                chainId: job.chainId,
                                collectionId: job.collectionId ?? null,
                            });
                        } else if (
                            queueName === QUEUE_NAMES.OrdersUpdateByMaker
                        ) {
                            assert.equal(
                                job.kind,
                                ORDER_JOB_KIND.UpdateByMaker,
                            );
                            const payload =
                                job.payload as OrderUpdateByMakerPayload;
                            if (payload.continuation) {
                                assert.equal(
                                    decodeSyncWorkClass(job.workClass),
                                    SYNC_WORK_CLASS.Main,
                                );
                                await maker.execute({
                                    jobId: job.jobId,
                                    payload,
                                    origin,
                                });
                            } else {
                                // Raw collection/global hints prove both
                                // transport classes. Full hint admission is a
                                // separate workflow; continuations above use
                                // the real durable maker processor.
                                assert(
                                    payload.scope ===
                                        MAKER_TRIGGER_SCOPE.Collection ||
                                        payload.scope ===
                                            MAKER_TRIGGER_SCOPE.Global,
                                );
                            }
                        } else {
                            assert.equal(
                                job.kind,
                                queueName === QUEUE_NAMES.OrdersDomain
                                    ? DOMAIN_JOB_KIND.OrdersSync
                                    : DOMAIN_JOB_KIND.MetadataSync,
                            );
                        }
                        db.prepare(
                            "INSERT INTO runtime_outbox_probe_receipts (job_id,queue_name,work_class,stream_sequence,deliveries) VALUES (?,?,?,?,1) ON CONFLICT(job_id) DO UPDATE SET deliveries=deliveries+1",
                        ).run(
                            job.jobId,
                            job.queue,
                            decodeSyncWorkClass(job.workClass),
                            origin.sequence,
                        );
                    },
                ),
            );
        }
        await waitFor(
            () => count("runtime_outbox_probe_receipts") === expected.size,
            "all persisted jobs must reach their production queue consumers",
        );
        const consumers: Array<{
            queue: string;
            workClass: string;
            consumed: number;
            acknowledged: number;
        }> = [];
        for (const queueName of queues) {
            for (const workClass of workClasses) {
                const name = natsJobConsumerName(
                    queueName,
                    input.chain,
                    workClass,
                );
                await waitFor(async () => {
                    const info = await input.manager.consumers.info(
                        stream,
                        name,
                    );
                    return info.num_pending === 0 && info.num_ack_pending === 0;
                }, "production worker acknowledgements must reach the broker");
                const info = await input.manager.consumers.info(stream, name);
                assert.equal(
                    info.config.filter_subject,
                    resolveNatsJobSubject(input.prefix, queueName, workClass),
                );
                const receipt = db
                    .prepare(
                        "SELECT COUNT(*) AS count, MAX(stream_sequence) AS sequence FROM runtime_outbox_probe_receipts WHERE queue_name=? AND work_class=?",
                    )
                    .get(queueName, workClass) as {
                    count: number;
                    sequence: number | null;
                };
                const expectedCount = [...expected.values()].filter(
                    (job) =>
                        job.queue === queueName &&
                        decodeSyncWorkClass(job.workClass) === workClass,
                ).length;
                assert(
                    expectedCount > 0,
                    "Each consumer must exercise a persisted publication",
                );
                assert.equal(receipt.count, expectedCount);
                assert(receipt.sequence !== null && receipt.sequence > 0);
                assert(info.ack_floor.stream_seq >= receipt.sequence);
                consumers.push({
                    queue: queueName,
                    workClass,
                    consumed: receipt.count,
                    acknowledged: info.ack_floor.stream_seq,
                });
            }
        }
        for (const runId of makerRuns)
            assert.equal(
                store.get(runId)?.status,
                MAKER_REVALIDATION_STATUS.Completed,
            );
        assert.equal(count("activities"), 2);
        assert.equal(count("queue_outbox"), 0);
        assert.equal(
            (
                db
                    .prepare(
                        "SELECT MAX(deliveries) AS count FROM runtime_outbox_probe_receipts",
                    )
                    .get() as { count: number }
            ).count,
            1,
        );
        writeFileSync(
            path.join(input.fixtureDirectory, "domain-outbox-evidence.json"),
            JSON.stringify(
                {
                    seededRequiredRangeJobs: 6,
                    seededRequiredMakerHints: 4,
                    seededMakerContinuations: 4,
                    makerContinuationWorkClass: SYNC_WORK_CLASS.Main,
                    persistedConsumedJobs: count(
                        "runtime_outbox_probe_receipts",
                    ),
                    activityProjections: count("activities"),
                    completedMakerRuns: makerRuns.length,
                    lostAcceptanceRetainedForRetry: true,
                    reopenedDatabaseAndConnection: true,
                    brokerDeduplicatedRetry: true,
                    consumers,
                    limits: [
                        "OrdersDomain and MetadataDomain use receipt handlers; their full projections are not exercised.",
                        "Raw main/gap maker hints use receipt handlers; full hint admission/promotion orchestration is not exercised.",
                        "Maker runs contain no orders and make no blockchain RPC requests.",
                        "Database/connection reopening is not abrupt process-crash qualification.",
                        "Acknowledgement loss is injected after broker acceptance within its deduplication window.",
                        "Unmanaged sync completion does not qualify gap/reorg cursor ownership.",
                    ],
                },
                null,
                2,
            ) + "\n",
            { mode: 0o600 },
        );
    } finally {
        await stopDrainer?.();
        await Promise.allSettled(stops.map((stop) => stop()));
        await queue.close();
        db.raw.close();
    }
}

function createMakerStore(): SqliteMakerRevalidations {
    const orders = new SqliteOrdersDomain(zeroAddress, async () => {
        throw new Error("Empty-order fixture must not validate an order");
    });
    return new SqliteMakerRevalidations(
        orders,
        new SqliteOrderValidationDemand(orders),
    );
}

function count(
    table:
        | "nft_transfer_events"
        | "activities"
        | "queue_outbox"
        | "runtime_outbox_probe_receipts",
): number {
    return (
        db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
            count: number;
        }
    ).count;
}

function countOutbox(retryPolicy: string, status?: string): number {
    return (
        db
            .prepare(
                "SELECT COUNT(*) AS count FROM queue_outbox WHERE retry_policy=? AND (? IS NULL OR status=?)",
            )
            .get(retryPolicy, status ?? null, status ?? null) as {
            count: number;
        }
    ).count;
}

async function waitFor(
    check: () => boolean | Promise<boolean>,
    message: string,
): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (!(await check())) {
        assert(Date.now() < deadline, message);
        await delay(20);
    }
}
