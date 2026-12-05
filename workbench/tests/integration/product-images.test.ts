import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import ExcelJS from 'exceljs'
import { afterEach, expect, it, vi } from 'vitest'
import { AmazonUS } from '../../packages/amazon/adapter'
import { PickingSheets } from '../../packages/order-sorting/picking-service'
import { exportPickingSheet } from '../../packages/order-sorting/picking-workbook'
import { sortOrders } from '../../packages/order-sorting/rules'
import { fileKey, PrivateFileCache } from '../../packages/product-images/cache'
import { readOriginalProductImages } from '../../packages/product-images/original-batch'
import { ProductImages } from '../../packages/product-images/service'
import { pdfHash } from '../../packages/product-labels/cache'

const png = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  ),
)
const databases: DatabaseSync[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
const scope = { sellerAccountId: 'seller-a', marketplaceId: 'ATVPDKIKX0DER' }
function setup() {
  const db = new DatabaseSync(':memory:')
  databases.push(db)
  db.exec(readFileSync('migrations/0055_product_image_cache.sql', 'utf8'))
  const queries: string[] = []
  const hooks: { beforeGet?: (key: string) => Promise<void> } = {}
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const s = db.prepare(sql)
    return {
      bind: (...v: SQLInputValue[]) => prepare(sql, v),
      first: async () => s.get(...values) ?? null,
      all: async () => {
        queries.push(sql)
        return { results: s.all(...values) }
      },
      run: async () => ({ meta: s.run(...values) }),
    }
  }
  const objects = new Map<string, Uint8Array>()
  const env = {
    DB: { prepare },
    ARCHIVE: {
      get: async (key: string) => {
        await hooks.beforeGet?.(key)
        const b = objects.get(key)
        return b ? { size: b.length, arrayBuffer: async () => b.slice().buffer } : null
      },
      put: async (key: string, b: Uint8Array) => {
        objects.set(key, b.slice())
      },
    },
  } as never
  const resolve = vi.fn(async (_seller: string, sku: string) => ({
    asin: sku.endsWith('79') ? 'B000000079' : 'B000000058',
    url: 'https://m.media-amazon.com/images/I/' + sku + '.png',
  }))
  const send = vi.fn<typeof fetch>(async () => new Response(png.slice().buffer))
  return {
    env,
    db,
    objects,
    hooks,
    queries,
    resolve,
    send,
    service: new ProductImages(env, { productMainImage: resolve }, send),
  }
}

it('batches exact scoped image metadata and repairs corrupt or missing originals via the existing reader', async () => {
  const f = setup()
  const foreign = { ...scope, sellerAccountId: 'seller-b' }
  const first = await f.service.get(scope, 'valid79')
  await f.service.get(scope, 'damaged')
  await f.service.get(scope, 'malformed')
  await f.service.get(scope, 'non-image')
  await f.service.get(scope, 'foreign')
  await f.service.get(foreign, 'foreign')
  const key = (sku: string, owner = scope) =>
    fileKey('original', [owner.sellerAccountId, owner.marketplaceId, sku])
  const cacheRow = f.db.prepare(
    'SELECT object_key,metadata_json,content_sha256 FROM product_image_cache WHERE cache_key=?',
  )
  const other = cacheRow.get(await key('foreign', foreign))!
  const damaged = cacheRow.get(await key('damaged'))!
  f.objects.set(String(damaged.object_key), new Uint8Array([1, 2, 3]))
  const bytes = new Uint8Array([1, 2, 3])
  const nonImageKey = await key('non-image')
  f.objects.set(String(cacheRow.get(nonImageKey)!.object_key), bytes)
  f.db
    .prepare('UPDATE product_image_cache SET content_sha256=? WHERE cache_key=?')
    .run(await pdfHash(bytes), nonImageKey)
  f.db
    .prepare('UPDATE product_image_cache SET metadata_json=? WHERE cache_key=?')
    .run('broken JSON', await key('malformed'))
  f.db
    .prepare(
      'UPDATE product_image_cache SET object_key=?,metadata_json=?,content_sha256=? WHERE cache_key=?',
    )
    .run(other.object_key, other.metadata_json, other.content_sha256, await key('foreign'))
  const fetched: string[] = []
  f.hooks.beforeGet = async (objectKey) => {
    fetched.push(objectKey)
  }
  f.resolve.mockClear()
  const onImage = vi.fn()
  await readOriginalProductImages(
    f.env,
    f.service,
    scope,
    ['valid79', 'damaged', 'malformed', 'foreign', 'missing', 'non-image', 'valid79'],
    onImage,
  )
  expect(onImage).toHaveBeenCalledTimes(6)
  expect(onImage).toHaveBeenCalledWith('valid79', first)
  expect(f.resolve.mock.calls.map((call) => call[1]).sort()).toEqual([
    'damaged',
    'foreign',
    'malformed',
    'missing',
    'non-image',
  ])
  expect(f.resolve.mock.calls.every((call) => call[0] === scope.sellerAccountId)).toBe(true)
  expect(fetched).not.toContain(other.object_key)
  expect(cacheRow.get(await key('foreign', foreign))).toEqual(other)
  expect(f.queries.filter((sql) => sql.includes('json_each'))).toHaveLength(1)
})

