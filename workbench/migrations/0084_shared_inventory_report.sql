CREATE TABLE inventory_shared_reports (
  seller TEXT NOT NULL, revision TEXT NOT NULL, marketplace TEXT NOT NULL,
  requested_at INTEGER NOT NULL, owner TEXT NOT NULL, report_id TEXT,
  PRIMARY KEY (seller,revision,marketplace)
);
ALTER TABLE u2_inventory_refresh_runs ADD COLUMN upstream_requested_at INTEGER;
ALTER TABLE u2_inventory_daily_exports ADD COLUMN upstream_requested_at INTEGER;
