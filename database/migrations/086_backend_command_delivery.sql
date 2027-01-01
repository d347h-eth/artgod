-- Previously queued work is immediately eligible. Derive ordering from the
-- existing envelope, including chain-wide backfills with no collection ID.
ALTER TABLE backend_command_outbox ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE backend_command_outbox ADD COLUMN delivery_scope TEXT GENERATED ALWAYS AS (
    CASE WHEN json_valid(payload_json) THEN
        json_extract(payload_json, '$.chainId') || ':' ||
        COALESCE(json_extract(payload_json, '$.collectionId'), '*')
    END
) VIRTUAL;
CREATE INDEX backend_command_outbox_scope ON backend_command_outbox(delivery_scope, enqueue_sequence)
    WHERE state IN ('pending','claimed');
-- A retry only owns the detached directory after the first successful move.
ALTER TABLE backend_command_outbox ADD COLUMN cache_detached INTEGER NOT NULL DEFAULT 0;
