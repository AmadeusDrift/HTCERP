/** A device that never started its last bulk preflight only gets a small probe after cooling down. */
export async function bulkClaimLimit(
  db: D1Database,
  device: string,
  scope: string,
  now: number,
  limit: number,
  readGroupSize: number,
) {
  const last = await db
    .prepare(`SELECT j.state,j.preflight_id,j.submitted_at,j.lease_until
    FROM inventory_automatic_jobs a JOIN inventory_replenishment_jobs j ON j.id=a.job_id
    WHERE a.device_id=? AND a.scope_json=? AND j.channel='BULK' ORDER BY a.created_at DESC LIMIT 1`)
    .bind(device, scope)
    .first<{
      state: string
      preflight_id: string | null
      submitted_at: number | null
      lease_until: number
    }>()
  if (last?.state !== 'EXPIRED' || last.lease_until > now || last.submitted_at !== null) return limit
  if (last.preflight_id !== null) return Math.min(limit, readGroupSize)
  return now < last.lease_until + 30 * 60_000 ? 0 : 1
}
