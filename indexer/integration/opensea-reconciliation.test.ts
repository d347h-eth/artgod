// Real-broker regression using disposable stores under this worktree's tmp/.
// Uses an already provisioned project NATS binary; never connects to the live broker.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "node:test";
import { IsolatedNats as Broker } from "../tests/helpers/isolated-nats.js";
import { parseRequiredString } from "@artgod/shared/utils/env";
import { setTimeout as delay } from "node:timers/promises";
import {
    consumerOpts,
    createInbox,
    nanos,
} from "nats";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
} from "@artgod/shared/types";
import {
    resolveNatsJobStreamName,
    resolveNatsJobSubject,
} from "@artgod/shared/queue/nats-job-stream";
import { DEFAULT_DESKTOP_NATS_VERSION } from "../../scripts/build/native-runtime-dependencies.mjs";
import { runWorker } from "../src/application/worker-runner.js";
import { OpenSeaMarketScheduling } from "../src/application/offchain/opensea-reconcile.js";
import { VenueReader } from "../src/application/offchain/market-fetch.js";
import { ORDERBOOK_JOB, ORDERBOOK_VENUE } from "../src/domain/orderbook.js";
import { OpenSeaReconcilePolicy } from "../src/domain/opensea-reconcile-policy.js";
import { OPENSEA_RECONCILE_WORKER_POLICY } from "../src/config/opensea-reconcile-worker.js";
import {
    OPENSEA_JOB_KIND,
    OPENSEA_JOB_ID_SCOPE,
    OPENSEA_QUEUE_NAME,
    OPENSEA_RECONCILE_REASON as REASON,
    type OpenSeaReconcileReason,
    type OpenSeaReconcileCollectionPayload,
} from "../src/domain/opensea-jobs.js";
import type { JobEnvelope } from "../src/domain/jobs.js";
import { NatsJetStreamQueue } from "../src/infra/queue/nats.js";
import { SqliteCollectionRegistry } from "../src/infra/collections/sqlite.js";
import { SqliteOpenSeaOrderbookRuns } from "../src/infra/offchain/sqlite-orderbook-runs.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";

