import { observeBestEffort } from "../application/processing-observability.js";
import { OrderbookTelemetry } from "../infra/observability/orderbook-telemetry.js";
import { embeddedPassiveMarkets } from "@artgod/shared/extensions/built-ins";
import { RUNTIME_READY_MESSAGE } from "@artgod/shared/runtime/readiness";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import { initializeRuntimeSecurity } from "@artgod/shared/security/runtime-bootstrap";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { setDbPath } from "@artgod/shared/database";
import { logger } from "@artgod/shared/utils";
import { loadOrderbookSchedulerConfig } from "../config/opensea.js";
import { publishDueFetches } from "../application/offchain/market-fetch.js";
import { OpenSeaMarketScheduling } from "../application/offchain/opensea-reconcile.js";
import { OpenSeaReconcilePolicy } from "../domain/opensea-reconcile-policy.js";
import { OPENSEA_RECONCILE_REASON } from "../domain/opensea-jobs.js";
import { ORDERBOOK_VENUE, ORDERBOOK_POLICY } from "../domain/orderbook.js";
import { SqliteOpenSeaOrderbookRuns } from "../infra/offchain/sqlite-orderbook-runs.js";
import { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { initRuntimeApm } from "@artgod/shared/observability/apm";

async function main() {
    try {
        await initializeRuntimeSecurity(
            RUNTIME_SECURITY.roles.indexerOpenSeaReconcileScheduler,
        );
        const config = loadOrderbookSchedulerConfig();
        setDbPath(config.dbPath);
        const runtimeApm = await initRuntimeApm({
            enabled: config.apm.enabled,
            serviceNamespace: config.apm.serviceNamespace,
            spanProfiles: config.apm.spanProfiles,
            worker: "opensea-reconcile-scheduler-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.reconcileSchedulerWorker,
            worker: "opensea-reconcile-scheduler-worker",
            chainId: config.chainId,
        });
        const bookTelemetry = new OrderbookTelemetry(
            runtimeApm.apm,
            runtimeMetrics.metrics,
        );
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        let queue: NatsJetStreamQueue | undefined;
        const collections = new SqliteCollectionRegistry();
        const runs = new SqliteOpenSeaOrderbookRuns();
        if (config.openSeaError)
            logger.warn("OpenSea scheduling disabled", {
                reason: config.openSeaError,
            });
        const os = config.openSea
            ? new OpenSeaMarketScheduling(
                  collections,
                  runs,
                  new OpenSeaReconcilePolicy(config.openSea),
                  config.openSea.reconcileIntervalMs,
              )
            : undefined;
        let initial = true;
        const schedule = async (venue: string) => {
            if (venue === ORDERBOOK_VENUE.OpenSea) {
                const reason = initial
                    ? OPENSEA_RECONCILE_REASON.StartupStale
                    : OPENSEA_RECONCILE_REASON.Scheduled;
                initial = false;
                return os?.schedule(queue, config.chainId, reason);
            } else runs.activateCompleted(config.chainId);
            await publishDueFetches(runs, queue, config.chainId, venue);
        };
        const venues = new Set([
            ...embeddedPassiveMarkets(config.chainId).map((m) => m.venue),
            ...(config.openSea ? [ORDERBOOK_VENUE.OpenSea] : []),
        ]);
        const active = new Set<string>();
        const tick = () => {
            for (const venue of venues) {
                if (bookTelemetry.metricsEnabled)
                    observeBestEffort(() =>
                        bookTelemetry.health(
                            venue,
                            runs.health(config.chainId, venue),
                            Date.now(),
                        ),
                    );
                if (active.has(venue)) continue;
                active.add(venue);
                void schedule(venue)
                    .catch((error) =>
                        logger.warn("Orderbook scheduling failed", {
                            venue,
                            error: String(error),
                        }),
                    )
                    .finally(() => active.delete(venue));
            }
        };
        const timer = setInterval(tick, ORDERBOOK_POLICY.idleMs);
        tick();
        logger.info(RUNTIME_READY_MESSAGE.OpenSeaReconcileSchedulerWorker, {
            component: "OpenSeaReconcileSchedulerWorker",
            action: "main",
        });
        const shutdown = async () => {
            logger.info("OpenSea reconcile scheduler worker shutting down", {
                component: "OpenSeaReconcileSchedulerWorker",
                action: "shutdown",
            });
            clearInterval(timer);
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
        logger.error("OpenSea reconcile scheduler worker failed", {
            component: "OpenSeaReconcileSchedulerWorker",
            action: "main",
            error: String(error),
        });
        process.exit(1);
    }
}

main();
