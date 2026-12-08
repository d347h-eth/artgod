ALTER TABLE orderbook_changes ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orderbook_changes ADD COLUMN parked INTEGER NOT NULL DEFAULT 0;
-- Exact broker bytes for a delivery whose report cannot fit on the failure queue.
-- Ordinary references and inline reports continue through the existing generic outbox.
CREATE TABLE queue_failure_archives (
    archive_id INTEGER PRIMARY KEY AUTOINCREMENT, chain_id INTEGER NOT NULL, stream_id TEXT NOT NULL, sequence INTEGER NOT NULL,
    digest TEXT NOT NULL, original_bytes BLOB NOT NULL, failed_at INTEGER NOT NULL,
    collection_id INTEGER REFERENCES collections(collection_id) ON DELETE CASCADE,
    UNIQUE(stream_id,sequence)
);
CREATE INDEX queue_failure_archive_age ON queue_failure_archives(failed_at);
CREATE INDEX queue_failure_archive_collection ON queue_failure_archives(collection_id);

ALTER TABLE orderbook_placements ADD COLUMN observed_at INTEGER NOT NULL DEFAULT 0;
UPDATE orderbook_placements SET observed_at=confirmed_at;

DROP INDEX orderbook_outstanding;
CREATE INDEX orderbook_outstanding ON orderbook_changes(market_id,native_id,position DESC,change_id DESC) WHERE settled_at IS NULL;

CREATE INDEX orderbook_absent_age ON orderbook_placements(market_id,observed_at) WHERE present=0;

ALTER TABLE orderbook_markets ADD COLUMN reset_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX orderbook_replacement_sellers ON orderbook_placements(market_id,seller_target) WHERE present=1;
CREATE INDEX orderbook_pending_sellers ON orderbook_changes(market_id,seller_target) WHERE present=1 AND settled_at IS NULL;

ALTER TABLE orderbook_changes ADD COLUMN material_position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orderbook_placements ADD COLUMN material_position INTEGER NOT NULL DEFAULT 0;

ALTER TABLE orderbook_markets ADD COLUMN successful_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orderbook_markets ADD COLUMN refresh_ms INTEGER NOT NULL DEFAULT 900000;

ALTER TABLE orderbook_markets ADD COLUMN polled_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX orderbook_pending_withdrawals ON orderbook_changes(market_id,position,native_id) WHERE settled_at IS NULL AND present=0;

ALTER TABLE orderbook_changes ADD COLUMN last_error TEXT;
