-- Pause automatic replenishment for this product in the US seller account.
CREATE TRIGGER IF NOT EXISTS inventory_automatic_pause_huc_fggxhk_jit_candidate
BEFORE INSERT ON inventory_automatic_candidates
WHEN NEW.inventory_key LIKE '["A39SUWL7QNLD9M","ATVPDKIKX0DER",%'
  AND (upper(json_extract(NEW.inventory_key, '$[5]')) = 'HUC.FGGXHK-JIT'
       OR upper(json_extract(NEW.inventory_key, '$[5]')) GLOB 'HUC.FGGXHK-JIT-*')
BEGIN
  SELECT RAISE(IGNORE);
END;

-- A claimed batch may already be undergoing preflight when the pause takes effect.
CREATE TRIGGER IF NOT EXISTS inventory_automatic_pause_huc_fggxhk_jit_permit
BEFORE UPDATE OF state ON inventory_replenishment_jobs
WHEN OLD.state = 'CLAIMED' AND NEW.state = 'SUBMITTING'
  AND EXISTS (
    SELECT 1
    FROM inventory_automatic_jobs a
    JOIN inventory_replenishment_rows r ON r.job_id = a.job_id
    WHERE a.job_id = NEW.id AND a.seller = 'A39SUWL7QNLD9M'
      AND r.outcome = 'PENDING' AND r.active = 1
      AND r.inventory_key LIKE '["A39SUWL7QNLD9M","ATVPDKIKX0DER",%'
      AND (upper(json_extract(r.inventory_key, '$[5]')) = 'HUC.FGGXHK-JIT'
           OR upper(json_extract(r.inventory_key, '$[5]')) GLOB 'HUC.FGGXHK-JIT-*')
  )
BEGIN
  SELECT RAISE(IGNORE);
END;

DELETE FROM inventory_automatic_candidates
WHERE inventory_key LIKE '["A39SUWL7QNLD9M","ATVPDKIKX0DER",%'
  AND (upper(json_extract(inventory_key, '$[5]')) = 'HUC.FGGXHK-JIT'
       OR upper(json_extract(inventory_key, '$[5]')) GLOB 'HUC.FGGXHK-JIT-*');

-- Let normal queue recovery release unsubmitted rows so other products can be claimed again.
UPDATE inventory_replenishment_jobs
SET state = 'EXPIRED'
WHERE state = 'CLAIMED' AND submitted_at IS NULL
  AND EXISTS (
    SELECT 1
    FROM inventory_automatic_jobs a
    JOIN inventory_replenishment_rows r ON r.job_id = a.job_id
    WHERE a.job_id = inventory_replenishment_jobs.id AND a.seller = 'A39SUWL7QNLD9M'
      AND r.outcome = 'PENDING' AND r.active = 1
      AND r.inventory_key LIKE '["A39SUWL7QNLD9M","ATVPDKIKX0DER",%'
      AND (upper(json_extract(r.inventory_key, '$[5]')) = 'HUC.FGGXHK-JIT'
           OR upper(json_extract(r.inventory_key, '$[5]')) GLOB 'HUC.FGGXHK-JIT-*')
  );
