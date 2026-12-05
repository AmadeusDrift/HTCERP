-- Initial values from the C-group product master. Subsequent edits use the ERP product attributes.
WITH sizes(code, size) AS (VALUES
  ('HUC.FXJP-HEI', '高 22 mm'), ('HUCFXJP-HEI', '高 22 mm'),
  ('HUC.FXJP-YIN', '高 22 mm'), ('HUC.FXJP-JIT-GD', '高 22 mm'),
  ('HUC.FXJP-JIT-BL', '高 22 mm'), ('HUC.FXJP-JIT-RG', '高 22 mm'),
  ('HUC.YXJP-HEI', '高 22 mm'), ('HUC.YXJP-YIN', '高 22 mm'), ('HUCYXJP-YIN', '高 22 mm'),
  ('HUC.YST', '30 × 20 mm'), ('HUC.TTL', '60 × 60 mm'),
  ('HUC.DFLYH-BAI', '80 × 50 mm'), ('HUC.DFLYH-LV', '80 × 50 mm'),
  ('HUC.SFLYH-LAN', '50 × 40 mm'),
  ('HUC.YSH-HEI', '45 × 85 mm'), ('HUC.YSH-BAI', '45 × 85 mm'), ('HUC.YSH-FEN', '45 × 85 mm'),
  ('HUC.MNZDJ', '100 × 65 mm'), ('HUC.MNZDJ-JIT-WHITE', '100 × 65 mm'), ('HUC.MNZDJ-JIT-GREEN', '100 × 65 mm'),
  ('HUC.SJFCS', '20 × 20 mm'), ('HUC.EJBHT', '40 × 20 mm'), ('HUC.PJKPQ', '直径 45 mm'), ('HUC.HB', '直径 45 mm')
), enriched AS (
  SELECT cfg.*, (
    SELECT json_group_array(json(row_value)) FROM (
      SELECT CASE WHEN sizes.size IS NOT NULL AND json_extract(entry.value, '$[11]') IS NULL
        THEN json_set(entry.value, '$[11]', sizes.size) ELSE entry.value END AS row_value, entry.key AS position
      FROM json_each(cfg.rows_json) entry
      LEFT JOIN sizes ON sizes.code = upper(trim(json_extract(entry.value, '$[2]')))
      UNION ALL
      SELECT json_array(NULL,NULL,'HUC.HB',NULL,'金属怀表',NULL,NULL,NULL,NULL,NULL,NULL,'直径 45 mm'),
        json_array_length(cfg.rows_json)
      WHERE NOT EXISTS (SELECT 1 FROM json_each(cfg.rows_json)
        WHERE upper(trim(json_extract(value, '$[2]'))) = 'HUC.HB')
      ORDER BY position
    )
  ) AS next_rows FROM order_sorting_config cfg WHERE singleton = 1
)
INSERT INTO order_sorting_versions(revision, rows_json, attribute_key, template_key, actor, created_at, guard)
SELECT revision + 1, next_rows, attribute_key, template_key, 'crystal-print-master-import', unixepoch() * 1000, 1
FROM enriched WHERE rows_json <> next_rows;

UPDATE order_sorting_config
SET (revision, rows_json, updated_at) = (
  SELECT revision, rows_json, created_at FROM order_sorting_versions
  WHERE revision = order_sorting_config.revision + 1 AND actor = 'crystal-print-master-import'
)
WHERE singleton = 1 AND EXISTS (
  SELECT 1 FROM order_sorting_versions
  WHERE revision = order_sorting_config.revision + 1 AND actor = 'crystal-print-master-import'
);
