-- Pollers claim a stage on the original observation. A process restart can reclaim
-- an expired attempt even when the venue has changed or JetStream is unavailable.
ALTER TABLE orderbook_changes ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX orderbook_prepare_due ON orderbook_changes(market_id,retry_at,change_id)
    WHERE settled_at IS NULL AND quarantined_at IS NULL AND present=1 AND terms_json IS NULL;
CREATE INDEX orderbook_settle_due ON orderbook_changes(market_id,retry_at,change_id)
    WHERE settled_at IS NULL AND quarantined_at IS NULL AND (present=0 OR terms_json IS NOT NULL);
CREATE INDEX orderbook_pending_pair ON orderbook_changes(replacement_id)
    WHERE replacement_id IS NOT NULL AND settled_at IS NULL;

-- A newer placement may already have committed under the previous processor.
-- Finish only overwritten price observations with no outstanding group effect.
UPDATE orderbook_changes AS c SET settled_at=unixepoch()*1000,raw_json=NULL,
    terms_json=NULL,last_error=NULL,quarantined_at=NULL,parked=0
WHERE c.settled_at IS NULL AND c.replacement_id IS NULL
  AND EXISTS (SELECT 1 FROM orderbook_placements p WHERE p.market_id=c.market_id
              AND p.native_id=c.native_id AND (p.position,p.change_id)>(c.position,c.change_id))
  AND NOT EXISTS (SELECT 1 FROM orderbook_changes g WHERE g.replacement_id=c.change_id AND g.settled_at IS NULL);

-- Price references are disposable even if their last publication failed. The
-- original price work and any independent stream jobs retain their own custody.
DELETE FROM queue_outbox WHERE disposable=1 AND
    ((queue_name='offchain-orders-raw' AND job_kind='offchain.order.change') OR
     (queue_name IN ('orders-upsert','order-lifecycle-updates') AND job_kind='orders.apply-placement'));
