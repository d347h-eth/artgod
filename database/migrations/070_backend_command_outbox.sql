-- Backend-owned commands are admitted atomically with desired state and reply.
-- Publications can be retried with the original job id after response loss.
CREATE TABLE backend_command_outbox (
    enqueue_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    command_id TEXT NOT NULL UNIQUE,
    accepted_operation_id TEXT REFERENCES runtime_accepted_operations(operation_id),
    action TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','claimed','completed','rejected')),
    claim_owner TEXT,
    claim_generation INTEGER NOT NULL DEFAULT 0,
    claimed_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
);
CREATE INDEX backend_command_outbox_pending ON backend_command_outbox(state, enqueue_sequence);