it(
    "renews leases, drains obsolete work and recovers an interrupted durable on real NATS",
    { timeout: 60_000 },
    async () => {
        const root = fileURLToPath(new URL("../../", import.meta.url));
        const binary = parseRequiredString(
            process.env.OPENSEA_RECONCILE_TEST_NATS_BINARY,
            "OPENSEA_RECONCILE_TEST_NATS_BINARY",
        );
        const version = (
            await promisify(execFile)(binary, ["--version"])
        ).stdout.trim();
        assert(
            version.includes(DEFAULT_DESKTOP_NATS_VERSION),
            "Fixture requires the project's pinned NATS version",
        );
        const artifactRoot = path.join(root, "tmp/opensea-reconcile-nats");
        await mkdir(artifactRoot, { recursive: true });
        const artifacts = await mkdtemp(path.join(artifactRoot, "run-"));
        const store = path.join(artifacts, "store");
        const policy = {
            ...OPENSEA_RECONCILE_WORKER_POLICY,
            ackWaitMs: OPENSEA_RECONCILE_WORKER_POLICY.ackWaitMs / 60,
            extendLeaseMs: Math.floor(
                OPENSEA_RECONCILE_WORKER_POLICY.extendLeaseMs / 60,
            ),
        };
        const scanMs = policy.ackWaitMs * 4 + 100;
        const consumerName = "reconcile-fixture";
        const results: Record<string, unknown> = { version, policy, scanMs };
        const queues = new Set<NatsJetStreamQueue>();

        function job(
            id: number,
            suffix: string,
            reason: OpenSeaReconcileReason = REASON.Scheduled,
        ): JobEnvelope<OpenSeaReconcileCollectionPayload> {
            return {
                jobId: `${OPENSEA_JOB_ID_SCOPE.ReconcileCollection}:1:${id}:${reason}:${suffix}`,
                kind: OPENSEA_JOB_KIND.ReconcileCollection,
                queue: OPENSEA_QUEUE_NAME.Reconcile,
                payload: { chainId: 1, collectionId: id, reason },
                chainId: 1,
                collectionId: id,
                attempt: 0,
                scheduledAt: 0,
            };
        }
        function gate() {
            let resolve!: () => void;
            const promise = new Promise<void>((r) => {
                resolve = r;
            });
            return { promise, resolve };
        }
        async function until(
            predicate: () => boolean | Promise<boolean>,
            label: string,
            timeoutMs = 30_000,
        ) {
            const deadline = Date.now() + timeoutMs;
            while (!(await predicate())) {
                if (Date.now() > deadline)
                    throw new Error(`Timed out: ${label}`);
                await delay(25);
            }
        }
        async function queueFor(broker: Broker, prefix: string) {
            const queue = await NatsJetStreamQueue.connect({
                natsUrl: broker.url,
                streamPrefix: prefix,
            });
            queues.add(queue);
            return queue;
        }
        async function closeQueue(queue: NatsJetStreamQueue) {
            await queue.close();
            queues.delete(queue);
        }
        async function info(broker: Broker, prefix: string) {
            return (await broker.connection.jetstreamManager()).consumers.info(
                resolveNatsJobStreamName(prefix),
                consumerName,
            );
        }
        async function drained(broker: Broker, prefix: string) {
            await until(async () => {
                const state = await info(broker, prefix);
                return state.num_pending === 0 && state.num_ack_pending === 0;
            }, `drain ${prefix}`);
        }

        async function verifyDelivery(broker: Broker, renew: boolean) {
            const prefix = renew
                ? "reconcile-renewal-fixture"
                : "reconcile-control-fixture";
            const queue = await queueFor(broker, prefix);
            // Create a persisted push durable with stale settings, then restart through
            // the production adapter's consumer-config reconciliation path.
            const options = consumerOpts();
            options.durable(consumerName);
            options.manualAck();
            options.ackExplicit();
            options.deliverTo(createInbox());
            options.deliverAll();
            const subject = resolveNatsJobSubject(
                prefix,
                OPENSEA_QUEUE_NAME.Reconcile,
            );
            options.filterSubject(subject);
            options.ackWait(policy.ackWaitMs * 2);
            options.maxAckPending(5);
            const initial = await broker.connection
                .jetstream()
                .subscribe(subject, options);
            await initial.drain();
            const release = gate();
            let calls = 0;
            const stop = await runWorker(
                queue,
                {
                    queue: OPENSEA_QUEUE_NAME.Reconcile,
                    consumerName,
                    ...policy,
                    extendLeaseMs: renew ? policy.extendLeaseMs : undefined,
                },
                async () => {
                    calls++;
                    await release.promise;
                },
            );
            let stopping: Promise<void> | undefined;
            try {
                const configured = await info(broker, prefix);
                assert.equal(
                    configured.config.ack_wait,
                    nanos(policy.ackWaitMs),
                );
                assert.equal(
                    configured.config.max_ack_pending,
                    policy.maxInFlight,
                );
                await queue.publish(
                    OPENSEA_QUEUE_NAME.Reconcile,
                    job(99, prefix),
                );
                await until(() => calls === 1, "slow handler starts");
                await delay(scanMs);
                const during = await info(broker, prefix);
                if (renew) {
                    assert.equal(during.num_redelivered, 0);
                    assert.equal(during.delivered.consumer_seq, 1);
                } else {
                    assert(
                        during.num_redelivered > 0,
                        "Control must reproduce broker redelivery",
                    );
                    assert(during.delivered.consumer_seq > 1);
                }
                // Graceful stop must wait for active work while its lease stays alive.
                let stopped = false;
                stopping = stop().then(() => {
                    stopped = true;
                });
                await delay(policy.ackWaitMs * 2);
                assert.equal(stopped, false);
                if (renew)
                    assert.equal(
                        (await info(broker, prefix)).num_redelivered,
                        0,
                    );
                release.resolve();
                await stopping;
                await drained(broker, prefix);
                if (renew) assert.equal(calls, 1);
                else
                    assert(
                        calls > 1,
                        "Locally queued copies must reproduce repeated work",
                    );
                results[renew ? "renewedDelivery" : "unrenewedControl"] = {
                    calls,
                    brokerDeliveriesDuringScan: during.delivered.consumer_seq,
                    redeliveredDuringScan: during.num_redelivered,
                    ackWaitNanos: configured.config.ack_wait,
                    gracefulStopWaited: true,
                };
            } finally {
                release.resolve();
                await (stopping ?? stop());
                await closeQueue(queue);
            }
        }

        const marketPrefix = "durable-market";
        const interval = 900000;
        const collectionId = 99;
        let originalFetch = 0;
        async function offline(broker: Broker) {
            setDbPath(path.join(artifacts, "market.sqlite"));
            await createMigrationRunner().runMigrations();
            db.raw
                .prepare(
                    "INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind,opensea_slug,opensea_status) VALUES(99,1,'local','contract','erc721',?,'contract_all_tokens','project',?)",
                )
                .run(COLLECTION_STATUS.Live, OPENSEA_COLLECTION_STATUS.Ready);
            const runs = new SqliteOpenSeaOrderbookRuns(),
                book = new SqliteOrderbook(),
                collections = new SqliteCollectionRegistry();
            const scheduling = new OpenSeaMarketScheduling(
                collections,
                runs,
                new OpenSeaReconcilePolicy({
                    reconcileIntervalMs: interval,
                    staleStartThresholdMs: interval,
                }),
                interval,
            );
            const queue = await queueFor(broker, marketPrefix);
            // Lose the recorded wake, keep the reader offline, and remove disposable transport receipts.
            for (let i = 0; i < 5; i++)
                await scheduling.schedule(
                    { publish: async () => {} },
                    1,
                    REASON.Scheduled,
                    Date.now() + i * interval,
                );
            const ids = db.raw
                .prepare("SELECT run_id FROM opensea_orderbook_runs")
                .pluck()
                .all();
            assert.equal(ids.length, 1);
            originalFetch = Number(ids[0]);
            db.raw.exec("DELETE FROM queue_outbox");
            for (let i = 0; i < 64; i++)
                await queue.publish(
                    OPENSEA_QUEUE_NAME.Reconcile,
                    job(collectionId, String(i)),
                );
            await closeQueue(queue);
            db.raw.close();
        }

        async function recover(broker: Broker) {
            setDbPath(path.join(artifacts, "market.sqlite"));
            const runs = new SqliteOpenSeaOrderbookRuns(),
                book = new SqliteOrderbook(),
                collections = new SqliteCollectionRegistry(),
                queue = await queueFor(broker, marketPrefix);
            const scheduling = new OpenSeaMarketScheduling(
                collections,
                runs,
                new OpenSeaReconcilePolicy({
                    reconcileIntervalMs: interval,
                    staleStartThresholdMs: interval,
                }),
                interval,
            );
            const ids: number[] = [];
            const reader = new VenueReader(
                1,
                ORDERBOOK_VENUE.OpenSea,
                runs,
                async (claim) => {
                    ids.push(claim.fetchId);
                    const read = book.beginRead(claim.market);
                    await read.complete();
                    read.close();
                    collections.markOpenSeaReconcileCompleted(1, collectionId);
                },
                interval,
            );
            await reader.check(); // startup recovery needs no surviving wake.
            let delivered = 0;
            const stop = await runWorker<
                OpenSeaReconcileCollectionPayload | { fetchId: number }
            >(
                queue,
                {
                    queue: OPENSEA_QUEUE_NAME.Reconcile,
                    consumerName,
                    ...policy,
                },
                async (envelope) => {
                    delivered++;
                    if ("fetchId" in envelope.payload)
                        await reader.check(envelope.payload.fetchId);
                    else
                        await scheduling.legacy(
                            { ...envelope, payload: envelope.payload },
                            reader,
                        );
                },
            );
            try {
                const duplicate = {
                    ...job(collectionId, "lost-ACK"),
                    kind: ORDERBOOK_JOB.Fetch,
                    payload: { fetchId: originalFetch },
                };
                await queue.publish(OPENSEA_QUEUE_NAME.Reconcile, duplicate);
                await until(
                    () => delivered === 65,
                    "legacy backlog and duplicate fetch",
                );
                await drained(broker, marketPrefix);
                assert.deepEqual(ids, [originalFetch]);
                assert.deepEqual(
                    db.raw
                        .prepare("SELECT status FROM opensea_orderbook_runs")
                        .pluck()
                        .all(),
                    ["completed"],
                );
                results.restart = {
                    legacyDeliveries: 64,
                    duplicateWakes: 1,
                    successfulOriginalFetch: originalFetch,
                    networkReads: ids.length,
                };
            } finally {
                await stop();
                await closeQueue(queue);
            }
        }
        let broker: Broker | undefined;
        try {
            broker = await Broker.start(binary, artifacts, store);
            await verifyDelivery(broker, false);
            await verifyDelivery(broker, true);
            await offline(broker);
            await broker.stop();
            broker = await Broker.start(binary, artifacts, store); // Reopen the same persisted synthetic store.
            await recover(broker);
            await writeFile(
                path.join(artifacts, "results.json"),
                JSON.stringify(results, null, 2) + "\n",
            );
            console.log(JSON.stringify(results, null, 2));
            console.log(`Artifacts: ${path.relative(root, artifacts)}`);
        } finally {
            for (const queue of queues) await queue.close();
            await broker?.stop();
            try {
                db.raw.close();
            } catch {}
        }
    },
);
