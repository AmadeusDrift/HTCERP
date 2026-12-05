import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { Bindings } from '../../apps/api/src/bindings'
import app from '../../apps/api/src/index'
import { scheduleRemoteInventoryExport } from '../../packages/remote-amazon/inventory-export'
import { remoteAmazonAdmin, remoteAmazonDevice } from '../../packages/remote-amazon/routes'
import { dailySalesWindow, lastSalesDay } from '../../packages/store-sales/daily'

function fixture() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(
    "CREATE TABLE title_audit_store(singleton INTEGER PRIMARY KEY,seller TEXT); INSERT INTO title_audit_store VALUES(1,'OLDSELLER')",
  )
  sqlite.exec(readFileSync('migrations/0069_captainbi_connection.sql', 'utf8'))
  sqlite.exec(`INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture');
    INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
    VALUES('fixture',6535,'NEWSELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1),
          ('fixture',11154,'OLDSELLER',1,'U2','US','USD',1,'fixture','fixture','fixture',1);`)
  sqlite.exec(readFileSync('migrations/0101_remote_amazon.sql', 'utf8'))
  sqlite.exec(readFileSync('migrations/0102_remote_amazon_exports.sql', 'utf8'))
  sqlite.exec(readFileSync('migrations/0104_remote_amazon_reads.sql', 'utf8'))
  sqlite.exec(readFileSync('migrations/0050_performance_facts.sql', 'utf8'))
  const prepare = (sql: string, args: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => prepare(sql, values),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
  })
  const put = vi.fn(async () => ({}))
  const env = {
    DB: {
      prepare,
      batch: async (statements: ReturnType<typeof prepare>[]) =>
        Promise.all(statements.map((statement) => statement.run())),
    },
    ARCHIVE: { put },
  } as unknown as Bindings
  const call = (app: typeof remoteAmazonAdmin, path: string, input?: unknown, token?: string) =>
    app.request(
      'https://erp.test' + path,
      {
        method: input === undefined ? 'GET' : 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: input === undefined ? undefined : JSON.stringify(input),
      },
      env,
    )
  const admin = (path: string, input?: unknown) => call(remoteAmazonAdmin, path, input)
  const device = (path: string, input?: unknown, token?: string) =>
    call(remoteAmazonDevice, path, input, token)
  async function pair(seller: string) {
    const created = await admin('/pair', { seller, marketplace: 'ATVPDKIKX0DER' })
    expect(created.status).toBe(200)
    const { code } = await created.json<{ code: string }>()
    const result = await device('/pair', { code, name: 'WIN10' })
    expect(result.status).toBe(200)
    return { code, ...(await result.json<{ id: string; token: string; seller: string }>()) }
  }
  return { admin, device, pair, put, sqlite, env }
}

