-- Nonsecret provenance commits atomically with the desired revision and command.
-- Session revocation denies future acceptance; accepted work may still complete.
CREATE TABLE runtime_accepted_operations (
    operation_id TEXT PRIMARY KEY,
    client_operation_id TEXT NOT NULL,
    principal_id TEXT NOT NULL,
    session_handle TEXT NOT NULL,
    epoch TEXT NOT NULL,
    action TEXT NOT NULL,
    resource TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    accepted_at TEXT NOT NULL,
    result_json TEXT
);

ALTER TABLE trading_job_commands ADD COLUMN accepted_operation_id TEXT
    REFERENCES runtime_accepted_operations(operation_id);
