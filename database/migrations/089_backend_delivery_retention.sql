-- Only delivered copies are disposable. Every surviving delivery state pins
-- the operation receipt, including a rejection kept for investigation.
CREATE INDEX backend_command_completed_at
    ON backend_command_outbox(completed_at) WHERE state = 'completed';
CREATE INDEX backend_command_receipt
    ON backend_command_outbox(accepted_operation_id)
    WHERE accepted_operation_id IS NOT NULL;

-- No backfill. Only new dated IDs can safely expire without allowing replay.
ALTER TABLE runtime_accepted_operations ADD COLUMN replay_until INTEGER;
CREATE INDEX accepted_operation_replay_until
    ON runtime_accepted_operations(replay_until) WHERE replay_until IS NOT NULL;
