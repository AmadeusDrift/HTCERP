CREATE TABLE product_sales_gaps (
  seller TEXT NOT NULL,
  sku_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('c', 'jimei', 'ab', 'ranking')),
  sku TEXT NOT NULL,
  units INTEGER NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (seller, sku_key, source)
);