it('keeps up to five image reads moving while an earlier read is blocked', async () => {
  const f = setup()
  const skus = Array.from({ length: 8 }, (_, index) => 'sku-' + index)
  for (const sku of skus) await f.service.get(scope, sku)
  const blocked = await fileKey('original', [scope.sellerAccountId, scope.marketplaceId, skus[0]])
  let releaseFirst!: () => void, releaseOthers!: () => void
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const others = new Promise<void>((resolve) => {
    releaseOthers = resolve
  })
  let active = 0,
    peak = 0
  f.hooks.beforeGet = async (key) => {
    active++
    peak = Math.max(active, peak)
    await (key.startsWith(blocked + '/') ? first : others)
    active--
  }
  const onImage = vi.fn()
  const fallback = { get: vi.fn(f.service.get.bind(f.service)) }
  const reads = readOriginalProductImages(f.env, fallback, scope, skus, onImage)
  try {
    await vi.waitFor(() => expect(active).toBe(5))
    releaseOthers()
    await vi.waitFor(() => expect(onImage).toHaveBeenCalledTimes(7))
  } finally {
    releaseOthers()
    releaseFirst()
  }
  await reads
  expect(onImage).toHaveBeenCalledTimes(8)
  expect(peak).toBe(5)
  expect(fallback.get).not.toHaveBeenCalled()
})

it('stops scheduling images after the caller rejects an output', async () => {
  const f = setup()
  const image = await f.service.get(scope, 'seed')
  const fallback = { get: vi.fn(async () => image) }
  const limit = new Error('Package limit')
  const onImage = vi.fn(() => {
    throw limit
  })
  const skus = Array.from({ length: 20 }, (_, index) => 'miss-' + index)
  await expect(readOriginalProductImages(f.env, fallback, scope, skus, onImage)).rejects.toBe(limit)
  expect(onImage).toHaveBeenCalledTimes(1)
  expect(fallback.get).toHaveBeenCalledTimes(5)
})

it('queries uncached SKUs in exact batches and retains successful images after a download fails', async () => {
  const f = setup()
  await f.service.get(scope, 'cached')
  const missing = Array.from({ length: 57 }, (_, i) => `batch-${i}`)
  const resolveBatch = vi.fn(
    async (_scope: typeof scope, skus: string[]) =>
      new Map(
        skus.map((sku) => [
          sku,
          {
            asin: 'B000000079',
            url: `https://m.media-amazon.com/images/I/${sku}.png`,
          },
        ]),
      ),
  )
  const send = vi.fn<typeof fetch>(async (input) =>
    String(input).endsWith('/batch-0.png')
      ? new Response(null, { status: 503 })
      : new Response(png.slice().buffer),
  )
  const service = new ProductImages(f.env, { productMainImage: f.resolve }, send)
  const onImage = vi.fn()
  await expect(
    readOriginalProductImages(f.env, service, scope, ['cached', ...missing], onImage, resolveBatch),
  ).rejects.toThrow()
  expect(resolveBatch.mock.calls.map(([, skus]) => skus)).toEqual([
    missing.slice(0, 20),
    missing.slice(20, 40),
    missing.slice(40),
  ])
  expect(onImage).toHaveBeenCalledTimes(57)
  expect(f.resolve).toHaveBeenCalledTimes(1)

  resolveBatch.mockClear()
  send.mockImplementation(async () => new Response(png.slice().buffer))
  onImage.mockClear()
  await readOriginalProductImages(f.env, service, scope, ['cached', ...missing], onImage, resolveBatch)
  expect(resolveBatch.mock.calls.map(([, skus]) => skus)).toEqual([['batch-0']])
  expect(onImage).toHaveBeenCalledTimes(58)
})

