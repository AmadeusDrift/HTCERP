import { type InventoryObservation, inventoryKey } from './rules'

// Called in the same D1 batch that releases skipped preflight rows.
export function automaticReviewCooldown(
  db: D1Database,
  rows: InventoryObservation[],
  job: string,
  lease: string,
  preflight: string,
  now: number,
) {
  const blocked = rows.filter(
    (row) =>
      row.sellable === null || row.listingStatus === 'unknown' || row.listingStatus === 'suppressed',
  )
  if (!blocked.length) return []
  const packet = blocked.map((row) => ({
    key: inventoryKey(row),
    status: row.listingStatus,
    observation: JSON.stringify(row),
  }))
  return [
    db
      .prepare(`UPDATE inventory_replenishment_demands AS d SET retry_at=?1 + CASE
    WHEN p.value->>'$.status'='suppressed' THEN 21600000
    WHEN r.observation_json->>'$.listingStatus' IS NOT p.value->>'$.status' THEN 120000
    WHEN d.retry_at - (r.observation_json->>'$.observedAt') >= 1800000 THEN 3600000
    WHEN d.retry_at - (r.observation_json->>'$.observedAt') >= 600000 THEN 1800000
    WHEN d.retry_at - (r.observation_json->>'$.observedAt') >= 120000 THEN 600000
    ELSE 120000 END
    FROM json_each(?2) p JOIN inventory_replenishment_rows r ON r.job_id=?3 AND r.inventory_key=p.value->>'$.key'
    WHERE d.inventory_key=r.inventory_key AND d.observation_json=p.value->>'$.observation'
      AND r.outcome='PENDING' AND r.active=1 AND d.retry_at<=?1
      AND EXISTS(SELECT 1 FROM inventory_replenishment_jobs j JOIN inventory_automatic_jobs a ON a.job_id=j.id
        WHERE j.id=?3 AND j.lease_id=?4 AND j.preflight_id=?5 AND j.state='CLAIMED' AND j.lease_until>?1)`)
      .bind(now, JSON.stringify(packet), job, lease, preflight),
  ]
}
