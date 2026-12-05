-- Backfill the print area on product-master rows classified for heat transfer.
WITH enriched AS (
  SELECT cfg.*, (
    SELECT json_group_array(json(row_value)) FROM (
      SELECT CASE WHEN '烫画' = (
        SELECT rule.craft
        FROM order_fulfillment_rules rule
        JOIN (
          SELECT upper(trim(json_extract(entry.value, '$[2]'))) AS sku
          UNION ALL
          SELECT upper(trim(json_extract(entry.value, '$[3]')))
        ) candidate
        ON candidate.sku = rule.code
          OR substr(candidate.sku, 1, length(rule.code) + 1) = rule.code || '-'
          OR substr(candidate.sku, 1, length(rule.code) + 4) = rule.code || '.JA-'
        ORDER BY length(rule.code) DESC, rule.excluded DESC
        LIMIT 1
      ) AND COALESCE(trim(json_extract(entry.value, '$[12]')), '') = ''
        THEN json_set(
          CASE WHEN json_array_length(entry.value) = 11 THEN json_set(entry.value, '$[11]', NULL)
            ELSE entry.value END,
          '$[12]', '280 × 280 mm')
        ELSE entry.value END AS row_value
      FROM json_each(cfg.rows_json) entry
      ORDER BY CAST(entry.key AS INTEGER)
    )
  ) AS next_rows FROM order_sorting_config cfg WHERE singleton = 1
)
INSERT INTO order_sorting_versions(revision, rows_json, attribute_key, template_key, actor, created_at, guard)
SELECT revision + 1, next_rows, attribute_key, template_key, 'heat-print-area-master-import', unixepoch() * 1000, 1
FROM enriched WHERE json(rows_json) <> next_rows;

UPDATE order_sorting_config
SET (revision, rows_json, updated_at) = (
  SELECT revision, rows_json, created_at FROM order_sorting_versions
  WHERE revision = order_sorting_config.revision + 1 AND actor = 'heat-print-area-master-import'
)
WHERE singleton = 1 AND EXISTS (
  SELECT 1 FROM order_sorting_versions
  WHERE revision = order_sorting_config.revision + 1 AND actor = 'heat-print-area-master-import'
);
