import type { WorkflowStep } from 'cloudflare:workers'
import { z } from 'zod'
import type { OpsBindings } from '../operations/model'
import { aggregateSyncedSales, type SyncedSale } from '../store-sales/cached-sales'
import { type DailySalesReport, dailySalesWindow, lastSalesDay } from '../store-sales/daily'
import { daysBefore } from '../store-sales/report'
import { remotePerformanceCovers, remotePerformanceIdentity } from './performance'

export const remoteDailySalesPrefix = 'remote-u4-daily-sales-'
const dailySalesKey = (seller: string, day: string) =>
  `remote-amazon/U4/daily-sales/${encodeURIComponent(seller)}/${day}.json`

export async function remoteDailySalesReport(env: Pick<OpsBindings, 'DB' | 'ARCHIVE'>, day: string) {
  const scope = await remotePerformanceIdentity(env.DB)
  if (!scope) return null
  const object = await env.ARCHIVE.get(dailySalesKey(scope.seller, day))
  const report = await object?.json<DailySalesReport>()
  return report?.seller === scope.seller ? report : null
}

export async function scheduleRemoteDailySales(env: OpsBindings, tick: number) {
  const scope = await remotePerformanceIdentity(env.DB)
  if (!scope) return
  const last = lastSalesDay(tick)
  // Refresh the last closed day while late updates are still being synchronized.
  const { start, end } = dailySalesWindow(last)
  if (!(await remotePerformanceCovers(env.DB, scope.seller, start, end))) return
  const key = dailySalesKey(scope.seller, last)
  const current = await env.ARCHIVE.head(key)
  if (current && tick - current.uploaded.getTime() < 3 * 3600000) return
  const id = `${remoteDailySalesPrefix}${last}-${Math.floor(tick / (3 * 3600000))}`
  try {
    await env.RUNNER.create({ id, params: { runId: id } })
  } catch (error) {
    if (
      !(await env.RUNNER.get(id)
        .then((run) => run.status())
        .catch(() => null))
    )
      throw error
  }
}

export async function remoteDailySalesWorkflow(env: OpsBindings, step: WorkflowStep, id: string) {
  const day = z.iso
    .date()
    .parse(id.slice(remoteDailySalesPrefix.length, remoteDailySalesPrefix.length + 10))
  return step.do('archive-u4-daily-sales', async () => {
    const scope = await remotePerformanceIdentity(env.DB)
    const window = dailySalesWindow(day)
    if (!scope || !(await remotePerformanceCovers(env.DB, scope.seller, window.start, window.end)))
      return null
    const { results } =
      await env.DB.prepare(`SELECT sku,COALESCE(SUM(quantity),0) AS units FROM performance_order_lines
      WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? GROUP BY sku ORDER BY sku`)
        .bind(scope.seller, scope.revision, window.start, window.end)
        .all<SyncedSale>()
    const [{ value }, previous] = await Promise.all([
      aggregateSyncedSales(env.DB, scope.seller, day, results, true, false),
      remoteDailySalesReport(env, daysBefore(day, 1)),
    ])
    const active = await remotePerformanceIdentity(env.DB)
    if (active?.seller !== scope.seller || active.revision !== scope.revision) return null
    const report: DailySalesReport = {
      ...value,
      seller: scope.seller,
      window,
      allSkuUnits: results.flatMap(({ sku, units }) => (sku?.trim() && units ? [[sku, units]] : [])),
      previousUnits: previous?.haul.units ?? null,
      previousJitUnits: previous?.jit.units ?? null,
    }
    await env.ARCHIVE.put(dailySalesKey(scope.seller, day), JSON.stringify(report), {
      httpMetadata: { contentType: 'application/json' },
    })
    return { day, skuCount: report.allSkuUnits?.length ?? 0 }
  })
}
