import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { db, setDbPath } from "../../../shared/database/db.ts";
import { MigrationRunner } from "../../../shared/database/migrations.ts";
import { createArtifactRunDirectory } from "../artifacts.mjs";
import { observeObligations, assertObligations } from "./obligations.mjs";
import { observeMarkets, marketWorkDrained } from "./market-state.mjs";

test("each durable queue, archive, cleanup error and orphan placement remains visible in an isolated migrated database", async (t) => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const run = await createArtifactRunDirectory(
        path.join(root, "tmp/simulation-obligation-tests"),
        "debt-",
    );
    setDbPath(path.join(run, "fixture.sqlite"));
    await new MigrationRunner(
        path.join(root, "database/migrations"),
    ).runMigrations();
    t.after(() => db.raw.close());
    const observe = () => observeObligations(db.raw);
    const clean = observe();
    assertObligations({ obligations: clean }, false);
    for (const name of Object.keys(clean.debt)) {
        const copy = structuredClone(clean);
        copy.debt[name] = 1;
        assert.throws(
            () => assertObligations({ obligations: copy }, false),
            undefined,
            name,
        );
    }
    for (const [name, row] of [
        ["retirements", { block_number: 104 }],
        ["artifacts", { token_id: "3" }],
        ["generations", { cleanup_pending: 1 }],
        ["members", { classification_error: "retry", retry_at: 10 }],
    ]) {
        const copy = structuredClone(clean);
        copy[name].push(row);
        assert.throws(() => assertObligations({ obligations: copy }, false));
    }
    const markets = () => observeMarkets(db.raw, 1, 2);
    assert.ok(marketWorkDrained(markets()));
    // Deliberate malformed rows in a disposable fixture expose accidental
    // parent joins, including receipts for a position no longer current.
    db.raw.pragma("foreign_keys = OFF");
    db.raw
        .exec(`INSERT INTO orderbook_changes(market_id,native_id,position,present,fingerprint,confirmed_at,observed_at,delivered_at,raw_json)
        VALUES (999,'orphan',1,1,'bad',1,1,1,'{}');
        INSERT INTO orderbook_placements(market_id,collection_id,native_id,position,present,fingerprint,confirmed_at,observed_at)
        VALUES(999,999,'orphan',2,1,'bad',2,2);`);
    assert.equal(marketWorkDrained(markets()), false);
    assert.equal(markets().placements[0].collection_id, 999);
    db.raw.exec("UPDATE orderbook_changes SET settled_at=10");
    assert.equal(markets().dirtyReceipts.length, 1);
});