it('refreshes the U4 Low-Cost Store export hourly once order coverage is ready', async () => {
  const f = fixture()
  try {
    const device = await f.pair('NEWSELLER')
    await f.device('/work', { version: 3 }, device.token)
    const tick = Date.now()
    const create = (time = tick) => scheduleRemoteInventoryExport(f.env.DB, time)
    expect(await create()).toBeNull()
    f.sqlite
      .prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,status,created_at,window_start,window_end,order_basis,performance_sync)
      VALUES('u4-history',?,'orders','ready',?,'2026-11-26T08:00Z','2026-12-03T08:00Z','created',1)`)
      .run(device.id, tick)
    const first = await create()
    expect(first?.id).toBeTruthy()
    expect(await create()).toBeNull()
    const response = await (await f.device('/work', { version: 3 }, device.token)).json()
    expect(response).toMatchObject({
      job: { id: first?.id, shop: 'U4', reportType: 'GET_FBA_MYI_ALL_INVENTORY_DATA' },
    })
    expect(await create(tick + 3600000)).toBeNull()
    f.sqlite.prepare("UPDATE remote_amazon_jobs SET status='ready' WHERE id=?").run(first!.id)
    expect(await create(tick + 3599999)).toBeNull()
    expect((await create(tick + 3600000))?.id).not.toBe(first!.id)
  } finally {
    f.sqlite.close()
  }
})

it('queues U4-only reads for protocol 3 and stores a single projected receipt', async () => {
  const f = fixture()
  try {
    const device = await f.pair('NEWSELLER')
    const day = lastSalesDay(Date.now())
    const input = { kind: 'sales', day }
    await f.device('/work', { version: 2 }, device.token)
    expect((await f.admin('/reads', input)).status).toBe(409)
    await f.device('/work', { version: 3 }, device.token)
    const create = await f.admin('/reads', input)
    expect(create.status, await create.clone().text()).toBe(202)
    const { id } = await create.json<{ id: string }>()
    expect(await (await f.admin('/reads', input)).json()).toMatchObject({
      id,
      shop: 'U4',
      status: 'pending',
    })
    expect((await f.admin('/reads', { ...input, url: 'https://example.test/' })).status).toBe(400)
    expect((await f.device('/reads/work', {}, '3'.repeat(64))).status).toBe(401)
    expect(await (await f.device('/reads/work', {}, device.token)).json()).toMatchObject({
      job: {
        id,
        kind: 'sales',
        shop: 'U4',
        url: expect.stringMatching(/^https:\/\/sellingpartnerapi-na\.amazon\.com\/sales\//),
      },
    })
    const { start, end } = dailySalesWindow(day)
    const body = {
      status: 200,
      body: {
        payload: [
          {
            interval: `${start}--${end}`,
            unitCount: 2,
            orderItemCount: 1,
            totalSales: { amount: 15, currencyCode: 'USD' },
            unchecked: 'private-fixture',
          },
        ],
      },
    }
    const submit = (payload: unknown, token = device.token) =>
      f.device('/reads/' + id + '/result', payload, token)
    expect((await submit(body, '3'.repeat(64))).status).toBe(401)
    expect(await (await submit(body)).json()).toEqual({ id, status: 'ready' })
    expect((await submit(body)).status).toBe(200)
    expect((await submit({ ...body, status: 403 })).status).toBe(409)
    const stored = await (await f.admin('/reads/' + id)).text()
    expect(JSON.parse(stored)).toMatchObject({
      id,
      shop: 'U4',
      status: 'ready',
      result: { date: day, units: 2, amount: '15' },
    })
    expect(stored).not.toContain('private-fixture')
    expect(await (await f.device('/reads/work', {}, device.token)).json()).toEqual({ job: null })
    expect(f.put).not.toHaveBeenCalled()
  } finally {
    f.sqlite.close()
  }
})

it('only lets a bound device receive and archive its report, with a stable receipt after retry', async () => {
  const f = fixture()
  try {
    expect((await f.admin('/pair', { seller: 'OLDSELLER', marketplace: 'ATVPDKIKX0DER' })).status).toBe(
      409,
    )
    const first = await f.pair('NEWSELLER')
    expect(first.seller).toBe('NEWSELLER')
    expect((await f.admin('/pair', { shop: 'U2', seller: 'OLDSELLER' })).status).toBe(400)
    expect((await f.admin('/pair', { shop: 'U4', seller: 'OTHERSELLER' })).status).toBe(409)
    expect((await f.device('/pair', { code: first.code, name: 'replay' })).status).toBe(401)
    expect((await f.device('/work', {}, undefined)).status).toBe(401)
    const { id } = await (await f.admin('/jobs', { deviceId: first.id })).json<{ id: string }>()
    const { job } = await (await f.device('/work', {}, first.token)).json<{ job: { id: string } }>()
    expect(job.id).toBe(id)
    const invalidToken = '3'.repeat(64)
    expect((await f.device('/work', {}, invalidToken)).status).toBe(401)
    const submit = (token: string, body = 'sku\tasín\nSKU-1\tA123\n') =>
      remoteAmazonDevice.request(
        'https://erp.test/jobs/' + id + '/report',
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/octet-stream',
            'x-report-id': 'report-01',
          },
          body,
        },
        f.env,
      )
    expect((await submit(invalidToken)).status).toBe(401)
    const saved = await submit(first.token)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ status: 'ready' })
    expect((await submit(first.token)).status).toBe(200)
    expect((await submit(first.token, 'different')).status).toBe(409)
    expect(f.put).toHaveBeenCalledTimes(1)
    expect(await (await f.device('/work', {}, first.token)).json()).toMatchObject({ job: null })
    expect(() =>
      f.sqlite.exec("UPDATE title_audit_store SET seller='NEWSELLER' WHERE singleton=1"),
    ).toThrow('REMOTE_AMAZON_SELLER')
    const listing = await f.admin('/jobs', { deviceId: first.id, kind: 'listings' })
    expect(listing.status).toBe(200)
    expect(await (await f.device('/work', {}, first.token)).json()).toMatchObject({
      job: { reportType: 'GET_MERCHANT_LISTINGS_ALL_DATA' },
    })
    expect((await f.admin('/revoke', { deviceId: first.id })).status).toBe(200)
    expect((await f.device('/work', {}, first.token)).status).toBe(401)
  } finally {
    f.sqlite.close()
  }
})

it('ingests two remote orders pages under the paired seller using existing performance rules and exactly-once receipts', async () => {
  const f = fixture()
  try {
    const device = await f.pair('NEWSELLER')
    const interval = { from: '2026-10-10T00:00:00.000Z', through: '2026-10-11T00:00:00.000Z' }
    const launched = await f.admin('/jobs', { ...interval, kind: 'orders', deviceId: device.id })
    expect(launched.status).toBe(200)
    const { id } = await launched.json<{ id: string }>()
    const read = async () => (await f.device('/work', {}, device.token)).json()
    expect(await read()).toMatchObject({
      job: { id, shop: 'U4', kind: 'orders', page: 1, cursor: null, ...interval },
    })
    const time = '2026-10-10T01:00:00.000Z'
    const order = {
      orderId: 'id-one',
      createdTime: time,
      lastUpdatedTime: time,
      programs: ['AMAZON_HAUL'],
      salesChannel: { marketplaceId: 'ATVPDKIKX0DER' },
      buyer: { name: 'Unstored fixture' },
      orderItems: [{ orderItemId: 'item-one', quantityOrdered: 2, product: { sellerSku: 'ORDER-JIT' } }],
    }
    const page1 = {
      page: 1,
      cursor: null,
      data: { orders: [order], pagination: { nextToken: 'second' } },
    }
    const submit = (body: unknown) => f.device('/jobs/' + id + '/orders', body, device.token)
    expect((await submit({ ...page1, page: 2 })).status).toBe(409)
    expect(await (await submit(page1)).json()).toMatchObject({ status: 'pending', page: 1 })
    expect(await read()).toMatchObject({ job: { id, page: 2, cursor: 'second' } })
    expect((await submit({ ...page1, data: { orders: [] } })).status).toBe(409)
    expect(await (await submit(page1)).json()).toMatchObject({ page: 1 })
    const page2 = { page: 2, cursor: 'second', data: { orders: [{ ...order, orderId: 'id-two' }] } }
    expect(await (await submit(page2)).json()).toMatchObject({ status: 'ready', page: 2 })
    expect(await (await submit(page2)).json()).toMatchObject({ status: 'ready', page: 2 })
    expect(await read()).toMatchObject({ job: null })
    const rows = f.sqlite
      .prepare('SELECT seller,order_id,quantity,raw_json FROM performance_order_lines ORDER BY order_id')
      .all()
    expect(rows).toMatchObject([
      { seller: 'NEWSELLER', order_id: 'id-one', quantity: 2 },
      { seller: 'NEWSELLER', order_id: 'id-two', quantity: 2 },
    ])
    expect(JSON.stringify(rows)).not.toContain('Unstored fixture')
    expect(
      (await f.admin('/jobs', { kind: 'orders', day: '2026-10-10', deviceId: device.id })).status,
    ).toBe(200)
    expect(await read()).toMatchObject({ job: null })
    expect(await (await f.device('/work', { version: 2 }, device.token)).json()).toMatchObject({
      job: { basis: 'created', shop: 'U4' },
    })
  } finally {
    f.sqlite.close()
  }
})

it('mounts device pairing separately from ERP admin authentication', async () => {
  const f = fixture()
  try {
    const response = await app.request(
      'https://erp.test/api/connections/remote-amazon/devices',
      undefined,
      f.env,
    )
    expect(response.status).toBe(401)
    const { code } = await (
      await f.admin('/pair', { seller: 'NEWSELLER', marketplace: 'ATVPDKIKX0DER' })
    ).json<{ code: string }>()
    const pair = (headers: Record<string, string> = {}) =>
      app.request(
        'https://erp.test/api/remote-amazon-device/pair',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ code, name: 'Windows' }),
        },
        f.env,
      )
    expect((await pair({ origin: 'https://other.test' })).status).toBe(401)
    const paired = await pair()
    expect(paired.status).toBe(200)
    expect(await paired.json()).toMatchObject({
      shop: 'U4',
      seller: 'NEWSELLER',
      marketplace: 'ATVPDKIKX0DER',
    })
  } finally {
    f.sqlite.close()
  }
})
