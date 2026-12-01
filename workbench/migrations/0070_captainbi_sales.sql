CREATE TABLE captainbi_sales_runs (
  id TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  store_id INTEGER NOT NULL,
  seller TEXT NOT NULL,
  site_id INTEGER NOT NULL,
  channel_hash TEXT NOT NULL,
  business_date TEXT NOT NULL,
  modified_from INTEGER NOT NULL,
  modified_until INTEGER NOT NULL CHECK(modified_until>=modified_from AND modified_until-modified_from<=2678400),
  next_page INTEGER NOT NULL DEFAULT 1 CHECK(next_page>=1),
  last_rows INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER,
  writer TEXT,
  completed_at TEXT,
  FOREIGN KEY(revision,store_id) REFERENCES captainbi_stores(revision,id) ON DELETE CASCADE
);
CREATE INDEX captainbi_sales_day ON captainbi_sales_runs
  (revision,store_id,seller,site_id,channel_hash,business_date);
CREATE UNIQUE INDEX captainbi_sales_in_progress ON captainbi_sales_runs
  (revision,store_id,seller,site_id,channel_hash,business_date) WHERE completed_at IS NULL;

CREATE TABLE captainbi_sales_pages (
  run_id TEXT NOT NULL REFERENCES captainbi_sales_runs(id) ON DELETE CASCADE,
  page_hash TEXT NOT NULL,
  PRIMARY KEY(run_id,page_hash)
) WITHOUT ROWID;

CREATE TABLE captainbi_sales_lines (
  run_id TEXT NOT NULL REFERENCES captainbi_sales_runs(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  purchased_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sku TEXT,
  quantity INTEGER NOT NULL CHECK(quantity>=0),
  item_cents INTEGER,
  status TEXT,
  PRIMARY KEY(run_id,order_id,item_id)
) WITHOUT ROWID;

-- A later reinstatement of the same channel must start a fresh snapshot.
CREATE TRIGGER captainbi_sales_store_changed
AFTER UPDATE OF active,seller,site_id,channel_hash,country,currency ON captainbi_stores
WHEN OLD.active<>NEW.active OR OLD.seller<>NEW.seller OR OLD.site_id<>NEW.site_id
  OR OLD.channel_hash<>NEW.channel_hash OR OLD.country<>NEW.country OR OLD.currency<>NEW.currency
BEGIN
  DELETE FROM captainbi_sales_runs WHERE revision=OLD.revision AND store_id=OLD.id;
  UPDATE captainbi_stores SET last_auto_day=NULL,auto_target_day=NULL,last_auto_tick=0,
    auto_error=CASE WHEN OLD.active=1 AND NEW.active=0 AND OLD.seller=NEW.seller AND OLD.site_id=NEW.site_id
      AND OLD.channel_hash=NEW.channel_hash AND OLD.country=NEW.country AND OLD.currency=NEW.currency
      THEN NEW.auto_error END
    WHERE revision=NEW.revision AND id=NEW.id;
END;
