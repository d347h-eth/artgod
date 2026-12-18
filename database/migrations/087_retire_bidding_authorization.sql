-- Retire the per-process collection projection. The bot heartbeat remains.
DROP TABLE IF EXISTS trading_bidding_runtime_authorized_collections;
DROP INDEX IF EXISTS trading_bot_runtime_state_session_idx;
ALTER TABLE trading_bot_runtime_state DROP COLUMN runtime_session_id;

-- An intermediate desktop build also materialized a schedule digest, history
-- and order admission records. Detach its triggers before dropping the tables.
DROP TRIGGER IF EXISTS policy_trading_jobs_insert;
DROP TRIGGER IF EXISTS policy_trading_jobs_update;
DROP TRIGGER IF EXISTS policy_trading_jobs_delete;
DROP TRIGGER IF EXISTS policy_trading_bidding_job_specs_insert;
DROP TRIGGER IF EXISTS policy_trading_bidding_job_specs_update;
DROP TRIGGER IF EXISTS policy_trading_bidding_job_specs_delete;
DROP TRIGGER IF EXISTS policy_bidding_job_authorizations_insert;
DROP TRIGGER IF EXISTS policy_bidding_job_authorizations_update;
DROP TRIGGER IF EXISTS policy_bidding_job_authorizations_delete;
DROP TRIGGER IF EXISTS policy_trading_bidding_competition_preset_versions_insert;
DROP TRIGGER IF EXISTS policy_trading_bidding_competition_preset_versions_update;
DROP TRIGGER IF EXISTS policy_trading_bidding_competition_preset_versions_delete;
DROP TRIGGER IF EXISTS policy_trading_bidding_competition_presets_insert;
DROP TRIGGER IF EXISTS policy_trading_bidding_competition_presets_update;
DROP TRIGGER IF EXISTS policy_trading_bidding_competition_presets_delete;
DROP TRIGGER IF EXISTS policy_collections_insert;
DROP TRIGGER IF EXISTS policy_collections_update;
DROP TRIGGER IF EXISTS policy_collections_delete;
DROP TRIGGER IF EXISTS policy_collection_scope_tokens_insert;
DROP TRIGGER IF EXISTS policy_collection_scope_tokens_update;
DROP TRIGGER IF EXISTS policy_collection_scope_tokens_delete;
DROP INDEX IF EXISTS bidding_policy_enabled_jobs;
DROP TABLE IF EXISTS bidding_signature_leases;
DROP TABLE IF EXISTS bidding_job_authorizations;
DROP TABLE IF EXISTS bidding_policy_runtime_ack;
DROP TABLE IF EXISTS bidding_policy_revisions;
DROP TABLE IF EXISTS bidding_policy_generation;

-- Request replay stays in runtime_accepted_operations. A queued job command
-- needs only its original job revision, including after a wallet restart.
ALTER TABLE trading_job_commands DROP COLUMN accepted_operation_id;
