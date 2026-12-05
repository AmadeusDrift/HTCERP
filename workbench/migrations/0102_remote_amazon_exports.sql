ALTER TABLE remote_amazon_devices ADD COLUMN protocol_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE remote_amazon_jobs ADD COLUMN order_basis TEXT NOT NULL DEFAULT 'updated'
  CHECK(order_basis IN ('created','updated'));

ALTER TABLE remote_amazon_jobs ADD COLUMN report_source_at TEXT;

CREATE INDEX remote_amazon_completed_reports
  ON remote_amazon_jobs(device_id,kind,finished_at) WHERE status='ready';
