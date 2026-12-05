CREATE TABLE product_sales_products (
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  code TEXT NOT NULL CHECK(length(code)>0),
  name TEXT NOT NULL CHECK(length(trim(name))>0),
  revision INTEGER NOT NULL DEFAULT 1,
  edit_token TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(seller,marketplace,code)
);

CREATE TABLE product_sales_sku_links (
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  match_kind TEXT NOT NULL CHECK(match_kind IN ('sku','prefix')),
  pattern TEXT NOT NULL CHECK(length(pattern)>0 AND pattern=upper(trim(pattern))),
  product_code TEXT NOT NULL,
  PRIMARY KEY(seller,marketplace,match_kind,pattern),
  FOREIGN KEY(seller,marketplace,product_code) REFERENCES product_sales_products(seller,marketplace,code)
);
