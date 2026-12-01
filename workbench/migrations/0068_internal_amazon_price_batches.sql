CREATE TABLE internal_amazon_price_batches (
  id TEXT PRIMARY KEY,
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  expected_cents INTEGER NOT NULL,
  target_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('QUEUED','SCANNING','SUBMITTING','PROCESSING','VERIFYING','COMPLETE','FAILED','UNKNOWN')),
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX internal_amazon_price_active_batch ON internal_amazon_price_batches(seller)
  WHERE status IN ('QUEUED','SCANNING','SUBMITTING','PROCESSING','VERIFYING','UNKNOWN');
CREATE TABLE internal_amazon_price_batch_items (
  batch_id TEXT NOT NULL REFERENCES internal_amazon_price_batches(id),
  sku TEXT NOT NULL,
  status TEXT NOT NULL,
  issue TEXT,
  feed_number INTEGER,
  message_id INTEGER,
  PRIMARY KEY(batch_id,sku)
) WITHOUT ROWID;
CREATE INDEX internal_amazon_price_batch_item_state ON internal_amazon_price_batch_items(batch_id,status,sku);
CREATE TABLE internal_amazon_price_batch_feeds (
  batch_id TEXT NOT NULL REFERENCES internal_amazon_price_batches(id),
  number INTEGER NOT NULL,
  feed_id TEXT,
  status TEXT NOT NULL,
  PRIMARY KEY(batch_id,number)
) WITHOUT ROWID;
