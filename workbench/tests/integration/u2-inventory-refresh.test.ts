import type { WorkflowStep } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import {
  forgetInventoryReport,
  sharedInventoryReport,
} from '../../packages/inventory-sync/shared-inventory-report'
import { cacheSellableStock, recentSellableStock } from '../../packages/inventory-sync/stock-cache'
import type { OpsBindings } from '../../packages/operations/model'
import { csvRow, inventoryColumns, lowCostInventoryFile } from '../../packages/store-sales/cached-files'
import {
  inventoryRefreshFile,
  inventoryReportWorkflow,
  readInventoryRefresh,
  scheduleRollingInventory,
} from '../../packages/store-sales/inventory-refresh'

const fixture = vi.hoisted(() => ({
  identity: { seller: 'A39SUWL7QNLD9M', revision: 'a'.repeat(64) },
  created: '2026-11-25T01:10:06.000Z',
  request: vi.fn(),
  poll: vi.fn<() => string>(),
}))
vi.mock('../../packages/inventory-sync/source', () => ({
  sourceMarket: 'ATVPDKIKX0DER',
  sourceConnection: async () => ({ identity: fixture.identity }),
  AmazonSourceClient: class {
    async create() {
      fixture.request()
      return 'report-1'
    }
    async poll() {
      return { status: fixture.poll() ?? 'DONE', documentId: 'doc-1', sourceAt: fixture.created }
    }
    async download(_id: string, bucket: R2Bucket, key: string) {
      await bucket.put(key, inventoryColumns.join('\t') + '\n')
    }
  },
  archiveReportStream: async (bucket: R2Bucket, key: string, stream: ReadableStream) => {
    await bucket.put(key, await new Response(stream).text())
  },
}))
function setup() {
  const sql = new DatabaseSync(':memory:')
  for (const version of [
    '0073_u2_inventory_daily_exports',
    '0074_u2_inventory_rolling_cache',
    '0061_inventory_deltas',
    '0084_shared_inventory_report',
  ])
    sql.exec(readFileSync('migrations/' + version + '.sql', 'utf8'))
  const instances = new Set<string>()
  const files = new Map<string, string>()
  const env = {
    DB: {
      prepare: (query: string) => ({
        bind: (...args: SQLInputValue[]) => ({
          run: async () => ({ meta: { changes: sql.prepare(query).run(...args).changes } }),
          all: async () => ({ results: sql.prepare(query).all(...args) }),
          first: async (key?: string) => {
            const row = sql.prepare(query).get(...args)
            return key ? (row?.[key] ?? null) : (row ?? null)
          },
        }),
      }),
    },
    RUNNER: {
      get: async (id: string) => ({
        status: async () => {
          if (!instances.has(id)) throw Error('missing workflow')
          return { status: 'running' }
        },
      }),
      create: async ({ id }: { id: string }) => {
        instances.add(id)
      },
    },
    ARCHIVE: {
      head: async (key: string) => (files.has(key) ? {} : null),
      get: async (key: string) => (files.has(key) ? { body: new Response(files.get(key)).body } : null),
      put: async (key: string, body: string) => files.set(key, body),
    },
  } as unknown as OpsBindings
  return { sql, env, instances, files }
}
const step = {
  do: (_label: string, _options: unknown, fn: () => Promise<unknown>) => fn(),
} as WorkflowStep
afterEach(() => {
  fixture.poll.mockReset()
  vi.useRealTimers()
})

it.each([
  ['slow', 'complete'],
  ['terminal', 'failed'],
  ['stalled', 'failed'],
])('handles a %s upstream report without creating another copy', async (kind, expected) => {
  const start = Date.parse('2026-11-25T01:10:00Z')
  vi.useFakeTimers().setSystemTime(start)
  const { env, sql, instances, files } = setup()
  fixture.request.mockClear()
  fixture.poll.mockImplementation(() => {
    if (kind === 'terminal') return 'FATAL'
    return kind === 'slow' && Date.now() >= start + 125 * 60_000 ? 'DONE' : 'IN_PROGRESS'
  })
  const elapsedStep = {
    ...step,
    sleep: async (_: string, ms: number) => {
      vi.setSystemTime(Date.now() + ms)
    },
  } as WorkflowStep
  try {
    await scheduleRollingInventory(env, start)
    const run = inventoryReportWorkflow(env, elapsedStep, [...instances][0])
    if (expected === 'complete') await run
    else await expect(run).rejects.toThrow(kind === 'terminal' ? 'REPORT_FAILED' : 'NOT_READY')
    expect(sql.prepare('SELECT state FROM u2_inventory_refresh_runs').get()?.state).toBe(expected)
    expect(fixture.request).toHaveBeenCalledTimes(1)
    expect(files.size > 0).toBe(expected === 'complete')
    if (kind === 'slow') expect(fixture.poll.mock.calls.length).toBeLessThan(30)
    if (kind === 'terminal') expect(fixture.poll).toHaveBeenCalledTimes(1)
    if (kind === 'stalled') expect(Date.now() - start).toBe(4 * 3600_000)
  } finally {
    sql.close()
  }
})

