CREATE TABLE internal_amazon_price_changes (
  id TEXT PRIMARY KEY,
  seller TEXT NOT NULL,
  connection_revision TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  audience TEXT NOT NULL CHECK(audience IN ('ALL','BZR')),
  expected_cents INTEGER NOT NULL,
  target_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('SENDING','CONFIRMED','REJECTED','ACCEPTED','UNKNOWN')),
  outcome TEXT,
  reference TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX internal_amazon_price_active_offer ON internal_amazon_price_changes(seller,sku,audience)
  WHERE status IN ('SENDING','ACCEPTED','UNKNOWN');
