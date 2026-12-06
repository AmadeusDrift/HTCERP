import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { groupById, serviceGroup } from '../group-notifications/model'
import {
  buildTkWorkbook,
  classifyAluminumSize,
  classifyTkItem,
  shiftIsoDay,
  type TkSheetId,
  tkSheetOrder,
  tkShops,
} from './ledger'
import { maybeAutoPushTkSales, readTkPushSettings, sendTkSalesReport } from './notifications'
import { renderTkTablePng } from './table-image'
import { buildTkWorkbookXlsx, parseTkWorkbookXlsx } from './workbook-xlsx'

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const randomCredential = () => hex(crypto.getRandomValues(new Uint8Array(32)))
const digest = async (value: string) =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
const credential = z.string().regex(/^[a-f0-9]{64}$/)
const item = z.strictObject({
  sku: z.string().trim().min(1).max(150),
  name: z.string().trim().min(1).max(800),
  specification: z.string().trim().max(250),
  quantity: z.number().int().min(1).max(10_000),
})
const order = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/),
  day: z.iso.date(),
  items: z.array(item).min(1).max(200),
})
const submission = z.strictObject({
  shops: z
    .array(z.strictObject({ name: z.enum(tkShops), orders: z.array(order).max(5000) }))
    .length(tkShops.length),
  extensionVersion: z.string().trim().max(32).optional(),
})
const statusReport = z.strictObject({
  state: z.enum(['running', 'failed', 'synced']),
  code: z.string().trim().max(64).optional(),
  detail: z.string().trim().max(500).optional(),
  extensionVersion: z.string().trim().max(32).optional(),
})
const sheetParam = z.enum(tkSheetOrder)

export const tkDeviceRoutes = new Hono<AppEnv>()
export const tkSalesRoutes = new Hono<AppEnv>()

async function authorizeDevice(db: D1Database, authHeader: string | undefined) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authHeader ?? '')?.[1]
  if (!token) return null
  const tokenHash = await digest(token)
  const authorized = await db
    .prepare('SELECT singleton FROM tk_order_collector WHERE singleton=1 AND token_hash=?')
    .bind(tokenHash)
    .first()
  return authorized ? tokenHash : null
}

tkDeviceRoutes.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  if (url.protocol !== 'https:' && !(c.env.LOCAL_DEVELOPMENT === '1' && url.hostname === '127.0.0.1'))
    return c.json({ code: 'HTTPS_REQUIRED' }, 403)
  const origin = c.req.header('Origin')
  if (origin && origin !== url.origin) {
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return c.json({ code: 'ORIGIN_REJECTED' }, 403)
    c.header('Access-Control-Allow-Origin', origin)
    c.header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    c.header('Vary', 'Origin')
  }
  if (c.req.method === 'OPTIONS') return c.body(null, 204)
  if (!/^application\/json(?:;|$)/i.test(c.req.header('Content-Type') ?? ''))
    return c.json({ code: 'INVALID_INPUT' }, 400)
  return next()
})

tkSalesRoutes.post('/pair', async (c) => {
  const code = randomCredential()
  const expiresAt = Date.now() + 600_000
  await c.env.DB.prepare('UPDATE tk_order_collector SET code_hash=?,code_expires=? WHERE singleton=1')
    .bind(await digest(code), expiresAt)
    .run()
  return c.json({ code, expiresAt }, 201)
})

tkSalesRoutes.post('/revoke', async (c) => {
  await c.env.DB.prepare(
    'UPDATE tk_order_collector SET code_hash=NULL,code_expires=NULL,token_hash=NULL,paired_at=NULL WHERE singleton=1',
  ).run()
  return c.json({ ok: true })
})

tkDeviceRoutes.post('/pair', async (c) => {
  const body = z.strictObject({ code: credential }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ code: 'INVALID_INPUT' }, 400)
  const token = randomCredential()
  const now = Date.now()
  const paired =
    await c.env.DB.prepare(`UPDATE tk_order_collector SET code_hash=NULL,code_expires=NULL,token_hash=?,paired_at=?,
    last_error_code=NULL,last_error_detail=NULL
    WHERE singleton=1 AND code_hash=? AND code_expires>? RETURNING singleton`)
      .bind(await digest(token), now, await digest(body.data.code), now)
      .first()
  return paired ? c.json({ token }, 201) : c.json({ code: 'PAIR_EXPIRED' }, 401)
})

