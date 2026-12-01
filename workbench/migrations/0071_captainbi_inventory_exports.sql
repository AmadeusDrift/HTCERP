CREATE TABLE IF NOT EXISTS captainbi_inventory_export_pages (
  revision TEXT NOT NULL, store_id INTEGER NOT NULL, seller TEXT NOT NULL, site_id INTEGER NOT NULL,
  channel_hash TEXT NOT NULL, day TEXT NOT NULL, page INTEGER NOT NULL CHECK(page>=1),
  lease TEXT, lease_until INTEGER, rows_json TEXT, last_page INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(revision,store_id,seller,site_id,channel_hash,day,page),
  FOREIGN KEY(revision,store_id) REFERENCES captainbi_stores(revision,id) ON DELETE CASCADE
);
