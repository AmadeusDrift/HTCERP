import { remotePerformanceIdentity, remotePerformanceState } from './performance'

const refreshInterval = 60 * 60_000

export async function scheduleRemoteInventoryExport(db: D1Database, tick: number) {
  const scope = await remotePerformanceIdentity(db)
  if (!scope) return null
  const state = await remotePerformanceState(db, scope.seller)
  if (!state?.coverage_from || !state.through_at) return null
  return db
    .prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,created_at)
    SELECT ?,d.id,'inventory',? FROM remote_amazon_devices d JOIN remote_amazon_u4 u ON u.seller=d.seller
    WHERE d.shop='U4' AND d.seller=? AND d.revoked_at IS NULL AND d.protocol_version>=2 AND d.last_seen>?
      AND NOT EXISTS(SELECT 1 FROM remote_amazon_jobs j JOIN remote_amazon_devices owner ON owner.id=j.device_id
        WHERE owner.shop='U4' AND owner.seller=d.seller AND j.kind='inventory'
        AND (j.created_at>? OR (j.status='pending' AND owner.revoked_at IS NULL)))
    ON CONFLICT DO NOTHING RETURNING id`)
    .bind(crypto.randomUUID(), tick, scope.seller, Date.now() - 90_000, tick - refreshInterval)
    .first<{ id: string }>()
}