tkDeviceRoutes.post('/status', async (c) => {
  const tokenHash = await authorizeDevice(c.env.DB, c.req.header('Authorization'))
  if (!tokenHash) return c.json({ code: 'UNAUTHORIZED' }, 401)
  const body = statusReport.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ code: 'INVALID_INPUT' }, 400)
  const now = Date.now()
  await c.env.DB.prepare(
    `UPDATE tk_order_collector
     SET last_attempt_at=?, last_state=?, last_error_code=?, last_error_detail=?,
         extension_version=COALESCE(?, extension_version)
     WHERE singleton=1 AND token_hash=?`,
  )
    .bind(
      now,
      body.data.state,
      body.data.code ?? null,
      body.data.detail ?? null,
      body.data.extensionVersion ?? null,
      tokenHash,
    )
    .run()
  return c.json({ ok: true })
})

tkDeviceRoutes.post('/orders', async (c) => {
  const tokenHash = await authorizeDevice(c.env.DB, c.req.header('Authorization'))
  if (!tokenHash) return c.json({ code: 'UNAUTHORIZED' }, 401)
  const body = submission.safeParse(await c.req.json().catch(() => null))
  if (
    !body.success ||
    new Set(body.data.shops.map(({ name }) => name)).size !== tkShops.length ||
    body.data.shops.some(({ orders }) => new Set(orders.map(({ id }) => id)).size !== orders.length)
  ) {
    return c.json({ code: 'INVALID_CAPTURE' }, 400)
  }
  const now = Date.now()
  const queries = body.data.shops.map(({ name, orders }) =>
    c.env.DB.prepare(`INSERT INTO tk_orders(shop,order_id,order_day,items_json)
    SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.day'),json_extract(value,'$.items') FROM json_each(?)
    WHERE EXISTS(SELECT 1 FROM tk_order_collector WHERE singleton=1 AND token_hash=?)
    ON CONFLICT(shop,order_id) DO UPDATE SET order_day=excluded.order_day,items_json=excluded.items_json`).bind(
      name,
      JSON.stringify(orders),
      tokenHash,
    ),
  )
  const result = await c.env.DB.batch([
    ...queries,
    c.env.DB.prepare(`UPDATE tk_order_collector
    SET synced_at=?, last_attempt_at=?, last_state='synced', last_error_code=NULL, last_error_detail=NULL,
        extension_version=COALESCE(?, extension_version)
    WHERE singleton=1 AND token_hash=? RETURNING singleton`).bind(
      now,
      now,
      body.data.extensionVersion ?? null,
      tokenHash,
    ),
  ])
  if (!result.at(-1)?.results.length) return c.json({ code: 'UNAUTHORIZED' }, 401)

  // Trigger daily 4-image WeCom push in background if configured and not yet pushed today
  const pushWork = maybeAutoPushTkSales(c.env, now).catch(() => null)
  try {
    c.executionCtx.waitUntil(pushWork)
  } catch {
    await pushWork
  }

  return c.json({
    syncedAt: now,
    orders: body.data.shops.reduce((total, { orders }) => total + orders.length, 0),
  })
})

tkSalesRoutes.get('/summary', async (c) => {
  const day = z.iso.date().safeParse(c.req.query('day'))
  if (!day.success) return c.json({ code: 'INVALID_DAY' }, 400)
  const [{ results }, collector] = await Promise.all([
    c.env.DB.prepare('SELECT shop,items_json FROM tk_orders WHERE order_day=?')
      .bind(day.data)
      .all<{ shop: (typeof tkShops)[number]; items_json: string }>(),
    c.env.DB.prepare(
      `SELECT paired_at AS pairedAt, synced_at AS syncedAt,
       last_attempt_at AS lastAttemptAt, last_state AS lastState,
       last_error_code AS lastErrorCode, last_error_detail AS lastErrorDetail,
       extension_version AS extensionVersion
       FROM tk_order_collector WHERE singleton=1`,
    ).first(),
  ])
  const summary = tkShops.map((name) => ({
    name,
    orders: 0,
    units: 0,
    aluminum2030: 0,
    aluminum1040: 0,
    tin: 0,
    brass: 0,
    clock: 0,
  }))
  for (const row of results) {
    const shop = summary[tkShops.indexOf(row.shop)]
    shop.orders++
    for (const entry of JSON.parse(row.items_json) as z.infer<typeof item>[]) {
      shop.units += entry.quantity
      const cat = classifyTkItem(entry)
      if (cat === 'tin') shop.tin += entry.quantity
      else if (cat === 'brass') shop.brass += entry.quantity
      else if (cat === 'clock') shop.clock += entry.quantity
      const alum = classifyAluminumSize(entry)
      if (alum === '2030') shop.aluminum2030 += entry.quantity
      if (alum === '1040') shop.aluminum1040 += entry.quantity
    }
  }
  return c.json({ day: day.data, shops: summary, collector })
})

