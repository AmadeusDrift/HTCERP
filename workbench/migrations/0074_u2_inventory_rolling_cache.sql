CREATE TABLE IF NOT EXISTS u2_inventory_refresh_runs (
  id TEXT PRIMARY KEY,
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','running','complete','failed')),
  report_id TEXT,
  report_created_at TEXT
);
CREATE INDEX IF NOT EXISTS u2_inventory_refresh_latest ON u2_inventory_refresh_runs(seller,revision,requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS u2_inventory_one_refresh ON u2_inventory_refresh_runs(seller,revision) WHERE state IN ('queued','running');
CREATE TABLE IF NOT EXISTS u2_stock_observation_cache (
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  sku TEXT NOT NULL,
  sellable INTEGER NOT NULL CHECK(sellable>=0),
  source_at INTEGER NOT NULL,
  PRIMARY KEY(seller,revision,sku)
);
