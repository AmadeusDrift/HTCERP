import type { WorkflowStep } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bindings } from '../../apps/api/src/bindings'
import { pacedOperation } from '../../packages/amazon/request-pacing'
import { PublicError } from '../../packages/contracts/errors'
import {
  FulfillmentDispatch,
  fulfillmentDispatchWorkflow,
} from '../../packages/order-sorting/fulfillment-dispatch'
import { FulfillmentPackages } from '../../packages/order-sorting/fulfillment-package'
import type { FulfillmentRow } from '../../packages/order-sorting/fulfillment-rules'

const date = '2026-11-28'
const afterMidnight = new Date('2026-11-28T16:30:00Z')
const scope = { sellerAccountId: 'seller', marketplaceId: 'ATVPDKIKX0DER', warehouseCode: 'A1C5' }
const line = (transferId: string, sku: string): FulfillmentRow => ({
  transferId,
  sku,
  fnsku: 'X005000001',
  units: 1,
  title: '',
  attributes: [],
  craft: '水晶标',
  factory: '高璐工厂',
  pod: false,
  pending: [],
})
const lines = [line('A', 'SKU-A'), line('A', 'SKU-B'), line('B', 'SKU-C'), line('C', 'SKU-D')]
const databases: DatabaseSync[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) db.close()
})

function fixture(orderLines = lines, importedAtByOrder = new Map<string, number>()) {
  const db = new DatabaseSync(':memory:')
  databases.push(db)
  db.exec(
    "CREATE TABLE title_audit_store(singleton INTEGER PRIMARY KEY,seller TEXT); INSERT INTO title_audit_store VALUES(1,'seller')",
  )
  db.exec('CREATE TABLE pack_order_observed_rows(scope_key TEXT, sku TEXT)')
  db.exec(readFileSync('migrations/0080_fulfillment_dispatch.sql', 'utf8'))
  db.exec(readFileSync('migrations/0081_pack_factory_order_days.sql', 'utf8'))
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const statement = db.prepare(sql)
    return {
      bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
      first: async () => statement.get(...values) ?? null,
      all: async () => ({ results: statement.all(...values) }),
      run: async () => ({ meta: statement.run(...values) }),
      sync: () => ({ meta: statement.run(...values) }),
    }
  }
  const start = vi.fn(async () => ({}))
  const cached = new Map<string, Uint8Array>()
  const env = {
    DB: {
      prepare,
      batch: async (entries: ReturnType<typeof prepare>[]) => {
        db.exec('BEGIN')
        try {
          const results = entries.map((entry) => entry.sync())
          db.exec('COMMIT')
          return results
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
    },
    RUNNER: { create: start },
    ARCHIVE: {
      get: async (key: string) => {
        const body = cached.get(key)
        return body ? { body, size: body.byteLength } : null
      },
    },
  } as unknown as Bindings
  vi.spyOn(FulfillmentPackages.prototype, 'classifiedDay').mockResolvedValue({
    scope,
    lines: orderLines,
    sourceBatch: 'batch-id',
    ...{ importedAtByOrder },
  })
  const build = vi.spyOn(FulfillmentPackages.prototype, 'buildDispatch')
  return { env, start, build, cached, dispatch: new FulfillmentDispatch(env) }
}

it('reserves all selected order rows once and waits for upstream cooldown before marking them shipped', async () => {
  const f = fixture()
  const job = await f.dispatch.start(date, { ids: ['A'] }, 'operator', afterMidnight)
  expect(job).toMatchObject({ date, preparedDate: '2026-11-29', state: 'queued', count: 1 })
  expect(job.filename).toMatch(/^2026-11-28-003000-/)
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.build).not.toHaveBeenCalled()
  expect((await f.dispatch.list(date)).lines.map((row) => row.state)).toEqual([
    'reserved',
    'reserved',
    'pending',
    'pending',
  ])
  await expect(
    f.dispatch.start(date, { ids: ['A', 'B'] }, 'other', afterMidnight),
  ).rejects.toMatchObject({ status: 409 })
  await f.dispatch.skip(date, { ids: ['B', 'C'] })

  const artifact = Uint8Array.of(80, 75, 3, 4)
  f.build
    .mockRejectedValueOnce(new PublicError('SOURCE_RATE_LIMIT', 'throttled', 429, 'amazon', true, 180))
    .mockImplementationOnce(async (data, source, selected) => {
      expect(source).toBe('batch-id')
      expect(selected.map((row) => row.sku)).toEqual(['SKU-A', 'SKU-B'])
      f.cached.set(data.archiveKey, artifact)
    })
  const sleep = vi.fn(async () => {
    expect((await f.dispatch.history(date))[0]).toMatchObject({
      state: 'cooldown',
      note: '上游素材暂未就绪，后台将在 180 秒后重试。',
    })
    expect((await f.dispatch.list(date)).lines.map((row) => row.state)).toEqual([
      'reserved',
      'reserved',
      'skipped',
      'skipped',
    ])
  })
  const step = {
    do: (_name: string, _config: unknown, callback: () => Promise<unknown>) => callback(),
    sleep,
  }
  await fulfillmentDispatchWorkflow(f.env, step as unknown as WorkflowStep, job.id)
  expect(sleep).toHaveBeenCalledExactlyOnceWith('upstream-cooldown-0', '180 seconds')
  expect((await f.dispatch.list(date)).lines.map((row) => row.state)).toEqual([
    'shipped',
    'shipped',
    'skipped',
    'skipped',
  ])
  expect((await f.dispatch.history(date))[0].state).toBe('ready')
  expect(new Uint8Array(await (await f.dispatch.file(job.id)).arrayBuffer())).toEqual(artifact)
})

