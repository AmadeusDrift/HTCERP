import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CaptainClient, CaptainOrder } from '../../packages/captainbi/client'
import { type CaptainStoreContext, captainReport, syncCaptainPage } from '../../packages/captainbi/sales'
import type { ConnectionBindings } from '../../packages/connections/credentials'
import { PublicError } from '../../packages/contracts/errors'
import { sourceConnection, sourceMarket } from '../../packages/inventory-sync/source'

const day = '2026-11-01'
// This LA business day spans the fall DST transition and has 25 hours.
const start = '2026-11-01T07:00:00.000Z'
const end = '2026-11-02T08:00:00.000Z'
const now = '2026-11-03T18:00:00.000Z'
const store: CaptainStoreContext = {
  id: 17,
  seller: 'SELLER-A',
  siteId: 4,
  country: 'US',
  currency: 'USD',
  openChannelId: 'fixture-channel',
  revision: 'credential-r1',
}
const migrations = [
  '0009_connection_credentials',
  '0026_title_audit',
  '0050_performance_facts',
  '0051_performance_sync',
  '0069_captainbi_connection',
  '0070_captainbi_sales',
]
let sql: DatabaseSync
let env: ConnectionBindings

function addStore(s: CaptainStoreContext) {
  sql
    .prepare(`INSERT INTO captainbi_stores
    (revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
    VALUES(?,?,?,?,'Fixture',?,?,1,?,'fixture','fixture',1)`)
    .run(
      s.revision,
      s.id,
      s.seller,
      s.siteId,
      s.country,
      s.currency,
      createHash('sha256').update(s.openChannelId).digest('hex'),
    )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  for (const name of migrations) {
    sql.exec(readFileSync('migrations/' + name + '.sql', 'utf8'))
  }
  function prepare(query: string, values: SQLInputValue[] = []) {
    const stmt = sql.prepare(query)
    return {
      bind: (...args: SQLInputValue[]) => prepare(query, args),
      first: (key?: string) => {
        const row = stmt.get(...values)
        return (key ? row?.[key] : row) ?? null
      },
      all: () => ({ results: stmt.all(...values) }),
      run: () => ({ meta: stmt.run(...values) }),
    }
  }
  const DB = {
    prepare,
    batch(statements: ReturnType<typeof prepare>[]) {
      sql.exec('BEGIN')
      try {
        const result = statements.map((s) => s.all())
        sql.exec('COMMIT')
        return result
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
  env = { DB, SP_CLIENT_ID: 'fixture', SP_CLIENT_SECRET: 'fixture', SP_REFRESH_TOKEN: 'fixture' }
  sql.prepare('INSERT INTO title_audit_store(singleton,seller) VALUES(1,?)').run(store.seller)
  sql
    .prepare("INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,?,'fixture')")
    .run(store.revision)
  addStore(store)
})
afterEach(() => {
  vi.useRealTimers()
  sql.close()
})

const item = (
  itemId: string,
  quantity = 1,
  itemCents: number | null = 100,
  sku: string | null = 'SKU',
) => ({ itemId, sku, quantity, itemCents })
const order = (orderId: string, fields: Partial<CaptainOrder> = {}): CaptainOrder => ({
  orderId,
  marketplaceId: sourceMarket,
  purchasedAt: start,
  updatedAt: end,
  status: 'Shipped',
  items: [item('one')],
  ...fields,
})
const reader = (orders: CaptainOrder[]) => ({
  orders: vi.fn<CaptainClient['orders']>(async () => orders),
})
const sync = (client: Pick<CaptainClient, 'orders'>) => syncCaptainPage(env, store, day, client)
const report = () => captainReport(env, store, day)

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, resolve: release }
}

