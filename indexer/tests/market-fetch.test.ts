import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    HTTP_RETRY_AFTER_HEADER,
    HTTP_RETRYABLE_STATUS,
    MAX_HTTP_RETRY_AFTER_MS,
} from "@artgod/shared/network/http-fetch-resilience";
import { VvvListingsApiAdapter } from "../src/infra/offchain/vvv-listings-api.js";
import { VvvListingsOrderbookSync } from "../src/application/offchain/vvv-listings-orderbook-sync.js";
import { SqliteOrderbook } from "../src/infra/offchain/sqlite-orderbook.js";
import {
    NFT111K_MAINNET_CONTRACT_ADDRESS as contract,
    NFT111K_EXTENSION_KEY as key,
} from "@artgod/shared/extensions/111k";
import { SqliteOpenSeaOrderbookRuns } from "../src/infra/offchain/sqlite-orderbook-runs.js";
import {
    ORDERBOOK_POLICY as policy,
    ORDERBOOK_VENUE,
} from "../src/domain/orderbook.js";
import {
    VenueReader,
    FETCH_STATUS,
} from "../src/application/offchain/market-fetch.js";
import { COLLECTION_STATUS } from "@artgod/shared/types";
import { BOOTSTRAP_RUN_STATUS } from "@artgod/shared/bootstrap/pipeline";
import { processingTelemetry } from "./helpers/processing-observability.js";
import {
    BOOK_METRIC,
    OrderbookTelemetry,
} from "../src/infra/observability/orderbook-telemetry.js";
import {
    BOOK_OPERATION,
    BOOK_RESULT,
} from "../src/application/offchain/orderbook-observability.js";
it("makes a VVV read claimable after one hour even with epoch seconds in Retry-After", async () => {
    setDbPath(
        join(mkdtempSync(join(tmpdir(), "market-fetch-")), "fixture.sqlite"),
    );
    await createMigrationRunner().runMigrations();
    const chainId = 1,
        collectionId = 99,
        venue = ORDERBOOK_VENUE.Vvv;
    db.prepare(
        "INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind) VALUES(?,?,?,?,'erc721',?,'contract_all_tokens')",
    ).run(collectionId, chainId, key, contract, COLLECTION_STATUS.Live);
    const runs = new SqliteOpenSeaOrderbookRuns();
    runs.bind({ chainId, collectionId, venue, slug: key, contract });
    const now = Date.UTC(2026, 11, 29);
    const [job] = runs.schedule(chainId, venue, now);
    const api = new VvvListingsApiAdapter(
        undefined,
        async () =>
            new Response(null, {
                status: HTTP_RETRYABLE_STATUS.TooManyRequests,
                headers: { [HTTP_RETRY_AFTER_HEADER]: "1798550400" },
            }),
    );
    const sync = new VvvListingsOrderbookSync(api, new SqliteOrderbook());
    await new VenueReader(
        chainId,
        venue,
        runs,
        sync.read,
        policy.refreshMs,
        () => now,
    ).check(job!.fetchId);
    const next = new SqliteOpenSeaOrderbookRuns();
    const due = now + MAX_HTTP_RETRY_AFTER_MS;
    expect(next.claim(chainId, venue, undefined, due - 1)).toBeUndefined();
    expect(next.claim(chainId, venue, undefined, due)).toMatchObject({
        fetchId: job!.fetchId,
        attempt: 2,
    });
});

it("recovers a lost wake, retries the original fetch and fences an expired reader", async () => {
    setDbPath(
        join(mkdtempSync(join(tmpdir(), "market-fetch-")), "fixture.sqlite"),
    );
    await createMigrationRunner().runMigrations();
    const id = 99,
        chain = 1,
        venue = ORDERBOOK_VENUE.Vvv;
    db.raw
        .prepare(
            "INSERT INTO collections(collection_id,chain_id,slug,address,standard,status,token_scope_kind) VALUES(99,1,'local',?,'erc721',?,'contract_all_tokens')",
        )
        .run(contract, COLLECTION_STATUS.Live);
    const runs = new SqliteOpenSeaOrderbookRuns();
    runs.activateCompleted(chain);
    expect(runs.schedule(chain, venue, 0)).toEqual([]);
    db.raw
        .prepare(
            `INSERT INTO bootstrap_runs(chain_id,collection_id,request_slug,request_address,request_standard,metadata_mode,enumeration_mode,status,request_extension_key)
        VALUES(1,99,'local',?,'erc721','none','enumerable',?,?)`,
        )
        .run(contract, BOOTSTRAP_RUN_STATUS.Completed, key);
    runs.activateCompleted(chain, id);
    runs.activateCompleted(chain);
    const [due] = runs.schedule(chain, venue, 0);
    for (let i = 1; i <= 5; i++)
        expect(runs.schedule(chain, venue, i * policy.refreshMs)).toEqual([]);
    db.raw.exec("DELETE FROM queue_outbox");
    let time = 10 * policy.refreshMs;
    const read = vi
        .fn()
        .mockRejectedValueOnce(Error("temporary"))
        .mockResolvedValue(undefined);
    const telemetry = await processingTelemetry();
    const reader = new VenueReader(
        chain,
        venue,
        runs,
        read,
        policy.refreshMs,
        () => time,
        new OrderbookTelemetry(telemetry.apm, telemetry.metrics),
    );
    await reader.check();
    await reader.check(due!.fetchId);
    expect(read).toHaveBeenCalledTimes(1);
    time += 1001;
    await reader.check();
    await reader.check(due!.fetchId);
    expect(read).toHaveBeenCalledTimes(2);
    expect(
        telemetry.apm.spans.map((s) => [
            s.name,
            s.attributes.fetchId,
            s.attributes.attempt,
        ]),
    ).toEqual([
        [BOOK_OPERATION.Fetch, due!.fetchId, 1],
        [BOOK_OPERATION.Fetch, due!.fetchId, 2],
    ]);
    expect(
        await telemetry.value(BOOK_METRIC.ClaimDelay + "_count", { venue }),
    ).toBe(2);
    expect(
        await telemetry.value(BOOK_METRIC.Duration + "_count", {
            result: BOOK_RESULT.Failed,
        }),
    ).toBe(1);
    expect(read.mock.calls.map((args) => args[0].fetchId)).toEqual([
        due!.fetchId,
        due!.fetchId,
    ]);
    expect(
        db.raw
            .prepare("SELECT status FROM opensea_orderbook_runs")
            .pluck()
            .get(),
    ).toBe(FETCH_STATUS.Completed);
    time += policy.refreshMs;
    const [next] = runs.schedule(chain, venue, time);
    const stale = runs.claim(chain, venue, next!.fetchId, time)!;
    time += policy.fetchTimeoutMs + 1;
    const current = runs.claim(chain, venue, next!.fetchId, time)!;
    runs.finish(stale, time, policy.refreshMs);
    expect(runs.current(current, time)).toBe(true);
    runs.finish(current, time, policy.refreshMs);
});