it('keeps one rolling report in flight and publishes a 24-column cache after completion', async () => {
  const after = Date.parse('2026-11-25T01:10:00Z')
  vi.useFakeTimers().setSystemTime(after)
  const { sql, env, instances, files } = setup()
  try {
    await scheduleRollingInventory(env, after)
    await scheduleRollingInventory(env, after + 300_000)
    expect(instances.size).toBe(1)
    const id = [...instances][0]
    const loading = await readInventoryRefresh(
      env.DB,
      fixture.identity.seller,
      fixture.identity.revision,
    )
    expect(loading.refresh?.state).toBe('queued')
    expect(loading.latest).toBeNull()
    await inventoryReportWorkflow(env, step, id)
    expect(files.get(lowCostInventoryFile(inventoryRefreshFile(id)))).toBe(csvRow(inventoryColumns))
    expect(
      (await readInventoryRefresh(env.DB, fixture.identity.seller, fixture.identity.revision)).latest
        ?.report_created_at,
    ).toBe(fixture.created)
    await scheduleRollingInventory(env, after + 55 * 60_000)
    expect(instances.size).toBe(1)
    await scheduleRollingInventory(env, after + 60 * 60_000)
    expect(instances.size).toBe(2)
  } finally {
    sql.close()
  }
})

it('allows one failed morning refresh to retry early without delaying the regular refresh', async () => {
  const start = Date.parse('2026-12-01T00:00:45Z')
  const { env, sql, instances } = setup()
  try {
    await scheduleRollingInventory(env, start)
    const first = [...instances][0]
    await scheduleRollingInventory(env, start + 20 * 60_000)
    expect(instances.size).toBe(1)
    const fail = (id: string) =>
      sql.prepare("UPDATE u2_inventory_refresh_runs SET state='failed' WHERE id=?").run(id)
    fail(first)
    await scheduleRollingInventory(env, start + 10 * 60_000)
    expect(instances.size).toBe(1)
    await Promise.all([0, 1].map(() => scheduleRollingInventory(env, start + 15 * 60_000)))
    expect(instances.size).toBe(2)
    const replacement = [...instances][1]
    fail(replacement)
    await scheduleRollingInventory(env, start + 35 * 60_000)
    expect(instances.size).toBe(2)
    await scheduleRollingInventory(env, start + 60 * 60_000)
    expect(instances.size).toBe(3)
    fail([...instances][2])
    await scheduleRollingInventory(env, start + 80 * 60_000)
    expect(instances.size).toBe(3)
  } finally {
    sql.close()
  }
})

it('uses the patrol inventory report and preserves its true age and the separate U2 schedule', async () => {
  const now = Date.parse('2026-11-25T01:10:00Z')
  vi.useFakeTimers().setSystemTime(now)
  const { sql, env, instances } = setup()
  try {
    await sharedInventoryReport(env.DB, fixture.identity, 'ATVPDKIKX0DER', async () => 'patrol-report')
    vi.setSystemTime(now + 15 * 60_000)
    fixture.request.mockClear()
    await scheduleRollingInventory(env, Date.now())
    await inventoryReportWorkflow(env, step, [...instances][0])
    expect(fixture.request).not.toHaveBeenCalled()
    expect(
      sql
        .prepare('SELECT state,report_id,report_created_at,requested_at FROM u2_inventory_refresh_runs')
        .get(),
    ).toEqual({
      state: 'complete',
      report_id: 'patrol-report',
      report_created_at: fixture.created,
      requested_at: new Date(Date.now()).toISOString(),
    })
    // A later patrol obtains the same ID from the production request path.
    expect(
      (await sharedInventoryReport(env.DB, fixture.identity, 'ATVPDKIKX0DER', async () => 'duplicate'))
        .id,
    ).toBe('patrol-report')
  } finally {
    sql.close()
  }
})

