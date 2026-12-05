import { createMigrationRunner } from "@artgod/shared/migrations";
import { db, setDbPath } from "@artgod/shared/database";
import { logger } from "@artgod/shared/utils";
import { loadOrderbookConfig } from "../config/opensea.js";
import { runWorker } from "../application/worker-runner.js";
import { fetchQueue, VenueReader } from "../application/offchain/market-fetch.js";
import { OpenSeaOrderbookSync, openSeaBinding } from "../application/offchain/opensea-orderbook-sync.js";
import { OPENSEA_JOB_KIND, OPENSEA_ORDERBOOK_RUN_KIND, type OpenSeaReconcileCollectionPayload } from "../domain/opensea-jobs.js";
import { OPENSEA_RECONCILE_WORKER_POLICY } from "../config/opensea-reconcile-worker.js";
import { ORDERBOOK_JOB,ORDERBOOK_VENUE,ORDERBOOK_POLICY } from "../domain/orderbook.js";
import { SqliteCollectionRegistry } from "../infra/collections/sqlite.js";
import { SqliteOpenSeaOrderbookRuns } from "../infra/offchain/sqlite-orderbook-runs.js";
import { SqliteOrderbook } from "../infra/offchain/sqlite-orderbook.js";
import { OpenSeaApiAdapter } from "../infra/offchain/opensea-api.js";
import { VvvBrowserReader } from "../infra/offchain/vvv-browser.js";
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
            worker: "opensea-reconcile-worker",
            chainId: config.chainId,
            traces: config.apm.traces,
            profiles: config.apm.profiles,
        });
        const runtimeMetrics = await initRuntimeMetrics({
            enabled: config.metrics.enabled,
            host: config.metrics.host,
            port: config.metrics.ports.reconcileWorker,
            worker: "opensea-reconcile-worker",
            chainId: config.chainId,
        });
        const migrations = createMigrationRunner();
        await migrations.runMigrations();
        const queue = await NatsJetStreamQueue.connect({
            natsUrl: config.queue.natsUrl,
            streamPrefix: config.queue.streamPrefix,
        });
        const collections=new SqliteCollectionRegistry();
        const runs=new SqliteOpenSeaOrderbookRuns(),book=new SqliteOrderbook();
        const vvv=new VvvBrowserReader(book);
        const readers=new Map<string,VenueReader>([[ORDERBOOK_VENUE.Vvv,new VenueReader(config.chainId,ORDERBOOK_VENUE.Vvv,runs,vvv.read,ORDERBOOK_POLICY.refreshMs)]]);
        if(config.openSeaError) logger.warn("OpenSea reader disabled",{reason:config.openSeaError});
        if(config.openSea) {
            try {
                const settings=config.openSea.opensea;
                const sync=new OpenSeaOrderbookSync(new OpenSeaApiAdapter(settings),book);
                readers.set(ORDERBOOK_VENUE.OpenSea,new VenueReader(config.chainId,ORDERBOOK_VENUE.OpenSea,runs,async(claim,guard,signal)=>{
                    const collection=collections.getCollection(config.chainId,claim.market.collectionId);
                    if(!collection || collection.openseaSlug!==claim.market.slug) return;
                    collections.markOpenSeaReconcileStarted(config.chainId,collection.id);
                    await sync.syncCollection(collection,OPENSEA_ORDERBOOK_RUN_KIND.Reconcile,claim.fetchId,guard,signal);
                    if(guard()) {collections.markOpenSeaReady(config.chainId,collection.id);collections.markOpenSeaReconcileCompleted(config.chainId,collection.id);}
                },settings.reconcileIntervalMs));
            } catch(error) {logger.warn("OpenSea reader configuration failed",{error:String(error)});}
        }
        const stops=new Map<string,()=>Promise<void>>(), starting=new Set<string>();
        let stopped=false;
        const start=async(venue:string,reader:VenueReader)=>{
            if(stops.has(venue)||starting.has(venue)||stopped) return;
            starting.add(venue);
            try {
                const stop=await runWorker<{fetchId:number}|OpenSeaReconcileCollectionPayload>(queue,{
                    queue:fetchQueue(venue),consumerName:`${venue}-reconcile-${config.chainId}`,...OPENSEA_RECONCILE_WORKER_POLICY,
                },async job=>{
                    if(job.chainId!==config.chainId) return;
                    if(job.kind===ORDERBOOK_JOB.Fetch && "fetchId" in job.payload) return reader.check(job.payload.fetchId);
                    // Old manual/scheduled wakes still enter the durable run owner.
                    if(venue===ORDERBOOK_VENUE.OpenSea && job.kind===OPENSEA_JOB_KIND.ReconcileCollection && "collectionId" in job.payload) {
                        const [collection]=collections.listCollectionsForOpenSeaReconcile(config.chainId,null,job.payload.collectionId);
                        if(collection) {
                            book.bind(openSeaBinding(collection));
                            const [due]=runs.schedule(config.chainId,venue,Date.now(),collection.id);
                            await reader.check(due?.fetchId);
                        }
                    }
                },{apm:runtimeApm.apm,spanName:"worker.orderbook.fetch"});
                if(stopped) await stop(); else stops.set(venue,stop);
            } finally {starting.delete(venue);}
        };
        const tick=()=>{for(const [venue,reader] of readers) {
            void start(venue,reader).catch(error=>logger.warn("Orderbook subscription failed",{venue,error:String(error)}));
            void reader.check().catch(error=>logger.warn("Orderbook fetch recovery failed",{venue,error:String(error)}));
        }};
        const timer=setInterval(tick,ORDERBOOK_POLICY.idleMs);
        const stopReconnect=queue.onReconnect(tick);
        tick();
        const shutdown = async () => {
            stopped=true;clearInterval(timer);stopReconnect();
            for(const reader of readers.values()) reader.stop();
            await Promise.all([...stops.values()].map(stop=>stop()));
            await vvv.close();
            await runtimeApm.stop();
            await runtimeMetrics.stop();
            await queue.close();
            process.exit(0);
        };

        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
    } catch (error) {
        logger.error("OpenSea reconcile worker failed", {
            component: "OpenSeaReconcileWorker",
            action: "main",
            error: String(error),
        });
        process.exit(1);
    }
}

main();
