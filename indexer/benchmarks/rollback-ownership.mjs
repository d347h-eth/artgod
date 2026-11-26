import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { RpcRollbackOwnershipSnapshot } from "../src/infra/ownership/rpc-rollback-snapshot.ts";
import { decodeNftTransferLog } from "../src/application/nft-transfers.ts";
import { SqliteStorage } from "../src/infra/storage/sqlite.ts";
import { insertCollection } from "../tests/helpers/ownership-fixture.ts";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import { ERC721_ABSENT_TOKEN_ERROR } from "@artgod/shared/evm/erc721-ownership";
import {
    RPC_RATE_LIMIT_MODE,
    TokenBucketRateLimiter,
} from "@artgod/shared/evm/rpc-resilience";

// Independent process per case, with real SQLite and controlled, disconnected RPC.
const [scope, widthArg, delayArg, rateArg] = process.argv.slice(2);
const width = Number(widthArg),
    delayMs = Number(delayArg),
    rps = Number(rateArg);
if (
    !global.gc ||
    !Number.isSafeInteger(width) ||
    width < 1 ||
    !Number.isSafeInteger(delayMs) ||
    delayMs < 0 ||
    !Number.isSafeInteger(rps) ||
    rps < 0
)
    throw new Error(
        "Use --expose-gc and supply a scope (one, opening, or a token count), positive concurrency, latency in ms, and requests per second (0 for unlimited).",
    );
const captured = JSON.parse(
    readFileSync(
        new URL(
            "../tests/fixtures/111k-warehouse-opening.json",
            import.meta.url,
        ),
    ),
);
const fork = { chainId: 1, ...captured.anchorBlock };
const beforeOwners = new Map();
const touched = new Set();
const zero = "0x" + "0".repeat(40);
for (const log of captured.logs) {
    const [
        {
            decoded: { tokenId, to },
        },
    ] = decodeNftTransferLog(log);
    if (log.blockNumber > fork.number) touched.add(tokenId);
    else if (to.toLowerCase() === zero) beforeOwners.delete(tokenId);
    else beforeOwners.set(tokenId, to.toLowerCase());
}
assert.equal(touched.size, 59);
assert.equal(beforeOwners.size, 272);
const sampleIds = [...touched].slice(0, scope === "one" ? 1 : touched.size);
const fixture = ["one", "opening"].includes(scope);
const count = fixture ? sampleIds.length : Number(scope);
assert(Number.isSafeInteger(count) && count > 0);
const contract = captured.logs[0].address;
const ownerAtFork = (id) =>
    fixture
        ? (beforeOwners.get(id) ?? null)
        : "0x" + (BigInt(id) + 1n).toString(16).padStart(40, "0");
const temporaryRoot = fileURLToPath(new URL("../../tmp/", import.meta.url));
mkdirSync(temporaryRoot, { recursive: true });
const work = mkdtempSync(join(temporaryRoot, "rollback-ownership-"));
setDbPath(join(work, "bench.sqlite"));
await createMigrationRunner().runMigrations();
const collectionId = insertCollection({
    chainId: 1,
    slug: "rollback-probe",
    address: contract,
    anchorBlock: fork.number - 1,
});
// Recreate the affected set through one of the production rollback plan's three sources.
const insert = db.prepare(
    "INSERT INTO erc721_ownership_checkpoints (chain_id,collection_id,contract_address,token_id,owner,block_number,block_hash,block_timestamp) VALUES (1,?,?,?,NULL,?,?,?)",
);
db.writeTransaction(() => {
    for (let i = 0; i < count; i++)
        insert.run(
            collectionId,
            contract,
            fixture ? sampleIds[i] : String(i),
            captured.openingBlock.number,
            captured.openingBlock.hash,
            captured.openingBlock.timestamp,
        );
})();
const storage = new SqliteStorage();
const limiter = new TokenBucketRateLimiter(
    rps
        ? {
              mode: RPC_RATE_LIMIT_MODE.Limited,
              requestsPerSecond: rps,
              burst: rps,
          }
        : { mode: RPC_RATE_LIMIT_MODE.Unlimited },
);
let calls = 0,
    headers = 0,
    waiting = 0,
    active = 0,
    peakActive = 0,
    peakWaiting = 0,
    delayed = 0;
async function simulate() {
    ++waiting;
    peakWaiting = Math.max(peakWaiting, waiting);
    const waited = await limiter.acquire();
    if (waited > 0) ++delayed;
    --waiting;
    ++active;
    peakActive = Math.max(peakActive, active);
    if (delayMs) await delay(delayMs);
    --active;
}
const rpc = {
    async getBlock(number, options) {
        assert.equal(number, fork.number);
        assert.equal(options.fresh, true);
        ++headers;
        await simulate();
        return captured.anchorBlock;
    },
    async readContractAtBlock(input) {
        assert.equal(input.block.chainId, fork.chainId);
        assert.equal(input.block.blockNumber, fork.number);
        assert.equal(input.block.blockHash, fork.hash);
        assert.equal(input.address, contract);
        ++calls;
        await simulate();
        const owner = ownerAtFork(String(input.args[0]));
        if (owner === null)
            throw {
                data: {
                    errorName: ERC721_ABSENT_TOKEN_ERROR.NonexistentToken,
                    args: input.args,
                },
            };
        return owner;
    },
};
function memory() {
    global.gc();
    return process.memoryUsage();
}
const base = memory();
const plan = storage.prepareRollback({
    chainId: 1,
    fromBlock: fork.number + 1,
});
assert.equal(plan.tokens.length, count);
const planned = memory();
const t = performance.now();
const snapshot = await new RpcRollbackOwnershipSnapshot(
    rpc,
    width,
).readSnapshot({ fork, tokens: plan.tokens });
const elapsed = performance.now() - t;
const ready = memory();
assert.equal(calls, count);
assert.equal(headers, 2);
for (const [i, row] of snapshot.owners.entries()) {
    assert.equal(row.tokenId, plan.tokens[i].tokenId);
    assert.equal(row.owner, ownerAtFork(row.tokenId));
}
const t2 = performance.now();
storage.rollbackFromBlock({ plan, snapshot });
const commitMs = performance.now() - t2;
assert.equal(
    db
        .prepare(
            "SELECT count(*) n FROM erc721_ownership_checkpoints WHERE block_hash=?",
        )
        .get(fork.hash).n,
    count,
);
assert.equal(
    db.prepare("SELECT count(*) n FROM nft_balances").get().n,
    snapshot.owners.filter((x) => x.owner !== null).length,
);
const mib = (bytes) => +(bytes / 2 ** 20).toFixed(2);
console.log(
    JSON.stringify({
        work,
        scope,
        count,
        width,
        delayMs,
        rps,
        calls,
        headers,
        peakActive,
        peakWaiting,
        delayed,
        readMs: Math.round(elapsed),
        commitMs: Math.round(commitMs),
        planMiB: mib(planned.heapUsed - base.heapUsed),
        planAndSnapshotMiB: mib(ready.heapUsed - base.heapUsed),
        rssBeforeMiB: mib(base.rss),
        rssReadyMiB: mib(ready.rss),
        processPeakMiB: mib(process.resourceUsage().maxRSS * 1024),
    }),
);