it('matches batch MAIN images by exact SKU and marketplace regardless of response ordering', async () => {
  const send = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.amazon.com') return Response.json({ access_token: 'token' })
    expect(url.pathname).toBe('/catalog/2022-04-01/items')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      identifiers: 'black,white,missing',
      identifiersType: 'SKU',
      sellerId: 'seller-a',
      includedData: 'images,identifiers',
      marketplaceIds: scope.marketplaceId,
      pageSize: '20',
    })
    const item = (sku: string, asin: string) => ({
      asin,
      identifiers: [
        {
          marketplaceId: scope.marketplaceId,
          identifiers: [{ identifierType: 'SKU', identifier: sku }],
        },
      ],
      images: [
        {
          marketplaceId: scope.marketplaceId,
          images: [
            { variant: 'MAIN', link: `${sku}-small`, height: 100 },
            { variant: 'PT01', link: 'wrong-variant', height: 2000 },
            { variant: 'MAIN', link: `${sku}-large`, height: 1000 },
          ],
        },
      ],
    })
    return Response.json({
      items: [item('white', 'B000000079'), item('black', 'B000000058'), item('other', 'B000000099')],
    })
  })
  const api = new AmazonUS(
    { SP_CLIENT_ID: 'client-test', SP_CLIENT_SECRET: 'secret-test', SP_REFRESH_TOKEN: 'refresh-test' },
    send,
  )
  expect(await api.productMainImages('seller-a', ['black', 'white', 'missing'])).toEqual(
    new Map([
      ['white', { asin: 'B000000079', url: 'white-large' }],
      ['black', { asin: 'B000000058', url: 'black-large' }],
    ]),
  )
})
it('resolves the exact listing SKU/marketplace and selects the largest MAIN image, never another variant', async () => {
  const send = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.amazon.com') return Response.json({ access_token: 'token' })
    if (url.pathname.includes('/listings/'))
      return Response.json({
        sku: 'HUCTCGJ-JIT-00079',
        summaries: [{ marketplaceId: scope.marketplaceId, asin: 'B000000079' }],
      })
    expect(url.pathname).toMatch(/\/B000000079$/)
    return Response.json({
      asin: 'B000000079',
      images: [
        {
          marketplaceId: scope.marketplaceId,
          images: [
            { variant: 'PT01', link: 'wrong', width: 3000, height: 3000 },
            { variant: 'MAIN', link: 'small', width: 75, height: 75 },
            { variant: 'MAIN', link: 'large', width: 1500, height: 1500 },
          ],
        },
      ],
    })
  })
  const api = new AmazonUS(
    { SP_CLIENT_ID: 'client-test', SP_CLIENT_SECRET: 'secret-test', SP_REFRESH_TOKEN: 'refresh-test' },
    send,
  )
  expect(await api.productMainImage('seller-a', 'HUCTCGJ-JIT-00079')).toEqual({
    asin: 'B000000079',
    url: 'large',
  })
})
it('caches the two SKU images in ERP, reuses them across instances, and isolates sellers', async () => {
  const f = setup()
  const a = await f.service.get(scope, 'HUCTCGJ-JIT-00079')
  const b = await f.service.get(scope, 'HUCTCGJ-JIT-00058')
  expect([a.asin, b.asin]).toEqual(['B000000079', 'B000000058'])
  const otherComputer = new ProductImages(f.env, { productMainImage: f.resolve }, f.send)
  expect(await otherComputer.get(scope, 'HUCTCGJ-JIT-00079')).toEqual(a)
  expect(f.resolve).toHaveBeenCalledTimes(2)
  expect(f.send).toHaveBeenCalledTimes(2)
  expect(f.send.mock.calls[0][1]?.headers).toBeUndefined()
  await otherComputer.get({ ...scope, sellerAccountId: 'seller-b' }, 'HUCTCGJ-JIT-00079')
  expect(f.resolve).toHaveBeenCalledTimes(3)
})
it('coordinates concurrent requests and recovers damaged ERP image bytes', async () => {
  const f = setup()
  await Promise.all([
    f.service.get(scope, '79'),
    new ProductImages(f.env, { productMainImage: f.resolve }, f.send).get(scope, '79'),
  ])
  expect(f.send).toHaveBeenCalledTimes(1)
  const row = f.db.prepare('SELECT object_key FROM product_image_cache').get() as { object_key: string }
  f.objects.set(row.object_key, new Uint8Array([1, 2]))
  await f.service.get(scope, '79')
  expect(f.send).toHaveBeenCalledTimes(2)
})
it('reuses a seller SKU cache by ASIN, only falls back once, and isolates sellers', async () => {
  const f = setup()
  const cached = await f.service.get(scope, '79')
  const mainImageByAsin = vi.fn(async () => 'https://m.media-amazon.com/images/I/full.png')
  const source = { mainImageByAsin }
  expect(await f.service.getByAsin(scope, cached.asin, source)).toEqual(cached)
  expect(mainImageByAsin).not.toHaveBeenCalled()

  const other = { ...scope, sellerAccountId: 'seller-b' }
  expect((await f.service.getByAsin(other, cached.asin, source)).url).toContain('full.png')
  await f.service.getByAsin(other, cached.asin, source)
  expect(mainImageByAsin).toHaveBeenCalledTimes(1)
  expect(f.send).toHaveBeenCalledTimes(2)
})
it('rejects untrusted image URLs and non-image responses without persisting a success', async () => {
  const f = setup()
  f.resolve.mockResolvedValueOnce({ asin: 'B000000079', url: 'http://127.0.0.1/private' })
  await expect(f.service.get(scope, '79')).rejects.toThrow()
  expect(f.send).not.toHaveBeenCalled()
  f.send.mockResolvedValueOnce(new Response('<html>not an image</html>'))
  await expect(f.service.get(scope, '79')).rejects.toThrow()
  expect(
    f.db.prepare('SELECT count(*) n FROM product_image_cache WHERE object_key IS NOT NULL').get()?.n,
  ).toBe(0)
})
it('fences a stale producer instead of replacing the new cached workbook', async () => {
  const f = setup(),
    cache = new PrivateFileCache(f.env)
  await expect(
    cache.getOrCreate('sheet', async () => {
      f.db
        .prepare('UPDATE product_image_cache SET lease_owner=?,lease_until=?')
        .run('new-owner', Date.now() + 90000)
      return { bytes: png, metadata: { type: 'image/png' } }
    }),
  ).rejects.toThrow()
  expect(f.db.prepare('SELECT object_key FROM product_image_cache').get()?.object_key).toBeNull()
})
it('embeds images by SKU, sums all three units, and preserves raw order records in a factory sheet', async () => {
  const f = setup()
  const plan = sortOrders(
    {
      date: '2026-11-17',
      rows: [
        ['Ceramic', 'HUCTCGJ-JIT-00079', 'X005EC8JYT', 'TEST79', 2],
        ['Ceramic', 'HUCTCGJ-JIT-00058', 'X005EC4Z9R', 'TEST58', 1],
      ],
    },
    [['HUC', 'TCGJ', 'HUCTCGJ', null, '陶瓷挂件', '7.3×7.3', '陶瓷', 5.75, '纸盒', 'OPP袋', null]],
  )
  const images = new Map(
    await Promise.all(
      ['HUCTCGJ-JIT-00058', 'HUCTCGJ-JIT-00079'].map(
        async (sku) => [sku, await f.service.get(scope, sku)] as const,
      ),
    ),
  )
  const group = plan.groups[0]
  const bytes = await exportPickingSheet(group, plan.date, images)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(bytes as never)
  const sheet = book.worksheets[0]
  expect(sheet.getCell('E4').value).toBe('图片')
  expect(sheet.getCell('H3').value).toMatchObject({ formula: 'SUM(H5:H6)', result: 3 })
  expect(sheet.getImages()).toHaveLength(2)
  expect(sheet.getImages().map((x) => [x.range.tl.nativeCol, x.range.tl.nativeRow])).toEqual([
    [4, 4],
    [4, 5],
  ])
  expect(book.worksheets[1].rowCount).toBe(3)
  expect(sheet.pageSetup.fitToWidth).toBe(1)
})
it('persists the finished workbook and reuses the exact bytes on another computer', async () => {
  const f = setup(),
    plan = sortOrders({ date: '2026-11-17', rows: [['Mug', 'SKU79', 'X005EC8JYT', 'TR1', 2]] }, [])
  const sheets = new PickingSheets(f.env, f.service)
  const first = await sheets.generate(scope, 'preview-a', plan.groups[0], plan.date)
  expect(
    await new PickingSheets(f.env, f.service).generate(scope, 'preview-a', plan.groups[0], plan.date),
  ).toEqual(first)
  expect(f.send).toHaveBeenCalledTimes(1)
  expect(
    f.db
      .prepare(
        "SELECT count(*) n FROM product_image_cache WHERE cache_key LIKE '%/sheet/%' AND object_key IS NOT NULL",
      )
      .get()?.n,
  ).toBe(1)
})
it('reports a missing SKU and never caches an incomplete factory workbook', async () => {
  const f = setup(),
    plan = sortOrders({ date: '2026-11-17', rows: [['Mug', 'SKU79', 'X005EC8JYT', 'TR1', 2]] }, [])
  f.send.mockResolvedValueOnce(new Response('', { status: 404 }))
  await expect(
    new PickingSheets(f.env, f.service).generate(scope, 'a', plan.groups[0], plan.date),
  ).rejects.toThrow('SKU79')
  expect(
    f.db
      .prepare(
        "SELECT count(*) n FROM product_image_cache WHERE cache_key LIKE '%/sheet/%' AND object_key IS NOT NULL",
      )
      .get()?.n,
  ).toBe(0)
})
