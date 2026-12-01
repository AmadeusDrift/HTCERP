import type { WorkflowStep } from 'cloudflare:workers'
import { PublicError } from '../contracts/errors'
import { drainGroupNotifications, enqueueDelivery } from '../group-notifications/delivery'
import { salesServices, serviceGroup } from '../group-notifications/model'
import { sourceConnection, type SourceIdentity } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import { salesSkuOwners, salesTeamMembers } from './assignments'
import { abTeamSalesMessages } from './ab-team'
import { renderCTeamSales } from './c-team'
import { jitSalesRankingMessage } from './jit-ranking'
import { matchSkuTeam, salesSkuTeamPrefixes, skuTeamNames } from './team-rules'
import {
  aggregateDailySales,
  type DailySalesGroups,
  type DailySalesReport,
  dailySalesText,
  dailySalesWindow,
  lastSalesDay,
  scheduledSalesWindow,
  skuIsJimei,
} from './daily'
import { daysBefore, skuIsJit } from './report'

export interface DailySalesRun {
  id: string
  report_date: string
  status: 'running' | 'ready' | 'failed'
  report_json: string | null
  error: string | null
  updated_at: string
}

const scheduledSalesRunId = (cutoff: number, includeDaily: boolean, abOnly = false) =>
  includeDaily ? 'daily-sales-auto-' + lastSalesDay(cutoff) : `daily-sales-slot-${abOnly ? 'ab-' : ''}${cutoff}`

type SalesWindow = { start: string; end: string }
type SyncedSale = { sku: string | null; units: number }

async function syncedSalesBySku(db: D1Database, identity: SourceIdentity, window: SalesWindow) {
  const { results } = await db.prepare(`SELECT p.sku,coalesce(sum(p.quantity),0) AS units
    FROM performance_sync_state s LEFT JOIN performance_order_lines p
      ON p.seller=s.seller AND p.connection_revision=s.connection_revision
      AND p.purchased_at>=? AND p.purchased_at<?
    WHERE s.seller=? AND s.connection_revision=? AND s.coverage_from<=? AND s.through_at>=?
    GROUP BY p.sku ORDER BY p.sku`)
    .bind(window.start, window.end, identity.seller, identity.revision, window.start, window.end)
    .all<SyncedSale>()
  // A covered window with no orders still returns one zero row from the left join.
  return results.length ? results : null
}

async function readCachedSalesTotals(
  db: D1Database, seller: string, window: SalesWindow, includeDaily: boolean,
) {
  const id = scheduledSalesRunId(Date.parse(window.end), includeDaily)
  const row = await db.prepare("SELECT report_json FROM daily_sales_runs WHERE id=? AND status='ready'")
    .bind(id).first<{ report_json: string | null }>()
  if (!row?.report_json) return null
  let snapshot: DailySalesReport | null
  try {
    snapshot = JSON.parse(row.report_json) as DailySalesReport | null
  } catch {
    return null
  }
  if (snapshot?.seller !== seller || snapshot.window?.start !== window.start || snapshot.window.end !== window.end ||
      snapshot.jimei?.includedInJit !== true || !Number.isSafeInteger(snapshot.haul?.units) ||
      !Number.isSafeInteger(snapshot.jit?.units) || snapshot.jit.units < 0 || snapshot.haul.units < snapshot.jit.units) return null
  const c = snapshot.c?.units
  const jimei = snapshot.jimei.units
  const cSpecialtyUnits = typeof c === 'number' && Number.isSafeInteger(c) && c >= 0 &&
    Number.isSafeInteger(jimei) && jimei >= 0 && jimei <= snapshot.jit.units && c + jimei <= snapshot.haul.units
    ? c + jimei : null
  return { haul: snapshot.haul, jit: snapshot.jit, cSpecialtyUnits }
}

async function aggregateSyncedSales(
  db: D1Database, seller: string, date: string, sales: SyncedSale[], collectJitDetails = false,
) {
  const skus = sales.flatMap(({ sku }) => sku ? [sku] : [])
  const [ownerOf, { results }, groups, teamPrefixes] = await Promise.all([
    salesSkuOwners(db, seller, skus),
    db.prepare('SELECT sku,team FROM daily_sales_sku_teams').all<{ sku: string; team: keyof DailySalesGroups }>(),
    salesTeamMembers(db),
    salesSkuTeamPrefixes(db, seller),
  ])
  const confirmed = new Map(results.map(({ sku, team }) => [sku, team]))
  const orders = [{ id: 'cached-sales-by-sku', items: sales.map((line, index) => ({ ...line, id: String(index) })) }]
  const value = aggregateDailySales(date, orders, ownerOf, groups, (sku) => confirmed.get(sku), collectJitDetails, teamPrefixes)
  return { value, ownerOf, teamPrefixes }
}