it('returns orders to pending when a job reaches a permanent failure', async () => {
  const f = fixture()
  const job = await f.dispatch.start(date, { ids: ['A'] }, 'operator', afterMidnight)
  f.build.mockRejectedValue(
    new PublicError('PRODUCT_LABEL_ACCESS_DENIED', 'external credential detail', 502, 'amazon'),
  )
  const step = {
    do: (_name: string, _config: unknown, callback: () => Promise<unknown>) => callback(),
    sleep: vi.fn(),
  }
  await fulfillmentDispatchWorkflow(f.env, step as unknown as WorkflowStep, job.id)
  expect((await f.dispatch.history(date))[0]).toMatchObject({
    state: 'failed',
    note: '这次工作包未能生成，订单仍在待发清单。',
  })
  expect((await f.dispatch.list(date)).lines.every((row) => row.state === 'pending')).toBe(true)
  await expect(f.dispatch.start(date, { ids: ['A'] }, 'operator', afterMidnight)).resolves.toMatchObject(
    { state: 'queued' },
  )
})

it('exports weekend and weekday IDs together from the same Flex Excel date', async () => {
  const flexDate = '2026-11-30'
  const saturday = '111-1000000-0000001:1795881599000:000001'
  const sunday = '111-1000000-0000002:1795881600000:000001'
  const unknown = 'legacy-no-time'
  const imported = Date.parse('2026-11-29T08:00:00Z')
  const orders = [
    line(saturday, 'SAT-A'),
    line(saturday, 'SAT-B'),
    line(sunday, 'SUN'),
    line(unknown, 'WEEKDAY'),
  ]
  const f = fixture(orders, new Map(orders.map((order) => [order.transferId, imported])))

  expect((await f.dispatch.list(flexDate)).lines).toEqual(
    orders.map(({ attributes, ...row }) => ({
      ...row,
      state: 'pending',
    })),
  )
  const job = await f.dispatch.start(flexDate, { ids: [saturday, sunday] }, 'operator', afterMidnight)
  expect(job).toMatchObject({ date: flexDate, count: 2 })
  expect(job.filename).toMatch(/^2026-11-30-/)
  expect(job.factoryOrderDate).toBeUndefined()
  f.build.mockResolvedValueOnce(undefined)
  await f.dispatch.build(job.id)
  expect(f.build).toHaveBeenCalledWith(
    expect.objectContaining({
      date: flexDate,
    }),
    'batch-id',
    orders.slice(0, 3),
    scope,
  )
  expect((await f.dispatch.list(flexDate)).lines.map((row) => row.state)).toEqual([
    'shipped',
    'shipped',
    'shipped',
    'pending',
  ])
  expect((await f.dispatch.history(flexDate))[0]).toMatchObject({ state: 'ready' })
})

it('lets mixed ID dates remain pending after a weekday import and supports skipping a selected order', async () => {
  const weekday = line('weekday-source', 'REGULAR')
  const weekend = line('111-1000000-0000002:1795881600000:000001', 'LATE')
  const imported = Date.parse('2026-11-30T08:00:00Z')
  const f = fixture(
    [weekday, weekend],
    new Map([
      [weekday.transferId, imported],
      [weekend.transferId, imported],
    ]),
  )
  const result = await f.dispatch.list('2026-11-30')
  expect(result.lines.map((row) => row.state)).toEqual(['pending', 'pending'])
  await expect(f.dispatch.skip('2026-11-30', { ids: [weekend.transferId] })).resolves.toEqual({
    count: 1,
  })
  await expect(
    f.dispatch.start('2026-11-30', { ids: [weekday.transferId] }, 'operator', new Date(imported)),
  ).resolves.toMatchObject({ date: '2026-11-30', preparedDate: '2026-11-30', count: 1 })
})

it('applies backend pacing to uncached individual image reads and to label batches', () => {
  const host = 'https://sellingpartnerapi-na.amazon.com'
  expect(pacedOperation(host + '/listings/2021-08-01/items/seller/sku')).toBe('listing-read')
  expect(pacedOperation(host + '/catalog/2022-04-01/items/B000000001')).toBe('catalog-item')
  expect(pacedOperation(host + '/inbound/fba/2024-03-20/items/labels')).toBe('product-labels')
})
