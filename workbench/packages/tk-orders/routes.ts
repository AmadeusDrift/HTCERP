import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'

const shops = ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'] as const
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
  id: z.string().regex(/^\d{10,30}$/),
  day: z.iso.date(),
  items: z.array(item).min(1).max(200),
})
const submission = z.strictObject({
  shops: z
    .array(z.strictObject({ name: z.enum(shops), orders: z.array(order).max(5000) }))
    .length(shops.length),
})

export const tkDeviceRoutes = new Hono<AppEnv>()
export const tkSalesRoutes = new Hono<AppEnv>()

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
    await c.env.DB.prepare(`UPDATE tk_order_collector SET code_hash=NULL,code_expires=NULL,token_hash=?,paired_at=?
    WHERE singleton=1 AND code_hash=? AND code_expires>? RETURNING singleton`)
      .bind(await digest(token), now, await digest(body.data.code), now)
      .first()
  return paired ? c.json({ token }, 201) : c.json({ code: 'PAIR_EXPIRED' }, 401)
})

tkDeviceRoutes.post('/orders', async (c) => {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('Authorization') ?? '')?.[1]
  if (!token) return c.json({ code: 'UNAUTHORIZED' }, 401)
  const tokenHash = await digest(token)
  const authorized = await c.env.DB.prepare(
    'SELECT singleton FROM tk_order_collector WHERE singleton=1 AND token_hash=?',
  )
    .bind(tokenHash)
    .first()
  if (!authorized) return c.json({ code: 'UNAUTHORIZED' }, 401)
  const body = submission.safeParse(await c.req.json().catch(() => null))
  if (
    !body.success ||
    new Set(body.data.shops.map(({ name }) => name)).size !== shops.length ||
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
    c.env.DB.prepare(`UPDATE tk_order_collector SET synced_at=?
    WHERE singleton=1 AND token_hash=? RETURNING singleton`).bind(now, tokenHash),
  ])
  if (!result.at(-1)?.results.length) return c.json({ code: 'UNAUTHORIZED' }, 401)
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
      .all<{ shop: (typeof shops)[number]; items_json: string }>(),
    c.env.DB.prepare(
      'SELECT paired_at AS pairedAt,synced_at AS syncedAt FROM tk_order_collector WHERE singleton=1',
    ).first(),
  ])
  const summary = shops.map((name) => ({ name, orders: 0, units: 0, aluminum2030: 0, aluminum1040: 0 }))
  for (const row of results) {
    const shop = summary[shops.indexOf(row.shop)]
    shop.orders++
    for (const { name, specification, quantity } of JSON.parse(row.items_json) as z.infer<
      typeof item
    >[]) {
      shop.units += quantity
      if (!/铝(?:板|皮)/.test(name)) continue
      const size = (specification || name).replace(/\s/g, '')
      if (/(?:20[x×*]30|30[x×*]20)(?:cm|厘米)/i.test(size)) shop.aluminum2030 += quantity
      if (/(?:10[x×*]40|40[x×*]10)(?:cm|厘米)/i.test(size)) shop.aluminum1040 += quantity
    }
  }
  return c.json({ day: day.data, shops: summary, collector })
})
