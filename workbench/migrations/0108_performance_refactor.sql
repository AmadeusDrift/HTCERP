CREATE TABLE performance_daily_sku_facts (
  seller TEXT NOT NULL,
  connection_revision TEXT NOT NULL,
  sale_date TEXT NOT NULL,
  sku_key TEXT NOT NULL,
  sku TEXT,
  asin TEXT,
  title TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units >= 0),
  cancelled_units INTEGER NOT NULL CHECK(cancelled_units >= 0),
  line_count INTEGER NOT NULL CHECK(line_count >= 0),
  item_cents INTEGER NOT NULL DEFAULT 0,
  shipping_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  known_cents_sum INTEGER NOT NULL DEFAULT 0,
  known_cents_units INTEGER NOT NULL DEFAULT 0 CHECK(known_cents_units >= 0),
  known_cents_lines INTEGER NOT NULL DEFAULT 0 CHECK(known_cents_lines >= 0),
  unknown_cents_units INTEGER NOT NULL DEFAULT 0 CHECK(unknown_cents_units >= 0),
  unknown_cents_lines INTEGER NOT NULL DEFAULT 0 CHECK(unknown_cents_lines >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(seller, connection_revision, sale_date, sku_key)
);

CREATE INDEX performance_daily_sku_facts_range
  ON performance_daily_sku_facts(seller, connection_revision, sale_date);

CREATE INDEX performance_daily_sku_facts_sku
  ON performance_daily_sku_facts(seller, connection_revision, sku_key, sale_date);

CREATE TABLE performance_daily_rollup_dates (
  seller TEXT NOT NULL,
  connection_revision TEXT NOT NULL,
  sale_date TEXT NOT NULL,
  line_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(seller, connection_revision, sale_date)
);

CREATE TABLE performance_sku_catalog_snapshots (
  shop TEXT NOT NULL CHECK(shop IN ('U2', 'U4')),
  seller TEXT NOT NULL,
  sku_key TEXT NOT NULL,
  sku TEXT NOT NULL,
  asin TEXT,
  fnsku TEXT,
  listing_status TEXT,
  open_date TEXT,
  first_seen_at TEXT NOT NULL,
  first_listed_at TEXT NOT NULL,
  sellable_qty INTEGER CHECK(sellable_qty >= 0),
  reserved_qty INTEGER CHECK(reserved_qty >= 0),
  inbound_qty INTEGER CHECK(inbound_qty >= 0),
  total_fba_qty INTEGER CHECK(total_fba_qty >= 0),
  price_cents INTEGER CHECK(price_cents >= 0),
  unit_volume_cuft REAL CHECK(unit_volume_cuft >= 0),
  source_run_id TEXT,
  inventory_updated_at TEXT,
  listings_updated_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(shop, seller, sku_key)
);

CREATE INDEX performance_sku_catalog_listed
  ON performance_sku_catalog_snapshots(shop, seller, first_listed_at);

CREATE TABLE performance_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  effective_from TEXT NOT NULL,
  usd_to_cny REAL NOT NULL DEFAULT 6.7 CHECK(usd_to_cny > 0),
  referral_fee_rate REAL NOT NULL DEFAULT 0.15 CHECK(referral_fee_rate >= 0 AND referral_fee_rate < 1),
  default_fulfillment_fee_usd REAL NOT NULL DEFAULT 0.50 CHECK(default_fulfillment_fee_usd >= 0),
  storage_fee_usd_per_cuft REAL NOT NULL DEFAULT 0.40 CHECK(storage_fee_usd_per_cuft >= 0),
  new_product_days INTEGER NOT NULL DEFAULT 15 CHECK(new_product_days >= 1),
  new_product_daily_target REAL NOT NULL DEFAULT 0.2 CHECK(new_product_daily_target >= 0),
  safety_days INTEGER NOT NULL DEFAULT 14 CHECK(safety_days >= 1),
  urgent_days INTEGER NOT NULL DEFAULT 7 CHECK(urgent_days >= 1),
  lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK(lead_time_days >= 0),
  overstock_days INTEGER NOT NULL DEFAULT 60 CHECK(overstock_days >= 1),
  slow_sale_age_days INTEGER NOT NULL DEFAULT 30 CHECK(slow_sale_age_days >= 1),
  fee_monitor_series_json TEXT NOT NULL CHECK(json_valid(fee_monitor_series_json)),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX performance_settings_effective
  ON performance_settings(effective_from DESC, id DESC);

INSERT INTO performance_settings(
  effective_from,
  usd_to_cny,
  referral_fee_rate,
  default_fulfillment_fee_usd,
  storage_fee_usd_per_cuft,
  new_product_days,
  new_product_daily_target,
  safety_days,
  urgent_days,
  lead_time_days,
  overstock_days,
  slow_sale_age_days,
  fee_monitor_series_json,
  updated_by,
  updated_at
) VALUES (
  '2026-01-01',
  6.7,
  0.15,
  0.50,
  0.40,
  15,
  0.2,
  14,
  7,
  7,
  60,
  30,
  '[{"code":"shirt","label":"T恤","prefixes":["HUC.TX-BLACK-","HUBTX-BLACK-"],"enabled":true},{"code":"frame","label":"三联帆布内框画 1624","prefixes":["HUC.SLNKH-1624-","HUC.SLNKFBH-1624-"],"enabled":true}]',
  'system',
  '2026-12-05T00:00:00.000Z'
);

CREATE TABLE product_weekly_fulfillment_fees (
  shop TEXT NOT NULL CHECK(shop IN ('U2', 'U4')),
  series_code TEXT NOT NULL,
  series_label TEXT NOT NULL,
  effective_week TEXT NOT NULL,
  week_start TEXT NOT NULL,
  week_end TEXT NOT NULL,
  avg_fee_cents INTEGER NOT NULL CHECK(avg_fee_cents >= 0),
  sample_count INTEGER NOT NULL CHECK(sample_count >= 0),
  source TEXT NOT NULL CHECK(source IN ('auto', 'manual')),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(shop, series_code, effective_week)
);

CREATE INDEX product_weekly_fees_lookup
  ON product_weekly_fulfillment_fees(shop, series_code, effective_week DESC);

CREATE INDEX IF NOT EXISTS daily_sales_runs_status_updated
  ON daily_sales_runs(status, updated_at);
