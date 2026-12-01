-- Once the automatic success receipt is archived, let the next attempt use live stock.
CREATE TRIGGER IF NOT EXISTS inventory_automatic_release_archived_success
AFTER UPDATE OF applied ON inventory_automatic_events
WHEN OLD.applied = 0 AND NEW.applied = 1 AND NEW.archive_key IS NOT NULL
BEGIN
  UPDATE inventory_replenishment_demands
  SET retry_at = max(retry_at, NEW.received_at + 120000)
  WHERE inventory_key IN (
    SELECT r.inventory_key FROM inventory_replenishment_rows r
    WHERE r.job_id = NEW.job_id AND r.result_event = NEW.event_id
      AND r.outcome = 'SUCCEEDED' AND r.active = 1
  );

  UPDATE inventory_replenishment_rows
  SET active = 0
  WHERE job_id = NEW.job_id AND result_event = NEW.event_id
    AND outcome = 'SUCCEEDED' AND active = 1;
END;

-- Respect the same short delay for any recently archived receipt during rollout.
UPDATE inventory_replenishment_demands AS d
SET retry_at = max(d.retry_at, e.received_at + 120000)
FROM inventory_replenishment_rows r
JOIN inventory_automatic_events e ON e.job_id = r.job_id AND e.event_id = r.result_event
WHERE d.inventory_key = r.inventory_key AND r.active = 1 AND r.outcome = 'SUCCEEDED'
  AND e.applied = 1 AND e.archive_key IS NOT NULL
  AND e.received_at + 120000 > unixepoch('now') * 1000;

UPDATE inventory_replenishment_rows AS r
SET active = 0
WHERE r.active = 1 AND r.outcome = 'SUCCEEDED'
  AND EXISTS (
    SELECT 1 FROM inventory_automatic_events e
    WHERE e.job_id = r.job_id AND e.event_id = r.result_event
      AND e.applied = 1 AND e.archive_key IS NOT NULL
  );
