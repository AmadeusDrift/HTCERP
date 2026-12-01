ALTER TABLE pack_order_batches ADD COLUMN order_date TEXT;
ALTER TABLE pack_order_batches ADD COLUMN batch_number INTEGER CHECK(batch_number > 0);
ALTER TABLE pack_order_batches ADD COLUMN source_indexed INTEGER NOT NULL DEFAULT 0 CHECK(source_indexed IN (0, 1));

-- Native exports have this prefix even when the browser adds a copy suffix.
UPDATE pack_order_batches
SET order_date = substr(filename, 26, 10)
WHERE substr(lower(filename), 1, 25) = 'transshipment-order-list-'
  AND substr(lower(filename), -5) = '.xlsx'
  AND date(substr(filename, 26, 10), '+0 days') = substr(filename, 26, 10);

CREATE INDEX pack_order_rows_batch ON pack_order_rows(batch_id);
CREATE INDEX pack_order_rows_transfer ON pack_order_rows(scope_key, json_extract(identity_key, '$[0]'));

WITH numbered AS (
  SELECT b.id, row_number() OVER (PARTITION BY b.scope_key, b.order_date ORDER BY b.created_at, b.id) AS number
  FROM pack_order_batches b
  WHERE b.order_date IS NOT NULL AND EXISTS (SELECT 1 FROM pack_order_rows r WHERE r.batch_id = b.id)
)
UPDATE pack_order_batches
SET batch_number = (SELECT number FROM numbered WHERE numbered.id = pack_order_batches.id)
WHERE id IN (SELECT id FROM numbered);

CREATE UNIQUE INDEX pack_order_batches_day_batch ON pack_order_batches(scope_key, order_date, batch_number);

CREATE TABLE pack_order_observed_rows (
  scope_key TEXT NOT NULL,
  transfer_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  fnsku TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units > 0),
  PRIMARY KEY(scope_key, transfer_id, sku, fnsku)
);