tkSalesRoutes.get('/ledger', async (c) => {
  const daysRaw = Number(c.req.query('days') ?? 14)
  const windowDays = Number.isFinite(daysRaw) ? Math.min(90, Math.max(7, Math.trunc(daysRaw))) : 14
  const endDayQuery = c.req.query('endDay')
  const endDay = endDayQuery ? z.iso.date().safeParse(endDayQuery) : null
  if (endDay && !endDay.success) throw new PublicError('INVALID_INPUT', '日期格式无效。', 400)
  const includeAll = c.req.query('all') === '1'

  const [workbook, pushSettings, routeGroup, groupsRes, lastDelivery] = await Promise.all([
    buildTkWorkbook(c.env.DB, { windowDays, endDay: endDay?.data }),
    readTkPushSettings(c.env.DB),
    serviceGroup(c.env.DB, 'tk-sales'),
    c.env.DB.prepare(
      'SELECT id, name, webhook_hint AS webhookHint, enabled FROM notification_groups WHERE enabled=1 ORDER BY name',
    ).all<{ id: string; name: string; webhookHint: string | null; enabled: number }>(),
    c.env.DB.prepare(
      `SELECT id, group_id AS groupId, trial, status, error, created_at AS createdAt, updated_at AS updatedAt
       FROM notification_deliveries WHERE service='tk-sales' ORDER BY created_at DESC LIMIT 5`,
    ).all<{
      id: string
      groupId: string
      trial: number
      status: string
      error: string | null
      createdAt: string
      updatedAt: string
    }>(),
  ])

  const stripAllRows = !includeAll
  return c.json({
    startDay: workbook.startDay,
    endDay: workbook.endDay,
    windowDays: workbook.windowDays,
    windowStart: workbook.windowStart,
    windowEnd: workbook.windowEnd,
    latestDataDay: workbook.latestDataDay,
    collector: workbook.collector,
    unmatchedItems: workbook.unmatchedItems,
    summary: {
      meta: workbook.summary.meta,
      rows: stripAllRows ? workbook.summary.rows : workbook.summary.allRows,
      windowTotals: workbook.summary.windowTotals,
      allTotals: workbook.summary.allTotals,
    },
    shops: {
      xizu: {
        meta: workbook.shops.xizu.meta,
        rows: stripAllRows ? workbook.shops.xizu.rows : workbook.shops.xizu.allRows,
        windowTotals: workbook.shops.xizu.windowTotals,
        allTotals: workbook.shops.xizu.allTotals,
        latestUnitProfits: workbook.shops.xizu.latestUnitProfits,
      },
      zhiwe: {
        meta: workbook.shops.zhiwe.meta,
        rows: stripAllRows ? workbook.shops.zhiwe.rows : workbook.shops.zhiwe.allRows,
        windowTotals: workbook.shops.zhiwe.windowTotals,
        allTotals: workbook.shops.zhiwe.allTotals,
        latestUnitProfits: workbook.shops.zhiwe.latestUnitProfits,
      },
      hufa: {
        meta: workbook.shops.hufa.meta,
        rows: stripAllRows ? workbook.shops.hufa.rows : workbook.shops.hufa.allRows,
        windowTotals: workbook.shops.hufa.windowTotals,
        allTotals: workbook.shops.hufa.allTotals,
        latestUnitProfits: workbook.shops.hufa.latestUnitProfits,
      },
    },
    push: {
      settings: pushSettings,
      group: routeGroup
        ? {
            id: routeGroup.id,
            name: routeGroup.name,
            webhookHint: routeGroup.webhook_hint,
            enabled: routeGroup.enabled === 1,
          }
        : null,
      availableGroups: groupsRes.results.map((g) => ({
        id: g.id,
        name: g.name,
        webhookHint: g.webhookHint,
      })),
      recentDeliveries: lastDelivery.results.map((d) => ({
        ...d,
        trial: d.trial === 1,
      })),
    },
  })
})

