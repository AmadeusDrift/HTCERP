-- Core structured product master tables replacing direct reliance on
-- order_sorting_config.rows_json array indices. Legacy config rows remain
-- synchronized atomically during the compatibility transition period.

CREATE TABLE product_factories (
  factory_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO product_factories(factory_id, name, status, created_at, updated_at) VALUES
  ('factory:gaolu', '高璐工厂', 'active', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('factory:wangzong', '王总工厂', 'active', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('factory:shishi', '石狮工厂', 'active', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z');

CREATE TABLE product_masters (
  product_id TEXT PRIMARY KEY,
  product_code TEXT NOT NULL UNIQUE,
  name TEXT,
  group_key TEXT,
  owner_label TEXT,
  material TEXT,
  spec_desc TEXT,
  packaging TEXT,
  accessories TEXT,
  notes TEXT,
  factory_id TEXT REFERENCES product_factories(factory_id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
  source_revision INTEGER NOT NULL DEFAULT 0 CHECK(source_revision >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX product_masters_group ON product_masters(group_key);
CREATE INDEX product_masters_owner ON product_masters(owner_label);
CREATE INDEX product_masters_factory ON product_masters(factory_id);
CREATE INDEX product_masters_material ON product_masters(material);

CREATE TABLE product_skus (
  sku_id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES product_masters(product_id) ON DELETE CASCADE,
  product_code TEXT NOT NULL,
  sample_sku TEXT,
  sku_norm TEXT NOT NULL,
  legacy_row_index INTEGER NOT NULL CHECK(legacy_row_index >= 0),
  group_key TEXT,
  owner_label TEXT,
  name TEXT,
  spec_desc TEXT,
  material TEXT,
  label_price_micros INTEGER CHECK(label_price_micros IS NULL OR label_price_micros >= 0),
  label_price_raw TEXT,
  packaging TEXT,
  accessories TEXT,
  notes TEXT,
  crystal_print_size TEXT,
  heat_print_area TEXT,
  factory_id TEXT REFERENCES product_factories(factory_id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
  source_revision INTEGER NOT NULL DEFAULT 0 CHECK(source_revision >= 0),
  updated_at TEXT NOT NULL
);

CREATE INDEX product_skus_product ON product_skus(product_id);
CREATE INDEX product_skus_code ON product_skus(product_code);
CREATE INDEX product_skus_sku_norm ON product_skus(sku_norm);
CREATE UNIQUE INDEX product_skus_legacy_idx ON product_skus(legacy_row_index);

CREATE TABLE product_measurements (
  sku_id TEXT PRIMARY KEY REFERENCES product_skus(sku_id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES product_masters(product_id) ON DELETE CASCADE,
  weight_grams REAL CHECK(weight_grams IS NULL OR weight_grams > 0),
  thickness_mm REAL CHECK(thickness_mm IS NULL OR thickness_mm > 0),
  length_mm REAL CHECK(length_mm IS NULL OR length_mm > 0),
  width_mm REAL CHECK(width_mm IS NULL OR width_mm > 0),
  height_mm REAL CHECK(height_mm IS NULL OR height_mm > 0),
  updated_at TEXT NOT NULL
);

CREATE INDEX product_measurements_product ON product_measurements(product_id);

CREATE TABLE product_aliases (
  alias_code TEXT PRIMARY KEY,
  primary_code TEXT NOT NULL,
  product_id TEXT REFERENCES product_masters(product_id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'system' CHECK(source IN ('system', 'manual', 'import')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX product_aliases_primary ON product_aliases(primary_code);

INSERT INTO product_aliases(alias_code, primary_code, product_id, source, created_at, updated_at) VALUES
  ('HUC.DKH-JIT-2020', 'HUC.DKH', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUCFXJP-HEI', 'HUC.FXJP-HEI', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUCFXJP-YIN', 'HUC.FXJP-YIN', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUCYXJP-YIN', 'HUC.YXJP-YIN', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUC.SLNKH-1624', 'HUC.SLNKFBH-1624', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('UC.SLNKH-1624', 'HUC.SLNKFBH-1624', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUCWKH', 'HUC.WKH', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUBTX-BLACK', 'HUC.TX-BLACK', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUCTCGJ', 'HUC.TCGJ', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
  ('HUCYXYKL', 'HUC.YXYKL', NULL, 'system', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z');

CREATE TABLE product_master_sync_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  synced_revision INTEGER NOT NULL CHECK(synced_revision >= 0),
  row_count INTEGER NOT NULL CHECK(row_count >= 0),
  product_count INTEGER NOT NULL CHECK(product_count >= 0),
  sku_count INTEGER NOT NULL CHECK(sku_count >= 0),
  skipped_rows INTEGER NOT NULL DEFAULT 0 CHECK(skipped_rows >= 0),
  checksum TEXT NOT NULL,
  synced_at TEXT NOT NULL
);
