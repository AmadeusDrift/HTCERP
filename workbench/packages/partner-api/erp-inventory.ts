import type { ErpDataset } from './erp-dataset'

export const erpInventory = [
  {
    path: 'inventory-patrols',
    permission: 'erp.inventory_patrol.read',
    scope: 'seller-revision',
    sql: `SELECT id, marketplace, started_at, finished_at, order_from, order_through, state,
      inventory_status, listings_status, orders_status, inventory_source_at, listings_source_at,
      inventory_count, listings_count, orders_count
      FROM inventory_source_runs WHERE seller=?1 AND connection_revision=?2
      ORDER BY started_at DESC,id DESC`,
  },
  {
    path: 'inventory-patrol-items',
    permission: 'erp.inventory_patrol.read',
    scope: 'seller-revision',
    sql: `SELECT r.generation AS patrol_id, r.sku, r.channel, r.sellable, r.created_at,
      r.listing_status, r.ordered, r.new_listing, r.stock_source, r.creation_source
      FROM inventory_source_runs p JOIN inventory_published_rows r ON r.generation=p.id
      WHERE p.seller=?1 AND p.connection_revision=?2 AND p.state='COMPLETE'
      ORDER BY p.started_at DESC,p.id DESC,r.sku`,
  },
  {
    path: 'inventory-order-history',
    permission: 'erp.inventory_patrol.read',
    scope: 'seller-revision',
    sql: `SELECT id, window_from, window_through, state, created_at, finished_at, pages
      FROM inventory_order_history_runs WHERE seller=?1 AND connection_revision=?2
      ORDER BY created_at DESC,id DESC`,
  },
  {
    path: 'inventory-deltas',
    permission: 'erp.inventory_patrol.read',
    scope: 'seller-revision',
    sql: `SELECT lane, watermark, last_success_at, tracked_rows FROM inventory_delta_cursors
      WHERE seller=?1 AND revision=?2 ORDER BY lane`,
  },
  {
    path: 'replenishment-trials',
    permission: 'erp.replenishment.read',
    scope: 'seller-revision',
    sql: `SELECT id, created_at, ended_at, state, updated_at, json_array_length(skus_json) AS sku_count
      FROM inventory_live_trials WHERE seller=?1 AND connection_revision=?2
      ORDER BY created_at DESC,id DESC`,
  },
  {
    path: 'replenishment-trial-items',
    permission: 'erp.replenishment.read',
    scope: 'seller-revision',
    sql: `SELECT t.id AS trial_id, j.job_id, r.id, json_extract(r.observation_json,'$.sku') AS sku,
      r.quantity, r.outcome, r.resolved_at
      FROM inventory_live_trials t JOIN inventory_live_jobs j ON j.trial_id=t.id
      JOIN inventory_replenishment_rows r ON r.job_id=j.job_id
      WHERE t.seller=?1 AND t.connection_revision=?2 ORDER BY t.created_at DESC,t.id DESC,j.job_id,r.id`,
  },
  {
    path: 'replenishment-jobs',
    permission: 'erp.replenishment.read',
    scope: 'seller-revision',
    sql: `SELECT j.id, a.generation AS patrol_id, j.channel, j.claimed_at, j.prepared_at,
      j.submitted_at, j.state
      FROM inventory_automatic_jobs a JOIN inventory_replenishment_jobs j ON j.id=a.job_id
      WHERE a.seller=?1 AND a.connection_revision=?2 ORDER BY j.claimed_at DESC,j.id DESC`,
  },
  {
    path: 'replenishment-items',
    permission: 'erp.replenishment.read',
    scope: 'seller-revision',
    sql: `SELECT r.id, r.job_id, json_extract(r.observation_json,'$.sku') AS sku,
      r.quantity, r.preflight_at, r.file_row, r.outcome, r.resolved_at
      FROM inventory_automatic_jobs a JOIN inventory_replenishment_rows r ON r.job_id=a.job_id
      WHERE a.seller=?1 AND a.connection_revision=?2 ORDER BY a.created_at DESC,a.job_id DESC,r.id DESC`,
  },
] satisfies readonly ErpDataset[]
