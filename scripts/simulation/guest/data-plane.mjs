import {
    observeObligations,
    obligationsDrained,
    assertObligations,
} from "./obligations.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RUNTIME_PROCESS } from "./runtime-manifest.mjs";
import { launchRuntime, retainRuntimeLogs } from "./runtime-process.mjs";
import {
    createHeadProgress,
    publishedBusinessWorkDrained,
} from "./head-progress.mjs";
import {
    executeSplitProviderFork,
    heldValidation,
    beginSplitProviderRecovery,
    SPLIT_PROVIDER_EVENT,
} from "./split-provider-fork.mjs";
import {
    createStaleResultCut,
    STALE_RESULT_PROPERTY,
} from "./stale-result-cut.mjs";
import { recordDataPlaneFailureChecks } from "./data-plane-failure.mjs";
import {
    assertCanonicalFillFacts,
    assertCanonicalSaleActivity,
} from "./fill-oracle.mjs";
import { ORDER_SEAPORT_DATA_SOURCE_KIND } from "../../../indexer/src/domain/orders.ts";
import {
    PROVIDER_DISAGREEMENT_PHASE as DISAGREEMENT_PHASE,
    PROVIDER_DISAGREEMENT_PROPERTY as DISAGREEMENT_PROPERTY,
    completedDisagreementRead,
    PROVIDER_READ_OUTCOME,
    successfulPeerRead,
    lagRecovery,
    healDisagreementProviders,
    assertFreshValidatorProof,
} from "./provider-disagreement.mjs";
import { db, setDbPath } from "../../../shared/database/db.ts";
import { MigrationRunner } from "../../../shared/database/migrations.ts";
import {
    APP_DEPLOYMENT_MODE,
    PUBLIC_APP_DEPLOYMENT_ENV_KEY,
} from "../../../shared/config/deployment.ts";
import { NATS_ENV_KEY } from "../../../shared/config/nats.ts";
import { RUNTIME_SECURITY } from "../../../shared/security/runtime-contract.ts";
import {
    COLLECTION_STANDARD,
    COLLECTION_STATUS,
    OPENSEA_COLLECTION_STATUS,
} from "../../../shared/types/browse.ts";
import { ACTIVITY_KIND } from "../../../shared/types/activity-feed.ts";
import {
    ORDERBOOK_VENUE,
    ORDER_STATUS,
    ORDER_SOURCE_STATUS,
} from "../../../shared/market-data/orders.ts";
import { resolveNatsJobStreamName } from "../../../shared/queue/nats-job-stream.ts";
import {
    observeMarkets,
    assertOpenSeaPlacements,
    marketWorkDrained,
    latestConfirmation,
    placementFor,
} from "./market-state.mjs";
import { metadataStreamEvent } from "../world/wire.mjs";
import { MARKET_HOST, RPC_RESPONSE_EVENT } from "../world/contract.mjs";
import { startWorldServer } from "../world/server.mjs";
import { QUEUE_OUTBOX_STATUS } from "../../../indexer/src/domain/queue-outbox.ts";
import { MAKER_REVALIDATION_STATUS } from "../../../indexer/src/domain/maker-revalidation.ts";
import { ORDER_VALIDATION_BATCH_POLICY } from "../../../indexer/src/domain/order-validation-policy.ts";
import { parseRpcHttpRequestTimeoutMs } from "../../../shared/config/rpc-resilience.ts";
import {
    DATA_PLANE_JOURNEY,
    EXTERNAL_ACTION,
    DEFAULT_FORK_SCHEDULE,
    RUNTIME_PROFILE,
    VALIDATION_RELEASE,
} from "./scenario-contract.mjs";
import { OFFCHAIN_OBSERVATION_CHANNEL } from "../../../indexer/src/domain/offchain-jobs.ts";
import {
    assertCanonicalAcquisition,
    assertStoredHistory,
    assertMarketConvergence,
    SIMULATION_PROPERTY,
} from "./oracle.mjs";
import { assertSimulationProperty } from "./oracle-assertions.mjs";
import { completedCounterValidationRead } from "./committed-cancellation.mjs";
import {
    executeProcessFault,
    assertRestartedRuntime,
} from "./process-faults.mjs";
import {
    executeStartupMaintenance,
    inspectOfflineDatabase,
} from "./lifecycle.mjs";
import {
    eventHeightWorldOptions,
    prepareEventHeight,
} from "./event-height.mjs";
import { executeNewerSourceRace } from "./newer-source-race.mjs";
import { declareTradingIntent } from "./operator-inputs.mjs";
import { DATA_PLANE_CHECK as CHECK } from "../qualification-protocol.mjs";
import {
    observeRpcPermits,
    observeRetainedRawInput,
} from "./queue-observation.mjs";
import { verifyRefusedProof } from "./refused-proof.mjs";
import { assertDailyListing, readListingFeed } from "./listing-history.mjs";
import { exerciseVenueSelection, assertVvvListing } from "./multi-venue.mjs";
import { multiVenueWorld } from "../world/vvv.mjs";
import {
    executeCollectionBootstrap,
    bootstrapMultiVenue,
} from "./bootstrap-journey.mjs";
import {
    assertPassiveBidBook,
    PASSIVE_BID_BOOK_STAGE,
} from "./passive-bid-book.mjs";
import {
    openSeaAsk,
    assertHttpProjection,
    buildFullCollectionProjectionUrl,
} from "./http-projection.mjs";
import {
    observeGapRepairIntents,
    inspectGapRepairIntents,
    assertGapRepairIntentsSettled,
    gapIntentsDrained,
} from "./gap-intents.mjs";

const SIMULATION_STREAM_PREFIX = "simulation";

/** Explicit synthetic launch inputs; never inherit operator service targets. */
export function runtimeFixtureEnvironment({
    root,
    databasePath,
    rpcUrl,
    rpcEndpoints,
    natsUrl,
    addresses,
    runtimeProfile = RUNTIME_PROFILE.Unrestricted,
}) {
    const environment = {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        LANG: "C",
        LC_ALL: "C",
        TZ: "UTC",
        ARTGOD_WORKSPACE_ROOT: root,
        ARTGOD_ENV_FILE: path.join(root, "state/runtime.env"),
        ARTGOD_DB_PATH: databasePath,
        COMMON_MEDIA_CACHE_DIR: path.join(root, "state/media"),
        TMPDIR: path.join(root, "state/tmp"),
        NODE_EXTRA_CA_CERTS: path.join(root, "certs/ca.pem"),
        // The guest launches actors directly. Operator scenarios need the
        // standard backend's CSRF-protected writes over guest loopback.
        [RUNTIME_SECURITY.env.runtimeMode]: RUNTIME_SECURITY.modes.development,
        [PUBLIC_APP_DEPLOYMENT_ENV_KEY.Mode]: APP_DEPLOYMENT_MODE.Standard,
        [NATS_ENV_KEY.Url]: natsUrl,
        [NATS_ENV_KEY.StreamPrefix]: SIMULATION_STREAM_PREFIX,
        CHAIN_ID: "1",
        RPC_URL_LIST: JSON.stringify(
            rpcEndpoints ?? [{ url: rpcUrl, weight: 1 }],
        ),
        REORG_DEPTH: "3",
        BACKFILL_BATCH_SIZE: "2",
        BACKFILL_WORKER_COUNT: "1",
        RPC_RATE_LIMIT_MODE: "unlimited",
        GAP_FILL_MODE: "unlimited",
        WETH_ADDRESS: addresses.weth,
        SEAPORT_CONDUIT_CONTROLLER: addresses.conduitController,
        OPENSEA_INTEGRATION_MODE: "enabled",
        OPENSEA_API_KEY: "synthetic-simulation-key",
        OFFCHAIN_PERSIST_RAW_OBSERVATIONS: "true",
        OPENSEA_RECONCILE_INTERVAL_MS: "1000",
        OPENSEA_STALE_START_THRESHOLD_MS: "1000",
        OPENSEA_STREAM_SUBSCRIPTION_POLL_MS: "1000",
        INDEXER_APM_ENABLED: "false",
        INDEXER_METRICS_ENABLED: "false",
        BACKEND_APM_ENABLED: "false",
        BACKEND_METRICS_ENABLED: "false",
        BACKEND_HOST: "127.0.0.1",
        BACKEND_PORT: "42722",
        BACKEND_ALLOWED_HOSTS: "127.0.0.1,localhost",
        BACKEND_ALLOWED_ORIGINS: "http://127.0.0.1:42722",
        BACKEND_QUERY_CACHE_PROVIDER: "disabled",
    };
    if (runtimeProfile === RUNTIME_PROFILE.Default) {
        // Let the owning production typed config read its current defaults.
        delete environment.RPC_RATE_LIMIT_MODE;
        delete environment.GAP_FILL_MODE;
    }
    return environment;
}

