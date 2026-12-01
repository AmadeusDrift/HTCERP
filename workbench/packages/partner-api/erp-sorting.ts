import type { ErpDataset } from './erp-dataset'

// Manual uploads predate seller ownership. Only workspace-level totals are
// projected here. Their filenames, actors, plans and file-cache entries stay
// outside these datasets until a durable seller association exists.
export const erpSorting = [
  {
    path: 'sorting-runs',
    permission: 'erp.sorting.read',
    sql: `SELECT id AS run_id,order_date,groups_count,rows_count,units,
      revision AS attribute_revision,created_at
      FROM order_sorting_runs
      ORDER BY created_at DESC,id DESC`,
  },
  {
    path: 'sorting-config',
    permission: 'erp.sorting.read',
    sql: `SELECT revision AS attribute_revision,json_array_length(rows_json) AS attribute_rows,
      updated_at
      FROM order_sorting_config
      ORDER BY singleton`,
  },
  {
    path: 'sorting-batches',
    permission: 'erp.sorting.read',
    scope: 'warehouse',
    sql: `SELECT b.id AS batch_id,b.created_at,
      (SELECT COUNT(*) FROM pack_order_rows r
        WHERE r.batch_id=b.id AND r.scope_key=b.scope_key) AS rows_count,
      (SELECT COALESCE(SUM(r.units),0) FROM pack_order_rows r
        WHERE r.batch_id=b.id AND r.scope_key=b.scope_key) AS units,
      (SELECT COUNT(*) FROM pack_order_labels l
        JOIN pack_order_rows r ON r.batch_id=l.batch_id AND r.row_index=l.row_index
        WHERE l.batch_id=b.id AND r.scope_key=b.scope_key) AS label_rows,
      (SELECT COUNT(*) FROM pack_order_labels l
        JOIN pack_order_rows r ON r.batch_id=l.batch_id AND r.row_index=l.row_index
        WHERE l.batch_id=b.id AND r.scope_key=b.scope_key
          AND l.sha256 IS NOT NULL AND l.object_key IS NOT NULL) AS received_label_rows
      FROM pack_order_batches b
      WHERE b.scope_key=?1
      ORDER BY b.created_at DESC,b.id DESC`,
  },
  {
    path: 'sorting-rows',
    permission: 'erp.sorting.read',
    scope: 'warehouse',
    sql: `SELECT r.batch_id,r.row_index,
      json_extract(r.identity_key,'$[0]') AS transfer_id,
      json_extract(r.identity_key,'$[1]') AS sku,
      json_extract(r.identity_key,'$[2]') AS fnsku,r.units
      FROM pack_order_rows r
      JOIN pack_order_batches b ON b.id=r.batch_id AND b.scope_key=r.scope_key
      WHERE b.scope_key=?1
      ORDER BY b.created_at DESC,b.id DESC,r.row_index,r.identity_key`,
  },
  {
    path: 'sorting-label-files',
    permission: 'erp.sorting.read',
    scope: 'warehouse',
    // A received Flex label is historical import metadata. It does not prove
    // that the separately generated Amazon API label bundle is ready.
    sql: `SELECT l.batch_id,l.row_index,
      CASE WHEN l.sha256 IS NOT NULL AND l.object_key IS NOT NULL THEN 1 ELSE 0 END AS received
      FROM pack_order_labels l
      JOIN pack_order_rows r ON r.batch_id=l.batch_id AND r.row_index=l.row_index
      JOIN pack_order_batches b ON b.id=r.batch_id AND b.scope_key=r.scope_key
      WHERE b.scope_key=?1
      ORDER BY b.created_at DESC,b.id DESC,l.row_index,r.identity_key`,
  },
  {
    path: 'picking-rows',
    permission: 'erp.picking.read',
    scope: 'warehouse',
    // Only the immutable import ledger can be aggregated in SQL. Grouped
    // workbook dimensions and generated-file readiness live in private R2.
    sql: `SELECT r.batch_id,json_extract(r.identity_key,'$[1]') AS sku,
      json_extract(r.identity_key,'$[2]') AS fnsku,SUM(r.units) AS units,
      COUNT(*) AS source_rows
      FROM pack_order_rows r
      JOIN pack_order_batches b ON b.id=r.batch_id AND b.scope_key=r.scope_key
      WHERE b.scope_key=?1
      GROUP BY r.batch_id,json_extract(r.identity_key,'$[1]'),json_extract(r.identity_key,'$[2]')
      ORDER BY b.created_at DESC,b.id DESC,sku COLLATE BINARY,fnsku COLLATE BINARY`,
  },
] satisfies readonly ErpDataset[]
