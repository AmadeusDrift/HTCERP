CREATE TABLE product_monthly_cost_revisions (
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  store TEXT NOT NULL,
  month TEXT NOT NULL,
  sku TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  product_code TEXT,
  purchase_price_micros INTEGER CHECK(purchase_price_micros>=0),
  unit_freight_micros INTEGER CHECK(unit_freight_micros>=0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  tax_basis TEXT CHECK(tax_basis IN ('inclusive','exclusive','unknown')),
  source TEXT,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(seller,marketplace,store,month,sku,revision)
);

CREATE INDEX product_monthly_cost_products
  ON product_monthly_cost_revisions(seller,marketplace,store,month,product_code,sku,revision)
  WHERE product_code IS NOT NULL;