function serializeEnv(env) {
    return (
        Object.entries(env)
            .map(([key, value]) => {
                assert.ok(
                    !/[\r\n']/.test(value),
                    `Fixture env value cannot contain newlines or single quotes: ${key}`,
                );
                return `${key}='${value}'`;
            })
            .join("\n") + "\n"
    );
}

/** Inspect operator declarations without including independently changing projections. */
function observeDeclarations(database, collectionId) {
    return database
        .transaction(() => ({
            collections: database
                .prepare(
                    "SELECT collection_id,chain_id,slug,address,standard,status,token_scope_kind,scope_start_token_id,scope_total_supply,deployment_block,opensea_slug FROM collections WHERE collection_id=?",
                )
                .all(collectionId),
            tradingJobs: database
                .prepare(
                    "SELECT j.job_id,j.bot_kind,j.chain_id,j.collection_id,j.status,j.target_kind,j.token_id,j.revision,j.archived_at,s.floor_wei,s.ceiling_wei,s.delta_wei,s.quantity,s.target_traits_json,s.competitor_traits_json,s.price_tier_id,s.pricing_source_json,s.competition_preset_version_id FROM trading_jobs j JOIN trading_bidding_job_specs s ON s.job_id=j.job_id WHERE j.collection_id=? ORDER BY j.job_id",
                )
                .all(collectionId),
            priceTiers: database
                .prepare(
                    "SELECT tier_id,chain_id,collection_id,name,status,sort_order,parent_tier_id,floor_config_json,ceiling_config_json,delta_wei,archived_at,revision FROM trading_bidding_price_tiers WHERE collection_id=? ORDER BY tier_id",
                )
                .all(collectionId),
            tradingCommands: database
                .prepare(
                    "SELECT c.command_id,c.job_id,c.bot_kind,c.command_kind,c.status,c.requested_revision,c.payload_json FROM trading_job_commands c JOIN trading_jobs j ON j.job_id=c.job_id WHERE j.collection_id=? ORDER BY c.command_id",
                )
                .all(collectionId),
        }))
        .deferred();
}

/** Execute unchanged production maintenance CLIs with retained, bounded output. */
async function runOneShot(spec, { root, output, env, stopProcess }) {
    const stdoutPath = path.join(output, `${spec.id}.stdout.log`);
    const stderrPath = path.join(output, `${spec.id}.stderr.log`);
    let timedOut = false;
    let outputLimit = false;
    let bytes = 0;
    const child = spawn(process.execPath, [spec.filename], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
    });
    const completion = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
    });
    const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
    }, 120_000);
    const count = (chunk) => {
        bytes += chunk.length;
        if (bytes > 16 * 1024 * 1024) {
            outputLimit = true;
            child.kill("SIGKILL");
            return;
        }
    };
    child.stdout.on("data", count);
    child.stderr.on("data", count);
    retainRuntimeLogs(child, stdoutPath, stderrPath);
    try {
        const result = await completion;
        await child.drainLogs();
        return {
            artifact: spec.artifact,
            filename: spec.filename,
            ...result,
            timedOut,
            outputLimit,
            stdoutPath,
            stderrPath,
        };
    } finally {
        clearTimeout(timeout);
        await stopProcess(child, "SIGKILL");
    }
}

function observe(database, collectionId) {
    return database
        .transaction(() => {
            const makerRuns = database
                .prepare(
                    "SELECT run_id,chain_id,source_job_id,payload_json,status,after_id,upper_order_id,upper_rowid,lease_owner,lease_version,lease_until,step,resolved_orders,deferred_orders,generation,pass_generation,pass_started_at,isolate_order_id,failures,last_error,created_at,updated_at FROM maker_order_revalidation_runs WHERE chain_id=1 AND status<>? ORDER BY run_id",
                )
                .all(MAKER_REVALIDATION_STATUS.Completed);
            return {
                makerRuns,
                collectionId,
                ...observeMarkets(database, 1, collectionId),
                obligations: observeObligations(database),
                transactions: database
                    .prepare(
                        "SELECT block_number,block_hash,tx_hash FROM transactions ORDER BY block_number,tx_hash",
                    )
                    .all(),
                gapRepairIntents: observeGapRepairIntents(
                    database,
                    1,
                    collectionId,
                ),
                fillExecutions: database
                    .prepare(
                        "SELECT id,chain_id,kind,protocol_address,tx_hash,log_index,block_number,block_hash,block_timestamp,price_exclusion,total_price,currency,nft_quantity FROM fill_executions WHERE chain_id=1 ORDER BY id",
                    )
                    .all(),
                // Do not join through parents: orphan items are part of the oracle.
                fillItems: database
                    .prepare(
                        "SELECT execution_id,item_index,side,item_type,contract_address,identifier,amount,recipient,unit_offset FROM fill_execution_items ORDER BY execution_id,item_index",
                    )
                    .all(),
                fillAttributions: database
                    .prepare(
                        "SELECT chain_id,collection_id,execution_id,item_index,kind,order_id,order_side,maker,taker,contract_address,token_id,amount,block_number,block_hash,block_timestamp,tx_hash,log_index FROM fills WHERE chain_id=1 ORDER BY execution_id,item_index,collection_id",
                    )
                    .all(),
                owners: database
                    .prepare(
                        "SELECT token_id,owner,amount,last_block_number FROM nft_balances WHERE chain_id=1 AND collection_id=? ORDER BY token_id,owner",
                    )
                    .all(collectionId),
                orders: database
                    .prepare(
                        "SELECT id,side,source,execution_hash,valid_until,price,currency,fillability_status,source_status,validated_at,state_revision,seaport_data_source_kind,block_number FROM orders WHERE chain_id=1 AND collection_id=? ORDER BY id",
                    )
                    .all(collectionId),
                transfers: database
                    .prepare(
                        "SELECT chain_id,collection_id,contract_address,from_address,to_address,token_id,amount,block_number,block_hash,block_timestamp,tx_hash,log_index,kind FROM nft_transfer_events WHERE chain_id=1 AND collection_id=? ORDER BY block_number,log_index,token_id",
                    )
                    .all(collectionId),
                activities: database
                    .prepare(
                        "SELECT id,kind,block_number,token_id,order_id,occurred_at,listing_day,source_kind,source_name,maker,price,currency,amount FROM activities WHERE chain_id=1 AND collection_id=? ORDER BY id",
                    )
                    .all(collectionId),
                coverage: database
                    .prepare(
                        "SELECT block_number FROM collection_sync_blocks WHERE chain_id=1 AND collection_id=? ORDER BY block_number",
                    )
                    .all(collectionId),
                headers: database
                    .prepare(
                        "SELECT block_number,block_hash,parent_hash FROM blocks WHERE chain_id=1 ORDER BY block_number",
                    )
                    .all(),
                revision:
                    database
                        .prepare(
                            "SELECT revision FROM chain_sync_revisions WHERE chain_id=1",
                        )
                        .get()?.revision ?? 0,
                recovery: database
                    .prepare(
                        "SELECT * FROM chain_reorg_recoveries WHERE chain_id=1",
                    )
                    .all(),
                pendingDemand: database
                    .prepare(
                        "SELECT order_id,next_attempt_at,lease_until,last_error FROM order_validation_demand WHERE chain_id=1 AND pending=1 ORDER BY order_id",
                    )
                    .all(),
                validationProofs: database
                    .prepare(
                        "SELECT order_id,generation,revision,pending,required_at,minimum_block,anchor_independent,proof_revision,proof_at,proof_block,proof_chain_revision,lease_owner,lease_version,lease_until,failures,last_error,next_attempt_at,updated_at FROM order_validation_demand WHERE chain_id=1 ORDER BY order_id",
                    )
                    .all(),
                pendingOutbox: database
                    .prepare(
                        "SELECT outbox_id,status FROM queue_outbox WHERE status<>? ORDER BY outbox_id LIMIT 100",
                    )
                    .all(QUEUE_OUTBOX_STATUS.Sent),
                unfinishedMaker: makerRuns,
                canonicalChecks: database
                    .prepare(
                        "SELECT block_number,block_hash FROM blocks WHERE chain_id=1 AND canonical_check_pending=1 ORDER BY block_number",
                    )
                    .all(),
                metadata: database
                    .prepare(
                        "SELECT token_id,name FROM token_metadata WHERE chain_id=1 AND collection_id=? ORDER BY token_id",
                    )
                    .all(collectionId),
                observations: database
                    .prepare(
                        "SELECT channel,event_type,order_id,source_event_at,received_at,run_id, json_extract(payload_json,'$.payload.item.nft_id') AS nft_id FROM offchain_order_observations WHERE chain_id=1 AND collection_id=? ORDER BY observation_id",
                    )
                    .all(collectionId),
            };
        })
        .deferred();
}

async function fetchJson(url) {
    const response = await fetch(url);
    assert.equal(
        response.status,
        200,
        `${url}: ${await response.clone().text()}`,
    );
    return response.json();
}

async function bounded(promise, label, timeoutMs) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(label)), timeoutMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

function scheduleEvidence(world) {
    return {
        externalActions: world.trace.filter(
            (entry) => entry.type === "scenario-action",
        ),
        reachedBarriers: [
            ...new Set(
                world.trace
                    .filter((entry) => entry.type === "barrier-reached")
                    .map((entry) => entry.name),
            ),
        ],
    };
}

