-- Unix seconds. The first complete source horizon survives placement cleanup.
-- Older markets already have a cutoff and can collect new identities immediately.
ALTER TABLE orderbook_markets ADD COLUMN listing_baseline_at INTEGER;
-- Keep the original snapshot occurrence across price changes and withdrawals.
ALTER TABLE orderbook_placements ADD COLUMN listing_posted_at INTEGER;
