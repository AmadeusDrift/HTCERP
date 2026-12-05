import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { captainConnection } from '../captainbi/connection'
import { syncCaptainPage } from '../captainbi/sales'
import { authorizedCaptainStore } from '../captainbi/stores'
import { PublicError } from '../contracts/errors'
import { csvRow } from './cached-files'
import { dailySalesWindow, lastSalesDay } from './daily'
import { visibleOrderRows } from './export-ownership'

const directory = `SELECT s.* FROM captainbi_stores s JOIN captainbi_connection c ON c.nonce=s.revision
 WHERE s.active=1 AND s.country='US' AND s.currency='USD'`
const same =
  'r.revision=s.revision AND r.store_id=s.id AND r.seller=s.seller AND r.site_id=s.site_id AND r.channel_hash=s.channel_hash'
const scope = 'revision=? AND store_id=? AND seller=? AND site_id=? AND channel_hash=? AND day=?'
const runQuery = `SELECT r.id,r.completed_at,r.next_page FROM captainbi_sales_runs r JOIN (${directory}) s ON ${same}
 WHERE s.id=? AND r.business_date=? AND r.next_page>1 ORDER BY (r.completed_at IS NOT NULL) DESC,r.modified_until DESC LIMIT 1`
const inventoryQuery = `FROM captainbi_inventory_export_pages r JOIN (${directory}) s ON ${same}
 WHERE s.id=? AND r.day=? AND r.rows_json IS NOT NULL`
