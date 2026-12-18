import { db } from "@artgod/shared/database";
import type { BetterSqlite3NamedStatement } from "@artgod/shared/database";
import { TRADING_BOT_RUNTIME_HEARTBEAT_INTERVAL_MS } from "@artgod/shared/trading/runtime-state";
import {
    TRADING_BOT_KIND,
    type TradingBotRuntimeState,
} from "@artgod/shared/types";

type BiddingBotRuntimeIdentity = {
    botKind: typeof TRADING_BOT_KIND.Bidding;
    chainId: number;
    walletId: string;
    address: string;
};

type UpsertRuntimeStateParams = BiddingBotRuntimeIdentity & {
    state: TradingBotRuntimeState;
    heartbeatAt: string;
    startedAt: string;
    updatedAt: string;
    lastError: string | null;
};

export class SqliteBiddingBotRuntimeState {
    private readonly upsertRuntimeState: BetterSqlite3NamedStatement<UpsertRuntimeStateParams>;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private readonly startedAt = new Date().toISOString();

    constructor(
        private readonly identity: BiddingBotRuntimeIdentity,
        private readonly heartbeatIntervalMs: number = TRADING_BOT_RUNTIME_HEARTBEAT_INTERVAL_MS,
    ) {
        this.upsertRuntimeState = db.prepare<UpsertRuntimeStateParams>(
            "INSERT INTO trading_bot_runtime_state " +
                "(bot_kind, chain_id, wallet_id, address, state, heartbeat_at, started_at, updated_at, last_error) " +
                "VALUES (@botKind, @chainId, @walletId, @address, @state, @heartbeatAt, @startedAt, @updatedAt, @lastError) " +
                "ON CONFLICT(bot_kind, chain_id, wallet_id) DO UPDATE SET " +
                "address = excluded.address, " +
                "state = excluded.state, " +
                "heartbeat_at = excluded.heartbeat_at, " +
                "started_at = excluded.started_at, " +
                "updated_at = excluded.updated_at, " +
                "last_error = excluded.last_error",
        ) as BetterSqlite3NamedStatement<UpsertRuntimeStateParams>;
    }

    // One instance belongs to one bot process. Its start time survives state changes.
    startHeartbeat(state: TradingBotRuntimeState): void {
        this.stopHeartbeat();
        this.markState(state);
        this.heartbeatTimer = setInterval(
            () => this.markState(state),
            this.heartbeatIntervalMs,
        );
        this.heartbeatTimer.unref?.();
    }

    markState(
        state: TradingBotRuntimeState,
        lastError: string | null = null,
    ): void {
        const now = new Date().toISOString();
        this.upsertRuntimeState.run({
            ...this.identity,
            state,
            heartbeatAt: now,
            startedAt: this.startedAt,
            updatedAt: now,
            lastError,
        });
    }

    // Prevents stale timer writes after the supervised bot is shutting down.
    stopHeartbeat(): void {
        if (!this.heartbeatTimer) {
            return;
        }
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
    }
}
