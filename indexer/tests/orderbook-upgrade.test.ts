import { SqliteQueueOutbox } from "../src/infra/queue/sqlite-queue-outbox.js";
import { QUEUE_OUTBOX_STATUS } from "../src/domain/queue-outbox.js";
import { ACTIVITY_JOB_KIND } from "../src/domain/activity-jobs.js";
import { it, expect } from "vitest";
import { mkdtemp, readdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { db, setDbPath } from "@artgod/shared/database";
import {
    createMigrationRunner,
    MigrationRunner,
} from "@artgod/shared/migrations";
import { resolveProjectPath } from "@artgod/shared/utils/paths";
import { insertFillFixture } from "@artgod/shared/testing/fills";
import { createTempDbPath } from "./helpers/test-helpers.js";
import { SqliteOrdersDomain } from "../src/infra/domain/orders.js";
import { SqliteMarketDataMaintenance } from "../src/infra/storage/sqlite-market-data-maintenance.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import {
    ORDERBOOK_VENUE,
    MARKET_WORK_STAGE,
    ORDERBOOK_JOB,
} from "../src/domain/orderbook.js";
import {
    OFFCHAIN_OBSERVATION_CHANNEL as channel,
    OPENSEA_REST_EVENT_TYPE,
} from "../src/domain/offchain-jobs.js";
import { ORDER_JOB_KIND } from "../src/domain/order-jobs.js";
import { QUEUE_NAMES } from "../src/domain/queues.js";
import { zeroAddress } from "viem";
it("preserves pending inline work on upgrade and separately fences an intentional passive reset", async () => {
    const path = await createTempDbPath();
    setDbPath(path);
    const old = await mkdtemp(join(dirname(path), "pre-upgrade-"));
    const migrations = resolveProjectPath("database/migrations");
    for (const file of await readdir(migrations))
        if (file.endsWith(".sql") && Number(file.slice(0, 3)) <= 78)
            await symlink(join(migrations, file), join(old, file));
    await new MigrationRunner(old).runMigrations();
    const contract = "0x" + "1".repeat(40),
        maker = "0x" + "2".repeat(40),
        now = Math.floor(Date.now() / 1000);
    const id = Number(
        db.raw
            .prepare(
                "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,'fixture',?,'erc721','live','contract_all_tokens','fixture')",
            )
            .run(contract).lastInsertRowid,
    );
    db.raw
        .prepare(
            "INSERT INTO bootstrap_runs(chain_id,collection_id,request_slug,request_address,request_standard,metadata_mode,enumeration_mode,status) VALUES(1,?,'fixture',?,'erc721','none','enumerable','completed')",
        )
        .run(id, contract);
    db.raw
        .prepare(
            "INSERT INTO nft_balances(chain_id,collection_id,contract_address,token_id,owner,amount,last_block_number,last_block_hash,last_block_timestamp,last_tx_hash,last_log_index) VALUES(1,?,?,'1',?,'1',1,'block',1,'tx',1)",
        )
        .run(id, contract, maker);
    db.raw
        .prepare(
            "INSERT INTO collection_settings(chain_id,collection_id,setting_key,value_json) VALUES(1,?,'fixture','1')",
        )
        .run(id);
    db.raw
        .prepare(
            "INSERT INTO trading_jobs(job_id,bot_kind,chain_id,collection_id,status,target_kind,token_id) VALUES('preserved','bidding',1,?,'enabled','token','1')",
        )
        .run(id);
    db.raw
        .prepare(
            "INSERT INTO activities(chain_id,collection_id,kind,dedupe_key,occurred_at,scope_kind,source_kind,source_name,contract_address,token_id) VALUES(1,?,'sale','permanent',?,'token','onchain','ethereum',?,'1')",
        )
        .run(id, now, contract);
    insertFillFixture({
        chainId: 1,
        collectionId: id,
        contract,
        tokenId: "1",
        txHash: "filled",
        logIndex: 1,
        blockNumber: 1,
        blockTimestamp: now,
    });
    db.raw
        .prepare(
            `INSERT INTO orders(id,chain_id,collection_id,kind,side,source,maker,contract_address,token_id,price,currency,fillability_status,source_status,observed_at)
        VALUES('first',1,?,'seaport','sell','opensea',?,?,'1','900',?,'fillable','active',?)`,
        )
        .run(id, maker, contract, zeroAddress, now);
    db.raw
        .prepare(
            "INSERT INTO order_validation_demand(order_id,chain_id,revision,required_at,updated_at) VALUES('first',1,0,?,?)",
        )
        .run(now * 1000, now * 1000);
    const inline = {
        orderId: "old-inline",
        collectionId: id,
        chainId: 1,
        source: ORDERBOOK_VENUE.OpenSea,
        kind: "seaport",
        side: "sell" as const,
        maker,
        contract,
        tokenId: "1",
        price: "800",
        currency: zeroAddress,
        observedAt: now,
        sourceScopeKind: "token" as const,
        rawSourceKind: "rest" as const,
        validateAfterUpsert: true,
    };
    const job = {
        jobId: "legacy",
        chainId: 1,
        collectionId: id,
        queue: QUEUE_NAMES.OrdersUpsert,
        kind: ORDER_JOB_KIND.Upsert,
        attempt: 0,
        scheduledAt: now * 1000,
        payload: inline,
    };
    db.raw
        .prepare(
            "INSERT INTO queue_outbox(chain_id,collection_id,queue_name,job_id,job_kind,job_json,status,attempts,next_attempt_at) VALUES(1,?,?,?,?,?,'pending',0,0)",
        )
        .run(id, job.queue, job.jobId, job.kind, JSON.stringify(job));
    await createMigrationRunner().runMigrations();
    expect(
        db.raw
            .prepare(
                "SELECT count(*) FROM order_validation_demand WHERE pending=1",
            )
            .pluck()
            .get(),
    ).toBe(1);
    expect(
        db.raw.prepare("SELECT price FROM orderbook_routes").pluck().all(),
    ).toEqual(["900"]);
    const domain = new SqliteOrdersDomain(zeroAddress, async () => {
        throw Error("unexpected validation");
    });
    const oldJob = JSON.parse(
        String(
            db.raw
                .prepare(
                    "SELECT job_json FROM queue_outbox WHERE job_id='legacy'",
                )
                .pluck()
                .get(),
        ),
    );
    await domain.handleOrderUpsert(oldJob.payload);
    expect(
        db.raw.prepare("SELECT count(*) FROM orderbook_routes").pluck().get(),
    ).toBe(2);
    const book = new SqliteOrderbook();
    const read = book.beginRead({
        chainId: 1,
        collectionId: id,
        venue: ORDERBOOK_VENUE.OpenSea,
        slug: "fixture",
        contract,
    });
    read.observe({
        chainId: 1,
        collectionId: id,
        source: ORDERBOOK_VENUE.OpenSea,
        orderId: "pending-reference",
        payload: {},
        eventType: OPENSEA_REST_EVENT_TYPE.Listing,
        receivedAt: Date.now(),
        channel: channel.Reconcile,
        dedupeKey: "pending-reference",
    });
    read.close();
    const pending = Number(
        db.raw
            .prepare("SELECT MAX(change_id) FROM orderbook_changes")
            .pluck()
            .get(),
    );
    const permanent = () =>
        Object.fromEntries(
            [
                "collections",
                "bootstrap_runs",
                "nft_balances",
                "activities",
                "fills",
                "fill_executions",
                "collection_settings",
                "trading_jobs",
            ].map((table) => [
                table,
                db.raw.prepare(`SELECT * FROM ${table}`).all(),
            ]),
        );
    const before = permanent();
    new SqliteMarketDataMaintenance(db).resetPassive(Date.now() + 1);
    expect(permanent()).toEqual(before);
    expect(book.change(pending, id)).toBeUndefined();
    await domain.handleOrderUpsert(oldJob.payload);
    expect(db.raw.prepare("SELECT count(*) FROM orders").pluck().get()).toBe(0);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.raw.close();
});

