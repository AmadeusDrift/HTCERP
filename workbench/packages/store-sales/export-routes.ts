import { visibleOrderRows } from './export-ownership'
import { captainExports } from './captain-exports'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { sourceConnection } from '../inventory-sync/source'
import { u2InventorySeller } from '../inventory-sync/stock-cache'
import {
  csvRow,
  inventoryCsv,
  inventoryFile,
  inventoryGenerations,
  lowCostInventoryFile,
  lowCostStore,
  prepareCachedInventory,
  rawInventoryFile,
} from './cached-files'
import { dailySalesWindow } from './daily'
import { exportDateRange } from './export-date-range'
import { inventoryRefreshFile, rawInventoryRefreshFile, readInventoryRefresh } from './inventory-refresh'

export const exportRoutes = new Hono<AppEnv>()
exportRoutes.use('*', async (c, next) => {
  if (!['operator', 'admin'].includes(c.var.actor.role))
    throw new PublicError('FORBIDDEN', '仅运营和管理员可导出。', 403)
  c.header('Cache-Control', 'private, no-store')
  await next()
})
exportRoutes.route('/captain', captainExports)
function download(filename: string) {
  return {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + filename + '"',
    'Cache-Control': 'private, no-store',
  }
}
exportRoutes.post('/prepare-inventory', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可准备库存缓存。', 403)
  await prepareCachedInventory(c.env)
  return c.json({ ok: true })
})
async function inventoryCandidates(
  env: AppEnv['Bindings'],
  identity: { seller: string; revision: string },
  latest: Awaited<ReturnType<typeof readInventoryRefresh>>['latest'],
) {
  const runs = await inventoryGenerations(env, identity.seller, identity.revision)
  const candidates = runs.map((run) => ({
    key: inventoryFile(run.id),
    rawKey: rawInventoryFile(run.id),
    createdAt: run.inventory_source_at,
    timestamp: new Date(run.inventory_source_at ?? run.started_at).toISOString(),
  }))
  if (latest)
    candidates.push({
      key: inventoryRefreshFile(latest.id),
      rawKey: rawInventoryRefreshFile(latest.id),
      createdAt: latest.report_created_at,
      timestamp: new Date(latest.report_created_at ?? latest.requested_at).toISOString(),
    })
  const lowCost = identity.seller === u2InventorySeller
  return candidates
    .map((candidate) => ({
      ...candidate,
      key: lowCost ? lowCostInventoryFile(candidate.key) : candidate.key,
      lowCost,
    }))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
}
exportRoutes.get('/inventory.csv', async (c) => {
  const { identity } = await sourceConnection(c.env)
  const inventory = await readInventoryRefresh(c.env.DB, identity.seller, identity.revision)
  for (const candidate of await inventoryCandidates(c.env, identity, inventory.latest)) {
    const file = await c.env.ARCHIVE.get(candidate.key)
    // Published U2 archives from before this filter still have their original TSV.
    const raw = !file && candidate.lowCost ? await c.env.ARCHIVE.get(candidate.rawKey) : null
    const body = file?.body ?? (raw && inventoryCsv(raw.body, lowCostStore))
    if (body) {
      const date = new Date(candidate.timestamp).toISOString().replace(/[:.]/g, '-')
      return new Response(body, {
        headers: {
          ...download(
            'spapi-' +
              encodeURIComponent(identity.seller) +
              '-fba-inventory-' +
              (candidate.lowCost ? 'low-cost-' : '') +
              date +
              '.csv',
          ),
          ...(file && { 'Content-Length': String(file.size) }),
        },
      })
    }
  }
  throw new PublicError('DATA_INCOMPLETE', '首份库存 CSV 正在等待后台准备。', 409)
})
type OrderLine = {
  order_id: string
  item_id: string
  purchased_at: string
  updated_at: string
  sku: string | null
  asin: string | null
  title: string
  status: string | null
  quantity: number
  cancelled: number
  item_cents: number | null
}
exportRoutes.get('/orders.csv', async (c) => {
  const day = z.iso.date().safeParse(c.req.query('day'))
  if (!day.success) throw new PublicError('INVALID_INPUT', '请选择美西经营日。', 400)
  const { identity } = await sourceConnection(c.env)
  const { start, end } = dailySalesWindow(day.data)
  const state = await c.env.DB.prepare(
    'SELECT coverage_from,through_at FROM performance_sync_state WHERE seller=? AND connection_revision=?',
  )
    .bind(identity.seller, identity.revision)
    .first<{ coverage_from: string; through_at: string | null }>()
  if (!state?.through_at || start < state.coverage_from || start >= state.through_at)
    throw new PublicError('DATA_INCOMPLETE', '该日尚无可导出的订单缓存。', 409)
  const { results } =
    await c.env.DB.prepare(`SELECT order_id,item_id,purchased_at,updated_at,sku,asin,title,status,quantity,cancelled,item_cents FROM performance_order_lines
    WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? ORDER BY purchased_at,order_id,item_id`)
      .bind(identity.seller, identity.revision, start, end < state.through_at ? end : state.through_at)
      .all<OrderLine>()
  const rows = await visibleOrderRows(c.env.DB, c.var.actor, identity.seller, results)
  const head = csvRow([
    '订单号',
    '订单行号',
    '下单时间（UTC）',
    '更新时间（UTC）',
    'SKU',
    'ASIN',
    '商品名称',
    '订单状态',
    '订购件数',
    '已取消',
    '商品金额（USD）',
  ])
  const body = rows
    .map((r) =>
      csvRow([
        r.order_id,
        r.item_id,
        r.purchased_at,
        r.updated_at,
        r.sku,
        r.asin,
        r.title,
        r.status,
        r.quantity,
        r.cancelled ? '是' : '否',
        r.item_cents === null ? null : (r.item_cents / 100).toFixed(2),
      ]),
    )
    .join('')
  const partial = end > state.through_at ? '-through-' + state.through_at.replace(/[:.]/g, '-') : ''
  return new Response('\ufeff' + head + body, {
    headers: download(
      'spapi-' + encodeURIComponent(identity.seller) + '-haul-orders-' + day.data + partial + '.csv',
    ),
  })
})
exportRoutes.get('/', (c) => c.redirect('/performance', 302))
exportRoutes.get('/status', async (c) => {
  const { identity } = await sourceConnection(c.env)
  const inventory = await readInventoryRefresh(c.env.DB, identity.seller, identity.revision)
  let snapshot = ''
  let size = 0
  let inventoryReportCreatedAt: string | null = null
  let inventoryCachedAt: string | null = null
  for (const candidate of await inventoryCandidates(c.env, identity, inventory.latest)) {
    const file =
      (await c.env.ARCHIVE.head(candidate.key)) ??
      (candidate.lowCost ? await c.env.ARCHIVE.head(candidate.rawKey) : null)
    if (file) {
      snapshot = new Date(candidate.timestamp).toISOString()
      inventoryReportCreatedAt = candidate.createdAt ? snapshot : null
      inventoryCachedAt = file.uploaded.toISOString()
      size = file.size
      break
    }
  }
  const state = await c.env.DB.prepare(
    'SELECT through_at,coverage_from FROM performance_sync_state WHERE seller=? AND connection_revision=?',
  )
    .bind(identity.seller, identity.revision)
    .first<{ through_at: string | null; coverage_from: string }>()
  const through = state?.through_at ?? null
  const shop =
    await c.env.DB.prepare(`SELECT s.title FROM captainbi_stores s JOIN captainbi_connection c ON s.revision=c.nonce
    WHERE s.seller=? AND s.active=1 AND s.country='US' AND s.currency='USD' ORDER BY s.id LIMIT 1`)
      .bind(identity.seller)
      .first<string>('title')
  return c.json({
    shop: shop || identity.seller,
    through,
    snapshot: snapshot || null,
    size,
    inventoryReportCreatedAt,
    inventoryCachedAt,
    inventoryRefreshState: inventory.refresh?.state ?? null,
    inventoryStockThrough: inventory.stockThrough,
    ...exportDateRange(through, state?.coverage_from ?? null),
  })
})
