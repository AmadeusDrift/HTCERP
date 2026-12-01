CREATE INDEX inventory_replenishment_pending_jobs
  ON inventory_replenishment_rows(outcome,job_id) WHERE outcome='PENDING';
