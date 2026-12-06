import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Bindings } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { inventory, inventorySource } from '../partner-api/reads'
import { remoteFeeSnapshotKey } from '../store-sales/c-shirt-fees'
import { dailySalesWindow, lastSalesDay } from '../store-sales/daily'
import { exportDateRange } from '../store-sales/export-date-range'
import { performanceSkus, setPerformanceOwner } from '../store-sales/live'
import { orderCsv } from '../store-sales/order-csv'
import { salesDay } from '../store-sales/report'
import { inventoryCsvKey } from './archive'
import { remoteDailySalesReport } from './daily-sales'
import {
  remotePerformanceCovers,
  remotePerformanceIdentity,
  remotePerformanceReport,
  remotePerformanceState,
  scheduleRemotePerformance,
} from './performance'
import { remoteAmazonFailure } from './routes'

export const remoteU4Exports = new Hono<AppEnv>()

remoteU4Exports.get('/fees', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可查看配送费快照。', 403)
  const input = z
    .object({ day: z.iso.date(), product: z.enum(['shirt', 'frame']).default('shirt') })
    .parse(c.req.query())
  const scope = await remotePerformanceIdentity(c.env.DB)
  const object = scope && (await c.env.ARCHIVE.get(remoteFeeSnapshotKey(input.day, input.product)))
  const result = object && (await object.json<{ scope: string }>())
  if (!scope || result?.scope !== `${scope.seller}/${scope.revision}`)
    throw new PublicError('NOT_FOUND', '没有该日可用的 U4 配送费快照。', 404)
  return c.json(result)
})
remoteU4Exports.onError(remoteAmazonFailure)
const unavailable = () => new PublicError('DATA_INCOMPLETE', 'U4 还没有可下载的采集结果。', 409)
const headers = (filename: string) => ({
  'Content-Type': 'text/csv; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Content-Disposition': `attachment; filename="${filename}"`,
})

function closedBusinessDay(input: string | undefined) {
  const yesterday = lastSalesDay(Date.now())
  const day = z.iso.date().safeParse(input ?? yesterday)
  if (!day.success || day.data > yesterday)
    throw new PublicError('INVALID_INPUT', '请选择已结束的美西经营日。', 400)
  return { day: day.data, yesterday, ...dailySalesWindow(day.data) }
}

function orderExportDay(input: string | undefined, fallbackDay: string) {
  const today = salesDay(new Date())
  const day = z.iso.date().safeParse(input ?? fallbackDay)
  if (!day.success || day.data > today) throw new PublicError('INVALID_INPUT', '请选择美西经营日。', 400)
  return { day: day.data, today, ...dailySalesWindow(day.data) }
}

async function latestInventory(env: Bindings) {
  const { results } =
    await env.DB.prepare(`SELECT j.id,j.report_hash,j.report_source_at,j.finished_at FROM remote_amazon_jobs j
    JOIN remote_amazon_devices d ON d.id=j.device_id AND d.shop='U4' JOIN remote_amazon_u4 u ON u.seller=d.seller
    WHERE j.kind='inventory' AND j.status='ready' AND j.report_hash IS NOT NULL
    ORDER BY j.report_source_at IS NULL, j.report_source_at DESC,j.finished_at DESC LIMIT 10`).all<{
      id: string
      report_hash: string
      report_source_at: string | null
      finished_at: number
    }>()
  for (const job of results) {
    const key = inventoryCsvKey(job.id, job.report_hash)
    const object = await env.ARCHIVE.head(key)
    if (object)
      return {
        key,
        size: object.size,
        createdAt: job.report_source_at,
        cachedAt: new Date(job.finished_at).toISOString(),
      }
  }
  return null
}

remoteU4Exports.use('*', async (c, next) => {
  if (!['admin', 'operator'].includes(c.var.actor.role))
    throw new PublicError('FORBIDDEN', '仅运营和管理员可导出。', 403)
  await next()
})

remoteU4Exports.get('/performance', async (c) =>
  c.json(await remotePerformanceReport(c.env.DB, c.var.actor)),
)

remoteU4Exports.get('/sales/daily', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可查看销量归档。', 403)
  const { day } = closedBusinessDay(c.req.query('day'))
  const report = await remoteDailySalesReport(c.env, day)
  if (!report) throw unavailable()
  const { seller: _seller, ...data } = report
  return c.json({ shop: 'U4', ...data })
})

remoteU4Exports.post('/performance/sync', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可启动同步。', 403)
  const job = await scheduleRemotePerformance(c.env.DB)
  if (!job) throw new PublicError('NOT_CONFIGURED', '请确认 U4 设备已配对，或稍后再同步。', 409)
  return c.json({ id: job.id, status: 'queued' }, 202)
})

remoteU4Exports.get('/performance/skus', async (c) => {
  const query = z
    .string()
    .trim()
    .max(128)
    .parse(c.req.query('q') ?? '')
  const scope = await remotePerformanceIdentity(c.env.DB)
  if (!scope) throw unavailable()
  return c.json(await performanceSkus(c.env, c.var.actor, query, scope))
})

remoteU4Exports.post('/performance/owner', async (c) => {
  const { sku, accountId } = z
    .object({ sku: z.string().min(1).max(256), accountId: z.string().min(1).max(128).nullable() })
    .strict()
    .parse(await c.req.json())
  const scope = await remotePerformanceIdentity(c.env.DB)
  if (!scope) throw unavailable()
  await setPerformanceOwner(c.env, c.var.actor, sku, accountId, scope)
  return c.json({ ok: true })
})

