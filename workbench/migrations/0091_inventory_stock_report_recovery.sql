CREATE TABLE inventory_stock_report_recovery (
  seller TEXT NOT NULL, revision TEXT NOT NULL, generation TEXT NOT NULL, run_id TEXT NOT NULL,
  report_id TEXT NOT NULL, source_at INTEGER NOT NULL, etag TEXT NOT NULL, bytes INTEGER NOT NULL,
  header_json TEXT NOT NULL, expected_rows INTEGER NOT NULL, next_offset INTEGER NOT NULL DEFAULT 0,
  processed_rows INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (seller,revision)
);
