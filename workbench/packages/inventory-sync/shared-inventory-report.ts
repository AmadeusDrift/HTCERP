type Identity = { seller: string; revision: string }
type SharedReport = { id: string; requestedAt: number }
const reuseMs = 30 * 60_000

// Only GET_FBA_MYI_ALL_INVENTORY_DATA with the default options uses this registry.
export async function sharedInventoryReport(
  db: D1Database,
  identity: Identity,
  market: string,
  create: () => Promise<string>,
): Promise<SharedReport> {
  const now = Date.now()
  const owner = crypto.randomUUID()
  const key = [identity.seller, identity.revision, market]
  const claimed = await db
    .prepare(`INSERT INTO inventory_shared_reports(seller,revision,marketplace,requested_at,owner)
    VALUES(?,?,?,?,?) ON CONFLICT(seller,revision,marketplace) DO UPDATE SET
    requested_at=excluded.requested_at,owner=excluded.owner,report_id=NULL
    WHERE inventory_shared_reports.requested_at<=CASE WHEN inventory_shared_reports.report_id IS NULL THEN ? ELSE ? END`)
    .bind(...key, now, owner, now - 90_000, now - reuseMs)
    .run()
  if (!claimed.meta.changes) {
    const prior = await db
      .prepare(`SELECT report_id id,requested_at requestedAt FROM inventory_shared_reports
      WHERE seller=? AND revision=? AND marketplace=? AND requested_at>? AND report_id IS NOT NULL`)
      .bind(...key, now - reuseMs)
      .first<SharedReport>()
    if (!prior) throw Error('SOURCE_SHARED_REPORT_PENDING')
    return prior
  }
  const id = await create()
  const saved = await db
    .prepare(`UPDATE inventory_shared_reports SET report_id=?
    WHERE seller=? AND revision=? AND marketplace=? AND owner=?`)
    .bind(id, ...key, owner)
    .run()
  if (!saved.meta.changes) throw Error('SOURCE_SHARED_REPORT_SUPERSEDED')
  return { id, requestedAt: now }
}

export async function forgetInventoryReport(
  db: D1Database,
  identity: Identity,
  market: string,
  id: string,
) {
  await db
    .prepare(
      `DELETE FROM inventory_shared_reports WHERE seller=? AND revision=? AND marketplace=? AND report_id=?`,
    )
    .bind(identity.seller, identity.revision, market, id)
    .run()
}

export async function requestU2Report(
  db: D1Database,
  table: string,
  id: string,
  identity: Identity,
  market: string,
  create: () => Promise<string>,
) {
  if (table !== 'u2_inventory_refresh_runs' && table !== 'u2_inventory_daily_exports')
    throw Error('U2_INVENTORY_TABLE')
  const prior = await db
    .prepare(`SELECT report_id,requested_at,upstream_requested_at FROM ${table} WHERE id=?`)
    .bind(id)
    .first<{ report_id: string | null; requested_at: string; upstream_requested_at: number | null }>()
  if (prior?.report_id)
    return {
      id: prior.report_id,
      requestedAt: prior.upstream_requested_at ?? Date.parse(prior.requested_at),
    }
  const report = await sharedInventoryReport(db, identity, market, create)
  const saved = await db
    .prepare(`UPDATE ${table} SET report_id=?,upstream_requested_at=? WHERE id=? AND state='running'`)
    .bind(report.id, report.requestedAt, id)
    .run()
  if (!saved.meta.changes) throw Error('U2_INVENTORY_EXPORT_UNAVAILABLE')
  return report
}