/** Real runtime entrypoints; only the outside chain/marketplace wire is simulated. */
export async function runDataPlane(
    scenario,
    {
        root,
        layout,
        epochSeconds,
        state,
        output,
        eventually,
        startBroker,
        stopBroker,
        stopProcess,
    },
) {
    await mkdir(state, { recursive: true });
    await mkdir(path.join(state, "tmp"), { recursive: true });
    await mkdir(output, { recursive: true });
    const databasePath = path.join(state, "artgod.sqlite");
    const maintenanceJourney =
        scenario.journey === DATA_PLANE_JOURNEY.StartupMaintenance;
    const multiVenue = scenario.journey === DATA_PLANE_JOURNEY.MultiVenue;
    const server = await startWorldServer({
        host: "127.0.0.1",
        port: 443,
        urlHostname: MARKET_HOST.OpenSea,
        tls: {
            key: await readFile(path.join(root, "certs/server.key")),
            cert: await readFile(path.join(root, "certs/server.pem")),
        },
        scenario: {
            ...(multiVenue ? multiVenueWorld(scenario.world) : scenario.world),
            epochSeconds,
            expiringOffer: maintenanceJourney && !scenario.eventHeight,
            ...(scenario.eventHeight
                ? eventHeightWorldOptions({ maintenance: maintenanceJourney })
                : {}),
        },
    });
    const { ledger } = server.world;
    const bootstrapJourney =
        multiVenue ||
        scenario.journey === DATA_PLANE_JOURNEY.CollectionBootstrap;
    const newerSourceRaceJourney =
        scenario.journey === DATA_PLANE_JOURNEY.NewerSourceRace;
    // The bootstrap fixture snapshots through the actual depth3 anchor, while
    // ordinary scenarios deliberately start with an already-live anchor100.
    const acquisitionLedger = bootstrapJourney
        ? { ...ledger, anchorBlock: ledger.firstBlock + 102 }
        : ledger;
    const providers = scenario.rpcProviders ?? ["default"];
    const [primary, secondary] = providers;
    const processes = [];
    let broker;
    let observer;
    let collectionId;
    let headProgress;
    let staleResultCut;
    const checkpoints = [];
    const checks = {};
    const expectedSourceStatuses = {};
    const retainedCancellationWitnesses = [];
    let cancellationReadAfterSequence;

    let providerDisagreementReached = false;
    let activeCheck = CHECK.RuntimeEntrypoints;
    try {
        if (newerSourceRaceJourney) server.world.setMarket({ listings: [] });
        if (scenario.headProgress)
            headProgress = createHeadProgress({
                world: server.world,
                ledger,
                maximumHead:
                    ledger.firstBlock + scenario.headProgress.maximumHead,
                providers: Object.keys(server.rpcUrls),
            });
        checks[activeCheck] = false;
        // Setup creates declared collection identity/anchor only. Ownership, token
        // metadata, order outcomes, facts and recovery revisions come from runtime work.
        setDbPath(databasePath);
        await new MigrationRunner(
            path.join(root, "database/migrations"),
        ).runMigrations();
        if (!bootstrapJourney) {
            const inserted = db
                .prepare(
                    "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,bootstrap_anchor_block,bootstrap_last_synced_block,opensea_slug,opensea_status) VALUES(?,?,?,?,?,'contract_all_tokens',?,?,?,?)",
                )
                .run(
                    ledger.chainId,
                    ledger.collectionSlug,
                    ledger.addresses.nft,
                    COLLECTION_STANDARD.Erc721,
                    COLLECTION_STATUS.Live,
                    ledger.anchorBlock,
                    ledger.anchorBlock,
                    ledger.collectionSlug,
                    OPENSEA_COLLECTION_STATUS.Ready,
                );
            collectionId = Number(inserted.lastInsertRowid);
        }
        db.raw.close();
        const Database = createRequire(layout.sqliteIssuer)("better-sqlite3");
        observer = new Database(databasePath, {
            readonly: true,
            fileMustExist: true,
        });
        observer.pragma("busy_timeout = 5000");
        broker = await startBroker();
        const env = runtimeFixtureEnvironment({
            root,
            databasePath,
            rpcUrl: server.rpcUrls[primary],
            rpcEndpoints: providers.map((provider, index) => {
                assert.ok(
                    server.rpcUrls[provider],
                    `Unknown simulated RPC provider ${provider}`,
                );
                return {
                    url: server.rpcUrls[provider],
                    weight: scenario.rpcWeights?.[index] ?? 1,
                };
            }),
            natsUrl: broker.url,
            addresses: ledger.addresses,
            runtimeProfile: scenario.runtimeProfile,
        });
        const permitEvidence = scenario.verifyBudget
            ? await observeRpcPermits(
                  broker.connection,
                  SIMULATION_STREAM_PREFIX,
                  ledger.chainId,
                  server.rpcUrls[primary],
              )
            : undefined;
        if (multiVenue) {
            const { VVV_POLL_INTERVAL_KEY } =
                await import("../../../indexer/src/config/opensea.ts");
            env[VVV_POLL_INTERVAL_KEY] = "5000";
        }
        await writeFile(env.ARTGOD_ENV_FILE, serializeEnv(env));
        for (const spec of [
            ...layout.processes,
            ...(bootstrapJourney
                ? layout.bootstrapProcesses.filter(
                      (spec) =>
                          multiVenue ||
                          spec.id === RUNTIME_PROCESS.CollectionBootstrap,
                  )
                : []),
        ])
            processes.push(
                await launchRuntime(spec, {
                    root,
                    output,
                    env,
                    eventually,
                }),
            );
        checks[CHECK.RuntimeEntrypoints] = true;
        const alive = () => {
            headProgress?.assertHealthy();
            for (const process of processes)
                if (!process.intentionallyStopped) process.assertAlive();
        };
        const snapshot = () => {
            alive();
            return observe(observer, collectionId);
        };
        const observeBootstrap = ({ runId, collectionId: id }) => {
            alive();
            return observer
                .transaction(() => ({
                    owners: observer
                        .prepare(
                            "SELECT token_id,owner,amount,last_block_number FROM nft_balances WHERE chain_id=1 AND collection_id=? ORDER BY token_id,owner",
                        )
                        .all(id),
                    metadata: observer
                        .prepare(
                            "SELECT token_id,name FROM token_metadata WHERE chain_id=1 AND collection_id=? ORDER BY token_id",
                        )
                        .all(id),
                    coverage: observer
                        .prepare(
                            "SELECT block_number FROM collection_sync_blocks WHERE chain_id=1 AND collection_id=? ORDER BY block_number",
                        )
                        .all(id),
                    events: observer
                        .prepare(
                            "SELECT event_code,payload_json FROM bootstrap_run_events WHERE run_id=? ORDER BY id",
                        )
                        .all(runId),
                    steps: observer
                        .prepare(
                            "SELECT step_key,status FROM bootstrap_run_steps WHERE run_id=? ORDER BY step_key",
                        )
                        .all(runId),
                    run: observer
                        .prepare(
                            "SELECT status FROM bootstrap_runs WHERE run_id=?",
                        )
                        .get(runId),
                }))
                .deferred();
        };
        const closeSources = async (
            ids = [
                RUNTIME_PROCESS.OpenSeaStream,
                RUNTIME_PROCESS.OpenSeaReconcileScheduler,
                RUNTIME_PROCESS.OpenSeaBootstrap,
            ],
        ) => {
            for (const entry of processes.filter((item) =>
                ids.includes(item.id),
            )) {
                if (entry.intentionallyStopped) continue;
                entry.intentionallyStopped = true;
                await stopProcess(entry.child);
            }
        };
        const nextStreamTime = async (orderId) => {
            await eventually(
                () =>
                    Math.floor(Date.now() / 1000) * 1000 >
                    latestConfirmation(snapshot(), orderId),
                "current stream time exceeds the settled REST confirmation",
                15_000,
            );
            return Math.floor(Date.now() / 1000);
        };
        const faultContext = {
            processes,
            broker,
            stopProcess,
            eventually,
            closeSources,
            observe: snapshot,
            startupMaintenance: layout.startupMaintenance,
            expiringOrder: ledger.expiringOrder,
            inspectMaintenance: () => inspectOfflineDatabase(observer),
            observeDeclarations: () =>
                observeDeclarations(observer, collectionId),
            runOneShot: (spec) =>
                runOneShot(spec, { root, output, env, stopProcess }),
            async restartProcess(id) {
                const index = processes.findIndex((entry) => entry.id === id);
                assert.ok(
                    index >= 0,
                    "A known actual runtime process must be restarted",
                );
                const original = processes[index];
                original.intentionallyStopped = true;
                await stopProcess(original.child, "SIGKILL");
                const replacement = await launchRuntime(
                    {
                        ...original,
                        intentionallyStopped: false,
                        generation: (original.generation ?? 0) + 1,
                    },
                    { root, output, env, eventually },
                );
                processes[index] = replacement;
                return replacement;
            },
            async restartBroker() {
                await stopBroker(broker);
                broker = await startBroker();
                return broker;
            },
            async emitExternalInput() {
                const orderId = ledger.orders.bid.orderHash;
                // Stop admitting new polls and finish any already claimed read.
                // A later successful REST crawl must not be able to repair a
                // lost stream observation and masquerade as restart recovery.
                await closeSources([
                    RUNTIME_PROCESS.OpenSeaReconcileScheduler,
                    RUNTIME_PROCESS.OpenSeaBootstrap,
                ]);
                await eventually(
                    () => snapshot().pendingFetches.length === 0,
                    "all admitted source reads finish before the recovery inputs",
                    60_000,
                );
                const listingId = ledger.orders.listing.orderHash;
                const sourceEventAt = Math.max(
                    await nextStreamTime(orderId),
                    await nextStreamTime(listingId),
                );
                const tokenId = ledger.orders.bid.tokenId;
                const metadataName = "Recovered stream metadata";
                server.world.setTokenMetadataDocument(
                    tokenId,
                    JSON.stringify({ name: metadataName, attributes: [] }),
                );
                const metadata = metadataStreamEvent(
                    ledger,
                    tokenId,
                    sourceEventAt,
                    server.world.tokenMetadataUri(tokenId),
                );
                // Positive sightings wait in SQLite for this worker. Plain
                // withdrawals settle independently, and inline events use NATS.
                server.world.setMarket({ offers: [] });
                for (const event of [
                    server.world.streamEventFor("listing", {
                        observedAt: sourceEventAt,
                    }),
                    server.world.cancellationEventFor("bid", {
                        observedAt: sourceEventAt,
                    }),
                    metadata,
                ])
                    assert.ok(
                        server.pushStreamEvent(event) > 0,
                        "Each fault input needs a live stream subscriber",
                    );
                expectedSourceStatuses[orderId] = ORDER_SOURCE_STATUS.Inactive;
                return {
                    orderId,
                    listingId,
                    sourceEventAt,
                    expectedSourceStatus: ORDER_SOURCE_STATUS.Inactive,
                    collectionId,
                    metadataName,
                    tokenId,
                    nftId: metadata.payload.payload.item.nft_id,
                    eventType: metadata.eventType,
                };
            },
            queueState(input) {
                return observeRetainedRawInput(
                    broker.connection,
                    SIMULATION_STREAM_PREFIX,
                    input,
                );
            },
        };
        const restartReorgForStaleCut = async () => {
            const identity = (id) => {
                const entry = processes.find((item) => item.id === id);
                assert.ok(entry);
                return {
                    id: entry.id,
                    pid: entry.child.pid,
                    generation: entry.generation ?? 0,
                    artifact: entry.artifact,
                    filename: entry.filename,
                };
            };
            const receipt = {
                before: identity(RUNTIME_PROCESS.Reorg),
                domainBefore: identity(RUNTIME_PROCESS.Domain),
            };
            try {
                const replacement = await faultContext.restartProcess(
                    RUNTIME_PROCESS.Reorg,
                );
                receipt.after = identity(RUNTIME_PROCESS.Reorg);
                receipt.domainAfter = identity(RUNTIME_PROCESS.Domain);
                assertRestartedRuntime(receipt.before, replacement, processes);
                return receipt;
            } catch (error) {
                error.simulation = {
                    ...error.simulation,
                    reorgRestart: receipt,
                };
                throw error;
            }
        };
        if (bootstrapJourney) {
            activeCheck = CHECK.CollectionBootstrap;
            checks[activeCheck] = false;
            const bootstrap = await (
                multiVenue ? bootstrapMultiVenue : executeCollectionBootstrap
            )({
                origin: "http://127.0.0.1:42722",
                chainRef: "ethereum",
                world: server.world,
                processes,
                restartProcess: faultContext.restartProcess,
                stopProcess,
                eventually,
                observeBootstrap,
                onCreated: ({ collectionId: id }) => {
                    collectionId = id;
                },
                onAnchored: () => headProgress?.start(),
            });
            checks[activeCheck] = true;
            checkpoints.push({ name: CHECK.CollectionBootstrap, bootstrap });
        }
        activeCheck = CHECK.ChainAcquisition;
        checks[activeCheck] = false;
        await eventually(
            () => {
                const current = snapshot();
                return (
                    current.owners.length === 2 &&
                    (bootstrapJourney ||
                        current.transfers.filter(
                            (row) => row.block_number <= ledger.initialHead,
                        ).length === 2)
                );
            },
            bootstrapJourney
                ? "actual anchored bootstrap ownership"
                : "actual initial mint acquisition",
            120_000,
        );
        if (scenario.laggingProvider) {
            let failover;
            await eventually(
                () =>
                    !!(failover = lagRecovery(
                        server.world.trace,
                        scenario.laggingProvider,
                        primary,
                    )),
                "lagging peer refused a future log range and its coherent peer completed that same range",
                60000,
            );
            server.world.setProviderView(
                scenario.laggingProvider,
                server.world.providerView(primary),
            );
            checkpoints.push({ name: "log-range-failover", ...failover });
        }
        const initial = snapshot();
        assert.deepEqual(
            initial.owners.map((row) => [row.token_id, row.owner, row.amount]),
            [
                ["1", ledger.addresses.seller, "1"],
                ["2", ledger.addresses.seller, "1"],
            ],
        );
        const api = `http://127.0.0.1:42722/api/ethereum/${ledger.collectionSlug}`;
        const listingQuote = {
            ...openSeaAsk(ledger),
            orderId: ledger.orders.listing.orderHash,
        };
        const trackListing =
            newerSourceRaceJourney ||
            multiVenue ||
            scenario.journey === DATA_PLANE_JOURNEY.Fork;
        let listingOrigin, listingId;
        const verifyListing = (state, feed) =>
            assertDailyListing({
                state,
                ledger,
                origin: listingOrigin,
                quote: listingQuote,
                priorId: listingId,
                feed,
            });
        if (newerSourceRaceJourney) {
            activeCheck = CHECK.NewerSourceRace;
            checks[activeCheck] = false;
            // This live collection can reconcile directly. Keep both inputs
            // on the same REST path so a source-kind change cannot own the race.
            await closeSources([RUNTIME_PROCESS.OpenSeaBootstrap]);
            const requestTimeoutMs = parseRpcHttpRequestTimeoutMs(env);
            const newerSourceRace = await executeNewerSourceRace({
                world: server.world,
                ledger,
                observe: snapshot,
                eventually,
                assertAlive: alive,
                requestTimeoutMs,
                async stopRestInput(assertOriginalLive) {
                    await closeSources([
                        RUNTIME_PROCESS.OpenSeaReconcileScheduler,
                    ]);
                    const manager = await broker.connection.jetstreamManager();
                    await eventually(
                        async () => {
                            assertOriginalLive();
                            const stream = await manager.streams.info(
                                resolveNatsJobStreamName(
                                    SIMULATION_STREAM_PREFIX,
                                ),
                            );
                            return (
                                marketWorkDrained(snapshot()) &&
                                stream.state.messages === 0
                            );
                        },
                        "retained REST and broker inputs drain before the old reply release",
                        requestTimeoutMs,
                    );
                },
            });
            listingOrigin = {
                venue: ORDERBOOK_VENUE.OpenSea,
                postedAt: newerSourceRace.listing.postedAt,
            };
            // The snapshot alone must account for this row before the stream signs it.
            const restListing = verifyListing(
                snapshot(),
                await readListingFeed(api, ledger, fetchJson),
            );
            listingId = restListing.id;
            checkpoints.push({
                name: CHECK.NewerSourceRace,
                restListing,
                ...newerSourceRace,
            });
            checks[activeCheck] = true;
        }
        activeCheck = CHECK.OrderValidation;
        checks[activeCheck] = false;
        await eventually(
            () => {
                const state = snapshot();
                return Object.values(ledger.orders).every((expected) =>
                    state.orders.some(
                        (order) =>
                            order.id === expected.orderHash &&
                            order.validated_at > 0 &&
                            order.fillability_status === ORDER_STATUS.Fillable,
                    ),
                );
            },
            "actual source admission and full order validation",
            120_000,
        );
        assert.ok(
            server.world.trace.some(
                (entry) =>
                    entry.type === "request" && entry.method === "eth_call",
            ),
            "The real validator must issue wire reads",
        );
        activeCheck = CHECK.SourceIngestion;
        checks[activeCheck] = false;
        await eventually(
            () => server.subscriptionCount() > 0,
            "actual OpenSea stream subscription",
            60_000,
        );
        // Keep the disagreement listing REST-owned until its later genuine
        // first stream observation creates a new canonical source revision.
        const initialStreamOrder =
            scenario.journey === DATA_PLANE_JOURNEY.ProviderDisagreement
                ? "bid"
                : "listing";
        const initialId = ledger.orders[initialStreamOrder].orderHash;
        if (ledger.expiringOrder)
            await eventually(
                () => {
                    const current = snapshot();
                    const id = ledger.expiringOrder.orderHash;
                    return (
                        current.orders.some(
                            (o) =>
                                o.id === id &&
                                o.validated_at > 0 &&
                                o.fillability_status === ORDER_STATUS.Fillable,
                        ) &&
                        current.validationProofs.some(
                            (p) =>
                                p.order_id === id &&
                                p.pending === 0 &&
                                p.proof_at > 0,
                        )
                    );
                },
                "the short-lived REST offer is admitted and proved by production",
                60000,
            );
        const unsigned = snapshot().orders.find((row) => row.id === initialId);
        assert.equal(
            unsigned.execution_hash,
            null,
            "REST admission must remain provisional",
        );
        if (trackListing && !newerSourceRaceJourney) {
            await eventually(
                () => {
                    const current = snapshot();
                    return (
                        current.markets.length === (multiVenue ? 2 : 1) &&
                        current.markets.every(
                            (m) => m.cutoff > 0 && m.successful_at > 0,
                        ) &&
                        marketWorkDrained(current) &&
                        current.placements.length === (multiVenue ? 3 : 2)
                    );
                },
                "first complete snapshots and applied prices before stream admission",
                60000,
            );
            const baseline = snapshot();
            assertDailyListing({ state: baseline, ledger });
            for (const market of baseline.markets)
                assert.ok(
                    Number.isSafeInteger(market.listing_baseline_at) &&
                        market.listing_baseline_at > 0,
                );
            for (const placement of baseline.placements)
                assert.equal(placement.listing_posted_at, null);
            checkpoints.push({
                name: "listing-baseline",
                markets: baseline.markets,
                placements: baseline.placements,
                activities: baseline.activities,
            });
        }
        const observedAt = await nextStreamTime(initialId);
        assert.ok(
            server.pushStreamEvent(
                server.world.streamEventFor(initialStreamOrder, { observedAt }),
            ) > 0,
        );
        await eventually(
            () => {
                const state = snapshot();
                return (
                    state.observations.some(
                        (entry) =>
                            entry.channel ===
                                OFFCHAIN_OBSERVATION_CHANNEL.Stream &&
                            entry.order_id === initialId &&
                            entry.source_event_at === observedAt,
                    ) &&
                    marketWorkDrained(state) &&
                    state.pendingDemand.length === 0 &&
                    state.orders.some(
                        (row) =>
                            row.id === initialId &&
                            row.execution_hash === initialId &&
                            row.validated_at > 0,
                    ) &&
                    placementFor(state, initialId)?.present === 1
                );
            },
            "actual stream payload admission",
            60_000,
        );
        assertOpenSeaPlacements(snapshot(), ledger, expectedSourceStatuses);
        if (trackListing) {
            listingOrigin ??= {
                venue: ORDERBOOK_VENUE.OpenSea,
                postedAt: observedAt,
            };
            await eventually(
                () =>
                    snapshot().activities.some(
                        (a) => a.kind === ACTIVITY_KIND.ListingCreated,
                    ),
                "initial daily listing settles",
                60000,
            );
            listingId = verifyListing(snapshot()).id;
        }
        const collectionApi = buildFullCollectionProjectionUrl(api);
        activeCheck = CHECK.HttpProjection;
        checks[activeCheck] = false;
        const initialHttp = await fetchJson(collectionApi);
        assert.ok(
            initialHttp.tokens.items.some(
                (token) =>
                    token.tokenId === "1" &&
                    token.listingPrice ===
                        ledger.orders.listing.raw.price.current.value.toString(),
            ),
            "HTTP current asks must expose the simulated listing",
        );
        const initialState = snapshot();
        checkpoints.push({
            name: "initial",
            state: initialState,
            http: initialHttp,
        });
        if (
            headProgress &&
            !scenario.eventHeight &&
            !bootstrapJourney &&
            scenario.journey !== DATA_PLANE_JOURNEY.Fork
        )
            headProgress.start();
        if (multiVenue) {
            activeCheck = CHECK.VenueSelection;
            checks[activeCheck] = false;
            const selections = await exerciseVenueSelection({
                setVvvListing: server.setVvvListing,
                api,
                listingId,
                listingOrigin,
                world: server.world,
                pushStreamEvent: server.pushStreamEvent,
                observe: snapshot,
                eventually,
                origin: "http://127.0.0.1:42722",
                collectionApi,
                fetchJson,
            });
            listingOrigin = selections.at(-1).listingOrigin;
            checkpoints.push({ name: activeCheck, selections });
            checks[activeCheck] = true;
        }
        if (scenario.journey === DATA_PLANE_JOURNEY.RefusedProof) {
            activeCheck = CHECK.SafeRefusal;
            checks[activeCheck] = false;
            const refusal = await verifyRefusedProof({
                world: server.world,
                ledger,
                observe: snapshot,
                eventually,
                closeSources,
                reorgDepth: Number(env.REORG_DEPTH),
            });
            const retainedHttp = await fetchJson(`${api}/1/activity`);
            assert.equal(
                retainedHttp.token.currentHolder,
                ledger.addresses.buyer,
            );
            const sale = assertCanonicalSaleActivity({
                response: retainedHttp,
                ledger,
                branch: "A",
                head: refusal.acquiredHead,
                collectionId,
                tokenId: "1",
            });
            checks[activeCheck] = true;
            checks[CHECK.ChainAcquisition] = true;
            checkpoints.push({
                name: CHECK.SafeRefusal,
                ...refusal,
                retainedHttp,
                sale,
            });
            return {
                checks,
                evidence: {
                    processes: processes.map((entry) => ({
                        id: entry.id,
                        artifact: entry.artifact,
                    })),
                    checkpoints,
                    world: server.world.snapshot(),
                    runtimeProfile:
                        scenario.runtimeProfile ?? RUNTIME_PROFILE.Unrestricted,
                    ...scheduleEvidence(server.world),
                },
            };
        }
        if (scenario.journey === DATA_PLANE_JOURNEY.ProcessRecovery) {
            activeCheck = CHECK.ProcessRecovery;
            checks[activeCheck] = false;
            const evidence = await executeProcessFault(
                scenario.processFault,
                faultContext,
            );
            checks[activeCheck] = true;
            checkpoints.push({
                name: CHECK.ProcessRecovery,
                processFault: evidence,
            });
        }
        let eventHeight;
        if (scenario.eventHeight) {
            activeCheck = CHECK.EventHeight;
            checks[activeCheck] = false;
            const manager = await broker.connection.jetstreamManager();
            const streamName = resolveNatsJobStreamName(
                SIMULATION_STREAM_PREFIX,
            );
            eventHeight = await prepareEventHeight(
                {
                    ...faultContext,
                    world: server.world,
                    headProgress,
                    closeRestSources: () =>
                        closeSources([
                            RUNTIME_PROCESS.OpenSeaReconcileScheduler,
                            RUNTIME_PROCESS.OpenSeaBootstrap,
                        ]),
                    quiet: async () =>
                        publishedBusinessWorkDrained(
                            snapshot(),
                            (await manager.streams.info(streamName)).state
                                .messages,
                        ),
                },
                { maintenance: maintenanceJourney },
            );
            checkpoints.push({
                name: "event-height-prepared",
                ...eventHeight.prepared,
            });
        }
        if (maintenanceJourney) {
            activeCheck = CHECK.StartupMaintenance;
            checks[activeCheck] = false;
            const operatorIntent = await declareTradingIntent({
                origin: "http://127.0.0.1:42722",
                chainRef: "ethereum",
                collectionRef: ledger.collectionSlug,
                tokenRef: "1",
            });
            const passiveReadContext = {
                origin: "http://127.0.0.1:42722",
                chainRef: "ethereum",
                collectionRef: ledger.collectionSlug,
                ledger,
                expectedJobId: operatorIntent.jobId,
            };
            const passiveBefore = await assertPassiveBidBook({
                ...passiveReadContext,
                expectedBidVisible: true,
            });
            checkpoints.push({
                name: PASSIVE_BID_BOOK_STAGE.Before,
                passiveBidBook: passiveBefore,
            });
            const evidence = await executeStartupMaintenance(faultContext, {
                pendingValidation: eventHeight?.pendingValidation,
            });
            const passiveAfter = await assertPassiveBidBook({
                ...passiveReadContext,
                expectedBidVisible: false,
            });
            checkpoints.push({
                name: PASSIVE_BID_BOOK_STAGE.After,
                passiveBidBook: passiveAfter,
            });
            checks[activeCheck] = true;
            checkpoints.push({
                name: CHECK.StartupMaintenance,
                operatorIntent,
                lifecycle: evidence,
                passiveBidBook: { before: passiveBefore, after: passiveAfter },
            });
        }
        if (eventHeight) {
            activeCheck = CHECK.EventHeight;
            const evidence = await eventHeight.complete();
            checkpoints.push({ name: CHECK.EventHeight, ...evidence });
            checks[activeCheck] = true;
        }

        if (scenario.journey === DATA_PLANE_JOURNEY.Fork) {
            activeCheck = CHECK.ReorgRecovery;
            checks[activeCheck] = false;
            if (scenario.staleResultCut) {
                // Periodic REST input must finish before the captured attempt.
                // Keep the real stream subscriber idle for the later S action.
                await closeSources([
                    RUNTIME_PROCESS.OpenSeaReconcileScheduler,
                    RUNTIME_PROCESS.OpenSeaBootstrap,
                ]);
                const manager = await broker.connection.jetstreamManager();
                await eventually(
                    async () => {
                        const current = snapshot();
                        const stream = await manager.streams.info(
                            resolveNatsJobStreamName(SIMULATION_STREAM_PREFIX),
                        );
                        return publishedBusinessWorkDrained(
                            current,
                            stream.state.messages,
                        );
                    },
                    "retained REST prefix settles before the stale-result cut",
                    120_000,
                );
                checkpoints.push({
                    name: "stale-result-quiet-prefix",
                    state: snapshot(),
                });
            }
            server.world.setPhase("sale");
            server.world.market.listings = [];
            server.world.advanceHead(104);
            await eventually(
                () => {
                    const current = snapshot();
                    return (
                        current.owners.some(
                            (row) =>
                                row.token_id === "1" &&
                                row.owner === ledger.addresses.buyer,
                        ) &&
                        current.activities.some(
                            (row) =>
                                row.kind === ACTIVITY_KIND.Sale &&
                                row.block_number === 104,
                        ) &&
                        current.orders.some(
                            (row) =>
                                row.id === ledger.orders.listing.orderHash &&
                                row.fillability_status === ORDER_STATUS.Filled,
                        )
                    );
                },
                "actual branch A fill/ownership/history",
                120_000,
            );
            let saleHttp;
            await eventually(
                async () => {
                    saleHttp = await fetchJson(collectionApi);
                    return !saleHttp.tokens.items.some(
                        (token) => token.tokenId === "1" && token.listingPrice,
                    );
                },
                "A processed fill removes the current ask through actual HTTP",
                60_000,
            );
            const saleActivity = await fetchJson(`${api}/1/activity`);
            assert.equal(
                saleActivity.token.currentHolder,
                ledger.addresses.buyer,
            );
            verifyListing(snapshot(), saleActivity);
            const saleProjection = assertCanonicalSaleActivity({
                response: saleActivity,
                ledger,
                branch: "A",
                head: 104,
                collectionId: snapshot().collectionId,
                tokenId: ledger.orders.listing.tokenId,
            });
            assertCanonicalFillFacts({
                snapshot: snapshot(),
                ledger,
                branch: "A",
                head: 104,
            });
            checkpoints.push({
                name: "branch-a-sale",
                state: snapshot(),
                http: saleHttp,
                activity: saleActivity,
                saleProjection,
            });
            if (scenario.staleResultCut)
                staleResultCut = createStaleResultCut({
                    world: server.world,
                    ledger,
                    observe: snapshot,
                    eventually,
                    assertAlive: alive,
                    requestTimeoutMs: parseRpcHttpRequestTimeoutMs(env),
                    async admitFreshBidRequirement({
                        before,
                        orderId,
                        assertLive,
                    }) {
                        const previous = before.orders.find(
                            (order) => order.id === orderId,
                        );
                        const previousProof = before.validationProofs.find(
                            (proof) => proof.order_id === orderId,
                        );
                        assert.equal(
                            previous?.seaport_data_source_kind,
                            ORDER_SEAPORT_DATA_SOURCE_KIND.Rest,
                            "The guarded bid must still be owned by its real REST prefix",
                        );
                        assert.equal(previous.execution_hash, null);
                        const priorSourceEventAt = Math.max(
                            Math.floor(
                                latestConfirmation(before, orderId) / 1000,
                            ),
                            ...before.observations
                                .filter((entry) => entry.order_id === orderId)
                                .map((entry) => entry.source_event_at ?? 0),
                        );
                        await eventually(
                            () => {
                                assertLive();
                                return (
                                    Math.floor(Date.now() / 1000) >
                                    priorSourceEventAt
                                );
                            },
                            "a current bid stream timestamp newer than its retained audit input",
                            ORDER_VALIDATION_BATCH_POLICY.snapshotLifetimeMs,
                        );
                        const sourceEventAt = Math.floor(Date.now() / 1000);
                        const deliveredRecipients = server.pushStreamEvent(
                            server.world.streamEventFor("bid", {
                                observedAt: sourceEventAt,
                            }),
                        );
                        assert.ok(
                            deliveredRecipients > 0,
                            "The fresh bid requirement must reach the actual stream subscriber",
                        );
                        await eventually(
                            () => {
                                assertLive();
                                const current = snapshot();
                                const order = current.orders.find(
                                    (row) => row.id === orderId,
                                );
                                const proof = current.validationProofs.find(
                                    (row) => row.order_id === orderId,
                                );
                                return (
                                    order?.state_revision >
                                        previous.state_revision &&
                                    order.execution_hash === orderId &&
                                    order.seaport_data_source_kind ===
                                        ORDER_SEAPORT_DATA_SOURCE_KIND.Stream &&
                                    proof?.generation >
                                        (previousProof?.generation ?? 0) &&
                                    proof.pending === 1
                                );
                            },
                            "the first real bid stream input admits a newer retained source requirement",
                            ORDER_VALIDATION_BATCH_POLICY.snapshotLifetimeMs,
                        );
                        return {
                            sourceEventAt,
                            priorSourceEventAt,
                            deliveredRecipients,
                        };
                    },
                });
            server.world.setPhase("fork-held");
            cancellationReadAfterSequence = server.world.trace.at(-1)?.sequence;
            server.world.advanceHead(105);
            if (staleResultCut) {
                activeCheck = CHECK.StaleResultSafetyCut;
                checkpoints.push({
                    name: STALE_RESULT_PROPERTY.Held,
                    staleResultCut: await staleResultCut.captureHeld(),
                });
            } else {
                let validationHeld = false;
                void server.world.waitForBarrier("old-validation").then(() => {
                    validationHeld = true;
                });
                await eventually(
                    () => {
                        alive();
                        return validationHeld;
                    },
                    "No actual validation reached the requested external response barrier",
                    120_000,
                );
            }
            let heldRequest;
            if (!staleResultCut) {
                heldRequest = await heldValidation(server.world, ledger);
            }
            const releaseValidation = async () => {
                server.world.release("old-validation");
                let delivery;
                await eventually(
                    () => {
                        delivery = server.world.trace.find(
                            (e) =>
                                e.type === RPC_RESPONSE_EVENT.Finished &&
                                e.requestIndex === heldRequest.requestIndex,
                        );
                        return !!delivery;
                    },
                    "the original held A105 validation response reaches a live HTTP socket",
                    parseRpcHttpRequestTimeoutMs(env),
                );
                assert.equal(delivery.outcome, "response");
                const elapsed = Date.now() - heldRequest.receivedAt;
                assert.ok(
                    elapsed < parseRpcHttpRequestTimeoutMs(env),
                    "The held RPC outlived its request deadline",
                );
                return { heldRequest, delivery, elapsed };
            };
            if (scenario.splitProviderFork) {
                const split = await executeSplitProviderFork(
                    scenario.splitProviderFork,
                    {
                        world: server.world,
                        ledger,
                        rpcProviders: scenario.rpcProviders,
                        reorgDepth: Number(env.REORG_DEPTH),
                        barrierName: "old-validation",
                        onSplit: async () => {
                            const receipt = await releaseValidation();
                            server.world.recordAction(
                                EXTERNAL_ACTION.ReleaseValidation,
                                receipt,
                            );
                        },
                        observe: snapshot,
                        eventually,
                        assertAlive: alive,
                    },
                );
                checkpoints.push({
                    name: SPLIT_PROVIDER_EVENT.Healed,
                    splitProviderFork: split,
                });
            }
            for (const action of scenario.schedule ?? DEFAULT_FORK_SCHEDULE) {
                if (
                    scenario.splitProviderFork &&
                    action === EXTERNAL_ACTION.ReleaseValidation
                )
                    continue;
                let detail = {};
                switch (action) {
                    case EXTERNAL_ACTION.CanonicalSwitch:
                        if (scenario.splitProviderFork)
                            detail.recoveryInputs = beginSplitProviderRecovery({
                                world: server.world,
                                ledger,
                                reorgDepth: Number(env.REORG_DEPTH),
                                headProgress,
                            });
                        else {
                            server.world.switchBranch("B", { head: 107 });
                        }
                        if (staleResultCut) {
                            if (scenario.staleResultReorgRestart)
                                checkpoints.push({
                                    name: STALE_RESULT_PROPERTY.RecoveryRestart,
                                    staleResultCut:
                                        await staleResultCut.restartRecovery(
                                            restartReorgForStaleCut,
                                        ),
                                });
                            checkpoints.push({
                                name: STALE_RESULT_PROPERTY.Rollback,
                                staleResultCut:
                                    await staleResultCut.captureRollback(),
                            });
                        } else
                            await eventually(
                                () => snapshot().revision > 0,
                                "actual canonical check and committed rollback",
                                180_000,
                            );
                        detail.committedRevision = snapshot().revision;
                        break;
                    case EXTERNAL_ACTION.ReleaseValidation:
                        if (staleResultCut) {
                            const cut =
                                await staleResultCut.releaseAndAssertRejected();
                            checks[CHECK.StaleResultSafetyCut] = true;
                            activeCheck = CHECK.ReorgRecovery;
                            detail = { staleResultSafetyCut: true };
                            checkpoints.push({
                                name: STALE_RESULT_PROPERTY.Rejected,
                                staleResultCut: cut,
                            });
                        } else detail = await releaseValidation();
                        if (
                            scenario.validationRelease ===
                            VALIDATION_RELEASE.BeforeRollback
                        ) {
                            let counterRead;
                            await eventually(
                                () => {
                                    const current = snapshot();
                                    const bid = current.orders.find(
                                        (row) =>
                                            row.id ===
                                            ledger.orders.bid.orderHash,
                                    );
                                    counterRead =
                                        completedCounterValidationRead(
                                            server.world.trace,
                                            {
                                                ledger,
                                                afterSequence:
                                                    cancellationReadAfterSequence,
                                                blockNumber:
                                                    ledger.counterBlock,
                                            },
                                        );
                                    return (
                                        current.revision === 0 &&
                                        bid?.fillability_status ===
                                            ORDER_STATUS.Cancelled &&
                                        bid?.source_status ===
                                            ORDER_SOURCE_STATUS.Active &&
                                        bid.block_number === null &&
                                        bid.validated_at > 0 &&
                                        !!counterRead
                                    );
                                },
                                "actual A105 counter validation committed before the canonical fork switch",
                                90_000,
                            );
                            const committed = snapshot();
                            retainedCancellationWitnesses.push({
                                orderId: ledger.orders.bid.orderHash,
                                before: committed,
                            });
                            detail = {
                                ...detail,
                                committedBeforeRollback: true,
                                counterRead,
                                chainRevision: committed.revision,
                                order: committed.orders.find(
                                    (row) =>
                                        row.id === ledger.orders.bid.orderHash,
                                ),
                                validation: committed.validationProofs.find(
                                    (row) =>
                                        row.order_id ===
                                        ledger.orders.bid.orderHash,
                                ),
                            };
                            checkpoints.push({
                                name: "a-validation-committed-before-fork",
                                state: committed,
                                counterRead,
                            });
                        }
                        break;
                    case EXTERNAL_ACTION.RestoreInventory:
                        server.world.market.listings = [
                            ledger.orders.listing.raw,
                        ];
                        break;
                    case EXTERNAL_ACTION.StreamListing:
                        const observedAt = await nextStreamTime(
                            ledger.orders.listing.orderHash,
                        );
                        detail = {
                            deliveredRecipients: server.pushStreamEvent(
                                server.world.streamEventFor("listing", {
                                    observedAt,
                                }),
                            ),
                            observedAt,
                        };
                        assert.ok(
                            detail.deliveredRecipients > 0,
                            "An external stream action must reach a real subscriber",
                        );
                        break;
                    default:
                        throw new Error(
                            `Unimplemented external action ${action}`,
                        );
                }
                server.world.recordAction(action, detail);
            }
            server.world.setPhase("canonical-b");
            if (!scenario.splitProviderFork) headProgress?.start();
            await eventually(
                () => {
                    const current = snapshot();
                    return (
                        current.recovery.length === 0 &&
                        current.owners.some(
                            (row) =>
                                row.token_id === "1" &&
                                row.owner === ledger.addresses.seller,
                        ) &&
                        !current.activities.some(
                            (row) =>
                                row.kind === ACTIVITY_KIND.Sale &&
                                row.block_number >= 104,
                        ) &&
                        current.orders.some(
                            (row) =>
                                row.id === ledger.orders.listing.orderHash &&
                                row.fillability_status ===
                                    ORDER_STATUS.Fillable &&
                                row.validated_at > 0,
                        ) &&
                        current.pendingDemand.length === 0 &&
                        placementFor(current, ledger.orders.listing.orderHash)
                            ?.present === 1 &&
                        current.orders.some(
                            (row) =>
                                row.id === ledger.orders.listing.orderHash &&
                                row.source_status ===
                                    ORDER_SOURCE_STATUS.Active,
                        )
                    );
                },
                "canonical B state and orderbook convergence",
                180_000,
            );
            const canonicalHttp = await fetchJson(collectionApi);
            assert.ok(
                canonicalHttp.tokens.items.some(
                    (token) =>
                        token.tokenId === "1" &&
                        token.listingPrice ===
                            ledger.orders.listing.raw.price.current.value.toString(),
                ),
                "Canonical B observation must restore the current ask through HTTP",
            );
            const canonicalActivity = await fetchJson(`${api}/1/activity`);
            assert.equal(
                canonicalActivity.token.currentHolder,
                ledger.addresses.seller,
            );
            assert.ok(
                !canonicalActivity.activities.items.some(
                    (activity) => activity.kind === ACTIVITY_KIND.Sale,
                ),
                "Orphan sale must be absent from HTTP history",
            );
            verifyListing(snapshot(), canonicalActivity);
            checkpoints.push({
                name: "canonical-b",
                state: snapshot(),
                http: canonicalHttp,
                activity: canonicalActivity,
            });
        }
        if (scenario.journey === DATA_PLANE_JOURNEY.ProviderDisagreement) {
            activeCheck = CHECK.ProviderDisagreement;
            checks[activeCheck] = false;
            let property = DISAGREEMENT_PROPERTY.Prelude;
            try {
                await closeSources([
                    RUNTIME_PROCESS.OpenSeaReconcileScheduler,
                    RUNTIME_PROCESS.OpenSeaBootstrap,
                ]);
                server.world.setPhase(DISAGREEMENT_PHASE.Acquisition);
                server.world.advanceHead(104);
                const manager = await broker.connection.jetstreamManager();
                await eventually(
                    async () => {
                        const current = snapshot();
                        const stream = await manager.streams.info(
                            resolveNatsJobStreamName(SIMULATION_STREAM_PREFIX),
                        );
                        return (
                            current.owners.some(
                                (row) =>
                                    row.token_id === "1" &&
                                    row.owner === ledger.addresses.buyer,
                            ) &&
                            current.coverage.some(
                                (row) => row.block_number === 104,
                            ) &&
                            publishedBusinessWorkDrained(
                                current,
                                stream.state.messages,
                            ) &&
                            current.canonicalChecks.every(
                                (check) => check.block_number > 102,
                            )
                        );
                    },
                    "coherent A104 chain and metadata work quiesce before the provider fault is armed",
                    180_000,
                );
                const before = snapshot();
                const orderId = ledger.orders.listing.orderHash;
                const listing = before.orders.find((row) => row.id === orderId);
                assert.equal(
                    listing.seaport_data_source_kind,
                    ORDER_SEAPORT_DATA_SOURCE_KIND.Rest,
                    "The target listing must retain its genuine first-stream admission boundary",
                );
                assert.equal(
                    listing.fillability_status,
                    ORDER_STATUS.NoBalance,
                    "Before fault injection the coherent A104 owner cannot fulfill the seller's listing",
                );
                checkpoints.push({
                    name: "provider-disagreement-coherent-prelude",
                    state: before,
                });
                property = DISAGREEMENT_PROPERTY.Admission;
                assert.equal(listing.execution_hash, null);
                const latestSource = Math.max(
                    Math.floor(latestConfirmation(before, orderId) / 1000),
                    ...before.observations
                        .filter((row) => row.order_id === orderId)
                        .map((row) => row.source_event_at ?? 0),
                );
                await eventually(
                    () => Math.floor(Date.now() / 1000) > latestSource,
                    "actual current listing observation newer than prior source evidence",
                    10_000,
                );
                const sourceEventAt = Math.floor(Date.now() / 1000);
                const afterSequence = server.world.trace.at(-1)?.sequence ?? 0;
                server.world.setPhase(DISAGREEMENT_PHASE.Armed);
                const deliveredRecipients = server.pushStreamEvent(
                    server.world.streamEventFor("listing", {
                        observedAt: sourceEventAt,
                    }),
                );
                assert.ok(
                    deliveredRecipients > 0,
                    "The fresh listing must reach a real source subscriber",
                );
                await eventually(
                    () => {
                        const current = snapshot();
                        return (
                            current.orders.some(
                                (row) =>
                                    row.id === orderId &&
                                    row.state_revision >
                                        listing.state_revision &&
                                    row.execution_hash === orderId &&
                                    row.seaport_data_source_kind ===
                                        ORDER_SEAPORT_DATA_SOURCE_KIND.Stream,
                            ) &&
                            current.observations.some(
                                (row) =>
                                    row.order_id === orderId &&
                                    row.channel ===
                                        OFFCHAIN_OBSERVATION_CHANNEL.Stream &&
                                    row.source_event_at === sourceEventAt,
                            )
                        );
                    },
                    "the genuine first listing stream admission creates a new canonical source revision",
                    60_000,
                );
                property = DISAGREEMENT_PROPERTY.Read;
                let read;
                await eventually(
                    () => {
                        alive();
                        read = completedDisagreementRead(server.world.trace, {
                            afterSequence,
                            minimumBlock: 104,
                        });
                        return !!read;
                    },
                    "the new validator reaches and completes the armed provider fault",
                    90_000,
                );
                assert.equal(read.outcome, PROVIDER_READ_OUTCOME.HashRefused);
                assert.equal(read.request.provider, primary);
                let failover;
                if (secondary) {
                    await eventually(
                        () =>
                            !!(failover = successfulPeerRead(
                                server.world.trace,
                                read.request,
                                read.delivery,
                                secondary,
                            )),
                        "the same pinned ownerOf retry reaches the coherent peer before healing",
                        30000,
                    );
                    assert.equal(
                        failover.read.blockHash,
                        ledger.blockAt("A", 104).hash,
                    );
                    assert.deepEqual(server.world.providerView(primary), {
                        branch: "B",
                        head: 104,
                    });
                    assert.deepEqual(server.world.providerView(secondary), {
                        branch: "A",
                        head: 104,
                    });
                }
                healDisagreementProviders(server.world, providers, 104);
                checkpoints.push({
                    name: "provider-disagreement-read-and-healing",
                    sourceEventAt,
                    deliveredRecipients,
                    read,
                    failover,
                });
                property = DISAGREEMENT_PROPERTY.Proof;
                let fresh;
                await eventually(
                    () => {
                        const current = snapshot();
                        try {
                            fresh = assertFreshValidatorProof({
                                before,
                                current,
                                orderId,
                                sourceEventAt,
                                minimumBlock: 104,
                            });
                            return true;
                        } catch {
                            return false;
                        }
                    },
                    "a new full proof settles for the fresh source revision after explicit provider healing",
                    120_000,
                );
                checkpoints.push({
                    name: "provider-disagreement-fresh-validator-proof",
                    sourceEventAt,
                    readOutcome: read.outcome,
                    ...fresh,
                });
                providerDisagreementReached = true;
            } catch (error) {
                error.property ??= property;
                throw error;
            }
        }
        // Close source producers through their actual process shutdown boundary,
        // then require retained internal work to settle without more source inputs.
        await closeSources();
        const manager = await broker.connection.jetstreamManager();
        let progressStopped = false;
        let settledState;
        let acquisitionIntents;
        activeCheck = CHECK.ChainAcquisition;
        checks[activeCheck] = false;
        await eventually(
            async () => {
                const current = snapshot();
                const stream = await manager.streams.info(
                    resolveNatsJobStreamName(SIMULATION_STREAM_PREFIX),
                );
                const head = server.world.providerView(primary).head;
                const businessDrained = publishedBusinessWorkDrained(
                    current,
                    stream.state.messages,
                );
                if (businessDrained && headProgress && !progressStopped) {
                    headProgress.stop();
                    progressStopped = true;
                    // Freeze the finite outside world before requiring its last
                    // block and mature checks. A consumer may legally trail an
                    // advancing tip forever while every business job is done.
                    return false;
                }
                const intents = inspectGapRepairIntents({
                    rows: current.gapRepairIntents,
                    head,
                    reorgDepth: Number(env.REORG_DEPTH),
                    now: Date.now(),
                });
                const settled =
                    businessDrained &&
                    gapIntentsDrained(intents) &&
                    obligationsDrained(current.obligations) &&
                    current.canonicalChecks.every(
                        (check) => check.block_number > head - 2,
                    ) &&
                    current.coverage.filter(
                        (row) =>
                            row.block_number > acquisitionLedger.anchorBlock,
                    ).length ===
                        head - acquisitionLedger.anchorBlock &&
                    current.headers.some((row) => row.block_number === head);
                if (settled) {
                    settledState = current;
                    acquisitionIntents = intents;
                }
                return settled;
            },
            "closed-producer durable work and due gap-repair intent convergence",
            180_000,
        );
        checkpoints.push({
            name: "settled",
            state: settledState,
            http: await fetchJson(collectionApi),
            acquisitionIntents,
        });
        activeCheck = CHECK.ChainAcquisition;
        checks[activeCheck] = false;
        const winningView = server.world.providerView(primary);
        assertCanonicalAcquisition({
            snapshot: settledState,
            ledger: acquisitionLedger,
            branch: winningView.branch,
            head: winningView.head,
            rolledBack: scenario.journey === DATA_PLANE_JOURNEY.Fork,
        });
        assertStoredHistory(
            settledState,
            acquisitionLedger,
            winningView.branch,
            winningView.head,
        );
        assertGapRepairIntentsSettled(acquisitionIntents);
        assertObligations(settledState, multiVenue);
        if (permitEvidence)
            checkpoints.push({
                name: "rpc-budget",
                ...(await permitEvidence()),
            });
        for (const provider of providers)
            assert.ok(
                server.world.trace.some(
                    (entry) =>
                        entry.type === "request" && entry.provider === provider,
                ),
                `The actual weighted RPC adapter must exercise configured provider ${provider}`,
            );
        checks[activeCheck] = true;
        activeCheck = CHECK.SourceIngestion;
        checks[activeCheck] = false;
        assertOpenSeaPlacements(settledState, ledger, expectedSourceStatuses);
        if (multiVenue)
            assertVvvListing(settledState, ledger, {
                undercut: true,
                empty: true,
            });
        else {
            assert.equal(settledState.markets.length, 1);
            assert.equal(settledState.orders.length, 2);
        }
        checks[activeCheck] = true;
        // Check canonical status and proof separately from the independently
        // authored visibility expectations used for the HTTP requests.
        {
            activeCheck = providerDisagreementReached
                ? CHECK.ProviderDisagreement
                : scenario.journey === DATA_PLANE_JOURNEY.Fork
                  ? CHECK.ReorgRecovery
                  : CHECK.OrderValidation;
            checks[activeCheck] = false;
            const current = settledState;
            const market = assertMarketConvergence({
                snapshot: current,
                ledger,
                expectedSourceStatuses,
                expectedListingFillability: providerDisagreementReached
                    ? ORDER_STATUS.NoBalance
                    : ORDER_STATUS.Fillable,
                retainedCancellationWitnesses,
                signedOrders: new Set([
                    ledger.orders.listing.orderHash,
                    ...(providerDisagreementReached || staleResultCut
                        ? [ledger.orders.bid.orderHash]
                        : []),
                ]),
                readmittedListing: scenario.journey === DATA_PLANE_JOURNEY.Fork,
                proofFloors: Object.fromEntries(
                    Object.values(ledger.orders).map((order) => [
                        order.orderHash,
                        {
                            block:
                                order === ledger.orders.listing &&
                                (providerDisagreementReached ||
                                    scenario.eventHeight ||
                                    scenario.journey ===
                                        DATA_PLANE_JOURNEY.Fork)
                                    ? 104
                                    : ledger.initialHead,
                            time:
                                order.orderHash === initialId
                                    ? observedAt * 1000
                                    : epochSeconds * 1000,
                        },
                    ]),
                ),
            });
            for (const retained of market.retainedCancellations)
                checkpoints.push({ name: retained.property, ...retained });
            if (staleResultCut) {
                // Reuse the fresh-source oracle against the cut's actual
                // post-rollback admission. An unrelated retained cache need
                // not be refreshed solely for the global revision change.
                const cut = staleResultCut.evidence();
                assertSimulationProperty(
                    SIMULATION_PROPERTY.BuyValidation,
                    () =>
                        assertFreshValidatorProof({
                            before: cut.rollback.state,
                            current,
                            orderId: ledger.orders.bid.orderHash,
                            sourceEventAt: cut.freshInput.sourceEventAt,
                            minimumBlock:
                                cut.freshAdmission.proof.minimum_block,
                        }),
                );
            }
            checks[CHECK.OrderValidation] = true;
            checks[activeCheck] = true;
        }
        if (providerDisagreementReached) {
            activeCheck = CHECK.ProviderDisagreement;
            const current = settledState;
            const canonicalOwner = ledger.stateAt("A", 104).owners.get("1");
            assert.equal(canonicalOwner, ledger.addresses.buyer);
            const listing = current.orders.find(
                (order) => order.id === ledger.orders.listing.orderHash,
            );
            const actualHttp = await fetchJson(collectionApi);
            checks[CHECK.ProviderDisagreement] =
                listing?.fillability_status === ORDER_STATUS.NoBalance &&
                !actualHttp.tokens.items.some(
                    (token) => token.tokenId === "1" && token.listingPrice,
                );
            checkpoints.push({
                name: "provider-disagreement-oracle",
                canonicalOwner,
                listing,
                http: actualHttp,
                expectedFillability: ORDER_STATUS.NoBalance,
            });
            assert.equal(
                checks[CHECK.ProviderDisagreement],
                true,
                "Validation used a different fork's numeric ownership read: the canonical owner cannot fulfill the seller's listing",
            );
        }
        activeCheck = CHECK.HttpProjection;
        checks[activeCheck] = false;
        const httpProjection = await assertHttpProjection({
            origin: "http://127.0.0.1:42722",
            chainRef: "ethereum",
            collectionRef: ledger.collectionSlug,
            ledger,
            branch: winningView.branch,
            head: winningView.head,
            expectedSourceStatuses,
            retainedCancellation: retainedCancellationWitnesses.length > 0,
            metadataDocuments: server.world.snapshot().metadataDocuments,
            collectionHttp: await fetchJson(collectionApi),
        });
        if (trackListing)
            httpProjection.listing = verifyListing(
                settledState,
                await readListingFeed(api, ledger, fetchJson),
            );
        checkpoints.push({ name: "final-http-projection", ...httpProjection });
        checks[activeCheck] = true;
        for (const expected of scenario.expectedChecks)
            assert.equal(
                checks[expected],
                true,
                `Scenario did not establish required check ${expected}`,
            );
        return {
            checks,
            evidence: {
                processes: processes.map((entry) => ({
                    id: entry.id,
                    artifact: entry.artifact,
                })),
                checkpoints,
                world: server.world.snapshot(),
                runtimeProfile:
                    scenario.runtimeProfile ?? RUNTIME_PROFILE.Unrestricted,
                headProgress: headProgress?.evidence(),
                staleResultCut: staleResultCut?.evidence(),
                ...scheduleEvidence(server.world),
            },
        };
    } catch (error) {
        const failedCheck = recordDataPlaneFailureChecks(
            error,
            checks,
            activeCheck,
            scenario.expectedChecks,
        );
        const logTails = await Promise.all(
            processes.map(async (entry) => ({
                process: entry.id,
                stdout: (
                    await readFile(entry.stdoutPath, "utf8").catch(() => "")
                ).slice(-4096),
                stderr: (
                    await readFile(entry.stderrPath, "utf8").catch(() => "")
                ).slice(-4096),
            })),
        );
        const provider = server.world.providerView(primary);
        const processStates = await Promise.all(
            processes.map(async (entry) => ({
                id: entry.id,
                pid: entry.child.pid,
                intentionallyStopped: entry.intentionallyStopped ?? false,
                exitCode: entry.child.exitCode,
                signalCode: entry.child.signalCode,
                status: (
                    await readFile(
                        `/proc/${entry.child.pid}/status`,
                        "utf8",
                    ).catch((failure) => `unavailable:${failure.code}`)
                ).slice(0, 4096),
                stat: (
                    await readFile(
                        `/proc/${entry.child.pid}/stat`,
                        "utf8",
                    ).catch((failure) => `unavailable:${failure.code}`)
                ).slice(0, 2048),
                waitChannel: (
                    await readFile(
                        `/proc/${entry.child.pid}/wchan`,
                        "utf8",
                    ).catch((failure) => `unavailable:${failure.code}`)
                ).slice(0, 256),
            })),
        );
        const brokerState = broker
            ? await bounded(
                  (async () => {
                      const manager =
                          await broker.connection.jetstreamManager();
                      const name = resolveNatsJobStreamName(
                          SIMULATION_STREAM_PREFIX,
                      );
                      const stream = await manager.streams.info(name);
                      const consumers = await manager.consumers
                          .list(name)
                          .next();
                      return {
                          stream: name,
                          state: stream.state,
                          consumers: consumers.slice(0, 64).map((consumer) => ({
                              name: consumer.name,
                              filterSubject: consumer.config.filter_subject,
                              pending: consumer.num_pending,
                              ackPending: consumer.num_ack_pending,
                              redelivered: consumer.num_redelivered,
                              ackFloor: consumer.ack_floor,
                              delivered: consumer.delivered,
                          })),
                      };
                  })(),
                  "Diagnostic broker observation timed out",
                  5_000,
              ).catch((failure) => ({ error: failure.message }))
            : null;
        error.simulation = {
            ...(error.simulation ?? {}),
            checks,
            failedCheck,
            failedProperty:
                error.property ?? error.failureProperty ?? activeCheck,
            checkpoints,
            currentState:
                observer && collectionId
                    ? observe(observer, collectionId)
                    : null,
            world: server.world.snapshot(),
            ...scheduleEvidence(server.world),
            headAgeSeconds:
                Math.floor(Date.now() / 1000) -
                ledger.blockAt(provider.branch, provider.head).timestamp,
            requestTrace: server.world.trace.slice(-40),
            logTails,
            processStates,
            brokerState,
            headProgress: headProgress?.evidence(),
        };
        throw error;
    } finally {
        staleResultCut?.abort();
        headProgress?.stop();
        await writeFile(
            path.join(output, "world-trace.json"),
            `${JSON.stringify(server.world.trace, null, 2)}\n`,
        );
        const finalCollection = observer
            ?.prepare("SELECT collection_id FROM collections WHERE slug=?")
            .get(ledger.collectionSlug);
        if (finalCollection)
            await writeFile(
                path.join(output, "last-state.json"),
                `${JSON.stringify(observe(observer, Number(finalCollection.collection_id)), null, 2)}\n`,
            ).catch(() => {});
        for (const process of [...processes].reverse())
            await stopProcess(process.child);
        observer?.close();
        if (broker) await stopBroker(broker);
        await server.close();
    }
}
