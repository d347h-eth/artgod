-- Additive columns for OpenSea orderbook compliance (5m onchain-cancel routing & durable policy deferrals).
ALTER TABLE trading_bidding_order_cancellations
    ADD COLUMN cancel_origin TEXT NOT NULL DEFAULT 'explicit_command'
        CHECK (cancel_origin IN ('explicit_command', 'strategy'));

ALTER TABLE trading_bidding_order_cancellations
    ADD COLUMN cancellation_method TEXT
        CHECK (
            cancellation_method IS NULL
            OR cancellation_method IN ('offchain', 'onchain')
        );

ALTER TABLE trading_bidding_order_cancellations
    ADD COLUMN onchain_tx_hash TEXT;

ALTER TABLE trading_bidding_order_cancellations
    ADD COLUMN next_retry_at TEXT;

CREATE INDEX IF NOT EXISTS idx_trading_bidding_order_cancellations_next_retry
    ON trading_bidding_order_cancellations (chain_id, next_retry_at)
    WHERE completed_at IS NULL;

ALTER TABLE trading_bidding_job_runtime_state
    ADD COLUMN policy_deferral_reason TEXT
        CHECK (
            policy_deferral_reason IS NULL
            OR policy_deferral_reason IN (
                'repost_cooldown',
                'rate_limited',
                'credits_exhausted',
                'max_active_orders'
            )
        );

ALTER TABLE trading_bidding_job_runtime_state
    ADD COLUMN policy_deferral_until TEXT;

ALTER TABLE trading_bidding_job_runtime_state
    ADD COLUMN policy_deferral_blocked_price_wei TEXT;
