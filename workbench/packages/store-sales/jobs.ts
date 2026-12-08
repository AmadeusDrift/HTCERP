import type { WorkflowStep } from 'cloudflare:workers'
import { PublicError } from '../contracts/errors'
import { drainGroupNotifications, enqueueDelivery } from '../group-notifications/delivery'
import { serviceGroup } from '../group-notifications/model'
import { type SourceIdentity, sourceConnection } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import { readProductSalesAttributes } from '../product-data/records'
import { prepareSalesGapWrite } from '../product-data/sales-gaps'
import { readSalesProductIdentities } from '../product-data/sales-identities'
import { aTeamSalesMessages } from './a-team'
import { abTeamSalesMessages } from './ab-team'
import { salesSkuOwners } from './assignments'
import { cSalesOwner, cSalesOwners, renderCTeamSales } from './c-team'
import { aggregateSyncedSales, type SyncedSale } from './cached-sales'
import {
  additionalSalesWindow,
  type DailySalesReport,
  dailySalesText,
  dailySalesWindow,
  groupASalesWindow,
  lastSalesDay,
  scheduledSalesWindow,
  skuIsJimei,
} from './daily'
import { archivedHaulWindowUnits } from './history-archive'
import { allProductSalesRankingMessage, jitSalesRankingMessage } from './jit-ranking'
import { daysBefore, skuIsJit } from './report'
import { matchSkuTeam, skuTeamNames } from './team-rules'
import { renderU2FullStoreRanking, u2SalesSeller } from './u2-full-store-ranking'

export interface DailySalesRun {
  id: string
  report_date: string
  status: 'running' | 'ready' | 'failed'
  report_json: string | null
  error: string | null
  updated_at: string
}

const scheduledSalesRunId = (cutoff: number, includeDaily: boolean, abOnly = false) =>
  includeDaily
    ? 'daily-sales-auto-' + lastSalesDay(cutoff)
    : `daily-sales-slot-${abOnly ? 'ab-' : ''}${cutoff}`
const additionalSalesPrefix = 'daily-sales-slot-extra-'
const additionalSalesRunId = (cutoff: number) => additionalSalesPrefix + cutoff
const groupASalesPrefix = 'daily-sales-slot-a-'
const groupASalesRunId = (cutoff: number) => groupASalesPrefix + cutoff

type SalesWindow = { start: string; end: string }

