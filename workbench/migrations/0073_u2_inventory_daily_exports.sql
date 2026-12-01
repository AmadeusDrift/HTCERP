CREATE TABLE IF NOT EXISTS u2_inventory_daily_exports (
  id TEXT PRIMARY KEY,
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  day TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','running','complete','failed')),
  report_id TEXT,
  report_created_at TEXT,
  UNIQUE(seller,revision,day)
);