async function syncedSalesTotals(
  db: D1Database, identity: SourceIdentity, window: SalesWindow, includeDaily: boolean, includeCSpecialty = false,
) {
  const snapshot = await readCachedSalesTotals(db, identity.seller, window, includeDaily)
  if (snapshot && (!includeCSpecialty || snapshot.cSpecialtyUnits !== null)) return snapshot
  const sales = await syncedSalesBySku(db, identity, window)
  if (!sales) return snapshot
  if (includeCSpecialty) {
    const { value } = await aggregateSyncedSales(db, identity.seller, window.start.slice(0, 10), sales)
    return {
      haul: snapshot?.haul ?? value.haul,
      jit: snapshot?.jit ?? value.jit,
      cSpecialtyUnits: value.c ? value.c.units + value.jimei.units : null,
    }
  }
  return {
    haul: { units: sales.reduce((sum, row) => sum + row.units, 0) },
    jit: { units: sales.reduce((sum, row) =>
      sum + (row.sku && (skuIsJit(row.sku) || skuIsJimei(row.sku)) ? row.units : 0), 0) },
    cSpecialtyUnits: null,
  }
}

export async function scheduleDailySales(env: OpsBindings, tick: number) {
  const slot = scheduledSalesWindow(tick)
  if (!slot) return
  const services = slot.abOnly ? ['daily-sales-ab'] : slot.includeDaily ? salesServices : ['daily-sales', 'daily-sales-c']
  if (!(await env.DB.prepare(`SELECT 1 FROM notification_routes r JOIN notification_groups g ON g.id=r.group_id
    WHERE r.service IN (${services.map(() => '?').join(',')}) AND g.enabled=1 LIMIT 1`).bind(...services).first())) return
  const cutoff = Date.parse(slot.end)
  const id = scheduledSalesRunId(cutoff, slot.includeDaily, slot.abOnly)
  try {
    await env.RUNNER.create({ id, params: { runId: id, salesTick: cutoff } })
  } catch (error) {
    // A repeated cron event can already have claimed the same report date.
    const existing = await env.RUNNER.get(id).then((instance) => instance.status()).catch(() => null)
    if (!existing) throw error
  }
}

