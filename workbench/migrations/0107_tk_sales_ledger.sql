ALTER TABLE tk_order_collector ADD COLUMN last_attempt_at INTEGER;
ALTER TABLE tk_order_collector ADD COLUMN last_state TEXT;
ALTER TABLE tk_order_collector ADD COLUMN last_error_code TEXT;
ALTER TABLE tk_order_collector ADD COLUMN last_error_detail TEXT;
ALTER TABLE tk_order_collector ADD COLUMN extension_version TEXT;

CREATE TABLE tk_daily_ledger (
  shop TEXT NOT NULL CHECK (shop IN ('Xizu Home', 'Zhiwe HOME', 'Hufa Home')),
  day TEXT NOT NULL,
  manual_orders INTEGER,
  manual_tin INTEGER,
  manual_brass INTEGER,
  manual_clock INTEGER,
  tin_unit_profit REAL,
  brass_unit_profit REAL,
  clock_unit_profit REAL,
  remark TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (shop, day)
);
CREATE INDEX tk_daily_ledger_day ON tk_daily_ledger(day);

CREATE TABLE tk_summary_remarks (
  day TEXT PRIMARY KEY,
  remark TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE tk_sales_destination (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  group_id TEXT NOT NULL REFERENCES notification_groups(id)
);

CREATE TABLE tk_sales_push_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  auto_push INTEGER NOT NULL DEFAULT 1 CHECK(auto_push IN (0,1)),
  window_days INTEGER NOT NULL DEFAULT 14 CHECK(window_days BETWEEN 7 AND 90),
  last_pushed_day TEXT,
  last_pushed_at INTEGER,
  last_delivery_id TEXT,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO tk_sales_push_settings (singleton, auto_push, window_days, updated_at) VALUES (1, 1, 14, 0);

CREATE TABLE notification_routes_next (
  service TEXT PRIMARY KEY CHECK(service IN ('feedback','infringement','daily-sales','daily-sales-c','daily-sales-ab','daily-sales-extra','tk-sales')),
  group_id TEXT NOT NULL REFERENCES notification_groups(id), activated_at TEXT NOT NULL
);
INSERT INTO notification_routes_next SELECT * FROM notification_routes;
DROP TABLE notification_routes;
ALTER TABLE notification_routes_next RENAME TO notification_routes;

CREATE TABLE notification_deliveries_next (
  id TEXT PRIMARY KEY, service TEXT NOT NULL CHECK(service IN ('feedback','infringement','daily-sales','daily-sales-c','daily-sales-ab','daily-sales-extra','tk-sales')),
  group_id TEXT NOT NULL REFERENCES notification_groups(id), account_id TEXT REFERENCES accounts(id),
  trial INTEGER NOT NULL DEFAULT 0 CHECK(trial IN (0,1)), content TEXT NOT NULL, image TEXT,
  phase TEXT NOT NULL DEFAULT 'text' CHECK(phase IN ('text','image')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','unknown','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK((service IN ('daily-sales','daily-sales-c','daily-sales-ab','daily-sales-extra') AND account_id IS NULL AND phase='text' AND image IS NULL)
    OR (service='tk-sales' AND account_id IS NULL)
    OR (service='infringement' AND trial=0)
    OR (service IN ('feedback','infringement') AND account_id IS NOT NULL))
);
INSERT INTO notification_deliveries_next SELECT * FROM notification_deliveries;

CREATE TABLE notification_infringement_deliveries_next (
  event_id TEXT PRIMARY KEY REFERENCES notification_infringement_events(id),
  delivery_id TEXT NOT NULL REFERENCES notification_deliveries_next(id) ON DELETE CASCADE
);
INSERT INTO notification_infringement_deliveries_next SELECT * FROM notification_infringement_deliveries;
DROP TABLE notification_infringement_deliveries;
DROP TABLE notification_deliveries;
ALTER TABLE notification_deliveries_next RENAME TO notification_deliveries;
ALTER TABLE notification_infringement_deliveries_next RENAME TO notification_infringement_deliveries;
CREATE INDEX notification_deliveries_pending ON notification_deliveries(status,created_at);
CREATE INDEX notification_infringement_delivery_batch ON notification_infringement_deliveries(delivery_id);

-- Historical summary remarks imported from uploaded TK Excel
INSERT OR IGNORE INTO tk_summary_remarks(day,remark,updated_at) VALUES('2026-09-29','一店开售（定价1.35美金）',1796227200000);
INSERT OR IGNORE INTO tk_summary_remarks(day,remark,updated_at) VALUES('2026-10-21','四店开售（定价1.99美金）',1796227200000);
INSERT OR IGNORE INTO tk_summary_remarks(day,remark,updated_at) VALUES('2026-10-22','一店调价1.99美金',1796227200000);
INSERT OR IGNORE INTO tk_summary_remarks(day,remark,updated_at) VALUES('2026-10-28','二店开售（定价2.29美金）',1796227200000);
INSERT OR IGNORE INTO tk_summary_remarks(day,remark,updated_at) VALUES('2026-11-05','一店调价2.29美金',1796227200000);
INSERT OR IGNORE INTO tk_summary_remarks(day,remark,updated_at) VALUES('2026-11-17','一店调价2.99美金',1796227200000);

-- Historical per-shop daily ledger (2026-09-29 .. 2026-12-02)
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-09-29',2,2,NULL,NULL,-2.4,NULL,NULL,'主推款2030铝皮 定价1.35美金',1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-09-30',0,0,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-01',0,0,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-02',0,0,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-03',0,0,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-04',0,0,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-05',3,3,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-06',2,2,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-07',1,1,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-08',3,3,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-09',5,5,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-10',4,4,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-11',4,4,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-12',7,7,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-13',4,4,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-14',3,3,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-15',6,6,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-16',6,6,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-17',2,2,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-18',4,4,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-19',3,3,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-20',10,10,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-21',7,7,NULL,NULL,-2.4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-22',3,3,NULL,NULL,1.6,NULL,NULL,'定价1.99美金',1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-23',6,6,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-24',7,7,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-25',8,8,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-26',3,3,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-27',7,7,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-28',6,6,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-29',7,7,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-30',8,8,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-10-31',4,4,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-01',4,4,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-02',5,5,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-03',5,5,NULL,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-04',10,9,1,NULL,1.6,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-05',3,3,NULL,NULL,4,NULL,NULL,'定价2.29美金',1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-06',7,7,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-07',9,9,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-08',5,5,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-09',12,12,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-10',8,7,1,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-11',15,15,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-12',15,15,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-13',6,6,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-14',7,7,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-15',4,4,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-16',12,12,NULL,NULL,4,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-17',4,4,NULL,NULL,8,NULL,NULL,'定价2.99美金',1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-18',8,8,NULL,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-19',12,12,NULL,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-20',19,19,NULL,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-21',9,8,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-22',9,8,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-23',18,17,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-24',11,8,3,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-25',18,18,NULL,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-26',14,14,NULL,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-27',28,24,4,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-28',14,13,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-29',14,11,3,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-11-30',21,20,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-12-01',20,19,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Xizu Home','2026-12-02',32,31,1,NULL,8,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-10-28',1,1,NULL,NULL,NULL,NULL,NULL,'原表备注定价2.29美金，待补单件利润',1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-10-29',4,4,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-10-30',2,2,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-10-31',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-01',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-02',3,3,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-03',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-04',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-05',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-06',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-07',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-08',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-09',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-10',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-11',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-12',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-13',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-14',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-15',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-16',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-17',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-18',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-19',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-20',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-21',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-22',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-23',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-24',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-25',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-26',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-27',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-28',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-29',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-11-30',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-12-01',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Zhiwe HOME','2026-12-02',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-21',1,1,NULL,NULL,NULL,NULL,NULL,'原表备注定价1.99美金，待补单件利润',1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-22',2,2,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-23',3,3,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-24',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-25',3,3,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-26',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-27',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-28',2,2,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-29',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-30',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-10-31',2,2,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-01',1,0,1,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-02',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-03',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-04',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-05',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-06',3,3,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-07',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-08',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-09',2,1,1,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-11',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-12',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-13',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-14',3,3,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-15',2,2,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-16',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-17',3,2,1,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-18',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-19',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-20',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-21',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-22',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-23',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-24',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-25',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-26',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-27',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-28',2,NULL,2,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-29',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-11-30',0,0,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-12-01',1,1,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
INSERT OR IGNORE INTO tk_daily_ledger(shop,day,manual_orders,manual_tin,manual_brass,manual_clock,tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at) VALUES('Hufa Home','2026-12-02',2,2,NULL,NULL,NULL,NULL,NULL,NULL,1796227200000);
