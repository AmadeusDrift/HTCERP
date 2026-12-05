CREATE TABLE remote_amazon_reads (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES remote_amazon_devices(id),
  kind TEXT NOT NULL CHECK(kind IN ('sales','listing','listings','catalog','offer','feedback','image')),
  input_json TEXT NOT NULL,
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  finished_at INTEGER,
  receipt_hash TEXT,
  output_json TEXT,
  error_code TEXT
);

CREATE UNIQUE INDEX remote_amazon_pending_read
  ON remote_amazon_reads(device_id,input_json) WHERE status='pending';

CREATE INDEX remote_amazon_read_queue
  ON remote_amazon_reads(device_id,status,created_at);

ALTER TABLE remote_amazon_jobs ADD COLUMN performance_sync INTEGER NOT NULL DEFAULT 0
  CHECK(performance_sync IN (0,1));

CREATE INDEX remote_amazon_performance_recent
  ON remote_amazon_jobs(device_id,window_end) WHERE kind='orders' AND performance_sync=1;