it('keeps the last complete snapshot across a failed refresh and replaces whole overlapping orders by version', async () => {
  expect(await report()).toEqual({ date: day, report: null, progress: null, comparison: null })
  await sync(reader([order('previous')]))
  expect((await report()).report).toMatchObject({ orders: 1, lines: 1, itemCents: 100, asOf: now })

  const next = '2026-11-03T18:10:00.000Z'
  vi.setSystemTime(new Date(next))
  const firstPage = [
    order('first', { items: [item('one', 1, 300)] }),
    order('last', { purchasedAt: '2026-11-02T07:59:59.000Z', items: [item('one', 2, 1250)] }),
    order('overlap', { items: [item('kept'), item('removed', 5)] }),
    order('newest', { updatedAt: '2026-11-03T02:00:00.000Z', items: [item('original', 7, null)] }),
    order('next-day', { purchasedAt: end }),
    order('canada', { marketplaceId: 'A2EUQ1WTGCTBG2' }),
    ...Array.from({ length: 94 }, (_, i) =>
      order('outside-' + i, { purchasedAt: '2026-11-01T06:59:59.000Z' }),
    ),
  ]
  const client = reader(firstPage)
  expect(await sync(client)).toEqual({ complete: false, page: 1, rows: 5, checkedAt: next })
  const bounds = [Date.parse(start) / 1000, Date.parse(next) / 1000]
  expect(client.orders).toHaveBeenCalledWith(store.openChannelId, 1, ...bounds)
  const partial = await report()
  expect(partial).toMatchObject({ progress: { nextPage: 2 }, report: { orders: 1, asOf: now } })

  vi.setSystemTime(new Date('2026-11-03T19:20:00Z'))
  client.orders.mockRejectedValueOnce(
    new PublicError('CAPTAINBI_RATE_LIMITED', '限频', 429, 'captainbi'),
  )
  await expect(sync(client)).rejects.toMatchObject({ status: 429 })
  expect(await report()).toEqual(partial)
  client.orders.mockResolvedValueOnce([
    order('overlap', { updatedAt: '2026-11-03T01:00:00.000Z', items: [item('kept', 4, 305)] }),
    order('newest', { items: [item('outdated')] }),
    order('extra', { items: [item('two', 2, 0)] }),
  ])
  expect(await sync(client)).toMatchObject({ complete: true, page: 2, checkedAt: next })
  expect(client.orders).toHaveBeenLastCalledWith(store.openChannelId, 2, ...bounds)
  expect(await report()).toMatchObject({
    progress: null,
    report: { orders: 5, lines: 5, units: 16, itemCents: null, missingAmounts: 1, asOf: next },
  })
  expect(sql.prepare('SELECT COUNT(*) n FROM captainbi_sales_runs').get()?.n).toBe(1)
  expect(sql.prepare("SELECT item_id FROM captainbi_sales_lines WHERE order_id='newest'").all()).toEqual(
    [{ item_id: 'original' }],
  )
})

