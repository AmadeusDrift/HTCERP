-- Legacy generations remain readable. New generations store a row only when a SKU changes.
CREATE TABLE inventory_catalog_runs (
  seq INTEGER PRIMARY KEY,
  generation TEXT NOT NULL UNIQUE REFERENCES inventory_source_runs(id),
  scope TEXT NOT NULL,
  parent TEXT,
  retained INTEGER NOT NULL DEFAULT 1
);
ALTER TABLE inventory_source_rows ADD COLUMN catalog_scope TEXT;
CREATE INDEX inventory_catalog_retained ON inventory_catalog_runs(scope,seq) WHERE retained=1;
ALTER TABLE inventory_source_rows ADD COLUMN catalog_seq INTEGER;
ALTER TABLE inventory_source_rows ADD COLUMN catalog_shard INTEGER;
ALTER TABLE inventory_source_rows ADD COLUMN catalog_deleted INTEGER NOT NULL DEFAULT 0;
CREATE INDEX inventory_catalog_sku ON inventory_source_rows(catalog_scope,sku,catalog_seq DESC)
  WHERE catalog_seq IS NOT NULL;
CREATE INDEX inventory_catalog_shard ON inventory_source_rows(catalog_scope,catalog_shard,sku,catalog_seq)
  WHERE catalog_seq IS NOT NULL;
CREATE VIEW inventory_catalog_items AS
SELECT snap.generation,r.generation AS physical_generation,r.sku,r.channel,r.sellable,r.created_at,
  r.listing_status,r.listing_status_raw,r.creation_source,r.stock_source,r.inventory_chunk,r.listings_chunk,
  r.ordered,r.ordered_evidence,
  CASE WHEN r.new_listing=1 OR r.created_at BETWEEN published.activated_at-604800000 AND published.started_at
    THEN 1 ELSE 0 END AS new_listing,r.catalog_shard
FROM inventory_catalog_runs snap JOIN inventory_source_runs published ON published.id=snap.generation
JOIN inventory_source_rows r ON r.catalog_scope=snap.scope AND r.catalog_seq<=snap.seq
JOIN inventory_source_runs origin ON origin.id=r.generation AND origin.state='COMPLETE'
WHERE published.state='COMPLETE' AND snap.retained=1 AND r.catalog_deleted=0
AND NOT EXISTS (
  SELECT 1 FROM inventory_source_rows n JOIN inventory_source_runs nr ON nr.id=n.generation AND nr.state='COMPLETE'
  WHERE n.catalog_scope=r.catalog_scope AND n.sku=r.sku AND n.catalog_seq>r.catalog_seq AND n.catalog_seq<=snap.seq
);
CREATE VIEW inventory_published_rows AS
SELECT r.generation,r.generation AS physical_generation,r.sku,r.channel,r.sellable,r.created_at,
  r.listing_status,r.listing_status_raw,r.creation_source,r.stock_source,r.inventory_chunk,r.listings_chunk,
  r.ordered,r.ordered_evidence,r.new_listing,r.catalog_shard
FROM inventory_source_rows r WHERE r.catalog_seq IS NULL
UNION ALL SELECT * FROM inventory_catalog_items;
