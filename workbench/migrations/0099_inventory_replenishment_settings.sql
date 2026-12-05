ALTER TABLE inventory_automatic_settings ADD COLUMN sales_window_days INTEGER NOT NULL DEFAULT 3
  CHECK(sales_window_days BETWEEN 1 AND 30);
ALTER TABLE inventory_automatic_settings ADD COLUMN sales_bands_json TEXT NOT NULL
  DEFAULT '[{"min":1,"max":4,"target":5},{"min":6,"max":10,"target":10},{"min":11,"max":null,"target":15}]'
  CHECK(json_valid(sales_bands_json) AND json_type(sales_bands_json)='array');
ALTER TABLE inventory_automatic_settings ADD COLUMN sales_rules_revision INTEGER NOT NULL DEFAULT 1;

-- Existing permits can be reconciled. The next patrol plans with the new rules.
UPDATE inventory_automatic_settings
SET rolling_sales_enabled=1,
    activated_after=CASE WHEN enabled=1
      THEN MAX(COALESCE(activated_after,0),CAST(unixepoch('now','subsec')*1000 AS INTEGER))
      ELSE activated_after END;
DELETE FROM inventory_rolling_sales_cache;

CREATE TABLE inventory_replenishment_blocked_skus (
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  sku TEXT NOT NULL,
  include_variants INTEGER NOT NULL DEFAULT 0 CHECK(include_variants IN(0,1)),
  PRIMARY KEY(seller,marketplace,sku)
) WITHOUT ROWID;

CREATE VIEW inventory_blocked_replenishment_keys AS
SELECT d.inventory_key
FROM inventory_replenishment_demands d
JOIN inventory_replenishment_blocked_skus b
  ON b.seller=json_extract(d.inventory_key,'$[0]') AND b.marketplace=json_extract(d.inventory_key,'$[1]')
  AND (b.sku=json_extract(d.inventory_key,'$[5]') OR (
    b.include_variants=1 AND (b.sku=upper(json_extract(d.inventory_key,'$[5]'))
      OR b.sku||'-'=substr(upper(json_extract(d.inventory_key,'$[5]')),1,length(b.sku)+1))
  ));

CREATE TRIGGER inventory_blocked_replenishment_candidate
BEFORE INSERT ON inventory_automatic_candidates
WHEN EXISTS(SELECT 1 FROM inventory_blocked_replenishment_keys b WHERE b.inventory_key=NEW.inventory_key)
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER inventory_blocked_replenishment_permit
BEFORE UPDATE OF state ON inventory_replenishment_jobs
WHEN OLD.state='CLAIMED' AND NEW.state='SUBMITTING' AND EXISTS(
  SELECT 1 FROM inventory_automatic_jobs a JOIN inventory_replenishment_rows r ON r.job_id=a.job_id
  JOIN inventory_blocked_replenishment_keys b ON b.inventory_key=r.inventory_key
  WHERE a.job_id=NEW.id AND r.outcome='PENDING' AND r.active=1
)
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER inventory_blocked_replenishment_applied
AFTER INSERT ON inventory_replenishment_blocked_skus
BEGIN
  DELETE FROM inventory_automatic_candidates
  WHERE inventory_key=json_array(NEW.seller,NEW.marketplace,'A1C5','Default','GOOD',NEW.sku)
     OR (NEW.include_variants=1 AND inventory_key IN (SELECT inventory_key FROM inventory_blocked_replenishment_keys));

  UPDATE inventory_replenishment_jobs SET state='EXPIRED'
  WHERE state='CLAIMED' AND submitted_at IS NULL AND id IN (
    SELECT a.job_id FROM inventory_automatic_jobs a JOIN inventory_replenishment_rows r ON r.job_id=a.job_id
    JOIN inventory_blocked_replenishment_keys b ON b.inventory_key=r.inventory_key
    WHERE a.seller=NEW.seller AND r.outcome='PENDING' AND r.active=1
  );
  UPDATE inventory_replenishment_rows SET outcome='EXPIRED',active=0
  WHERE outcome='PENDING' AND active=1 AND EXISTS (
    SELECT 1 FROM inventory_replenishment_jobs j JOIN inventory_automatic_jobs a ON a.job_id=j.id
    WHERE j.id=inventory_replenishment_rows.job_id AND j.state='EXPIRED' AND j.submitted_at IS NULL AND a.seller=NEW.seller
  );
END;

-- The previously installed pauses become editable entries and retain their original variant scope.
DROP TRIGGER IF EXISTS inventory_automatic_pause_hujm_xxysk001_candidate;
DROP TRIGGER IF EXISTS inventory_automatic_pause_hujm_xxysk001_permit;
DROP TRIGGER IF EXISTS inventory_automatic_pause_huc_fggxhk_jit_candidate;
DROP TRIGGER IF EXISTS inventory_automatic_pause_huc_fggxhk_jit_permit;
INSERT INTO inventory_replenishment_blocked_skus(seller,marketplace,sku,include_variants) VALUES
  ('A39SUWL7QNLD9M','ATVPDKIKX0DER','HUJM.XXYSK001',1),
  ('A39SUWL7QNLD9M','ATVPDKIKX0DER','HUC.FGGXHK-JIT',1);