type Store = {
  id: number
  title: string
  seller: string
  revision: string
  site_id: number
  channel_hash: string
}
type Run = { id: string; completed_at: string | null; next_page: number }
const unavailable = () => new PublicError('DATA_INCOMPLETE', '这家店所选日期尚无缓存。', 409)
// US store IDs in the current Captain BI directory. These rules apply only to inventory.
const u2StoreId = 11154
const u4StoreId = 6535
function captainInventoryMode(storeId: number) {
  if (storeId === u2StoreId) return 'amazon-cache'
  if (storeId === u4StoreId) return 'paused'
  return 'captain'
}
function requireCaptainInventory(storeId: number) {
  const mode = captainInventoryMode(storeId)
  if (mode === 'paused') throw new PublicError('CAPTAINBI_INVENTORY_PAUSED', 'U4 库存接口已暂停。', 409)
  if (mode === 'amazon-cache')
    throw new PublicError('CAPTAINBI_INVENTORY_USES_AMAZON', 'U2 库存请从亚马逊 SP-API 缓存下载。', 409)
}
const dates = z.iso.date()
function checkDay(day: string | undefined) {
  if (!day || !dates.safeParse(day).success || day > lastSalesDay(Date.now()))
    throw new PublicError('INVALID_INPUT', '请选择已结束的美西经营日。', 400)
  return day
}
const inventoryHeaders = [
  '船长库存记录 ID',
  'SKU',
  'ASIN',
  '商品名称',
  '可售数量',
  '预留数量',
  '不可售数量',
  '入库处理中',
  '入库在途',
  '入库接收中',
  '删除状态',
]
const inventoryKeys = [
  'id',
  'SKU',
  'asin',
  'title',
  'fulfillable_quantity',
  'reserved_quantity',
  'unsellable_quantity',
  'inbound_working_quantity',
  'inbound_shipped_quantity',
  'inbound_receiving_quantity',
  'is_delete',
]
export const captainExports = new Hono<AppEnv>()
captainExports.get('/stores', async (c) => {
  const stores = await c.env.DB.prepare(
    `SELECT id,title,EXISTS(SELECT 1 FROM title_audit_store a WHERE a.seller=s.seller AND a.singleton=1) overlap FROM (${directory}) s ORDER BY overlap DESC,title`,
  ).all()
  return c.json({ stores: stores.results, yesterday: lastSalesDay(Date.now()) })
})
captainExports.use('/:id/*', async (c, next) => {
  if (!/^[1-9]\d*$/.test(c.req.param('id') ?? ''))
    throw new PublicError('INVALID_INPUT', '请选择船长店铺。', 400)
  await next()
})
captainExports.get('/:id/status', async (c) => {
  const id = Number(c.req.param('id')),
    day = checkDay(c.req.query('day'))
  const mode = captainInventoryMode(id)
  const [run, inv] = await Promise.all([
    c.env.DB.prepare(runQuery).bind(id, day).first<Run>(),
    mode === 'captain'
      ? c.env.DB.prepare('SELECT COUNT(*) pages,MAX(last_page) complete ' + inventoryQuery)
          .bind(id, day)
          .first<{ pages: number; complete: number | null }>()
      : null,
  ])
  return c.json({
    orders: { pages: run ? run.next_page - 1 : 0, complete: !!run?.completed_at },
    inventory: {
      pages: inv?.pages ?? 0,
      complete: !!inv?.complete,
      ...(mode !== 'captain' && { mode }),
    },
  })
})
captainExports.post('/:id/cache', async (c) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可使用船长调用额度。', 403)
  const id = Number(c.req.param('id')),
    input = z.object({ day: dates, kind: z.enum(['orders', 'inventory']) }).parse(await c.req.json())
  if (input.kind === 'inventory') requireCaptainInventory(id)
  const day = checkDay(input.day),
    store = await authorizedCaptainStore(c.env, id)
  const connection = await captainConnection(c.env)
  if (connection.revision !== store.revision) throw unavailable()
  if (input.kind === 'orders') return c.json(await syncCaptainPage(c.env, store, day, connection.client))
  const db = c.env.DB,
    saved = await db
      .prepare(`SELECT * FROM (${directory}) WHERE id=? AND revision=? AND seller=? AND site_id=?`)
      .bind(id, store.revision, store.seller, store.siteId)
      .first<Store>()
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(store.openChannelId))),
    (x) => x.toString(16).padStart(2, '0'),
  ).join('')
  if (!saved || saved.channel_hash !== digest) throw unavailable()
  const keys = [saved.revision, id, saved.seller, saved.site_id, digest, day]
  const last = await db
    .prepare(
      'SELECT page,last_page FROM captainbi_inventory_export_pages WHERE ' +
        scope +
        ' AND rows_json IS NOT NULL ORDER BY page DESC LIMIT 1',
    )
    .bind(...keys)
    .first<{ page: number; last_page: number }>()
  if (last?.last_page) return c.json({ complete: true, page: last.page })
  const page = (last?.page ?? 0) + 1,
    lease = crypto.randomUUID(),
    now = Date.now()
  const claim = await db
    .prepare(`INSERT INTO captainbi_inventory_export_pages(revision,store_id,seller,site_id,channel_hash,day,page,lease,lease_until) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET lease=excluded.lease,lease_until=excluded.lease_until WHERE rows_json IS NULL AND COALESCE(lease_until,0)<?`)
    .bind(...keys, page, lease, now + 120000, now)
    .run()
  if (!claim.meta.changes) return c.json({ busy: true })
  const window = dailySalesWindow(day)
  try {
    const rows = await connection.client.inventoryPage(
      store.openChannelId,
      page,
      Date.parse(window.start) / 1000,
      Date.parse(window.end) / 1000 - 1,
    )
    const json = JSON.stringify(rows)
    if (
      rows.length === 100 &&
      (await db
        .prepare(
          'SELECT 1 FROM captainbi_inventory_export_pages WHERE ' + scope + ' AND rows_json=? LIMIT 1',
        )
        .bind(...keys, json)
        .first())
    )
      throw new PublicError('DATA_INCOMPLETE', '船长重复返回相同库存页。', 502)
    const done = await db
      .prepare(
        'UPDATE captainbi_inventory_export_pages SET rows_json=?,last_page=?,lease=NULL,lease_until=NULL WHERE ' +
          scope +
          ' AND page=? AND lease=?',
      )
      .bind(json, Number(rows.length < 100), ...keys, page, lease)
      .run()
    if (!done.meta.changes) throw unavailable()
    return c.json({ complete: rows.length < 100, page })
  } catch (e) {
    await db
      .prepare(
        'UPDATE captainbi_inventory_export_pages SET lease=NULL,lease_until=NULL WHERE ' +
          scope +
          ' AND page=? AND lease=?',
      )
      .bind(...keys, page, lease)
      .run()
    throw e
  }
})
captainExports.get('/:id/:file', async (c) => {
  const id = Number(c.req.param('id')),
    file = c.req.param('file'),
    day = checkDay(c.req.query('day'))
  if (file === 'inventory.csv') requireCaptainInventory(id)
  const db = c.env.DB
  const store = await db
    .prepare(`SELECT id,title,seller,revision,site_id,channel_hash FROM (${directory}) WHERE id=?`)
    .bind(id)
    .first<Store>()
  if (!store) throw unavailable()
  const base = ['船长 BI', store.title, id, day]
  const result = (body: BodyInit, full: boolean) => {
    const suffix = day + '-' + (full ? '' : 'partial-') + file
    const label = store.title.replace(/[^\p{L}\p{N}._-]+/gu, '_')
    return new Response(body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="captainbi-${id}-${suffix}"; filename*=UTF-8''${encodeURIComponent('captainbi-' + label + '-' + id + '-' + suffix)}`,
      },
    })
  }
  const prefix = ['数据来源', '店铺', '船长店铺 ID', '美西日期', '缓存范围']
  if (file === 'orders.csv') {
    const run = await db.prepare(runQuery).bind(id, day).first<Run>()
    if (!run) throw unavailable()
    const { results } = await db
      .prepare(
        `SELECT l.* FROM captainbi_sales_lines l JOIN captainbi_sales_runs r ON r.id=l.run_id JOIN (${directory}) s ON ${same} WHERE r.id=? AND s.id=? AND s.seller=? AND s.revision=? AND s.channel_hash=? ORDER BY l.purchased_at,l.order_id,l.item_id`,
      )
      .bind(run.id, id, store.seller, store.revision, store.channel_hash)
      .all<{
        order_id: string
        item_id: string
        purchased_at: string
        updated_at: string
        sku: string | null
        quantity: number
        status: string | null
        item_cents: number | null
      }>()
    const rows = await visibleOrderRows(db, c.var.actor, store.seller, results),
      full = !!run.completed_at
    return result(
      '\ufeff' +
        csvRow([
          ...prefix,
          '订单号',
          '订单行号',
          '下单时间（UTC）',
          '更新时间（UTC）',
          'SKU',
          '订购件数',
          '状态',
          '商品金额（USD）',
        ]) +
        rows
          .map((r) =>
            csvRow([
              ...base,
              full ? '完整' : '部分',
              r.order_id,
              r.item_id,
              r.purchased_at,
              r.updated_at,
              r.sku,
              r.quantity,
              r.status,
              r.item_cents === null ? null : (r.item_cents / 100).toFixed(2),
            ]),
          )
          .join(''),
      full,
    )
  }
  if (file !== 'inventory.csv') throw unavailable()
  const pages = await db
    .prepare('SELECT r.page,r.last_page ' + inventoryQuery + ' ORDER BY r.page')
    .bind(id, day)
    .all<{ page: number; last_page: number }>()
  if (!pages.results.length) throw unavailable()
  const full = !!pages.results.at(-1)?.last_page,
    encoder = new TextEncoder()
  let index = 0
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(encoder.encode('\ufeff' + csvRow([...prefix, ...inventoryHeaders])))
    },
    async pull(ctrl) {
      if (index === pages.results.length) {
        ctrl.close()
        return
      }
      const data = await db
        .prepare(
          'SELECT r.rows_json ' +
            inventoryQuery +
            ' AND r.page=? AND s.seller=? AND s.revision=? AND s.channel_hash=?',
        )
        .bind(id, day, pages.results[index++].page, store.seller, store.revision, store.channel_hash)
        .first<string>('rows_json')
      if (!data) throw unavailable()
      const rows = JSON.parse(data) as Record<string, string | number | null>[]
      ctrl.enqueue(
        encoder.encode(
          rows
            .map((r) =>
              csvRow([
                ...base,
                full ? '完整变动页' : '部分变动页',
                ...inventoryKeys.map((k) => r[k] ?? null),
              ]),
            )
            .join(''),
        ),
      )
    },
  })
  return result(stream, full)
})
