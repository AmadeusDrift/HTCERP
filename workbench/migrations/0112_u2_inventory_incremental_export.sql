ALTER TABLE u2_inventory_refresh_runs ADD COLUMN finished_at TEXT;
ALTER TABLE u2_inventory_daily_exports ADD COLUMN finished_at TEXT;

CREATE TABLE IF NOT EXISTS u2_inventory_export_deltas (
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  sku TEXT NOT NULL,
  source_at INTEGER NOT NULL,
  fulfillable INTEGER NOT NULL CHECK(fulfillable >= 0),
  unsellable INTEGER NOT NULL CHECK(unsellable >= 0),
  reserved INTEGER NOT NULL CHECK(reserved >= 0),
  fc_transfer INTEGER NOT NULL CHECK(fc_transfer >= 0),
  researching INTEGER NOT NULL CHECK(researching >= 0),
  inbound_working INTEGER NOT NULL CHECK(inbound_working >= 0),
  inbound_shipped INTEGER NOT NULL CHECK(inbound_shipped >= 0),
  inbound_receiving INTEGER NOT NULL CHECK(inbound_receiving >= 0),
  reserved_future_supply INTEGER,
  future_supply_buyable INTEGER,
  warehouse INTEGER NOT NULL CHECK(warehouse >= 0),
  total INTEGER NOT NULL CHECK(total >= 0),
  onhand_buyable INTEGER NOT NULL CHECK(onhand_buyable >= 0),
  PRIMARY KEY (seller, revision, sku)
);
CREATE INDEX IF NOT EXISTS u2_inventory_export_deltas_source
  ON u2_inventory_export_deltas(seller, revision, source_at DESC);

CREATE TABLE IF NOT EXISTS u2_inventory_merged_exports (
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  base_run_id TEXT NOT NULL,
  base_report_created_at TEXT NOT NULL,
  delta_through_at TEXT NOT NULL,
  applied_skus INTEGER NOT NULL CHECK(applied_skus >= 0),
  csv_key TEXT NOT NULL,
  csv_size INTEGER NOT NULL CHECK(csv_size > 0),
  gz_key TEXT NOT NULL,
  gz_size INTEGER NOT NULL CHECK(gz_size > 0),
  built_at TEXT NOT NULL,
  PRIMARY KEY (seller, revision)
);
