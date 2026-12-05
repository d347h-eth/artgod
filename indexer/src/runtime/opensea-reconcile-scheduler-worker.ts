import { createMigrationRunner } from "@artgod/shared/migrations";
import { setDbPath } from "@artgod/shared/database";
import { logger } from "@artgod/shared/utils";
import { loadOrderbookConfig } from "../config/opensea.js";
import { publishDueFetches } from "../application/offchain/market-fetch.js";
import { openSeaBinding } from "../application/offchain/opensea-orderbook-sync.js";
import { ORDERBOOK_VENUE, ORDERBOOK_POLICY } from "../domain/orderbook.js";
import { SqliteOpenSeaOrderbookRuns } from "../infra/offchain/sqlite-orderbook-runs.js";
import { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import { NatsJetStreamQueue } from "../infra/queue/nats.js";
import { initRuntimeMetrics } from "@artgod/shared/observability/metrics";
import { initRuntimeApm } from "@artgod/shared/observability/apm";

async function main() {
    try {
        const config = loadOrderbookConfig();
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
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        const queue = await NatsJetStreamQueue.connect({
            natsUrl: config.queue.natsUrl,
            streamPrefix: config.queue.streamPrefix,
        });
        const collections = new SqliteCollectionRegistry();
        const runs=new SqliteOpenSeaOrderbookRuns(),book=new SqliteOrderbook();
        if(config.openSeaError) logger.warn("OpenSea scheduling disabled",{reason:config.openSeaError});
        const schedule=async(venue:string)=>{
            if(venue===ORDERBOOK_VENUE.OpenSea) {
                for(const collection of collections.listCollectionsForOpenSeaReconcile(config.chainId,null)) book.bind(openSeaBinding(collection));
            } else runs.activateCompleted(config.chainId);
            await publishDueFetches(runs,queue,config.chainId,venue);
        };
        const venues=[ORDERBOOK_VENUE.Vvv,...(config.openSea?[ORDERBOOK_VENUE.OpenSea]:[])];
        const active=new Set<string>();
        const tick=()=>{ for(const venue of venues) {
            if(active.has(venue)) continue;
            active.add(venue);
            void schedule(venue).catch(error=>logger.warn("Orderbook scheduling failed",{venue,error:String(error)})).finally(()=>active.delete(venue));
        }};
        const timer=setInterval(tick,ORDERBOOK_POLICY.idleMs);
        tick();
        const shutdown = async () => {
            logger.info("OpenSea reconcile scheduler worker shutting down", {
                component: "OpenSeaReconcileSchedulerWorker",
                action: "shutdown",
            });
            clearInterval(timer);
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            await queue.close();
            process.exit(0);
        };

        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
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
