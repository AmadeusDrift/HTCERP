CREATE TABLE remote_amazon_stock_observations (
  seller TEXT NOT NULL,
  revision TEXT NOT NULL,
  sku TEXT NOT NULL,
  sellable INTEGER NOT NULL CHECK(sellable>=0),
  source_at INTEGER NOT NULL,
  PRIMARY KEY(seller,revision,sku)
);
