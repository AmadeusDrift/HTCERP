CREATE VIEW remote_amazon_u4 AS
SELECT s.seller FROM captainbi_stores s
JOIN captainbi_connection c ON c.nonce=s.revision
WHERE s.id=6535 AND s.active=1 AND s.country='US' AND s.currency='USD';

CREATE TABLE remote_amazon_pairs (
  code_hash TEXT PRIMARY KEY,
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE remote_amazon_devices (
  id TEXT PRIMARY KEY,
  shop TEXT NOT NULL DEFAULT 'U4' CHECK(shop='U4'),
  token_hash TEXT NOT NULL UNIQUE,
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  name TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  last_ip TEXT,
  revoked_at INTEGER
);

CREATE UNIQUE INDEX remote_amazon_active_device
  ON remote_amazon_devices(shop) WHERE revoked_at IS NULL;

CREATE TRIGGER remote_amazon_block_direct_insert
BEFORE INSERT ON title_audit_store
WHEN EXISTS(SELECT 1 FROM remote_amazon_devices WHERE seller=NEW.seller)
  OR EXISTS(SELECT 1 FROM remote_amazon_u4 WHERE seller=NEW.seller)
BEGIN
  SELECT RAISE(ABORT,'REMOTE_AMAZON_SELLER');
END;

CREATE TRIGGER remote_amazon_block_direct_update
BEFORE UPDATE OF seller ON title_audit_store
WHEN EXISTS(SELECT 1 FROM remote_amazon_devices WHERE seller=NEW.seller)
  OR EXISTS(SELECT 1 FROM remote_amazon_u4 WHERE seller=NEW.seller)
BEGIN
  SELECT RAISE(ABORT,'REMOTE_AMAZON_SELLER');
END;

CREATE TABLE remote_amazon_jobs (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES remote_amazon_devices(id),
  kind TEXT NOT NULL CHECK (kind IN ('inventory', 'listings', 'orders')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  report_id TEXT,
  report_hash TEXT,
  compressed INTEGER,
  bytes INTEGER,
  failure TEXT,
  window_start TEXT,
  window_end TEXT,
  order_page INTEGER NOT NULL DEFAULT 1,
  order_cursor TEXT
);

CREATE UNIQUE INDEX remote_amazon_pending_job
  ON remote_amazon_jobs(device_id,kind) WHERE status='pending';

CREATE TABLE remote_amazon_order_pages (
  job_id TEXT NOT NULL REFERENCES remote_amazon_jobs(id),
  page INTEGER NOT NULL,
  body_hash TEXT NOT NULL,
  next_cursor TEXT,
  line_count INTEGER NOT NULL,
  PRIMARY KEY (job_id,page)
);
