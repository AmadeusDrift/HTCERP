import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import type { AppEnv } from '../../apps/api/src/bindings'
import { csvRow, inventoryColumns, lowCostStore } from '../../packages/store-sales/cached-files'
import { exportRoutes } from '../../packages/store-sales/export-routes'

const sourceIdentity = vi.hoisted(() => ({ seller: 'self', revision: 'active' }))

vi.mock('../../packages/inventory-sync/source', () => ({
  sourceConnection: async () => ({ identity: sourceIdentity }),
}))
vi.mock('../../packages/store-sales/assignments', () => ({
  salesSkuOwners: async () => (sku: string) => (sku === 'mine' ? 'actor' : 'other'),
  salesTeamMembers: async () => ({ a: [], b: [], c: [] }),
}))
vi.mock('../../packages/store-sales/team-rules', () => ({
  salesSkuTeamPrefixes: async () => [],
  matchSkuTeam: () => undefined,
}))
function request(role: 'operator' | 'admin' | 'viewer', day = '2026-11-21') {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('actor', {
      id: 'actor',
      role,
      username: 'test',
      email: 'test@example.com',
      local: true,
      position: null,
    })
    await next()
  })
  app.onError((error, c) => c.text(error.message, 403))
  app.route('/exports', exportRoutes)
  const db = {
    prepare: (sql: string) => ({
      bind: (seller: string, rev: string) => {
        expect([seller, rev]).toEqual(['self', 'active'])
        if (sql.includes('performance_sync_state'))
          return {
            first: async () => ({
              coverage_from: '2026-11-01T07:00:00.000Z',
              through_at: '2026-11-21T12:00:00.000Z',
            }),
          }
        return {
          all: async () => ({
            results: ['mine', 'other'].map((sku) => ({
              sku,
              order_id: sku + '-order',
              item_id: '123',
              quantity: 1,
              item_cents: null,
              purchased_at: '2026-11-21T09:00:00Z',
              updated_at: '2026-11-21T09:03:00Z',
              asin: null,
              title: '品',
              status: 'PENDING',
              cancelled: 0,
            })),
          }),
        }
      },
    }),
  }
  return app.request('/exports/orders.csv?day=' + day, {}, { DB: db })
}
it('filters order rows for operations accounts and labels a partial day', async () => {
  const response = await request('operator')
  expect(response.status).toBe(200)
  expect(response.headers.get('content-disposition')).toContain('through-')
  const csv = await response.text()
  expect(csv).toContain('mine-order')
  expect(csv).not.toContain('other-order')
  expect(csv).toContain('"PENDING","1","否",""')
})
it('exports all admin rows while denying view-only and uncovered requests', async () => {
  expect(await (await request('admin')).text()).toContain('other-order')
  expect((await request('viewer')).status).toBe(403)
  expect((await request('operator', '2026-12-01')).ok).toBe(false)
})

it('downloads the latest available Amazon inventory cache and labels its two timestamps', async () => {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('actor', {
      id: 'actor',
      role: 'operator',
      username: 'test',
      email: 'test@example.com',
      local: true,
      position: null,
    })
    await next()
  })
  app.route('/exports', exportRoutes)
  const reportCreatedAt = '2026-11-24T06:35:52.000Z'
  const inventoryCachedAt = '2026-11-24T08:21:14.064Z'
  const csv = '\ufeff' + csvRow(inventoryColumns)
  const cache = {
    body: csv,
    size: new TextEncoder().encode(csv).byteLength,
    uploaded: new Date(inventoryCachedAt),
  }
  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => ({
            results: [
              { id: 'not-yet-cached', started_at: Date.parse('2026-11-25T01:10:00.000Z') },
              { id: 'cached', inventory_source_at: reportCreatedAt },
            ],
          }),
          first: async () => (sql.includes('s.title') ? '02-ArtisticHome_US' : null),
        }),
      }),
    },
    ARCHIVE: {
      head: async (key: string) =>
        key === 'inventory-source/cached/inventory/operations.csv' ? cache : null,
      get: async (key: string) =>
        key === 'inventory-source/cached/inventory/operations.csv' ? cache : null,
    },
  }
  const status = await app.request('/exports/status', {}, env)
  expect(await status.json()).toMatchObject({
    shop: '02-ArtisticHome_US',
    inventoryReportCreatedAt: reportCreatedAt,
    inventoryCachedAt,
  })
  const file = await app.request('/exports/inventory.csv', {}, env)
  expect(file.status).toBe(200)
  expect(file.headers.get('Content-Length')).toBe(String(cache.size))
  expect(await file.text()).toBe(csv.slice(1))
})

it('filters archived U2 input and never returns its previous unfiltered CSV', async () => {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('actor', {
      id: 'actor',
      role: 'operator',
      username: 'test',
      email: 'test@example.com',
      local: true,
      position: null,
    })
    await next()
  })
  app.onError((error, c) => c.text(error.message, 409))
  app.route('/exports', exportRoutes)
  const filename = '/exports/inventory.csv'
  const sourceRow = (sku: string, store: string) =>
    inventoryColumns
      .map((column) => (column === 'sku' ? sku : column === 'store' ? store : ''))
      .join('\t')
  const raw = [
    inventoryColumns.join('\t'),
    sourceRow('normal', ''),
    sourceRow('low-cost', lowCostStore),
  ].join('\n')
  let rawAvailable = true
  const env = {
    DB: {
      prepare: () => ({
        bind: () => ({
          all: async () => ({
            results: [{ id: 'archived', inventory_source_at: '2026-11-24T06:35:52.000Z' }],
          }),
          first: async () => null,
        }),
      }),
    },
    ARCHIVE: {
      get: async (key: string) => {
        if (key.endsWith('/operations.csv')) throw Error('an unfiltered file was requested')
        if (rawAvailable && key.endsWith('/raw.tsv')) return { body: new Response(raw).body }
        return null
      },
    },
  }
  sourceIdentity.seller = 'A39SUWL7QNLD9M'
  try {
    const response = await app.request(filename, {}, env)
    expect(response.status).toBe(200)
    const csv = await response.text()
    expect(csv.split('\r\n')[0]).toBe(csvRow(inventoryColumns).trimEnd())
    expect(csv).toContain('"low-cost"')
    expect(csv).not.toContain('"normal"')
    rawAvailable = false
    const missing = await app.request(filename, {}, env)
    expect(missing.status).toBe(409)
    expect(await missing.text()).toContain('等待后台准备')
  } finally {
    sourceIdentity.seller = 'self'
  }
})