const editEntrySchema = z.discriminatedUnion('target', [
  z.strictObject({
    target: z.literal('summary'),
    day: z.iso.date(),
    remark: z.string().trim().max(200).nullable(),
  }),
  z.strictObject({
    target: z.literal('shop'),
    shop: z.enum(tkShops),
    day: z.iso.date(),
    tinUnitProfit: z.number().min(-10000).max(10000).nullable().optional(),
    brassUnitProfit: z.number().min(-10000).max(10000).nullable().optional(),
    clockUnitProfit: z.number().min(-10000).max(10000).nullable().optional(),
    remark: z.string().trim().max(200).nullable().optional(),
    applyForward: z.boolean().optional(),
  }),
])

tkSalesRoutes.post('/ledger/entry', async (c) => {
  const parsed = editEntrySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请检查日期、利润数值或备注格式。', 400)
  const now = Date.now()
  const input = parsed.data

  if (input.target === 'summary') {
    if (!input.remark) {
      await c.env.DB.prepare('DELETE FROM tk_summary_remarks WHERE day=?').bind(input.day).run()
    } else {
      await c.env.DB.prepare(
        `INSERT INTO tk_summary_remarks(day,remark,updated_at) VALUES(?,?,?)
         ON CONFLICT(day) DO UPDATE SET remark=excluded.remark,updated_at=excluded.updated_at`,
      )
        .bind(input.day, input.remark, now)
        .run()
    }
    return c.json({ ok: true })
  }

  const existing = await c.env.DB.prepare(
    `SELECT manual_orders,manual_tin,manual_brass,manual_clock,
     tin_unit_profit,brass_unit_profit,clock_unit_profit,remark
     FROM tk_daily_ledger WHERE shop=? AND day=?`,
  )
    .bind(input.shop, input.day)
    .first<{
      manual_orders: number | null
      manual_tin: number | null
      manual_brass: number | null
      manual_clock: number | null
      tin_unit_profit: number | null
      brass_unit_profit: number | null
      clock_unit_profit: number | null
      remark: string | null
    }>()

  const nextTin =
    input.tinUnitProfit !== undefined ? input.tinUnitProfit : (existing?.tin_unit_profit ?? null)
  const nextBrass =
    input.brassUnitProfit !== undefined ? input.brassUnitProfit : (existing?.brass_unit_profit ?? null)
  const nextClock =
    input.clockUnitProfit !== undefined ? input.clockUnitProfit : (existing?.clock_unit_profit ?? null)
  const nextRemark = input.remark !== undefined ? input.remark : (existing?.remark ?? null)

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO tk_daily_ledger(
         shop,day,manual_orders,manual_tin,manual_brass,manual_clock,
         tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(shop,day) DO UPDATE SET
         tin_unit_profit=excluded.tin_unit_profit,
         brass_unit_profit=excluded.brass_unit_profit,
         clock_unit_profit=excluded.clock_unit_profit,
         remark=excluded.remark,
         updated_at=excluded.updated_at`,
    ).bind(
      input.shop,
      input.day,
      existing?.manual_orders ?? null,
      existing?.manual_tin ?? null,
      existing?.manual_brass ?? null,
      existing?.manual_clock ?? null,
      nextTin,
      nextBrass,
      nextClock,
      nextRemark,
      now,
    ),
  ]

  if (input.applyForward) {
    if (input.tinUnitProfit !== undefined) {
      statements.push(
        c.env.DB.prepare(
          'UPDATE tk_daily_ledger SET tin_unit_profit=?, updated_at=? WHERE shop=? AND day>?',
        ).bind(input.tinUnitProfit, now, input.shop, input.day),
      )
    }
    if (input.brassUnitProfit !== undefined) {
      statements.push(
        c.env.DB.prepare(
          'UPDATE tk_daily_ledger SET brass_unit_profit=?, updated_at=? WHERE shop=? AND day>?',
        ).bind(input.brassUnitProfit, now, input.shop, input.day),
      )
    }
    if (input.clockUnitProfit !== undefined) {
      statements.push(
        c.env.DB.prepare(
          'UPDATE tk_daily_ledger SET clock_unit_profit=?, updated_at=? WHERE shop=? AND day>?',
        ).bind(input.clockUnitProfit, now, input.shop, input.day),
      )
    }
  }

  await c.env.DB.batch(statements)
  return c.json({ ok: true })
})

const importXlsxSchema = z.strictObject({
  filename: z.string().trim().max(250).optional(),
  contentBase64: z.string().min(16).max(10_000_000),
})

tkSalesRoutes.post('/import-xlsx', async (c) => {
  const parsed = importXlsxSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new PublicError('INVALID_INPUT', '请上传有效的 .xlsx 表格文件。', 400)
  }
  let buffer: ArrayBuffer
  try {
    const clean = parsed.data.contentBase64.replace(/^data:[^;]+;base64,/, '')
    const binary = atob(clean)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    buffer = bytes.buffer
  } catch {
    throw new PublicError('INVALID_INPUT', '上传文件编码无效，请重新选择 .xlsx 文件。', 400)
  }
  let imported: Awaited<ReturnType<typeof parseTkWorkbookXlsx>>
  try {
    imported = await parseTkWorkbookXlsx(buffer)
  } catch {
    throw new PublicError('INVALID_INPUT', 'Excel 文件无法解析，请确认是 .xlsx 格式。', 400)
  }
  if (!imported.ledgerRows.length && !imported.summaryRemarks.length) {
    throw new PublicError(
      'INVALID_INPUT',
      '未在工作簿中找到可导入的数据，请确认包含「一店-Xizu / 二店-Zhiwe / 四店-Hufa」工作表。',
      400,
    )
  }

  const now = Date.now()
  const statements: D1PreparedStatement[] = []
  for (const row of imported.summaryRemarks) {
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO tk_summary_remarks(day,remark,updated_at) VALUES(?,?,?)
         ON CONFLICT(day) DO UPDATE SET remark=excluded.remark,updated_at=excluded.updated_at`,
      ).bind(row.day, row.remark, now),
    )
  }
  for (const row of imported.ledgerRows) {
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO tk_daily_ledger(
           shop,day,manual_orders,manual_tin,manual_brass,manual_clock,
           tin_unit_profit,brass_unit_profit,clock_unit_profit,remark,updated_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(shop,day) DO UPDATE SET
           manual_orders=COALESCE(excluded.manual_orders, tk_daily_ledger.manual_orders),
           manual_tin=COALESCE(excluded.manual_tin, tk_daily_ledger.manual_tin),
           manual_brass=COALESCE(excluded.manual_brass, tk_daily_ledger.manual_brass),
           manual_clock=COALESCE(excluded.manual_clock, tk_daily_ledger.manual_clock),
           tin_unit_profit=COALESCE(excluded.tin_unit_profit, tk_daily_ledger.tin_unit_profit),
           brass_unit_profit=COALESCE(excluded.brass_unit_profit, tk_daily_ledger.brass_unit_profit),
           clock_unit_profit=COALESCE(excluded.clock_unit_profit, tk_daily_ledger.clock_unit_profit),
           remark=COALESCE(excluded.remark, tk_daily_ledger.remark),
           updated_at=excluded.updated_at`,
      ).bind(
        row.shop,
        row.day,
        row.manualOrders,
        row.manualTin,
        row.manualBrass,
        row.manualClock,
        row.tinUnitProfit,
        row.brassUnitProfit,
        row.clockUnitProfit,
        row.remark,
        now,
      ),
    )
  }

  for (let offset = 0; offset < statements.length; offset += 80) {
    await c.env.DB.batch(statements.slice(offset, offset + 80))
  }

  return c.json({
    ok: true,
    ledgerRows: imported.ledgerRows.length,
    summaryRemarks: imported.summaryRemarks.length,
  })
})

tkSalesRoutes.get('/export-xlsx', async (c) => {
  const workbook = await buildTkWorkbook(c.env.DB, { windowDays: 14 })
  const bytes = await buildTkWorkbookXlsx(workbook)
  const filename = `tk-three-shops-sales-${workbook.endDay}.xlsx`
  return new Response(bytes as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
})

tkSalesRoutes.get('/images/:sheet', async (c) => {
  const sheet = sheetParam.safeParse(c.req.param('sheet'))
  if (!sheet.success) throw new PublicError('NOT_FOUND', '找不到对应的报表图片。', 404)
  const daysRaw = Number(c.req.query('days') ?? 14)
  const windowDays = Number.isFinite(daysRaw) ? Math.min(90, Math.max(7, Math.trunc(daysRaw))) : 14
  const endDayQuery = c.req.query('endDay')
  const endDay = endDayQuery ? z.iso.date().safeParse(endDayQuery) : null
  if (endDay && !endDay.success) throw new PublicError('INVALID_INPUT', '日期格式无效。', 400)

  const workbook = await buildTkWorkbook(c.env.DB, { windowDays, endDay: endDay?.data })
  const png = await renderTkTablePng(workbook, sheet.data as TkSheetId)
  const download = c.req.query('download') === '1'
  return new Response(png as unknown as BodyInit, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, no-store',
      ...(download
        ? { 'Content-Disposition': `attachment; filename="tk-${sheet.data}-${workbook.windowEnd}.png"` }
        : {}),
    },
  })
})

const pushConfigSchema = z.strictObject({
  groupId: z.uuid().nullable().optional(),
  autoPush: z.boolean().optional(),
  windowDays: z.number().int().min(7).max(90).optional(),
})

tkSalesRoutes.post('/push/config', async (c) => {
  const parsed = pushConfigSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请检查推送设置参数。', 400)
  const input = parsed.data
  const now = Date.now()
  const db = c.env.DB

  if (input.groupId !== undefined) {
    if (input.groupId === null) {
      await db.prepare("DELETE FROM notification_routes WHERE service='tk-sales'").run()
    } else {
      const group = await groupById(db, input.groupId)
      if (!group.enabled) throw new PublicError('CONFLICT', '目标企业微信群已停用，请先启用。', 409)
      await db.batch([
        db
          .prepare(
            `INSERT INTO notification_routes(service,group_id,activated_at) VALUES('tk-sales',?,?)
             ON CONFLICT(service) DO UPDATE SET group_id=excluded.group_id,activated_at=excluded.activated_at`,
          )
          .bind(group.id, new Date(now).toISOString()),
        db
          .prepare(
            `INSERT INTO tk_sales_destination(singleton,group_id) VALUES(1,?)
             ON CONFLICT(singleton) DO UPDATE SET group_id=excluded.group_id`,
          )
          .bind(group.id),
      ])
    }
  }

  if (input.autoPush !== undefined || input.windowDays !== undefined) {
    const current = await readTkPushSettings(db)
    await db
      .prepare(
        `UPDATE tk_sales_push_settings SET auto_push=?, window_days=?, updated_at=? WHERE singleton=1`,
      )
      .bind(Number(input.autoPush ?? current.autoPush), input.windowDays ?? current.windowDays, now)
      .run()
  }

  return c.json({ ok: true })
})

const pushSendSchema = z.strictObject({
  groupId: z.uuid().optional(),
  trial: z.boolean().default(false),
  endDay: z.iso.date().optional(),
  windowDays: z.number().int().min(7).max(90).optional(),
})

tkSalesRoutes.post('/push/send', async (c) => {
  const parsed = pushSendSchema.safeParse(await c.req.json().catch(() => ({})))
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请检查发送参数。', 400)
  const input = parsed.data

  const route = await serviceGroup(c.env.DB, 'tk-sales')
  const targetGroupId = input.groupId ?? route?.id
  if (!targetGroupId) {
    throw new PublicError('CONFLICT', '请先选择或添加一个企业微信群 Webhook。', 409)
  }
  const group = await groupById(c.env.DB, targetGroupId)
  if (!group.enabled) throw new PublicError('CONFLICT', '目标企业微信群已停用。', 409)

  const result = await sendTkSalesReport(c.env, {
    groupId: group.id,
    trial: input.trial,
    endDay: input.endDay,
    windowDays: input.windowDays,
    reason: input.trial ? 'trial' : 'manual',
  })

  if (result.status !== 'sent') {
    throw new PublicError(
      'INTERNAL_ERROR',
      result.error ||
        `仅发送了 ${result.imagesSent}/${result.totalImages} 张图片，请检查群 Webhook 配置。`,
      502,
    )
  }

  return c.json({
    ok: true,
    ...result,
    windowRange: `${shiftIsoDay(result.windowEnd, -(input.windowDays ?? 14) + 1)} ~ ${result.windowEnd}`,
  })
})
