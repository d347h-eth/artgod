-- An older worker could release metadata before the last seed batch was durable.
-- Reopen interrupted handoffs at the original anchor while their dependent work
-- is still pending. Completed runs may already have cleaned their task rows.
CREATE TEMP TABLE incomplete_bootstrap_handoffs AS
SELECT e.run_id
FROM bootstrap_run_steps e
JOIN bootstrap_runs r USING (run_id)
JOIN bootstrap_run_steps m ON m.run_id = e.run_id AND m.step_key = 'metadata'
WHERE e.step_key = 'enumeration' AND e.status = 'succeeded'
  AND r.status NOT IN ('completed', 'failed')
  AND e.progress_total > 0
  AND m.status IN ('pending', 'ready', 'running')
  AND NOT EXISTS (
    SELECT 1 FROM bootstrap_run_steps s WHERE s.run_id = e.run_id
      AND s.step_key NOT IN ('anchor', 'enumeration', 'metadata', 'deployment_block')
      AND s.status NOT IN ('pending', 'skipped')
  )
  AND e.progress_total != (
    SELECT count(*) FROM bootstrap_metadata_snapshot_tasks t WHERE t.run_id = e.run_id
  );

UPDATE bootstrap_run_steps
SET status = CASE step_key WHEN 'enumeration' THEN 'ready' ELSE 'pending' END,
    lease_owner = NULL, lease_until = NULL, next_attempt_at = 0,
    progress_completed = 0, progress_total = NULL, result_json = NULL,
    finished_at = NULL, updated_at = CURRENT_TIMESTAMP
WHERE run_id IN (SELECT run_id FROM incomplete_bootstrap_handoffs)
  AND step_key IN ('enumeration', 'metadata');

DROP TABLE incomplete_bootstrap_handoffs;
