import { OrderbookTelemetry } from "../infra/observability/orderbook-telemetry.js";
import { RUNTIME_READY_MESSAGE } from "@artgod/shared/runtime/readiness";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { initializeRuntimeSecurity } from "@artgod/shared/security/runtime-bootstrap";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { setDbPath } from "@artgod/shared/database";
import { logger } from "@artgod/shared/utils";
import { loadOpenSeaConfig } from "../config/opensea.js";
import { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import type { CollectionRecord } from "../domain/collections.js";
import { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import { OpenSeaStreamAdapter } from "../infra/offchain/opensea-stream.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import { SqliteQueueOutbox } from "../infra/queue/sqlite-queue-outbox.js";
import { QUEUE_OUTBOX_RETRY_POLICY } from "../domain/queue-outbox.js";
import type { QueuePort } from "../ports/queue.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { initRuntimeApm } from "@artgod/shared/observability/apm";
import { handleOpenSeaEvent } from "./opensea-stream-event.js";

type SubscriptionRecord = {
    unsubscribe: () => void;
    collectionIds: number[];
};

async function main() {
    try {
        await initializeRuntimeSecurity(
            RUNTIME_SECURITY.roles.indexerOpenSeaStream,
        );
        const config = loadOpenSeaConfig();
        setDbPath(config.dbPath);
        const runtimeApm = await initRuntimeApm({
            enabled: config.apm.enabled,
            serviceNamespace: config.apm.serviceNamespace,
            spanProfiles: config.apm.spanProfiles,
            worker: "opensea-stream-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.streamWorker,
            worker: "opensea-stream-worker",
            chainId: config.chainId,
        });
        const bookTelemetry = new OrderbookTelemetry(
            runtimeApm.apm,
            runtimeMetrics.metrics,
        );
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        let queue: NatsJetStreamQueue | undefined;
        const outbox = new SqliteQueueOutbox();
        const inlineEvents: Pick<QueuePort, "publish"> = {
            publish: async (name, job) => {
                if (queue) return queue.publish(name, job);
                outbox.enqueueDisposable(
                    job,
                    QUEUE_OUTBOX_RETRY_POLICY.Required,
                );
            },
        };
        const collections = new SqliteCollectionRegistry();
        const stream = new OpenSeaStreamAdapter(config.opensea.apiKey);

        const book = new SqliteOrderbook(undefined, undefined, bookTelemetry);
        const subscriptions = new Map<string, SubscriptionRecord>();
        let routedCollections = new Map<string, CollectionRecord[]>();
        let stopped = false;

        const syncSubscriptions = async () => {
            if (stopped) return;

            const tracked = collections.listCollectionsForOpenSeaSubscription(
                config.chainId,
            );
            routedCollections = groupCollectionsBySlug(tracked);

            const desiredSlugs = new Set(routedCollections.keys());

            for (const [slug, record] of subscriptions) {
                if (desiredSlugs.has(slug)) continue;
                record.unsubscribe();
                subscriptions.delete(slug);
            }

            for (const [slug, scopedCollections] of routedCollections) {
                const existing = subscriptions.get(slug);
                if (!existing) {
                    const unsubscribe = stream.subscribe(slug, (event) => {
                        void handleOpenSeaEvent(
                            inlineEvents,
                            book,
                            collections,
                            slug,
                            routedCollections.get(slug) ?? [],
                            event,
                        );
                    });
                    subscriptions.set(slug, {
                        unsubscribe,
                        collectionIds: scopedCollections.map(
                            (collection) => collection.id,
                        ),
                    });
                } else {
                    existing.collectionIds = scopedCollections.map(
                        (collection) => collection.id,
                    );
                }

                for (const collection of scopedCollections) {
                    collections.touchOpenSeaStreamHealthy(
                        collection.chainId,
                        collection.id,
                    );
                }
            }
        };

        await syncSubscriptions();
        const timer = setInterval(() => {
            syncSubscriptions().catch((error) => {
                logger.warn("OpenSea subscription sync failed", {
                    component: "OpenSeaStreamWorker",
                    action: "syncSubscriptions",
                    error: String(error),
                });
            });
        }, config.opensea.subscriptionPollMs);

        logger.info(RUNTIME_READY_MESSAGE.OpenSeaStreamWorker, {
            component: "OpenSeaStreamWorker",
            action: "main",
        });

        const shutdown = async () => {
            stopped = true;
            logger.info("OpenSea stream worker shutting down", {
                component: "OpenSeaStreamWorker",
                action: "shutdown",
            });
            clearInterval(timer);
            for (const { unsubscribe } of subscriptions.values()) {
                unsubscribe();
            }
            stream.disconnect();
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            await queue?.close();
            process.exit(0);
        };

        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
        queue = await NatsJetStreamQueue.connect({
            ...config.queue,
            waitOnFirstConnect: true,
        });
    } catch (error) {
        logger.error("OpenSea stream worker failed", {
            component: "OpenSeaStreamWorker",
            action: "main",
            error: String(error),
        });
        process.exit(1);
    }
}

main();

function groupCollectionsBySlug(
    collections: CollectionRecord[],
): Map<string, CollectionRecord[]> {
    const grouped = new Map<string, CollectionRecord[]>();
    for (const collection of collections) {
        if (!collection.openseaSlug) continue;
        const key = collection.openseaSlug;
        const existing = grouped.get(key);
        if (existing) {
            existing.push(collection);
        } else {
            grouped.set(key, [collection]);
        }
    }
    return grouped;
}
