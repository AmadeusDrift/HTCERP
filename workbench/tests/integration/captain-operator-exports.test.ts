import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../../packages/contracts/errors'
import { exportRoutes } from '../../packages/store-sales/export-routes'

vi.mock('../../packages/store-sales/assignments', () => ({
  salesSkuOwners: async (_: unknown, seller: string) => (sku: string) =>
    sku === seller ? 'me' : 'other',
  salesTeamMembers: async () => ({ a: [], b: [], c: [] }),
}))
vi.mock('../../packages/store-sales/team-rules', () => ({
  salesSkuTeamPrefixes: async () => [],
  matchSkuTeam: () => undefined,
}))
it('separates sellers, current authorization, partial inventory and operator order ownership', async () => {
  const db = new DatabaseSync(':memory:')
  for (const f of [
    '0069_captainbi_connection',
    '0070_captainbi_sales',
    '0071_captainbi_inventory_exports',
  ])
    db.exec(readFileSync('migrations/' + f + '.sql', 'utf8'))
  db.exec(
    "CREATE TABLE title_audit_store(singleton INTEGER,seller TEXT); INSERT INTO title_audit_store VALUES(1,'s1'); INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'active','box')",
  )
  for (const i of [1, 2]) {
    db.prepare(
      'INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt) VALUES(?,?,?,?,?,?,?,?,?,?,?,1)',
    ).run('active', i, 's' + i, 1, 'shop' + i, 'US', 'USD', 1, 'h', 'n', 'z')
    db.prepare(
      "INSERT INTO captainbi_sales_runs(id,revision,store_id,seller,site_id,channel_hash,business_date,modified_from,modified_until,next_page) VALUES(?,'active',?,?,1,'h','2026-01-01',1,2,2)",
    ).run('r' + i, i, 's' + i)
    for (const sku of ['s' + i, 'hidden'])
      db.prepare('INSERT INTO captainbi_sales_lines VALUES(?,?,?,?,?,?,?,?,?)').run(
        'r' + i,
        'o' + i,
        sku,
        't',
        't',
        sku,
        1,
        10,
        'Pending',
      )
    db.prepare(
      "INSERT INTO captainbi_inventory_export_pages(revision,store_id,seller,site_id,channel_hash,day,page,rows_json) VALUES('active',?,?,1,'h','2026-01-01',1,?)",
    ).run(i, 's' + i, JSON.stringify([{ id: i, SKU: 'stock' + i, fulfillable_quantity: 0 }]))
  }
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('actor', {
      id: 'me',
      role: 'operator',
      username: 'me',
      email: 'me@example.test',
      position: null,
      local: true,
    })
    await next()
  })
  app.route('/exports', exportRoutes)
  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: (string | number)[]) => ({
          all: async () => ({ results: db.prepare(sql).all(...args) }),
          first: async (k?: string) => {
            const r = db.prepare(sql).get(...args)
            return k ? r?.[k] : r
          },
        }),
      }),
    },
  }
  const get = (path: string) => app.request('/exports/captain/1/' + path + '?day=2026-01-01', {}, env)
  try {
    const orders = await get('orders.csv')
    expect(orders.status).toBe(200)
    const csv = await orders.text()
    expect(csv).toContain('shop1')
    expect(csv).not.toContain('shop2')
    expect(csv).not.toContain('hidden')
    const inventory = await get('inventory.csv')
    expect(inventory.status).toBe(200)
    const stock = await inventory.text()
    expect(stock).toContain('stock1')
    expect(stock).not.toContain('stock2')
    expect(stock).toContain('部分变动页')
    db.exec("UPDATE captainbi_connection SET nonce='new'")
    expect(await (await get('status')).json()).toEqual({
      orders: { pages: 0, complete: false },
      inventory: { pages: 0, complete: false },
    })
  } finally {
    db.close()
  }
})

it('gates U4 and routes U2 to the Amazon export without touching storage or credentials', async () => {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('actor', {
      id: 'admin',
      role: 'admin',
      username: 'admin',
      email: 'admin@example.test',
      position: null,
      local: true,
    })
    await next()
  })
  app.onError((err, c) => {
    if (!(err instanceof PublicError)) throw err
    return c.json({ code: err.code }, 409)
  })
  app.route('/exports', exportRoutes)
  for (const [id, code] of [
    [6535, 'CAPTAINBI_INVENTORY_PAUSED'],
    [11154, 'CAPTAINBI_INVENTORY_USES_AMAZON'],
  ] as const) {
    const path = '/exports/captain/' + id
    const download = await app.request(path + '/inventory.csv?day=2026-01-01')
    expect(download.status).toBe(409)
    expect(await download.json()).toEqual({ code })
    const sync = await app.request(path + '/cache', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'inventory', day: '2026-01-01' }),
    })
    expect(sync.status).toBe(409)
    expect(await sync.json()).toEqual({ code })
  }
})