remoteU4Exports.get('/inventory/source', async (c) => {
  const scope = await remotePerformanceIdentity(c.env.DB)
  if (!scope) throw unavailable()
  const snapshot = await inventorySource(c.env.DB, {
    seller: scope.seller,
    amazon_revision: scope.revision,
  })
  return c.json({ shop: 'U4', snapshot })
})

remoteU4Exports.get('/inventory/sku', async (c) => {
  const sku = z.string().min(1).max(512).parse(c.req.query('sku'))
  const scope = await remotePerformanceIdentity(c.env.DB)
  if (!scope) throw unavailable()
  const stock = await inventory(c.env.DB, { seller: scope.seller, amazon_revision: scope.revision }, sku)
  if (stock.item && stock.sourceAt) {
    const observed =
      await c.env.DB.prepare(`SELECT sellable,source_at FROM remote_amazon_stock_observations
      WHERE seller=? AND revision=? AND sku=? AND source_at>?`)
        .bind(scope.seller, scope.revision, sku, Date.parse(stock.sourceAt))
        .first<{ sellable: number; source_at: number }>()
    if (observed) {
      stock.item.sellable = observed.sellable
      stock.item.stock_source = 'FBA_INVENTORY_API'
      stock.sourceAt = new Date(observed.source_at).toISOString()
    }
  }
  return c.json({ shop: 'U4', ...stock })
})

remoteU4Exports.get('/status', async (c) => {
  const [device, inventory, scope, jobs] = await Promise.all([
    c.env.DB.prepare(`SELECT d.id,d.name,d.last_seen,d.protocol_version FROM remote_amazon_devices d
      JOIN remote_amazon_u4 u ON u.seller=d.seller WHERE d.shop='U4' AND d.revoked_at IS NULL LIMIT 1`).first<{
      id: string
      name: string
      last_seen: number
      protocol_version: number
    }>(),
    latestInventory(c.env),
    remotePerformanceIdentity(c.env.DB),
    c.env.DB.prepare(`SELECT j.kind,j.window_start,j.window_end FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON d.id=j.device_id
      JOIN remote_amazon_u4 u ON u.seller=d.seller WHERE d.shop='U4' AND d.revoked_at IS NULL AND j.status='pending'`).all<{
      kind: string
      window_start: string | null
      window_end: string | null
    }>(),
  ])
  const state = scope ? await remotePerformanceState(c.env.DB, scope.seller) : null
  const through = state?.through_at ?? null
  const range = exportDateRange(through, state?.coverage_from ?? null)
  const { day, start, end } = orderExportDay(c.req.query('day'), range.last || range.yesterday)
  const partialCovered = Boolean(
    state?.through_at && state.coverage_from && start >= state.coverage_from && start < state.through_at,
  )
  const ordersReady =
    partialCovered ||
    (scope ? await remotePerformanceCovers(c.env.DB, scope.seller, start, end, state) : false)
  return c.json({
    shop: 'U4',
    day,
    through,
    ...range,
    device: device
      ? {
          name: device.name,
          online: device.last_seen > Date.now() - 90_000,
          protocolVersion: device.protocol_version,
          ...(c.var.actor.role === 'admin' && { id: device.id }),
        }
      : null,
    orders: { ready: ordersReady, waiting: jobs.results.some((job) => job.kind === 'orders') },
    inventory: inventory
      ? { createdAt: inventory.createdAt, cachedAt: inventory.cachedAt, size: inventory.size }
      : null,
    inventoryWaiting: jobs.results.some((job) => job.kind === 'inventory'),
  })
})

remoteU4Exports.get('/inventory.csv', async (c) => {
  const latest = await latestInventory(c.env)
  const file = latest && (await c.env.ARCHIVE.get(latest.key))
  if (!latest || !file) throw unavailable()
  const stamped = (latest.createdAt ?? latest.cachedAt).replace(/[:.]/g, '-')
  return new Response(file.body, {
    headers: {
      ...headers('U4-fba-inventory-low-cost-' + stamped + '.csv'),
      'Content-Length': String(file.size),
    },
  })
})

remoteU4Exports.get('/orders.csv', async (c) => {
  const scope = await remotePerformanceIdentity(c.env.DB)
  if (!scope) throw unavailable()
  const state = await remotePerformanceState(c.env.DB, scope.seller)
  const range = exportDateRange(state?.through_at ?? null, state?.coverage_from ?? null)
  const { day, start, end } = orderExportDay(c.req.query('day'), range.last || range.yesterday)
  const through = state?.through_at ?? null
  const inContinuousRange = Boolean(
    through && state?.coverage_from && start >= state.coverage_from && start < through,
  )
  const coveredFullDay =
    inContinuousRange && through !== null && end <= through
      ? true
      : await remotePerformanceCovers(c.env.DB, scope.seller, start, end, state)
  if (!inContinuousRange && !coveredFullDay) throw unavailable()
  const effectiveEnd = coveredFullDay || !through ? end : through
  const body = await orderCsv(c.env.DB, c.var.actor, scope, start, effectiveEnd)
  const partial =
    !coveredFullDay && through && end > through ? '-through-' + through.replace(/[:.]/g, '-') : ''
  return new Response(body, { headers: headers('U4-haul-orders-' + day + partial + '.csv') })
})
