CREATE TABLE inventory_high_sales_skus (
  seller TEXT NOT NULL,
  sku TEXT NOT NULL,
  qualified_units INTEGER NOT NULL CHECK(qualified_units>=10),
  registered_at TEXT NOT NULL,
  PRIMARY KEY(seller,sku)
) WITHOUT ROWID;

CREATE VIEW inventory_high_sales_totals AS
WITH latest AS (
  SELECT seller,sku,quantity,cancelled,ROW_NUMBER() OVER (
    PARTITION BY seller,order_id,item_id
    ORDER BY updated_at DESC,observed_at DESC,connection_revision DESC
  ) AS version_rank
  FROM performance_order_lines
)
SELECT seller,sku,SUM(quantity) AS units FROM latest
WHERE version_rank=1 AND cancelled=0 AND quantity>0
  AND (instr(upper(sku),'JIT')>0 OR instr(upper(sku),'J1T')>0)
GROUP BY seller,sku HAVING SUM(quantity)>=10;

INSERT INTO inventory_high_sales_skus (seller,sku,qualified_units,registered_at)
SELECT seller,sku,units,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM inventory_high_sales_totals;

-- A finished performance sync can add SKUs. Existing qualifications are permanent.
CREATE TRIGGER inventory_register_high_sales AFTER UPDATE OF through_at ON performance_sync_state
WHEN NEW.through_at IS NOT NULL
BEGIN
  INSERT INTO inventory_high_sales_skus (seller,sku,qualified_units,registered_at)
  SELECT seller,sku,units,NEW.updated_at FROM inventory_high_sales_totals WHERE seller=NEW.seller
  ON CONFLICT(seller,sku) DO NOTHING;
END;
