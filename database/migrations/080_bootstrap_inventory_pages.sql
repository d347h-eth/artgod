-- One cursor per unfinished anchored enumeration. Task rows hold the committed
-- present subset; log-discovery candidates can also include burned tokens.
CREATE TABLE bootstrap_enumeration_checkpoints (
    run_id INTEGER PRIMARY KEY REFERENCES bootstrap_runs(run_id) ON DELETE CASCADE,
    chain_id INTEGER NOT NULL,
    collection_id INTEGER NOT NULL,
    contract_address TEXT NOT NULL,
    anchor_block INTEGER NOT NULL,
    anchor_hash TEXT NOT NULL,
    anchor_timestamp INTEGER NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    total INTEGER,
    present INTEGER NOT NULL DEFAULT 0,
    first_token_id TEXT,
    next_block INTEGER,
    after_token_id TEXT,
    revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE bootstrap_enumeration_candidates (
    run_id INTEGER NOT NULL REFERENCES bootstrap_enumeration_checkpoints(run_id) ON DELETE CASCADE,
    token_id TEXT NOT NULL,
    PRIMARY KEY (run_id, token_id)
) WITHOUT ROWID;
-- Canonical uint256 decimal strings sort numerically by length, then by bytes.
CREATE INDEX bootstrap_enumeration_candidates_numeric
    ON bootstrap_enumeration_candidates(run_id, length(token_id), token_id);

ALTER TABLE bootstrap_ownership_snapshot_tasks ADD COLUMN anchor_owner TEXT
    CHECK (anchor_owner IS NULL OR anchor_owner = lower(anchor_owner));
