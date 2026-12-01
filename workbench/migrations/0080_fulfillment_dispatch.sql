CREATE TABLE fulfillment_exports (
  id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  order_date TEXT NOT NULL,
  prepared_date TEXT NOT NULL,
  filename TEXT NOT NULL,
  archive_key TEXT NOT NULL,
  source_batch TEXT NOT NULL,
  rows_json TEXT NOT NULL,
  order_count INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'preparing', 'cooldown', 'ready', 'failed')),
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX fulfillment_exports_by_date ON fulfillment_exports(scope_key, order_date, created_at DESC);

CREATE TABLE fulfillment_dispatch_orders (
  scope_key TEXT NOT NULL,
  order_date TEXT NOT NULL,
  transfer_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('reserved', 'shipped', 'skipped')),
  export_id TEXT REFERENCES fulfillment_exports(id),
  PRIMARY KEY (scope_key, order_date, transfer_id)
);

CREATE INDEX fulfillment_dispatch_by_export ON fulfillment_dispatch_orders(export_id);
CREATE INDEX pack_order_observed_sku ON pack_order_observed_rows(scope_key, sku);
