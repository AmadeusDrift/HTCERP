ALTER TABLE inventory_automatic_settings ADD COLUMN rolling_sales_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (rolling_sales_enabled IN (0,1));
ALTER TABLE inventory_automatic_jobs ADD COLUMN rolling_sales_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (rolling_sales_enabled IN (0,1));

CREATE TABLE inventory_rolling_sales_cache (
  seller TEXT NOT NULL,
  connection_revision TEXT NOT NULL,
  window_end INTEGER NOT NULL,
  orders_through TEXT,
  targets_json TEXT NOT NULL CHECK (json_valid(targets_json) AND json_type(targets_json) = 'object'),
  PRIMARY KEY (seller,connection_revision)
) WITHOUT ROWID;

-- A job using an earlier policy can finish receiving a receipt, but cannot obtain an upload permit.
CREATE TRIGGER inventory_automatic_rolling_sales_permit
BEFORE UPDATE OF state ON inventory_replenishment_jobs
WHEN OLD.state = 'CLAIMED' AND NEW.state = 'SUBMITTING'
  AND EXISTS (
    SELECT 1 FROM inventory_automatic_jobs a
    JOIN inventory_automatic_settings s ON s.singleton = 1
    WHERE a.job_id = NEW.id AND a.rolling_sales_enabled <> s.rolling_sales_enabled
  )
BEGIN
  SELECT RAISE(IGNORE);
END;