it('reconciles order and item IDs only for the current direct seller and revision, with coverage and distinct-order samples', async () => {
  const amazon = (await sourceConnection(env)).identity
  function fact(
    orderId: string,
    line: ReturnType<typeof item>,
    seller = amazon.seller,
    revision = amazon.revision,
    purchased = start,
  ) {
    sql
      .prepare(`INSERT INTO performance_order_lines
      (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,item_cents,raw_json,observed_at)
      VALUES(?,?,?,?,?,?,?,'fixture',?,0,?,'{}',?)`)
      .run(
        seller,
        revision,
        orderId,
        line.itemId,
        purchased,
        end,
        line.sku,
        line.quantity,
        line.itemCents,
        now,
      )
  }
  fact('agrees', item('shared', 2, 900))
  fact('multi', item('1', 4, 500, 'A'))
  fact('multi', item('2', 1, null))
  fact('haul-only', item('shared', 9))
  fact('wrong-seller', item('shared'), 'SELLER-B')
  fact('old-key', item('shared'), amazon.seller, 'retired')
  fact('next-day', item('shared'), amazon.seller, amazon.revision, end)
  const original = sql
    .prepare('SELECT * FROM performance_order_lines ORDER BY seller,order_id,item_id')
    .all()
  sql
    .prepare('INSERT INTO performance_sync_state VALUES(?,?,?,?,?)')
    .run(amazon.seller, amazon.revision, start, end, now)
  await sync(
    reader([
      order('agrees', { items: [item('shared', 2, 900)] }),
      order('multi', { items: [item('1', 3, 750, 'B'), item('2', 1, 360)] }),
      ...Array.from({ length: 15 }, (_, i) => order('store-only-' + i, { items: [item('shared')] })),
    ]),
  )
  const result = await report()
  expect(result.report).toMatchObject({
    orders: 17,
    lines: 18,
    units: 21,
    itemCents: 3510,
    missingAmounts: 0,
  })
  expect(result.comparison).toMatchObject({
    amazonLines: 4,
    amazonOrders: 3,
    amazonUnits: 16,
    matchedLines: 3,
    matchedOrders: 2,
    matchedAmazonUnits: 7,
    matchedCaptainUnits: 6,
    amazonOnlyLines: 1,
    captainOnlyLines: 15,
    differentLines: 1,
    skuDifferenceLines: 1,
    quantityDifferenceLines: 1,
    amountDifferenceLines: 1,
    missingAmountLines: 1,
    amazonComplete: true,
    amazonCoverageFrom: start,
    amazonThrough: end,
  })
  const samples = result.comparison!.samples
  expect(samples).toHaveLength(12)
  expect(new Set(samples.map((s) => s.orderId)).size).toBe(12)
  expect(samples[0]).toEqual({
    orderId: 'multi',
    itemId: '1',
    reason: 'SKU 不一致、件数不一致、商品行金额不一致',
  })
  expect(samples.some((s) => s.reason.includes('Haul 归属待核实'))).toBe(true)
  sql.prepare('UPDATE performance_sync_state SET through_at=?').run('2026-11-02T07:59:59.000Z')
  expect((await report()).comparison?.amazonComplete).toBe(false)
  env.SP_REFRESH_TOKEN = 'new-direct-credential'
  expect((await report()).comparison).toMatchObject({
    amazonLines: 0,
    matchedLines: 0,
    amazonComplete: false,
    amazonThrough: null,
  })
  sql.prepare("UPDATE title_audit_store SET seller='SELLER-B'").run()
  expect((await report()).comparison).toBeNull()
  expect(
    sql.prepare('SELECT * FROM performance_order_lines ORDER BY seller,order_id,item_id').all(),
  ).toEqual(original)
})

it('shares a page claim, refuses a repeated full page, and distinguishes a confirmed empty day from an incomplete read', async () => {
  const started = gate(),
    release = gate()
  const page = Array.from({ length: 100 }, (_, i) => order(String(i), { purchasedAt: end }))
  const client = reader(page)
  client.orders.mockImplementationOnce(async () => {
    started.resolve()
    await release.promise
    return page
  })
  const active = sync(client)
  await started.promise
  expect((await report()).report).toBeNull()
  expect(await sync(client)).toMatchObject({ complete: false, page: 0, busy: true })
  expect(client.orders).toHaveBeenCalledTimes(1)
  release.resolve()
  await active
  client.orders.mockResolvedValueOnce([...page].reverse())
  await expect(sync(client)).rejects.toMatchObject({ code: 'CAPTAINBI_PAGE_REPEATED' })
  expect(await report()).toMatchObject({ report: null, comparison: null, progress: { nextPage: 2 } })
  client.orders.mockResolvedValueOnce([])
  expect(await sync(client)).toMatchObject({ complete: true, page: 2 })
  expect((await report()).report).toEqual({
    orders: 0,
    lines: 0,
    units: 0,
    itemCents: 0,
    missingAmounts: 0,
    asOf: now,
  })
  await sync(client)
  expect(client.orders).toHaveBeenCalledTimes(3)
})

