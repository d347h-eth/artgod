-- Local collection identity fences every asynchronous handoff, including a re-bootstrap.
CREATE TABLE orderbook_markets (
    market_id INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL REFERENCES collections(collection_id) ON DELETE CASCADE,
    chain_id INTEGER NOT NULL, venue TEXT NOT NULL, slug TEXT NOT NULL, contract TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0, cutoff INTEGER NOT NULL DEFAULT 0,
    confirmed_at INTEGER NOT NULL DEFAULT 0, next_fetch_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE(collection_id, venue, slug, contract)
);
CREATE INDEX orderbook_markets_due ON orderbook_markets(chain_id,venue,next_fetch_at);
ALTER TABLE opensea_orderbook_runs ADD COLUMN market_id INTEGER REFERENCES orderbook_markets(market_id) ON DELETE CASCADE;
ALTER TABLE opensea_orderbook_runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE opensea_orderbook_runs ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX orderbook_unfinished_fetch ON opensea_orderbook_runs(market_id) WHERE status IN ('pending','running');
CREATE INDEX orderbook_fetch_due ON opensea_orderbook_runs(market_id,status,retry_at);
CREATE TABLE orderbook_placements (
    market_id INTEGER NOT NULL REFERENCES orderbook_markets ON DELETE CASCADE,
    collection_id INTEGER NOT NULL, native_id TEXT NOT NULL, position INTEGER NOT NULL, present INTEGER NOT NULL,
    fingerprint TEXT NOT NULL, confirmed_at INTEGER NOT NULL, change_id INTEGER,
    order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
    seller_target TEXT, price TEXT,
    target_token TEXT GENERATED ALWAYS AS (json_extract(seller_target,'$[1]')) VIRTUAL,
    target_seller TEXT GENERATED ALWAYS AS (json_extract(seller_target,'$[0]')) VIRTUAL,
    price_norm TEXT GENERATED ALWAYS AS (CASE WHEN ltrim(price,'0')='' THEN '0' ELSE ltrim(price,'0') END) VIRTUAL,
    restricted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(market_id,native_id)
);
CREATE INDEX orderbook_placements_execution ON orderbook_placements(order_id, present);
DROP INDEX IF EXISTS orders_current_token_ask_idx;
DROP INDEX IF EXISTS orders_current_seller_ask_idx;
CREATE INDEX orderbook_current_token_ask_idx ON orderbook_placements(collection_id,target_token,length(price_norm),price_norm,market_id,native_id) WHERE present=1 AND price IS NOT NULL;
CREATE INDEX orderbook_current_seller_ask_idx ON orderbook_placements(collection_id,target_token,target_seller,length(price_norm),price_norm,market_id,native_id) WHERE present=1 AND price IS NOT NULL;
CREATE TABLE orderbook_changes (
    change_id INTEGER PRIMARY KEY AUTOINCREMENT,
    market_id INTEGER NOT NULL REFERENCES orderbook_markets ON DELETE CASCADE,
    native_id TEXT NOT NULL, position INTEGER NOT NULL, present INTEGER NOT NULL,
    fingerprint TEXT NOT NULL, observed_at INTEGER NOT NULL, confirmed_at INTEGER NOT NULL,
    seller_target TEXT, raw_json TEXT, terms_json TEXT, replacement_id INTEGER,
    generation INTEGER NOT NULL DEFAULT 1, delivered_at INTEGER NOT NULL,
    settled_at INTEGER, quarantined_at INTEGER
);
CREATE INDEX orderbook_outstanding ON orderbook_changes(market_id,native_id,position DESC) WHERE settled_at IS NULL;
CREATE INDEX orderbook_pending_age ON orderbook_changes(market_id,observed_at) WHERE settled_at IS NULL;
CREATE INDEX orderbook_receipts_age ON orderbook_changes(settled_at,change_id) WHERE settled_at IS NOT NULL;
CREATE INDEX orderbook_receipts_market ON orderbook_changes(market_id,settled_at,change_id) WHERE settled_at IS NOT NULL;
ALTER TABLE queue_outbox ADD COLUMN disposable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN execution_hash TEXT;
CREATE UNIQUE INDEX orders_verified_execution ON orders(chain_id,collection_id,protocol_address,execution_hash) WHERE execution_hash IS NOT NULL;

-- Adopt canonical prices as applied placements on ordinary upgrades. Pending inline
-- messages still enter through their original handlers and collection admission.
INSERT INTO orderbook_markets(collection_id,chain_id,venue,slug,contract)
SELECT DISTINCT c.collection_id,c.chain_id,'opensea',COALESCE(c.opensea_slug,c.slug),lower(c.address)
FROM collections c JOIN orders o USING(collection_id,chain_id) WHERE o.source='opensea';
INSERT INTO orderbook_placements(market_id,collection_id,native_id,position,present,fingerprint,confirmed_at,order_id,price,seller_target)
SELECT m.market_id,m.collection_id,o.id,0,o.source_status='active','',o.observed_at*1000,o.id,o.price,CASE WHEN o.side='sell' THEN json_array(o.maker,o.token_id) END
FROM orders o JOIN orderbook_markets m USING(collection_id,chain_id) WHERE o.source='opensea';

CREATE VIEW orderbook_routes AS SELECT p.rowid AS route_id,o.id,m.chain_id,p.collection_id,
    m.venue,CASE WHEN m.venue='opensea' THEN bound.opensea_slug ELSE m.slug END AS slug,m.contract,p.market_id,p.collection_id AS route_collection_id,p.target_token,p.target_seller,p.price_norm,p.native_id,p.price,p.restricted,
    MAX(p.confirmed_at,CASE WHEN p.position<=m.cutoff THEN m.confirmed_at ELSE 0 END) AS confirmed_at,
    o.maker,o.taker,o.token_id,o.side,o.source_scope_kind,o.source_encoded_token_ids,o.source_schema_json,
    o.source_criteria_root,o.currency,o.quantity,o.valid_from,o.valid_until,o.source_status,o.fillability_status,
    o.protocol_address,o.seaport_data_json,o.created_at,o.updated_at
FROM orderbook_placements p CROSS JOIN orderbook_markets m USING(market_id)
CROSS JOIN orders o ON o.id=p.order_id AND o.collection_id=m.collection_id AND o.chain_id=m.chain_id
CROSS JOIN collections bound ON bound.collection_id=m.collection_id AND bound.chain_id=m.chain_id
    AND lower(bound.address)=m.contract AND (m.venue<>'opensea' OR m.slug=COALESCE(bound.opensea_slug,bound.slug))
WHERE p.present=1 AND p.price IS NOT NULL;
