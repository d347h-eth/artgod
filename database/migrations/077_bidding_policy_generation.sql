-- The canonical digest can be reused across unrelated indexer, acknowledgement
-- and signing-lease writes. Every mutation of a digest input changes the stamp
-- in its own transaction, even when made through a different SQLite connection.
-- A fresh nonce (rather than an increment) prevents a rolled-back stamp from
-- being reused after a savepoint or outer transaction aborts. The chain name
-- and MAX(policy revision) are read directly alongside the stamp.
CREATE TABLE bidding_policy_generation (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    stamp BLOB NOT NULL CHECK (length(stamp) = 16)
);
INSERT INTO bidding_policy_generation VALUES (1, randomblob(16));

-- Ascending keyset scans must stay bounded as archived jobs and settled leases grow.
CREATE INDEX bidding_policy_enabled_jobs ON trading_jobs(chain_id, bot_kind, status, job_id);
CREATE INDEX bidding_unresolved_by_cursor ON bidding_signature_leases(chain_id, lease_id)
    WHERE outcome IN ('active', 'uncertain');
CREATE INDEX bidding_unresolved_by_maker ON bidding_signature_leases(chain_id, maker_address, lease_id)
    WHERE outcome IN ('active', 'uncertain');

CREATE TRIGGER policy_trading_jobs_insert AFTER INSERT ON trading_jobs
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_jobs_update AFTER UPDATE OF job_id, chain_id, bot_kind, status, revision, collection_id, target_kind, token_id ON trading_jobs
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_jobs_delete AFTER DELETE ON trading_jobs
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;

CREATE TRIGGER policy_trading_bidding_job_specs_insert AFTER INSERT ON trading_bidding_job_specs
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_bidding_job_specs_update AFTER UPDATE OF job_id, floor_wei, ceiling_wei, delta_wei, quantity, target_traits_json, competitor_traits_json, competition_preset_version_id ON trading_bidding_job_specs
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_bidding_job_specs_delete AFTER DELETE ON trading_bidding_job_specs
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;

CREATE TRIGGER policy_bidding_job_authorizations_insert AFTER INSERT ON bidding_job_authorizations
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_bidding_job_authorizations_update AFTER UPDATE OF job_id, job_revision, accepted_operation_id, contract_address, opensea_slug ON bidding_job_authorizations
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_bidding_job_authorizations_delete AFTER DELETE ON bidding_job_authorizations
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;

CREATE TRIGGER policy_trading_bidding_competition_preset_versions_insert AFTER INSERT ON trading_bidding_competition_preset_versions
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_bidding_competition_preset_versions_update AFTER UPDATE OF version_id, preset_id, revision, target_traits_json, extra_traits_json ON trading_bidding_competition_preset_versions
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_bidding_competition_preset_versions_delete AFTER DELETE ON trading_bidding_competition_preset_versions
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;

CREATE TRIGGER policy_trading_bidding_competition_presets_insert AFTER INSERT ON trading_bidding_competition_presets
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_bidding_competition_presets_update AFTER UPDATE OF preset_id, chain_id, collection_id ON trading_bidding_competition_presets
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_trading_bidding_competition_presets_delete AFTER DELETE ON trading_bidding_competition_presets
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;

CREATE TRIGGER policy_collections_insert AFTER INSERT ON collections
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_collections_update AFTER UPDATE OF collection_id, chain_id, address, opensea_slug, slug, token_scope_kind, scope_start_token_id, scope_total_supply ON collections
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_collections_delete AFTER DELETE ON collections
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;

CREATE TRIGGER policy_collection_scope_tokens_insert AFTER INSERT ON collection_scope_tokens
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_collection_scope_tokens_update AFTER UPDATE OF chain_id, collection_id ON collection_scope_tokens
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
CREATE TRIGGER policy_collection_scope_tokens_delete AFTER DELETE ON collection_scope_tokens
BEGIN UPDATE bidding_policy_generation SET stamp = randomblob(16); END;
