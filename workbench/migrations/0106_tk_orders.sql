CREATE TABLE tk_order_collector (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  code_hash TEXT,
  code_expires INTEGER,
  token_hash TEXT,
  paired_at INTEGER,
  synced_at INTEGER
);
INSERT INTO tk_order_collector (singleton) VALUES (1);

CREATE TABLE tk_orders (
  shop TEXT NOT NULL CHECK (shop IN ('Xizu Home', 'Zhiwe HOME', 'Hufa Home')),
  order_id TEXT NOT NULL,
  order_day TEXT NOT NULL,
  items_json TEXT NOT NULL,
  PRIMARY KEY (shop, order_id)
);
CREATE INDEX tk_orders_day ON tk_orders(order_day);
