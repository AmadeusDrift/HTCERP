-- Immutable append-only order line cost snapshots.
-- Records applicable product/SKU, cost revision, purchase price, unit freight,
-- currency, FX rate, weight, fee rules and estimated/actual/settled/missing
-- status at capture time so later catalog or cost edits never silently rewrite
-- historical order profit.

CREATE TABLE order_line_cost_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  platform TEXT NOT NULL DEFAULT 'amazon_haul',
  shop TEXT NOT NULL CHECK(shop IN ('U2', 'U4', 'TK', 'OTHER')),
  seller TEXT NOT NULL,
  connection_revision TEXT NOT NULL,
  order_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  snapshot_version INTEGER NOT NULL CHECK(snapshot_version >= 1),
  snapshot_stage TEXT NOT NULL CHECK(snapshot_stage IN ('estimated', 'actual', 'settled', 'adjustment')),
  cost_status TEXT NOT NULL CHECK(cost_status IN ('complete', 'partial', 'missing')),
  order_purchased_at TEXT NOT NULL,
  sale_date TEXT NOT NULL,
  cost_month TEXT NOT NULL,
  sku TEXT,
  product_id TEXT,
  sku_id TEXT,
  product_code TEXT,
  product_revision INTEGER,
  factory_name TEXT,
  craft TEXT,
  weight_grams REAL CHECK(weight_grams IS NULL OR weight_grams > 0),
  quantity INTEGER NOT NULL CHECK(quantity >= 0),
  revenue_cents INTEGER,
  revenue_currency TEXT NOT NULL DEFAULT 'USD' CHECK(length(revenue_currency) = 3),
  cost_store TEXT,
  cost_revision INTEGER CHECK(cost_revision IS NULL OR cost_revision > 0),
  purchase_price_micros INTEGER CHECK(purchase_price_micros IS NULL OR purchase_price_micros >= 0),
  unit_freight_micros INTEGER CHECK(unit_freight_micros IS NULL OR unit_freight_micros >= 0),
  cost_currency TEXT CHECK(cost_currency IS NULL OR length(cost_currency) = 3),
  tax_basis TEXT CHECK(tax_basis IS NULL OR tax_basis IN ('inclusive', 'exclusive', 'unknown')),
  fx_pair TEXT NOT NULL DEFAULT 'USD/CNY',
  fx_rate_micros INTEGER NOT NULL CHECK(fx_rate_micros > 0),
  fx_effective_from TEXT NOT NULL,
  fx_source TEXT NOT NULL,
  referral_fee_rate_micros INTEGER NOT NULL CHECK(referral_fee_rate_micros >= 0 AND referral_fee_rate_micros < 1000000),
  fulfillment_fee_cents INTEGER NOT NULL CHECK(fulfillment_fee_cents >= 0),
  fulfillment_fee_source TEXT NOT NULL CHECK(fulfillment_fee_source IN ('weekly-auto', 'weekly-manual', 'default', 'actual')),
  fulfillment_fee_week TEXT,
  unit_cost_cny_micros INTEGER,
  total_cost_cny_micros INTEGER,
  estimated_profit_cny_micros INTEGER,
  supersedes_snapshot_id TEXT REFERENCES order_line_cost_snapshots(snapshot_id),
  adjustment_reason TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  captured_by TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  UNIQUE(seller, connection_revision, order_id, item_id, snapshot_version)
);

CREATE INDEX order_cost_snapshots_line_latest
  ON order_line_cost_snapshots(seller, connection_revision, order_id, item_id, snapshot_version DESC);

CREATE INDEX order_cost_snapshots_date
  ON order_line_cost_snapshots(seller, connection_revision, sale_date, snapshot_version DESC);

CREATE INDEX order_cost_snapshots_status
  ON order_line_cost_snapshots(shop, cost_status, sale_date);

CREATE TRIGGER order_line_cost_snapshots_no_update
BEFORE UPDATE ON order_line_cost_snapshots
BEGIN
  SELECT RAISE(ABORT, 'order_line_cost_snapshots is immutable; append a new snapshot version instead');
END;

CREATE TRIGGER order_line_cost_snapshots_no_delete
BEFORE DELETE ON order_line_cost_snapshots
BEGIN
  SELECT RAISE(ABORT, 'order_line_cost_snapshots is immutable and cannot be deleted');
END;
