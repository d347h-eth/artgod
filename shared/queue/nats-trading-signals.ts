/** Wake-ups are hints; the durable command outbox remains authoritative. */
export const NATS_TRADING_SIGNAL_MAX_AGE_NANOS = 24 * 60 * 60 * 1_000_000_000;
export const NATS_BIDDING_SIGNAL_CONSUMER =
    "trading-bidding-bot-command-signals";
// Command reconciliation is serialized. Never prefetch a backlog of hints.
export const NATS_BIDDING_SIGNAL_MAX_ACK_PENDING = 1;
