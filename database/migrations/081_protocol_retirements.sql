-- A protocol cancellation can precede any locally identifiable NFT collection.
-- Keep it once in the existing retirement owner, with the same expiry and reorg cleanup.
CREATE TABLE upgraded_order_retirements (
    chain_id INTEGER NOT NULL,collection_id INTEGER REFERENCES collections(collection_id) ON DELETE CASCADE,
    order_id TEXT NOT NULL,valid_until INTEGER,expires_at INTEGER NOT NULL,block_number INTEGER,
    retired_at INTEGER NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(chain_id,order_id)
);
INSERT INTO upgraded_order_retirements SELECT chain_id,collection_id,order_id,valid_until,expires_at,block_number,retired_at,reason FROM market_order_retirements;
DROP TABLE market_order_retirements;
ALTER TABLE upgraded_order_retirements RENAME TO market_order_retirements;
CREATE INDEX market_order_retirements_expiry_idx ON market_order_retirements(expires_at);
CREATE INDEX market_order_retirements_collection_idx ON market_order_retirements(chain_id,collection_id);
CREATE INDEX orderbook_filled_execution ON fills(chain_id,collection_id,order_id) WHERE order_id IS NOT NULL;
