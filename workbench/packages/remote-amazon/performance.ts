import type { Actor } from '../../apps/api/src/access'
import { performanceReportForScope } from '../store-sales/live'
import { performanceCoverageStart, performanceWindow } from '../store-sales/performance-window'
import type { StoreSales } from '../store-sales/report'

export const remoteU4Revision = 'remote-amazon:U4:ATVPDKIKX0DER'

export const remotePerformanceIdentity = async (db: D1Database) => {
  const scope = await db
    .prepare(`SELECT seller FROM remote_amazon_u4 u
    WHERE NOT EXISTS(SELECT 1 FROM title_audit_store s WHERE s.singleton=1 AND s.seller=u.seller)`)
    .first<{ seller: string }>()
  return scope ? { seller: scope.seller, revision: remoteU4Revision } : null
}

const savedWindows = `SELECT MIN(CASE WHEN j.order_basis='created' THEN j.window_start END) AS coverage_from,
  MAX(j.window_end) AS through_at FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON d.id=j.device_id
  WHERE d.shop='U4' AND d.seller=? AND j.kind='orders' AND j.performance_sync=1 AND j.status='ready'`

const activeDevice = `SELECT d.id FROM remote_amazon_devices d JOIN remote_amazon_u4 u ON u.seller=d.seller
  WHERE u.seller=? AND d.shop='U4' AND d.revoked_at IS NULL AND d.protocol_version>=2
  AND NOT EXISTS(SELECT 1 FROM title_audit_store s WHERE s.singleton=1 AND s.seller=d.seller)`

type State = { coverage_from: string | null; through_at: string | null }
export const remotePerformanceState = (db: D1Database, seller: string) =>
  db.prepare(savedWindows).bind(seller).first<State>()
type Job = {
  id: string
  status: 'pending' | 'ready' | 'failed'
  finished_at: number | null
  created_at: number
  order_page: number
  lines: number
}

const inWindow = (state: State | null, start: string, end: string) =>
  Boolean(
    state?.coverage_from && state.through_at && state.coverage_from <= start && state.through_at >= end,
  )

export async function remotePerformanceCovers(
  db: D1Database,
  seller: string,
  start: string,
  end: string,
  state?: State | null,
) {
  if (
    inWindow(
      state === undefined ? await db.prepare(savedWindows).bind(seller).first<State>() : state,
      start,
      end,
    )
  )
    return true
  return Boolean(
    await db
      .prepare(`SELECT 1 FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON d.id=j.device_id
    WHERE d.shop='U4' AND d.seller=? AND j.kind='orders' AND j.order_basis='created' AND j.status='ready'
      AND j.window_start<=? AND j.window_end>=? LIMIT 1`)
      .bind(seller, start, end)
      .first(),
  )
}

export async function scheduleRemotePerformance(db: D1Database, now = Date.now()) {
  const identity = await remotePerformanceIdentity(db)
  if (!identity) return null
  const device = await db.prepare(activeDevice).bind(identity.seller).first<{ id: string }>()
  if (!device) return null
  const state = await db.prepare(savedWindows).bind(identity.seller).first<State>()
  const window = performanceWindow(
    now,
    state?.coverage_from ?? performanceCoverageStart(now),
    state?.through_at ?? null,
  )
  if (window) {
    await db
      .prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,created_at,window_start,window_end,order_basis,performance_sync)
      SELECT ?,d.id,'orders',?,?,?,?,1 FROM (${activeDevice}) d WHERE d.id=?
      AND NOT EXISTS(SELECT 1 FROM remote_amazon_jobs j WHERE j.device_id=d.id AND j.performance_sync=1
        AND j.kind='orders' AND j.status='ready' AND j.window_end>=?) ON CONFLICT DO NOTHING`)
      .bind(
        crypto.randomUUID(),
        now,
        window.from,
        window.through,
        window.basis,
        identity.seller,
        device.id,
        window.through,
      )
      .run()
  }
  return db
    .prepare(
      `SELECT id,status FROM remote_amazon_jobs WHERE device_id=? AND kind='orders' AND status='pending'`,
    )
    .bind(device.id)
    .first<Pick<Job, 'id' | 'status'>>()
}

export async function remotePerformanceReport(
  db: D1Database,
  actor: Pick<Actor, 'id' | 'role'>,
  now = new Date(),
) {
  const identity = await remotePerformanceIdentity(db)
  if (!identity) return performanceReportForScope(db, actor, now, null)
  const [state, device, latest] = await Promise.all([
    db.prepare(savedWindows).bind(identity.seller).first<State>(),
    db.prepare(activeDevice).bind(identity.seller).first<{ id: string }>(),
    db
      .prepare(`SELECT j.id,j.status,j.finished_at,j.created_at,j.order_page,
      COALESCE((SELECT SUM(p.line_count) FROM remote_amazon_order_pages p WHERE p.job_id=j.id),0) AS lines
      FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON j.device_id=d.id
      WHERE d.shop='U4' AND d.seller=? AND j.kind='orders' AND (j.status!='pending' OR d.revoked_at IS NULL)
      ORDER BY j.created_at DESC,j.id DESC LIMIT 1`)
      .bind(identity.seller)
      .first<Job>(),
  ])
  const status: NonNullable<StoreSales['sync']>['status'] = !device
    ? 'not_configured'
    : !latest
      ? 'idle'
      : latest.status === 'pending'
        ? latest.order_page > 1
          ? 'running'
          : 'queued'
        : latest.status === 'ready'
          ? 'complete'
          : 'failed'
  return performanceReportForScope(
    db,
    actor,
    now,
    identity,
    {
      status,
      coverageFrom: state?.coverage_from ?? null,
      through: state?.through_at ?? null,
      updatedAt: latest ? new Date(latest.finished_at ?? latest.created_at).toISOString() : null,
      pages: Math.max(0, (latest?.order_page ?? 1) - 1),
      lines: latest?.lines ?? 0,
      error: status === 'failed' ? '异地订单同步中断，已保留上次完成的数据。' : null,
    },
    (start, end) => remotePerformanceCovers(db, identity.seller, start, end, state),
  )
}
