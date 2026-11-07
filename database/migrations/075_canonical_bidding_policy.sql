-- Legacy rows are intentionally unadmitted until an authorized Userland mutation.
CREATE TABLE bidding_policy_revisions (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    accepted_operation_id TEXT NOT NULL UNIQUE REFERENCES runtime_accepted_operations(operation_id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE bidding_job_authorizations (
    job_id TEXT NOT NULL REFERENCES trading_jobs(job_id),
    job_revision INTEGER NOT NULL,
    policy_revision INTEGER NOT NULL REFERENCES bidding_policy_revisions(revision),
    accepted_operation_id TEXT NOT NULL REFERENCES runtime_accepted_operations(operation_id),
    contract_address TEXT NOT NULL,
    opensea_slug TEXT NOT NULL,
    PRIMARY KEY (job_id, job_revision)
);

-- A lease spans final signing through marketplace submission. Uncertainty never expires.
CREATE TABLE bidding_signature_leases (
    lease_id TEXT PRIMARY KEY,
    epoch TEXT NOT NULL,
    job_id TEXT NOT NULL,
    job_revision INTEGER NOT NULL,
    policy_revision INTEGER NOT NULL REFERENCES bidding_policy_revisions(revision),
    order_digest TEXT NOT NULL,
    content_digest TEXT NOT NULL,
    chain_id INTEGER NOT NULL,
    maker_address TEXT NOT NULL,
    order_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    reconciliation_evidence_json TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('active', 'submitted', 'rejected-before-sign', 'uncertain', 'expired', 'cancelled', 'filled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TEXT,
    FOREIGN KEY (job_id, job_revision) REFERENCES bidding_job_authorizations(job_id, job_revision)
);
CREATE INDEX bidding_signature_unresolved ON bidding_signature_leases(outcome, job_id, policy_revision);

CREATE TABLE bidding_policy_runtime_ack (
    epoch TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    effective_revision INTEGER,
    content_digest TEXT NOT NULL,
    acknowledged_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
