-- A null retry deadline keeps already queued commands immediately eligible.
ALTER TABLE trading_job_commands ADD COLUMN next_retry_at TEXT;