it('serializes overlapping report creation and isolates authorization, market, expiry and failed reports', async () => {
  const now = Date.parse('2026-11-25T01:10:00Z')
  vi.useFakeTimers().setSystemTime(now)
  const { sql, env } = setup()
  try {
    let release!: (s: string) => void
    const pending = new Promise<string>((r) => {
      release = r
    })
    const call = (create: () => Promise<string>, identity = fixture.identity, market = 'US') =>
      sharedInventoryReport(env.DB, identity, market, create)
    const one = call(() => pending)
    const other = vi.fn(async () => 'second')
    await expect(call(other)).rejects.toThrow('PENDING')
    release('first')
    await one
    expect((await call(other)).id).toBe('first')
    expect(other).not.toHaveBeenCalled()
    expect((await call(other, { ...fixture.identity, revision: 'r2' })).id).toBe('second')
    expect((await call(other, { ...fixture.identity, seller: 's2' })).id).toBe('second')
    expect((await call(other, fixture.identity, 'CA')).id).toBe('second')
    vi.setSystemTime(now + 30 * 60_000)
    expect((await call(other)).id).toBe('second')
    await forgetInventoryReport(env.DB, fixture.identity, 'US', 'first')
    expect((await call(async () => 'duplicate')).id).toBe('second')
    await forgetInventoryReport(env.DB, fixture.identity, 'US', 'second')
    expect((await call(async () => 'replacement')).id).toBe('replacement')
  } finally {
    sql.close()
  }
})

it('rejects a report created before the rolling request without publishing it', async () => {
  const after = Date.parse('2026-11-25T01:10:00Z')
  vi.useFakeTimers().setSystemTime(after)
  const { sql, env, instances, files } = setup()
  const original = fixture.created
  fixture.created = '2026-11-25T00:30:00.000Z'
  try {
    await scheduleRollingInventory(env, after)
    await expect(inventoryReportWorkflow(env, step, [...instances][0])).rejects.toThrow(
      'PRECEDES_REQUEST',
    )
    expect(files.size).toBe(0)
    expect(
      (await readInventoryRefresh(env.DB, fixture.identity.seller, fixture.identity.revision)).refresh
        ?.state,
    ).toBe('failed')
  } finally {
    fixture.created = original
    sql.close()
  }
})

it('skips stock older than the committed order window while preserving its inclusive boundary and newer quantities', async () => {
  const { sql, env } = setup()
  const { seller, revision } = fixture.identity
  const t = Date.now()
  try {
    sql
      .prepare(
        "INSERT INTO inventory_delta_cursors(seller,revision,lane,watermark,last_success_at,lease_id,lease_until) VALUES(?,?,'orders',?,?,'',0)",
      )
      .run(seller, revision, t, t)
    await cacheSellableStock(env.DB, seller, revision, [
      { sku: 'obsolete', sellable: 1, sourceAt: t - 600001 },
      { sku: 'boundary', sellable: 0, sourceAt: t - 600000 },
      { sku: 'recent', sellable: 2, sourceAt: t - 120000 },
    ])
    await cacheSellableStock(env.DB, seller, revision, [
      { sku: 'recent', sellable: 9, sourceAt: t - 10 },
    ])
    expect(
      sql.prepare('SELECT sku,sellable FROM u2_stock_observation_cache ORDER BY sku').all(),
    ).toEqual([
      { sku: 'boundary', sellable: 0 },
      { sku: 'recent', sellable: 9 },
    ])
    expect(await recentSellableStock(env.DB, seller, revision, ['boundary', 'recent'], t)).toEqual(
      new Map([
        ['boundary', 0],
        ['recent', 9],
      ]),
    )
    await cacheSellableStock(env.DB, seller, 'uninitialized', [
      { sku: 'initial', sellable: 0, sourceAt: t - 900000 },
    ])
    expect(
      sql
        .prepare("SELECT count(*) n FROM u2_stock_observation_cache WHERE revision='uninitialized'")
        .get()?.n,
    ).toBe(1)
  } finally {
    sql.close()
  }
})

it('reads fresh sellable stock for U2 in the current authorization and keeps the newest observation', async () => {
  const { sql, env } = setup()
  const { seller, revision } = fixture.identity
  const now = Date.parse('2026-11-25T01:10:00Z')
  try {
    await cacheSellableStock(env.DB, seller, revision, [
      { sku: 'U2-JIT-1', sellable: 1, sourceAt: now - 60000 },
    ])
    await cacheSellableStock(env.DB, seller, revision, [
      { sku: 'U2-JIT-1', sellable: 20, sourceAt: now - 120000 },
    ])
    expect(await recentSellableStock(env.DB, seller, revision, ['U2-JIT-1'], now)).toEqual(
      new Map([['U2-JIT-1', 1]]),
    )
    expect((await recentSellableStock(env.DB, seller, revision, ['U2-JIT-1'], now + 600000)).size).toBe(
      0,
    )
    expect((await recentSellableStock(env.DB, seller, 'old', ['U2-JIT-1'], now)).size).toBe(0)
  } finally {
    sql.close()
  }
})