export async function dailySalesWorkflow(
  env: OpsBindings, step: WorkflowStep, id: string, date: string, send: boolean, tick?: number,
) {
  const db = env.DB
  const slot = tick === undefined ? null : scheduledSalesWindow(tick)
  if (tick !== undefined && !slot) throw new Error('Invalid daily sales slot')
  const { start, end } = slot ?? dailySalesWindow(date)
  const reportDate = slot ? start.slice(0, 10) : date
  let report: DailySalesReport

  try {
    await step.do('start-daily-sales', async () => {
      await db.prepare(`INSERT INTO daily_sales_runs(id,report_date,status,updated_at) VALUES(?,?,'running',?)
        ON CONFLICT(id) DO NOTHING`).bind(id, reportDate, new Date().toISOString()).run()
    })
    const identity = await step.do('read-sales-source-identity', async () => {
      const source = await sourceConnection(env).catch(() => null)
      if (!source) throw new PublicError('NOT_CONFIGURED', '请先保存美国站店铺和 Amazon 连接。', 409)
      return source.identity
    })
    const { seller } = identity
    const sales = await step.do('read-synchronized-sales-cache',
      { retries: { limit: slot ? 20 : 0, delay: '2 minutes', backoff: 'constant' } }, async () => {
        await sourceConnection(env, identity)
        const cached = await syncedSalesBySku(db, identity, { start, end })
        if (!cached) throw new PublicError('DATA_INCOMPLETE', '订单缓存尚未覆盖所选统计时段。', 503)
        return cached
      })
    const previousTotals = slot?.abOnly ? null : await step.do('read-yesterday-sales-cache', () =>
      syncedSalesTotals(db, identity, slot?.previous ?? dailySalesWindow(daysBefore(date, 1)), slot?.includeDaily ?? true, true))
    const previousYearUnits = slot && !slot.abOnly ? await step.do('read-prior-year-sales', { retries: { limit: 2, delay: '15 seconds' } }, async () => {
      const currentStart = new Date(start)
      const priorStart = new Date(start)
      priorStart.setUTCFullYear(currentStart.getUTCFullYear() - 1)
      // A leap day has no exact calendar match in the previous year.
      if (priorStart.getUTCDate() !== currentStart.getUTCDate()) return null
      const duration = Date.parse(end) - currentStart.getTime()
      const from = priorStart.toISOString()
      const through = new Date(priorStart.getTime() + duration).toISOString()
      const baseline = await db.prepare(`SELECT quantity FROM daily_sales_year_baselines
        WHERE start_at=? AND end_at=? ORDER BY source LIMIT 1`).bind(from, through).first<{ quantity: number }>()
      if (baseline) return baseline.quantity
      const cached = await syncedSalesTotals(db, identity, { start: from, end: through }, slot.includeDaily)
      return cached?.haul.units ?? null
    }).catch(() => null) : null
    report = await step.do(slot ? 'save-cumulative-sales' : 'save-daily-sales', async () => {
      const { value, ownerOf, teamPrefixes } = await aggregateSyncedSales(db, seller, reportDate, sales, slot?.includeDaily)
      if (value.jitSkuUnits?.length || value.abSkuUnits?.length) {
        const { results: accounts } = await db.prepare(
          "SELECT id,username FROM accounts WHERE active=1 AND role IN ('operator','admin')",
        ).all<{ id: string; username: string }>()
        const usernames = new Map(accounts.map(({ id: accountId, username }) => [accountId, username]))
        const withOperator = ([sku, units]: [string, number, (string | null)?]): [string, number, string | null] => {
          const team = matchSkuTeam(sku, teamPrefixes)
          return [sku, units, team ? skuTeamNames[team] : usernames.get(ownerOf(sku) ?? '') ?? null]
        }
        value.jitSkuUnits = value.jitSkuUnits?.map(withOperator)
        value.abSkuUnits = value.abSkuUnits?.map(withOperator)
      }
      if (slot) {
        value.window = { start, end }
        value.seller = seller
        value.previousUnits = previousTotals?.haul.units ?? null
        value.previousJitUnits = previousTotals?.jit.units ?? null
        value.previousYearUnits = previousYearUnits
      }
      if (!slot?.abOnly) value.previousCSpecialtyUnits = previousTotals?.cSpecialtyUnits ?? null
      await db.prepare(`UPDATE daily_sales_runs SET status='ready',report_json=?,error=NULL,updated_at=? WHERE id=?`)
        .bind(JSON.stringify(value), new Date().toISOString(), id).run()
      return value
    })
  } catch (error) {
    await step.do('record-daily-sales-failure', async () => {
      const message = error instanceof PublicError ? error.message : '订单同步失败，请检查 Amazon 连接或稍后重试。'
      await db.prepare(`UPDATE daily_sales_runs SET status='failed',error=?,updated_at=? WHERE id=?`)
        .bind(message, new Date().toISOString(), id).run()
    })
    throw error
  }
  if (send) {
    if (!slot?.abOnly) await step.do('send-daily-sales', async () => {
      const group = await serviceGroup(db, 'daily-sales')
      if (!group?.enabled) return
      const content = dailySalesText(report)
      const ranking = slot?.includeDaily ? jitSalesRankingMessage(report) : null
      const base = { service: 'daily-sales' as const, groupId: group.id, accountId: null }
      await db.batch([
        enqueueDelivery(db, { ...base, id, content }),
        ...(ranking ? [enqueueDelivery(db, { ...base, id: `${id}/jit-ranking`, content: ranking })] : []),
      ])
      await drainGroupNotifications(env, 'daily-sales')
    })
    for (const [service, stepName] of [
      ['daily-sales-c', 'send-c-team-sales'],
      ['daily-sales-ab', 'send-ab-team-sales'],
    ] as const) {
      if (service === 'daily-sales-c' ? slot?.abOnly : !(slot?.abOnly || slot?.includeDaily)) continue
      await step.do(stepName, async () => {
        const group = await serviceGroup(db, service)
        if (!group?.enabled) return
        const messages = service === 'daily-sales-c' ? await renderCTeamSales(db, report) : abTeamSalesMessages(report)
        if (!messages?.length) return
        await db.batch(messages.map((content, index) => enqueueDelivery(db, {
          id: `${service}/${id}/${String(index).padStart(4, '0')}`,
          service,
          groupId: group.id,
          accountId: null,
          content,
        })))
        await drainGroupNotifications(env, service)
      })
    }
  }
  return report
}
