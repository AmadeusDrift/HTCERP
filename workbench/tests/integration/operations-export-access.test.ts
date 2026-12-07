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

it('serves pre-compressed gzip, HEAD probes, byte ranges, and prefers newer merged U2 exports', async () => {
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

  const baseCreated = '2026-12-07T00:00:00.000Z'
  const mergedThrough = '2026-12-07T02:45:00.000Z'
  const builtAt = '2026-12-07T02:46:00.000Z'
  const csvKey = 'inventory-daily-export/run-1/merged-1796611500000-low-cost.csv'
  const gzKey = csvKey + '.gz'
  const mergedCsv = '\ufeff' + csvRow(inventoryColumns) + csvRow(inventoryColumns.map(() => 'v'))
  const csvBytes = new TextEncoder().encode(mergedCsv)
  const gzBytes = new Uint8Array(
    await new Response(
      new Response(csvBytes).body!.pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  )
  const objects = new Map<string, { bytes: Uint8Array; etag: string }>([
    [csvKey, { bytes: csvBytes, etag: '"etag-csv"' }],
    [gzKey, { bytes: gzBytes, etag: '"etag-gz"' }],
  ])

  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => ({
            results: [{ id: 'run-1', inventory_source_at: baseCreated }],
          }),
          first: async () => {
            if (sql.includes('u2_inventory_merged_exports'))
              return {
                base_run_id: 'run-1',
                base_report_created_at: baseCreated,
                delta_through_at: mergedThrough,
                applied_skus: 128,
                csv_key: csvKey,
                csv_size: csvBytes.byteLength,
                gz_key: gzKey,
                gz_size: gzBytes.byteLength,
                built_at: builtAt,
              }
            if (sql.includes('s.title')) return 'U2'
            return null
          },
        }),
      }),
    },
    ARCHIVE: {
      head: async (key: string) => {
        const obj = objects.get(key)
        return obj
          ? { size: obj.bytes.byteLength, uploaded: new Date(builtAt), httpEtag: obj.etag }
          : null
      },
      get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
        const obj = objects.get(key)
        if (!obj) return null
        const slice = options?.range
          ? obj.bytes.subarray(options.range.offset, options.range.offset + options.range.length)
          : obj.bytes
        return {
          body: new Response(slice as BodyInit).body,
          size: slice.byteLength,
          httpEtag: obj.etag,
        }
      },
    },
  }

  sourceIdentity.seller = 'A39SUWL7QNLD9M'
  try {
    const status = await app.request('/exports/status', {}, env)
    expect(await status.json()).toMatchObject({
      snapshot: mergedThrough,
      inventoryReportCreatedAt: baseCreated,
      inventoryMergedThrough: mergedThrough,
      inventoryMergedSkus: 128,
      size: csvBytes.byteLength,
      inventoryGzipSize: gzBytes.byteLength,
    })

    // HEAD probe with Accept-Encoding: gzip reports compressed size without body
    const head = await app.request(
      '/exports/inventory.csv',
      { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip, br' } },
      env,
    )
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Encoding')).toBe('gzip')
    expect(head.headers.get('Content-Length')).toBe(String(gzBytes.byteLength))
    expect(head.headers.get('Accept-Ranges')).toBe('bytes')
    expect(await head.text()).toBe('')

    // GET with Accept-Encoding: gzip streams pre-compressed gzip bytes
    const gzResp = await app.request(
      '/exports/inventory.csv',
      { headers: { 'Accept-Encoding': 'gzip' } },
      env,
    )
    expect(gzResp.status).toBe(200)
    expect(gzResp.headers.get('Content-Encoding')).toBe('gzip')
    expect(gzResp.headers.get('Vary')).toBe('Accept-Encoding')
    const rawGz = new Uint8Array(await gzResp.arrayBuffer())
    expect(rawGz).toEqual(gzBytes)

    // Range request on plain CSV returns 206 Partial Content
    const partial = await app.request(
      '/exports/inventory.csv',
      { headers: { Range: 'bytes=0-15' } },
      env,
    )
    expect(partial.status).toBe(206)
    expect(partial.headers.get('Content-Range')).toBe(`bytes 0-15/${csvBytes.byteLength}`)
    expect(partial.headers.get('Content-Length')).toBe('16')
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(csvBytes.subarray(0, 16))

    // Out-of-bounds range returns 416
    const invalidRange = await app.request(
      '/exports/inventory.csv',
      { headers: { Range: 'bytes=999999-1000000' } },
      env,
    )
    expect(invalidRange.status).toBe(416)
  } finally {
    sourceIdentity.seller = 'self'
  }
})
