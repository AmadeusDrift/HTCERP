CREATE TABLE daily_sales_a_destination (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  group_id TEXT NOT NULL REFERENCES notification_groups(id)
);

CREATE TABLE fba_fees_a_destination (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  group_id TEXT NOT NULL REFERENCES notification_groups(id)
);

CREATE TABLE group_a_fba_fee_runs (
  id TEXT PRIMARY KEY,
  report_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','ready','failed')),
  snapshot_key TEXT,
  summary_text TEXT,
  image_keys_json TEXT,
  error TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX group_a_fba_fee_runs_updated ON group_a_fba_fee_runs(updated_at DESC);

CREATE TABLE notification_routes_next (
  service TEXT PRIMARY KEY CHECK(service IN ('feedback','infringement','daily-sales','daily-sales-c','daily-sales-ab','daily-sales-a','daily-sales-extra','tk-sales','fba-fees-a')),
  group_id TEXT NOT NULL REFERENCES notification_groups(id), activated_at TEXT NOT NULL
);
INSERT INTO notification_routes_next SELECT * FROM notification_routes;
DROP TABLE notification_routes;
ALTER TABLE notification_routes_next RENAME TO notification_routes;

CREATE TABLE notification_deliveries_next (
  id TEXT PRIMARY KEY, service TEXT NOT NULL CHECK(service IN ('feedback','infringement','daily-sales','daily-sales-c','daily-sales-ab','daily-sales-a','daily-sales-extra','tk-sales','fba-fees-a')),
  group_id TEXT NOT NULL REFERENCES notification_groups(id), account_id TEXT REFERENCES accounts(id),
  trial INTEGER NOT NULL DEFAULT 0 CHECK(trial IN (0,1)), content TEXT NOT NULL, image TEXT,
  phase TEXT NOT NULL DEFAULT 'text' CHECK(phase IN ('text','image')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','unknown','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK((service IN ('daily-sales','daily-sales-c','daily-sales-ab','daily-sales-a','daily-sales-extra') AND account_id IS NULL AND phase='text' AND image IS NULL)
    OR (service IN ('tk-sales','fba-fees-a') AND account_id IS NULL)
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