async function syncedSalesBySku(db: D1Database, identity: SourceIdentity, window: SalesWindow) {
  const { results } = await db
    .prepare(`SELECT p.sku,coalesce(sum(p.quantity),0) AS units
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
  db: D1Database,
  seller: string,
  window: SalesWindow,
  includeDaily: boolean,
) {
  const cutoff = Date.parse(window.end)
  const id = scheduledSalesRunId(cutoff, includeDaily)
  const row = await db
    .prepare(
      "SELECT report_json FROM daily_sales_runs WHERE id IN (?,?) AND status='ready' ORDER BY id LIMIT 1",
    )
    .bind(id, additionalSalesRunId(cutoff))
    .first<{ report_json: string | null }>()
  if (!row?.report_json) return null
  let snapshot: DailySalesReport | null
  try {
    snapshot = JSON.parse(row.report_json) as DailySalesReport | null
  } catch {
    return null
  }
  if (
    snapshot?.seller !== seller ||
    snapshot.window?.start !== window.start ||
    snapshot.window.end !== window.end ||
    snapshot.jimei?.includedInJit !== true ||
    !Number.isSafeInteger(snapshot.haul?.units) ||
    !Number.isSafeInteger(snapshot.jit?.units) ||
    snapshot.jit.units < 0 ||
    snapshot.haul.units < snapshot.jit.units
  )
    return null
  const c = snapshot.c?.units
  const jimei = snapshot.jimei.units
  const jimeiJit = snapshot.teamJit?.jimei?.units ?? 0
  const cSpecialtyUnits =
    (c === undefined || c === null || (Number.isSafeInteger(c) && c >= 0)) &&
    Number.isSafeInteger(jimei) &&
    jimei >= 0 &&
    Number.isSafeInteger(jimeiJit) &&
    jimeiJit >= 0 &&
    jimeiJit <= snapshot.jit.units &&
    (typeof c === 'number' || jimei > 0) &&
    (c ?? 0) + jimei <= snapshot.haul.units
      ? (c ?? 0) + jimei
      : null
  return { haul: snapshot.haul, jit: snapshot.jit, cSpecialtyUnits }
}

async function syncedSalesTotals(
  db: D1Database,
  identity: SourceIdentity,
  window: SalesWindow,
  includeDaily: boolean,
  includeCSpecialty = false,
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
      cSpecialtyUnits:
        value.c || value.jimei.units > 0 ? (value.c?.units ?? 0) + value.jimei.units : null,
    }
  }
  return {
    haul: { units: sales.reduce((sum, row) => sum + row.units, 0) },
    jit: {
      units: sales.reduce(
        (sum, row) => sum + (row.sku && (skuIsJit(row.sku) || skuIsJimei(row.sku)) ? row.units : 0),
        0,
      ),
    },
    cSpecialtyUnits: null,
  }
}

export async function scheduleDailySales(env: OpsBindings, tick: number) {
  const trigger = new Date(tick)
  const isDailyTrigger = trigger.getUTCHours() === 8 && trigger.getUTCMinutes() === 10
  // Start the daily workflow at 16:10 UTC+8, using the 16:00 reporting cutoff.
  const slot = scheduledSalesWindow(isDailyTrigger ? trigger.setUTCMinutes(0, 0, 0) : tick)
  if (!slot) return
  if (slot.includeDaily && !isDailyTrigger) return
  const services = slot.abOnly
    ? ['daily-sales-ab']
    : slot.includeDaily
      ? ['daily-sales', 'daily-sales-c', 'daily-sales-ab']
      : ['daily-sales', 'daily-sales-c']
  if (
    !(await env.DB.prepare(`SELECT 1 FROM notification_routes r JOIN notification_groups g ON g.id=r.group_id
    WHERE r.service IN (${services.map(() => '?').join(',')}) AND g.enabled=1 LIMIT 1`)
      .bind(...services)
      .first())
  )
    return
  const cutoff = Date.parse(slot.end)
  await startSalesSlot(env, cutoff, scheduledSalesRunId(cutoff, slot.includeDaily, slot.abOnly))
}

export async function scheduleAdditionalSales(env: OpsBindings, tick: number) {
  const slot = additionalSalesWindow(tick)
  if (!slot || !(await serviceGroup(env.DB, 'daily-sales-extra'))?.enabled) return
  const cutoff = Date.parse(slot.end)
  await startSalesSlot(env, cutoff, additionalSalesRunId(cutoff))
}

export async function scheduleGroupASales(env: OpsBindings, tick: number) {
  const trigger = new Date(tick)
  const isAfternoonTrigger = trigger.getUTCHours() === 8 && trigger.getUTCMinutes() === 10
  // Start the afternoon A-team ranking at 16:10 UTC+8, using the 16:00 reporting cutoff.
  const slot = groupASalesWindow(isAfternoonTrigger ? trigger.setUTCMinutes(0, 0, 0) : tick)
  if (!slot) return
  if (slot.includeDaily && !isAfternoonTrigger) return
  if (!(await serviceGroup(env.DB, 'daily-sales-a'))?.enabled) return
  const cutoff = Date.parse(slot.end)
  await startSalesSlot(env, cutoff, groupASalesRunId(cutoff))
}

export async function needsSalesCacheRefresh(env: OpsBindings, cutoff: number) {
  return (
    !!scheduledSalesWindow(cutoff) ||
    (!!additionalSalesWindow(cutoff) && !!(await serviceGroup(env.DB, 'daily-sales-extra'))?.enabled) ||
    (!!groupASalesWindow(cutoff) && !!(await serviceGroup(env.DB, 'daily-sales-a'))?.enabled)
  )
}

async function startSalesSlot(env: OpsBindings, cutoff: number, id: string) {
  try {
    await env.RUNNER.create({ id, params: { runId: id, salesTick: cutoff } })
  } catch (error) {
    // A repeated cron event can already have claimed the same report date.
    const existing = await env.RUNNER.get(id)
      .then((instance) => instance.status())
      .catch(() => null)
    if (!existing) throw error
  }
}

export async function dailySalesWorkflow(
  env: OpsBindings,
  step: WorkflowStep,
  id: string,
  date: string,
  send: boolean,
  tick?: number,
) {
  const db = env.DB
  const additional = id.startsWith(additionalSalesPrefix)
  const groupAOnly = id.startsWith(groupASalesPrefix)
  const slot =
    tick === undefined
      ? null
      : additional
        ? additionalSalesWindow(tick, true)
        : groupAOnly
          ? groupASalesWindow(tick)
          : scheduledSalesWindow(tick, true)
  if (tick !== undefined && !slot) throw new Error('Invalid daily sales slot')
  const abOnly = slot && 'abOnly' in slot && slot.abOnly
  const skipComparisons = Boolean(abOnly || groupAOnly)
  const { start, end } = slot ?? dailySalesWindow(date)
  const reportDate = slot ? start.slice(0, 10) : date
  let report: DailySalesReport

  try {
    await step.do('start-daily-sales', async () => {
      await db
        .prepare(`INSERT INTO daily_sales_runs(id,report_date,status,updated_at) VALUES(?,?,'running',?)
        ON CONFLICT(id) DO NOTHING`)
        .bind(id, reportDate, new Date().toISOString())
        .run()
    })
    const identity = await step.do('read-sales-source-identity', async () => {
      const source = await sourceConnection(env).catch(() => null)
      if (!source) throw new PublicError('NOT_CONFIGURED', '请先保存美国站店铺和 Amazon 连接。', 409)
      return source.identity
    })
    const { seller } = identity
    const sales = await step.do(
      'read-synchronized-sales-cache',
      { retries: { limit: slot ? 20 : 0, delay: '2 minutes', backoff: 'constant' } },
      async () => {
        await sourceConnection(env, identity)
        const cached = await syncedSalesBySku(db, identity, { start, end })
        if (!cached) throw new PublicError('DATA_INCOMPLETE', '订单缓存尚未覆盖所选统计时段。', 503)
        return cached
      },
    )
    const previousTotals = skipComparisons
      ? null
      : await step.do('read-yesterday-sales-cache', () =>
          syncedSalesTotals(
            db,
            identity,
            slot?.previous ?? dailySalesWindow(daysBefore(date, 1)),
            slot?.includeDaily ?? true,
            true,
          ),
        )
    const previousYearUnits =
      slot && !skipComparisons
        ? await step
            .do('read-prior-year-sales', { retries: { limit: 2, delay: '15 seconds' } }, async () => {
              const currentStart = new Date(start)
              const priorStart = new Date(start)
              priorStart.setUTCFullYear(currentStart.getUTCFullYear() - 1)
              // A leap day has no exact calendar match in the previous year.
              if (priorStart.getUTCDate() !== currentStart.getUTCDate()) return null
              const duration = Date.parse(end) - currentStart.getTime()
              const from = priorStart.toISOString()
              const through = new Date(priorStart.getTime() + duration).toISOString()
              const baseline = await db
                .prepare(`SELECT quantity FROM daily_sales_year_baselines
        WHERE start_at=? AND end_at=? ORDER BY source LIMIT 1`)
                .bind(from, through)
                .first<{ quantity: number }>()
              if (baseline) return baseline.quantity
              const cached = await syncedSalesTotals(
                db,
                identity,
                { start: from, end: through },
                slot.includeDaily,
              )
              return cached?.haul.units ?? archivedHaulWindowUnits(env.ARCHIVE, seller, from, through)
            })
            .catch(() => null)
        : null
    report = await step.do(slot ? 'save-cumulative-sales' : 'save-daily-sales', async () => {
      const { value, ownerOf, groups, teamPrefixes } = await aggregateSyncedSales(
        db,
        seller,
        reportDate,
        sales,
        slot?.includeDaily,
      )
      if (slot?.includeDaily && !additional && !groupAOnly) {
        value.allSkuUnits = sales.flatMap(({ sku, units }) =>
          sku?.trim() && units ? [[sku, units]] : [],
        )
      }
      let usernames = new Map<string, string>()
      if (
        value.jitSkuUnits?.length ||
        value.aSkuUnits?.length ||
        value.abSkuUnits?.length ||
        value.allSkuUnits?.length ||
        value.jimeiSkuUnits?.length
      ) {
        const { results: accounts } = await db
          .prepare("SELECT id,username FROM accounts WHERE active=1 AND role IN ('operator','admin')")
          .all<{ id: string; username: string }>()
        usernames = new Map(accounts.map(({ id: accountId, username }) => [accountId, username]))
        const withOperator = ([sku, units]: [string, number, (string | null)?]): [
          string,
          number,
          string | null,
        ] => {
          const team = matchSkuTeam(sku, teamPrefixes)
          return [sku, units, team ? skuTeamNames[team] : (usernames.get(ownerOf(sku) ?? '') ?? null)]
        }
        value.jitSkuUnits = value.jitSkuUnits?.map(withOperator)
        value.aSkuUnits = value.aSkuUnits?.map(withOperator)
        value.abSkuUnits = value.abSkuUnits?.map(withOperator)
        value.allSkuUnits = value.allSkuUnits?.map(withOperator)
      }
      const productSkus = [
        value.cSkuUnits,
        value.aSkuUnits,
        value.abSkuUnits,
        value.jitSkuUnits,
        value.jimeiSkuUnits,
        value.allSkuUnits,
      ].flatMap((rows) => rows?.map(([sku]) => sku) ?? [])
      if (productSkus.length) {
        const attributes = await readProductSalesAttributes(db, productSkus)
        const products = [...attributes]
        const names = products.flatMap(([sku, product]) => (product.name ? [[sku, product.name]] : []))
        const operators = new Map(
          products.flatMap(([sku, product]) =>
            product.operator ? [[sku, product.operator] as const] : [],
          ),
        )
        if (value.cSkuUnits?.length) {
          const ownerRules = (await cSalesOwners(db)).sort((a, b) => b.prefix.length - a.prefix.length)
          for (const [sku] of value.cSkuUnits) {
            const owner = operators.get(sku) ?? cSalesOwner(sku, ownerRules)
            if (owner) operators.set(sku, owner)
          }
        }
        if (value.jimeiSkuUnits?.length && groups.jimei.length) {
          const jimeiAccounts = new Set(groups.jimei)
          for (const [sku] of value.jimeiSkuUnits) {
            if (operators.has(sku)) continue
            const ownerAccountId = ownerOf(sku)
            if (ownerAccountId && jimeiAccounts.has(ownerAccountId)) {
              const ownerName = usernames.get(ownerAccountId)
              if (ownerName) operators.set(sku, ownerName)
            }
          }
        }
        if (names.length) value.productNamesBySku = Object.fromEntries(names)
        if (operators.size) value.productOperatorsBySku = Object.fromEntries(operators)
        value.salesProductIdentitiesBySku = Object.fromEntries(
          await readSalesProductIdentities(db, seller, [...new Set(productSkus)], attributes),
        )
      }
      value.seller = seller
      if (slot) {
        value.window = { start, end }
        value.previousUnits = previousTotals?.haul.units ?? null
        value.previousJitUnits = previousTotals?.jit.units ?? null
        value.previousYearUnits = previousYearUnits
      }
      if (!skipComparisons) value.previousCSpecialtyUnits = previousTotals?.cSpecialtyUnits ?? null
      const captureGaps = Boolean(slot && send)
      const saveGaps = captureGaps ? await prepareSalesGapWrite(db, id, seller, end, value) : []
      if (captureGaps) value.productGapsCaptured = true
      const saveReport = db
        .prepare(
          `UPDATE daily_sales_runs SET status='ready',report_json=?,error=NULL,updated_at=? WHERE id=?`,
        )
        .bind(JSON.stringify(value), new Date().toISOString(), id)
      await db.batch([saveReport, ...saveGaps])
      return value
    })
  } catch (error) {
    await step.do('record-daily-sales-failure', async () => {
      const message =
        error instanceof PublicError ? error.message : '订单同步失败，请检查 Amazon 连接或稍后重试。'
      await db
        .prepare(`UPDATE daily_sales_runs SET status='failed',error=?,updated_at=? WHERE id=?`)
        .bind(message, new Date().toISOString(), id)
        .run()
    })
    throw error
  }
  if (send && additional) {
    await step.do('send-additional-sales', async () => {
      const service = 'daily-sales-extra'
      const group = await serviceGroup(db, service)
      if (!group?.enabled) return
      const messages = await additionalSalesMessages(db, report)
      await db.batch(
        messages.map((content, index) =>
          enqueueDelivery(db, {
            id: `${service}/${id}/${String(index).padStart(4, '0')}`,
            service,
            groupId: group.id,
            accountId: null,
            content,
          }),
        ),
      )
      await drainGroupNotifications(env, service)
    })
  } else if (send && groupAOnly) {
    await step.do('send-a-team-sales', async () => {
      const service = 'daily-sales-a'
      const group = await serviceGroup(db, service)
      if (!group?.enabled) return
      const messages = aTeamSalesMessages(report)
      if (!messages?.length) return
      await db.batch(
        messages.map((content, index) =>
          enqueueDelivery(db, {
            id: `${service}/${id}/${String(index).padStart(4, '0')}`,
            service,
            groupId: group.id,
            accountId: null,
            content,
          }),
        ),
      )
      await drainGroupNotifications(env, service)
    })
  } else if (send) {
    if (!abOnly)
      await step.do('send-daily-sales', async () => {
        const group = await serviceGroup(db, 'daily-sales')
        if (!group?.enabled) return
        const content = dailySalesText(report)
        const ranking = slot?.includeDaily ? jitSalesRankingMessage(report) : null
        const allProducts =
          slot?.includeDaily && report.seller !== u2SalesSeller
            ? allProductSalesRankingMessage(report)
            : null
        const base = { service: 'daily-sales' as const, groupId: group.id, accountId: null }
        await db.batch([
          enqueueDelivery(db, { ...base, id, content }),
          ...(ranking
            ? [enqueueDelivery(db, { ...base, id: `${id}/jit-ranking`, content: ranking })]
            : []),
          ...(allProducts
            ? [enqueueDelivery(db, { ...base, id: `${id}/product-ranking`, content: allProducts })]
            : []),
        ])
        await drainGroupNotifications(env, 'daily-sales')
      })
    for (const [service, stepName] of [
      ['daily-sales-c', 'send-c-team-sales'],
      ['daily-sales-ab', 'send-ab-team-sales'],
    ] as const) {
      if (service === 'daily-sales-c' ? abOnly : !(abOnly || slot?.includeDaily)) continue
      await step.do(stepName, async () => {
        const group = await serviceGroup(db, service)
        if (!group?.enabled) return
        const messages =
          service === 'daily-sales-c' ? await renderCTeamSales(db, report) : abTeamSalesMessages(report)
        if (!messages?.length) return
        await db.batch(
          messages.map((content, index) =>
            enqueueDelivery(db, {
              id: `${service}/${id}/${String(index).padStart(4, '0')}`,
              service,
              groupId: group.id,
              accountId: null,
              content,
            }),
          ),
        )
        await drainGroupNotifications(env, service)
      })
    }
  }
  if (
    send &&
    !additional &&
    !groupAOnly &&
    !abOnly &&
    slot?.includeDaily &&
    report.seller === u2SalesSeller &&
    report.allSkuUnits
  ) {
    await step.do('send-u2-full-store-ranking', async () => {
      const group = await serviceGroup(db, 'daily-sales')
      if (!group?.enabled) return
      const input = await prepareU2FullStoreInput(db, report)
      if (!input) return
      const messages = renderU2FullStoreRanking(input.report, input.identities)
      await db.batch(
        messages.map((content, index) =>
          enqueueDelivery(db, {
            service: 'daily-sales',
            groupId: group.id,
            accountId: null,
            content,
            id: index ? `${id}/product-ranking/${index + 1}` : `${id}/product-ranking`,
          }),
        ),
      )
      await drainGroupNotifications(env, 'daily-sales')
    })
  }
  return report
}

async function prepareU2FullStoreInput(db: D1Database, report: DailySalesReport) {
  if (!report.allSkuUnits || report.seller !== u2SalesSeller) return null
  const skus = [...new Set(report.allSkuUnits.map(([sku]) => sku))]
  const [attributes, ownerOf, { results: accounts }] = await Promise.all([
    readProductSalesAttributes(db, skus),
    salesSkuOwners(db, report.seller, skus),
    db
      .prepare("SELECT id,username FROM accounts WHERE active=1 AND role IN ('operator','admin')")
      .all<{ id: string; username: string }>(),
  ])
  const identities = await readSalesProductIdentities(db, report.seller, skus, attributes)
  const usernames = new Map(accounts.map(({ id, username }) => [id, username]))
  const allSkuUnits = report.allSkuUnits.map(
    ([sku, units, previous]): NonNullable<DailySalesReport['allSkuUnits']>[number] => [
      sku,
      units,
      usernames.get(ownerOf(sku) ?? '') ?? (attributes.get(sku)?.operator || previous),
    ],
  )
  return { report: { ...report, allSkuUnits }, identities }
}

export async function additionalSalesMessages(db: D1Database, report: DailySalesReport, trial = false) {
  const prefix = trial ? '【测试】' : ''
  const cMessages = await renderCTeamSales(db, report, trial)
  return [
    prefix + dailySalesText(report),
    ...(cMessages ?? [prefix + '【C 组专项销量】\n本时段的 C 组明细暂不可用。']),
  ]
}