it("removes obsolete failed price publications while retaining their SQLite work and independently owed jobs", async () => {
    const path = await createTempDbPath();
    setDbPath(path);
    try {
        const old = await mkdtemp(join(dirname(path), "pre-local-work-"));
        const migrations = resolveProjectPath("database/migrations");
        for (const file of await readdir(migrations))
            if (file.endsWith(".sql") && Number(file.slice(0, 3)) <= 81)
                await symlink(join(migrations, file), join(old, file));
        await new MigrationRunner(old).runMigrations();
        const contract = "0x" + "1".repeat(40);
        const collectionId = Number(
            db.raw
                .prepare(
                    "INSERT INTO collections(chain_id,slug,address,standard,status,token_scope_kind,opensea_slug) VALUES(1,'cutover',?,'erc721','live','contract_all_tokens','cutover')",
                )
                .run(contract).lastInsertRowid,
        );
        const marketId = Number(
            db.raw
                .prepare(
                    "INSERT INTO orderbook_markets(chain_id,collection_id,contract,slug,venue) VALUES(1,?,?,'cutover',?)",
                )
                .run(collectionId, contract, ORDERBOOK_VENUE.OpenSea)
                .lastInsertRowid,
        );
        const changeId = Number(
            db.raw
                .prepare(
                    "INSERT INTO orderbook_changes(market_id,native_id,position,present,fingerprint,observed_at,confirmed_at,delivered_at,raw_json) VALUES(?,'source-id',1,1,'',1,1,1,'{}')",
                )
                .run(marketId).lastInsertRowid,
        );
        const work = { chainId: 1, collectionId, changeId, generation: 1 };
        const staleId = Number(
            db.raw
                .prepare(
                    "INSERT INTO orderbook_changes(market_id,native_id,position,present,fingerprint,observed_at,confirmed_at,delivered_at,quarantined_at,raw_json) VALUES(?,'already-withdrawn',2,1,'',1,1,1,1,'unusable')",
                )
                .run(marketId).lastInsertRowid,
        );
        db.raw
            .prepare(
                "INSERT INTO orderbook_placements(market_id,collection_id,native_id,position,present,fingerprint,confirmed_at,observed_at,change_id) VALUES(?,?,'already-withdrawn',3,0,'',1,1,?)",
            )
            .run(marketId, collectionId, staleId + 1);
        const store = new SqliteQueueOutbox();
        for (const [queue, kind] of [
            [QUEUE_NAMES.OffchainOrdersRaw, ORDERBOOK_JOB.Raw],
            [QUEUE_NAMES.OrdersUpsert, ORDERBOOK_JOB.Apply],
            [QUEUE_NAMES.ActivityUpsert, ACTIVITY_JOB_KIND.Upsert],
        ] as const) {
            store.enqueueDisposable({
                queue,
                kind,
                payload: {
                    changeId: work.changeId,
                    generation: work.generation,
                },
                chainId: 1,
                collectionId,
                scheduledAt: Date.now(),
                attempt: 0,
                jobId: queue,
            });
        }
        // Exercise the pre-cutover transport cleanup independently of later data migrations.
        db.raw
            .prepare("UPDATE queue_outbox SET status=?")
            .run(QUEUE_OUTBOX_STATUS.FailedTerminal);
        await createMigrationRunner().runMigrations();
        const book = new SqliteOrderbook();
        expect(
            db.raw.prepare("SELECT queue_name FROM queue_outbox").pluck().all(),
        ).toEqual([QUEUE_NAMES.ActivityUpsert]);
        expect(book.due(MARKET_WORK_STAGE.Prepare, 1)).toMatchObject([work]);
        expect(book.change(staleId, collectionId)).toMatchObject({
            raw_json: null,
            quarantined_at: null,
        });
        expect(book.diagnostics(marketId).pending).toBe(1);
    } finally {
        db.raw.close();
    }
});