it('recovers an abandoned page lease and ignores the older response after the recovering reader publishes', async () => {
  const started = gate(),
    release = gate()
  const stalled = {
    orders: async () => {
      started.resolve()
      await release.promise
      return [order('stale')]
    },
  }
  const first = sync(stalled)
  await started.promise
  vi.setSystemTime(new Date(Date.parse(now) + 91_000))
  expect(await sync(reader([order('current', { items: [item('item', 9)] })]))).toMatchObject({
    complete: true,
  })
  release.resolve()
  await first
  expect(sql.prepare('SELECT order_id FROM captainbi_sales_lines').all()).toEqual([
    { order_id: 'current' },
  ])
  expect((await report()).report?.units).toBe(9)
})

it('rejects invalid dates, inactive stores, other sellers, sites, currencies and channel headers before reading the vendor', async () => {
  const client = reader([])
  for (const badDay of ['2026-11-03', '2026-10-26', '2026-02-31', '2026-11-01T00:00:00Z']) {
    await expect(syncCaptainPage(env, store, badDay, client)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  }
  for (const change of [
    { seller: 'OTHER' },
    { id: 999 },
    { siteId: 2 },
    { country: 'CA' },
    { currency: 'CAD' },
    { openChannelId: 'another-header' },
    { revision: 'retired' },
  ]) {
    const different = { ...store, ...change }
    await expect(syncCaptainPage(env, different, day, client)).rejects.toBeInstanceOf(PublicError)
    await expect(captainReport(env, different, day)).rejects.toBeInstanceOf(PublicError)
  }
  sql.exec('UPDATE captainbi_stores SET active=0')
  await expect(sync(client)).rejects.toBeInstanceOf(PublicError)
  expect(client.orders).not.toHaveBeenCalled()
  sql.exec('UPDATE captainbi_stores SET active=1')
  await syncCaptainPage(env, store, '2026-10-27', client)
  expect(client.orders).toHaveBeenCalledOnce()
})

it('invalidates a vendor-denied store and starts empty after rediscovery grants access again', async () => {
  await sync(reader([order('private')]))
  sql.exec(
    "UPDATE captainbi_stores SET automatic=1,last_auto_day='2026-10-31',auto_target_day='2026-11-01',last_auto_tick=100",
  )
  vi.setSystemTime(new Date(Date.parse(now) + 1000))
  const client = reader([])
  client.orders.mockRejectedValueOnce(
    new PublicError('CAPTAINBI_AUTH_FAILED', '拒绝授权', 403, 'captainbi'),
  )
  await expect(sync(client)).rejects.toMatchObject({ status: 403 })
  expect(sql.prepare('SELECT active,automatic FROM captainbi_stores').get()).toEqual({
    active: 0,
    automatic: 0,
  })
  expect(sql.prepare('SELECT auto_error FROM captainbi_stores').get()?.auto_error).toContain('拒绝')
  expect(
    sql.prepare('SELECT last_auto_day,auto_target_day,last_auto_tick FROM captainbi_stores').get(),
  ).toEqual({ last_auto_day: null, auto_target_day: null, last_auto_tick: 0 })
  await expect(report()).rejects.toBeInstanceOf(PublicError)
  sql.exec('UPDATE captainbi_stores SET active=1')
  expect(sql.prepare('SELECT auto_error FROM captainbi_stores').get()?.auto_error).toBeNull()
  expect((await report()).report).toBeNull()
})

it('withholds a cached report when store access is revoked while checking the direct connection again', async () => {
  await sync(reader([order('private')]))
  const db = env.DB
  const checked = gate(),
    resume = gate()
  env.DB = {
    prepare: db.prepare.bind(db),
    async batch(statements: D1PreparedStatement[]) {
      const snapshots = await db.batch(statements)
      checked.resolve()
      await resume.promise
      return snapshots
    },
  } as D1Database
  const pending = report()
  await checked.promise
  sql.exec('UPDATE captainbi_stores SET active=0')
  resume.resolve()
  await expect(pending).rejects.toBeInstanceOf(PublicError)
})

it('fences credential rotation while a page is in flight, including same-numbered stores under the new credential', async () => {
  await sync(reader([order('prior')]))
  vi.setSystemTime(new Date(Date.parse(now) + 1000))
  const started = gate(),
    release = gate()
  const old = sync({
    orders: async () => {
      started.resolve()
      await release.promise
      return [order('late')]
    },
  })
  await started.promise
  const replacement = { ...store, revision: 'credential-r2' }
  sql.prepare('UPDATE captainbi_connection SET nonce=?').run(replacement.revision)
  addStore(replacement)
  await expect(report()).rejects.toBeInstanceOf(PublicError)
  expect((await captainReport(env, replacement, day)).report).toBeNull()
  await syncCaptainPage(env, replacement, day, reader([order('confirmed')]))
  release.resolve()
  await expect(old).rejects.toBeInstanceOf(PublicError)
  expect((await captainReport(env, replacement, day)).report?.orders).toBe(1)
  expect(sql.prepare("SELECT 1 FROM captainbi_sales_lines WHERE order_id='late'").get()).toBeUndefined()
})

it('publishes and reconciles a multi-statement page of 1,500 items in the D1 runtime', async () => {
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare')
  const { unstable_splitSqlQuery } = await import('wrangler')
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      compatibilityDate: '2026-10-01',
      d1Databases: { DB: 'captainbi-sales' },
      script: 'export default {fetch(){return new Response("ok")}}',
    }),
  )
  try {
    const db = await runtime.getD1Database('DB')
    for (const name of migrations) {
      for (const query of unstable_splitSqlQuery(readFileSync('migrations/' + name + '.sql', 'utf8'))) {
        await db.prepare(query).run()
      }
    }
    const runtimeEnv = { ...env, DB: db as unknown as D1Database }
    await db.batch([
      db.prepare('INSERT INTO title_audit_store(singleton,seller) VALUES(1,?)').bind(store.seller),
      db
        .prepare("INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,?,'fixture')")
        .bind(store.revision),
      db
        .prepare(`INSERT INTO captainbi_stores
        (revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
        VALUES(?,?,?,?,'Fixture','US','USD',1,?,'fixture','fixture',1)`)
        .bind(
          store.revision,
          store.id,
          store.seller,
          store.siteId,
          createHash('sha256').update(store.openChannelId).digest('hex'),
        ),
    ])
    const page = Array.from({ length: 100 }, (_, i) =>
      order('A-' + i, {
        items: Array.from({ length: 15 }, (_, j) => item('item-' + j, 2, 125)),
      }),
    )
    expect(await syncCaptainPage(runtimeEnv, store, day, reader(page))).toMatchObject({
      complete: false,
      rows: 1500,
    })
    expect((await captainReport(runtimeEnv, store, day)).report).toBeNull()
    await syncCaptainPage(runtimeEnv, store, day, reader([]))
    const { identity } = await sourceConnection(runtimeEnv)
    await db
      .prepare(`INSERT INTO performance_order_lines
      (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,item_cents,raw_json,observed_at)
      SELECT ?,?,order_id,item_id,purchased_at,updated_at,sku,'fixture',quantity,0,item_cents,'{}',?
      FROM captainbi_sales_lines`)
      .bind(identity.seller, identity.revision, now)
      .run()
    expect(await captainReport(runtimeEnv, store, day)).toMatchObject({
      report: { orders: 100, lines: 1500, units: 3000, itemCents: 187500 },
      comparison: { amazonLines: 1500, matchedLines: 1500, differentLines: 0, samples: [] },
    })
  } finally {
    await runtime.dispose()
  }
}, 30_000)
