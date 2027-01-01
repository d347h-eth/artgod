import { strict as assert } from "node:assert";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "vitest";
import { db, setDbPath } from "@artgod/shared/database";
import { createMigrationRunner } from "@artgod/shared/migrations";
import {
    TRADING_BOT_KIND,
    TRADING_BOT_RUNTIME_STATE,
} from "@artgod/shared/types";
import { SqliteBiddingBotRuntimeState } from "./sqlite-bidding-bot-runtime-state.js";

async function createTempDbPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "artgod-bidding-runtime-state-"));
    return join(dir, "main.sqlite");
}

describe("SqliteBiddingBotRuntimeState", () => {
    beforeEach(async () => {
        setDbPath(await createTempDbPath());
        const migrationRunner = createMigrationRunner();
        await migrationRunner.runMigrations();
    });

    it("records the lifecycle heartbeat without a collection catalog", () => {
        const identity = runtimeIdentity();
        const state = new SqliteBiddingBotRuntimeState(identity, 60_000);

        state.startHeartbeat(TRADING_BOT_RUNTIME_STATE.Bootstrapping);
        const starting = selectRuntimeRow(identity);
        assert.equal(starting?.state, TRADING_BOT_RUNTIME_STATE.Bootstrapping);
        state.startHeartbeat(TRADING_BOT_RUNTIME_STATE.Running);
        assert.equal(
            selectRuntimeRow(identity)?.state,
            TRADING_BOT_RUNTIME_STATE.Running,
        );
        state.stopHeartbeat();
        state.markState(TRADING_BOT_RUNTIME_STATE.Stopped);

        const runtimeRow = selectRuntimeRow(identity);
        assert.ok(runtimeRow);
        assert.equal(runtimeRow.state, TRADING_BOT_RUNTIME_STATE.Stopped);
        assert.ok(Number.isFinite(Date.parse(runtimeRow.started_at)));
        assert.equal(runtimeRow.started_at, starting.started_at);
    });
});

function runtimeIdentity() {
    return {
        botKind: TRADING_BOT_KIND.Bidding,
        chainId: 1,
        walletId: "wallet-1",
        address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    } as const;
}

function selectRuntimeRow(identity: ReturnType<typeof runtimeIdentity>) {
    return db
        .prepare<
            [string, number, string]
        >("SELECT state, started_at " + "FROM trading_bot_runtime_state " + "WHERE bot_kind = ? AND chain_id = ? AND wallet_id = ?")
        .get(identity.botKind, identity.chainId, identity.walletId) as
        | {
              state: string;
              started_at: string;
          }
        | undefined;
}
