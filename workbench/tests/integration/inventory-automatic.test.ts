import type { WorkflowStep } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, it } from 'vitest'
import * as automatic from '../../packages/inventory-sync/automatic'
import { lowCostStockChanges, recordInventoryDelta } from '../../packages/inventory-sync/inventory-delta'
import {
  changeBlockedSkus,
  salesRules,
  saveSalesRules,
  searchListedSkus,
} from '../../packages/inventory-sync/replenishment-settings'
import { inventorySourceCandidates, sourceConnection } from '../../packages/inventory-sync/source'
import { launchInventoryPatrol } from '../../packages/inventory-sync/source-jobs'
import { rollingSalesTargets } from '../../packages/inventory-sync/stock-targets'
import { resumeStockWindow, stockWindowBusy } from '../../packages/inventory-sync/stock-window'

const now = Date.parse('2026-11-16T12:00:00Z')
const scope = JSON.stringify({
  sellerAccountId: 'SELLER',
  marketplaceId: 'ATVPDKIKX0DER',
  warehouseCode: 'A1C5',
})
const device = { id: 'a'.repeat(64), scope_json: scope }
function fixture(installHighSales = true) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys=ON')
  for (const file of [
    '0008_accounts.sql',
    '0027_weekly_feedback.sql',
    '0028_feedback_assignments.sql',
    '0031_group_notifications.sql',
    '0034_weekly_feedback_owner_rules.sql',
    '0037_daily_store_sales.sql',
    '0041_inventory_replenishment.sql',
    '0042_inventory_source.sql',
    '0043_inventory_devices.sql',
    '0044_inventory_live.sql',
    '0045_inventory_device_handoff.sql',
    '0046_inventory_automatic.sql',
    '0047_inventory_order_history.sql',
    '0049_order_sorting.sql',
    '0050_performance_facts.sql',
    '0051_performance_sync.sql',
    '0057_infringement_team_mentions.sql',
    '0058_inventory_new_listing_pause.sql',
    '0060_inventory_bulk_receive.sql',
    '0063_c_team_product_ownership.sql',
    '0064_inventory_source_priority.sql',
    '0065_inventory_item_versions.sql',
    '0090_inventory_rolling_sales_stock.sql',
    '0102_product_sales_identities.sql',
  ])
    sqlite.exec(readFileSync('migrations/' + file, 'utf8'))
  if (installHighSales)
    sqlite.exec(readFileSync('migrations/0072_inventory_high_sales_skus.sql', 'utf8'))
  sqlite.exec(
    "CREATE TABLE title_audit_store(singleton INTEGER PRIMARY KEY,seller TEXT); INSERT INTO title_audit_store VALUES(1,'SELLER'); CREATE TABLE connection_credentials(provider TEXT,version INTEGER,nonce TEXT,ciphertext TEXT)",
  )
  sqlite.exec(readFileSync('migrations/0099_inventory_replenishment_settings.sql', 'utf8'))
  sqlite.exec('UPDATE inventory_automatic_settings SET rolling_sales_enabled=0')
  sqlite
    .prepare('INSERT INTO inventory_devices(id,token_hash,name,scope_json,paired_at) VALUES(?,?,?,?,?)')
    .run(device.id, 'b'.repeat(64), 'Automatic', scope, now)
  let statements = 0
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const s = sqlite.prepare(sql)
    return {
      bind: (...args: SQLInputValue[]) => prepare(sql, args),
      first: () => {
        statements++
        return s.get(...values) ?? null
      },
      all: () => {
        statements++
        return { results: s.all(...values) }
      },
      run: () => {
        statements++
        return { meta: s.run(...values) }
      },
    }
  }
  const DB = {
    prepare,
    batch: (ss: ReturnType<typeof prepare>[]) => {
      sqlite.exec('BEGIN')
      try {
        const r = ss.map((s) => s.run())
        sqlite.exec('COMMIT')
        return r
      } catch (e) {
        sqlite.exec('ROLLBACK')
        throw e
      }
    },
  } as unknown as D1Database
  const archives: string[] = []
  const stocks = new Map<string, number>()
  const broken = new Set<string>()
  const suppressed = new Set<string>()
  const env = {
    DB,
    SP_CLIENT_ID: 'client',
    SP_CLIENT_SECRET: 'secret',
    SP_REFRESH_TOKEN: 'refresh',
    ARCHIVE: {
      put: async (key: string) => {
        archives.push(key)
      },
    } as unknown as R2Bucket,
  }
  const reader = async (_identity: unknown, skus: string[], at: number) => {
    if (skus.some((s) => broken.has(s))) throw Error('read failed')
    return {
      observations: skus.map((sku) => ({
        sellerAccountId: 'SELLER',
        marketplaceId: 'ATVPDKIKX0DER',
        warehouseCode: 'A1C5',
        binCode: 'Default',
        inventoryType: 'GOOD',
        sku,
        sellable: stocks.get(sku) ?? 3,
        listingStatus: suppressed.has(sku) ? ('suppressed' as const) : ('active' as const),
        hasOrdered: null,
        createdAt: now - 30 * 86400000,
        observedAt: at,
      })),
      updatedAt: {},
    }
  }
  const service = new automatic.InventoryAutomatic(env, reader)
  async function seed(count = 12, generation = 'g1', at = now) {
    const { identity } = await sourceConnection(env)
    sqlite
      .prepare(
        "INSERT INTO inventory_source_runs(id,seller,started_at,activated_at,order_from,order_through,state,connection_revision) VALUES(?,'SELLER',?,?,?,?, 'COMPLETE',?)",
      )
      .run(generation, at, now, now - 86400000, now, identity.revision)
    for (let i = 0; i < count; i++)
      sqlite
        .prepare(
          "INSERT INTO inventory_source_rows(generation,sku,channel,sellable,listing_status,ordered) VALUES(?,?,'JIT',3,'unknown',1)",
        )
        .run(generation, `SKU-${String(i).padStart(3, '0')}-JIT`)
    sqlite
      .prepare(
        "INSERT INTO inventory_source_current VALUES('SELLER',?,?) ON CONFLICT(seller) DO UPDATE SET generation=excluded.generation,published_at=excluded.published_at",
      )
      .run(generation, at)
  }
  return {
    sqlite,
    DB,
    env,
    service,
    archives,
    stocks,
    broken,
    suppressed,
    seed,
    statementCount: () => statements,
  }
}

it('writes an existing eligibility record only when new evidence is first learned', async () => {
  const f = fixture()
  try {
    await f.seed(1)
    await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
    await f.service.plan(now)
    f.sqlite.exec(
      'CREATE TABLE ledger_writes(sku); CREATE TRIGGER count_ledger_writes AFTER UPDATE ON inventory_replenishment_eligibility BEGIN INSERT INTO ledger_writes VALUES(NEW.sku_key); END',
    )
    const observation = JSON.parse(
      String(
        f.sqlite.prepare('SELECT observation_json FROM inventory_replenishment_demands LIMIT 1').get()
          ?.observation_json,
      ),
    )
    const { ReplenishmentQueue } = await import('../../packages/inventory-sync/queue')
    const queue = new ReplenishmentQueue(f.DB)
    const scan = (at: number, createdAt: number | null) =>
      queue.scan(
        'ledger-' + at,
        [{ ...observation, createdAt, observedAt: at }],
        { complete: true, source: 'fixture' },
        at,
      )
    await scan(now + 1, null)
    expect(f.sqlite.prepare('SELECT count(*) n FROM ledger_writes').get()?.n).toBe(0)
    await scan(now + 2, now)
    await scan(now + 3, now)
    expect(f.sqlite.prepare('SELECT count(*) n FROM ledger_writes').get()?.n).toBe(1)
  } finally {
    f.sqlite.close()
  }
})

it('backs off repeated automatic reviews, retains an early transient retry and resumes a verified SKU', async () => {
  for (const restricted of [false, true]) {
    const f = fixture()
    try {
      await f.seed(1)
      await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
      await f.service.plan(now)
      const sku = String(f.sqlite.prepare('SELECT sku FROM inventory_source_rows LIMIT 1').get()!.sku)
      const unavailable = restricted ? f.suppressed : f.broken
      unavailable.add(sku)
      let time = now + 1
      for (const minutes of restricted ? [360] : [2, 10, 30, 60, 60]) {
        const job = (await f.service.claim(device, time)).job!
        const checkedAt = time + 1
        const result = await f.service.prepare(
          device,
          { jobId: job.id, leaseId: job.leaseId },
          checkedAt,
        )
        expect(result.job.state).toBe('SKIPPED')
        time = checkedAt + minutes * 60_000
        expect(
          f.sqlite.prepare('SELECT retry_at FROM inventory_replenishment_demands').get()?.retry_at,
        ).toBe(time)
        expect((await f.service.claim(device, time - 1)).job).toBeNull()
      }
      unavailable.clear()
      const job = (await f.service.claim(device, time)).job!
      expect(
        (await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, time + 1)).job.state,
      ).toBe('SUBMITTING')
    } finally {
      f.sqlite.close()
    }
  }
})
it('continues the interrupted stock window with its saved token, cutoff and a single live owner', async () => {
  const f = fixture()
  f.sqlite.exec(readFileSync('migrations/0061_inventory_deltas.sql', 'utf8'))
  f.sqlite.exec(readFileSync('migrations/0083_inventory_work_recovery.sql', 'utf8'))
  await f.seed(1)
  f.sqlite.exec(
    "UPDATE inventory_delta_settings SET enabled=1; INSERT INTO inventory_delta_cursors(seller,revision,lane,watermark,lease_id,lease_until) VALUES('SELLER','r','stock',100,'one',0)",
  )
  const step = {
    do: (_name: string, _retry: unknown, fn: () => Promise<unknown>) => fn(),
  } as WorkflowStep
  f.sqlite.exec(
    "UPDATE inventory_source_runs SET connection_revision='r' WHERE id='g1'; UPDATE inventory_delta_cursors SET lease_until=200",
  )
  expect(await stockWindowBusy(f.DB, 'SELLER', 150)).toBe(true)
  expect(await stockWindowBusy(f.DB, 'SELLER', 200)).toBe(false)
  const inputs: string[] = []
  const observed: number[] = []
  const consume = async (_rows: string[], cutoff: number) => {
    observed.push(cutoff)
    return { matches: 1, added: 0 }
  }
  const run = (
    owner: string,
    end: number,
    fetch: (start: number, token?: string) => Promise<{ rows: string[]; nextToken: string | null }>,
  ) => resumeStockWindow(f.DB, step, 'SELLER', 'r', 'g1', owner, 50, end, fetch, consume)
  await expect(
    run('one', 200, async (_from, token) => {
      inputs.push(token ?? 'start')
      if (token) throw Error('network timeout')
      return { rows: ['a'], nextToken: 'p2' }
    }),
  ).rejects.toThrow('timeout')
  const state = () =>
    f.sqlite
      .prepare('SELECT watermark,page_token,page_count,lease_until FROM inventory_delta_cursors')
      .get()
  expect(state()).toMatchObject({ watermark: 100, page_token: 'p2', page_count: 1, lease_until: 0 })
  f.sqlite.exec("UPDATE inventory_delta_cursors SET lease_id='two'")
  await run('one', 200, async () => {
    throw Error('previous owner scanned')
  })
  await run('two', 400, async (_from, token) => {
    inputs.push(token ?? 'start')
    return { rows: ['b'], nextToken: null }
  })
  expect(inputs).toEqual(['start', 'p2', 'p2'])
  expect(observed).toEqual([200, 200])
  expect(state()).toMatchObject({ watermark: 200, page_token: null, page_count: 0 })
  f.sqlite.exec(
    "UPDATE inventory_delta_cursors SET lease_id='three',page_generation='g1',page_through=400,page_token='expired',page_count=2",
  )
  await expect(
    run('three', 400, async () => {
      throw Error('SOURCE_AMAZON_REQUEST_FAILED_SP_HTTP_400')
    }),
  ).rejects.toThrow('PAGINATION_RESTART')
  expect(state()).toMatchObject({ watermark: 200, page_count: 0, page_token: null })
  expect(Number(state()!.lease_until)).toBeGreaterThan(Date.now())
})

it('pauses an idle bulk device, recovers its open job, then probes with only one SKU', async () => {
  const f = fixture()
  await f.seed(12)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const claim = (at: number) => f.service.claim(device, at, { bulk: true })
  const first = (await claim(now + 1)).job!
  expect(first.rows).toHaveLength(12)
  expect((await claim(now + 1000)).job?.id).toBe(first.id)
  const lease = Number(
    f.sqlite.prepare('SELECT lease_until FROM inventory_replenishment_jobs WHERE id=?').get(first.id)!
      .lease_until,
  )
  for (let at = lease; at < lease + 30 * 60_000; at += 60_000) expect((await claim(at)).job).toBeNull()
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_automatic_jobs').get()).toEqual({ n: 1 })
  const probe = (await claim(lease + 30 * 60_000)).job!
  expect(probe.rows).toHaveLength(1)
  expect((await claim(lease + 30 * 60_000 + 1)).job?.id).toBe(probe.id)
})

it('retries an expired partial preflight with just one inventory read group', async () => {
  const f = fixture()
  await f.seed(95)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const first = (await f.service.claim(device, now + 1, { bulk: true })).job!
  expect(first.rows).toHaveLength(95)
  const result = await f.service.prepare(device, { jobId: first.id, leaseId: first.leaseId }, now + 2)
  expect(result).toMatchObject({ pending: true })
  const expiry = Number(
    f.sqlite.prepare('SELECT lease_until FROM inventory_replenishment_jobs WHERE id=?').get(first.id)!
      .lease_until,
  )
  const next = (await f.service.claim(device, expiry + 1, { bulk: true })).job!
  expect(next.id).not.toBe(first.id)
  expect(next.rows).toHaveLength(40)
})

it('registers ten non-cancelled units once and replenishes eligible stock to twenty across verified receipts', async () => {
  const f = fixture(false)
  const sku = 'SKU-000-JIT'
  const insert = f.sqlite.prepare(`INSERT INTO performance_order_lines
    (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,raw_json,observed_at)
    VALUES('SELLER',?,?,'item','2026-11-15','2026-11-15',?,'',?,?,'{}','2026-11-15')`)
  insert.run('r1', 'order-1', sku, 6, 0)
  insert.run('r2', 'order-1', sku, 6, 0)
  insert.run('r2', 'order-2', sku, 4, 0)
  insert.run('r2', 'order-3', 'SKU-001-JIT', 9, 0)
  insert.run('r2', 'order-4', 'SKU-001-JIT', 10, 1)
  f.sqlite.exec(readFileSync('migrations/0072_inventory_high_sales_skus.sql', 'utf8'))
  expect(f.sqlite.prepare('SELECT sku,qualified_units FROM inventory_high_sales_skus').all()).toEqual([
    { sku, qualified_units: 10 },
  ])
  await f.seed(2)
  f.sqlite.exec("UPDATE inventory_source_rows SET sellable=14,listing_status='active',ordered=NULL")
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    now - 1,
  )
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1, { bulk: true })).job!
  expect(job.rows.map((row) => row.sku)).toEqual([sku])
  const command = { jobId: job.id, leaseId: job.leaseId }
  f.stocks.set(sku, 12)
  await f.service.prepare(device, command, now + 2)
  const { job: first } = await f.service.prepare(device, command, now + 3)
  expect(first.rows[0].quantity).toBe(5)
  await f.service.results(
    device,
    {
      ...command,
      eventId: 'high-sales-first-receipt',
      filename: first.filename,
      sha256: first.sha256,
      warehouseCode: 'A1C5',
      status: 'COMPLETED',
      errorCount: 0,
      evidence: { rowText: 'Completed None', observedAt: now + 4 },
    },
    now + 4,
  )
  expect((await f.service.claim(device, now + 5, { bulk: true })).job).toBeNull()
  f.stocks.set(sku, 16)
  await f.service.reconcile(now + 180_000)
  expect((await f.service.claim(device, now + 180_001, { bulk: true })).job).toBeNull()
  f.stocks.set(sku, 17)
  await f.service.reconcile(now + 360_000)
  const next = (await f.service.claim(device, now + 360_001, { bulk: true })).job!
  const nextCommand = { jobId: next.id, leaseId: next.leaseId }
  await f.service.prepare(device, nextCommand, now + 360_002)
  const { job: second } = await f.service.prepare(device, nextCommand, now + 360_003)
  expect(second.rows[0].quantity).toBe(3)
  await f.service.results(
    device,
    {
      ...nextCommand,
      eventId: 'high-sales-final-receipt',
      filename: second.filename,
      sha256: second.sha256,
      warehouseCode: 'A1C5',
      status: 'COMPLETED',
      errorCount: 0,
      evidence: { rowText: 'Completed None', observedAt: now + 360_004 },
    },
    now + 360_004,
  )
  f.stocks.set(sku, 20)
  await f.service.reconcile(now + 540_000)
  expect((await f.service.claim(device, now + 540_001, { bulk: true })).job).toBeNull()

  insert.run('r2', 'order-5', 'SKU-001-JIT', 1, 0)
  f.sqlite.exec(
    "INSERT INTO performance_sync_state VALUES('SELLER','r2','2026-11-01',NULL,'2026-11-16'); UPDATE performance_sync_state SET through_at='2026-11-17',updated_at='2026-11-17'",
  )
  expect(f.sqlite.prepare('SELECT sku FROM inventory_high_sales_skus ORDER BY sku').all()).toEqual([
    { sku },
    { sku: 'SKU-001-JIT' },
  ])
  const stockAt = now + 540_004
  expect(
    await recordInventoryDelta(f.env, 'g1', 'SELLER', 'stock', stockAt, [
      { sku: 'SKU-001-JIT', sellable: 19 },
    ]),
  ).toBe(1)
  expect(
    f.sqlite
      .prepare(`SELECT quantity FROM inventory_replenishment_demands
    WHERE json_extract(observation_json,'$.sku')='SKU-001-JIT'`)
      .get(),
  ).toMatchObject({ quantity: 1 })
  f.sqlite.close()
})
it('rechecks live stock after a successful receipt even when the previous target was never observed', async () => {
  const f = fixture()
  f.sqlite.exec(readFileSync('migrations/0089_inventory_release_archived_success.sql', 'utf8'))
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const { job: first } = await f.service.claim(device, now + 1)
  const command = { jobId: first!.id, leaseId: first!.leaseId }
  const { job: permit } = await f.service.prepare(device, command, now + 2)
  const receiptAt = now + 3
  const receipt = {
    ...command,
    eventId: 'archived-success',
    filename: permit.filename,
    sha256: permit.sha256,
    warehouseCode: 'A1C5',
    status: 'COMPLETED',
    errorCount: 0,
    evidence: { rowText: 'Completed None', observedAt: receiptAt },
  }
  await f.service.results(device, receipt, receiptAt)
  expect((await f.service.claim(device, receiptAt + 1)).job).toBeNull()
  f.stocks.set('SKU-000-JIT', 4)
  const { job: next } = await f.service.claim(device, receiptAt + 120_001)
  expect(next?.id).toBeTruthy()
  const { job: nextPermit } = await f.service.prepare(
    device,
    { jobId: next!.id, leaseId: next!.leaseId },
    receiptAt + 120_002,
  )
  expect(nextPermit.rows[0].quantity).toBe(1)
  await f.service.results(
    device,
    {
      jobId: next!.id,
      leaseId: next!.leaseId,
      eventId: 'archived-unknown',
      filename: nextPermit.filename,
      sha256: nextPermit.sha256,
      warehouseCode: 'A1C5',
      status: 'UNKNOWN',
      errorCount: null,
      evidence: { rowText: 'Unknown', observedAt: receiptAt + 120_003 },
    },
    receiptAt + 120_003,
  )
  expect((await f.service.claim(device, receiptAt + 240_010)).job).toBeNull()
  expect(
    f.sqlite.prepare('SELECT outcome FROM inventory_replenishment_rows WHERE active=1').all(),
  ).toEqual([{ outcome: 'UNKNOWN' }])
  f.sqlite.close()
})
it('unlocks only archived automatic successes already present when the migration runs', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const { job: first } = await f.service.claim(device, now + 1)
  const command = { jobId: first!.id, leaseId: first!.leaseId }
  const { job: permit } = await f.service.prepare(device, command, now + 2)
  await f.service.results(
    device,
    {
      ...command,
      eventId: 'backfilled-success',
      filename: permit.filename,
      sha256: permit.sha256,
      warehouseCode: 'A1C5',
      status: 'COMPLETED',
      errorCount: 0,
      evidence: { rowText: 'Completed None', observedAt: now + 3 },
    },
    now + 3,
  )
  const migration = readFileSync('migrations/0089_inventory_release_archived_success.sql', 'utf8')
  f.sqlite.exec('UPDATE inventory_automatic_events SET applied=0,archive_key=NULL')
  f.sqlite.exec(migration)
  expect((await f.service.claim(device, now + 180_001)).job).toBeNull()
  f.sqlite.exec("UPDATE inventory_automatic_events SET archive_key='legacy-archive',applied=1")
  // Simulate a legacy row whose receipt was archived before the trigger existed.
  f.sqlite.exec(
    'UPDATE inventory_replenishment_rows SET active=1; UPDATE inventory_replenishment_demands SET retry_at=0',
  )
  f.sqlite.exec(migration)
  expect(f.sqlite.prepare('SELECT outcome,active FROM inventory_replenishment_rows').get()).toEqual({
    outcome: 'SUCCEEDED',
    active: 0,
  })
  expect((await f.service.claim(device, now + 180_002)).job?.id).toBeTruthy()
  f.sqlite.close()
})
async function recordRollingTestSales(
  f: ReturnType<typeof fixture>,
  rows: Array<{ sku: string; units: number; purchasedAt: number; cancelled?: boolean }>,
) {
  const { identity } = await sourceConnection(f.env)
  const insert = f.sqlite.prepare(`INSERT INTO performance_order_lines
    (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,raw_json,observed_at)
    VALUES('SELLER',?,?,'item',?,?,?,'',?,?,'{}',?)`)
  for (const [index, row] of rows.entries()) {
    const timestamp = new Date(row.purchasedAt).toISOString()
    insert.run(
      identity.revision,
      'rolling-order-' + index,
      timestamp,
      timestamp,
      row.sku,
      row.units,
      Number(row.cancelled ?? false),
      timestamp,
    )
  }
}

it('seeds the confirmed default ranges and only uploads for matched recent sales', async () => {
  const f = fixture()
  try {
    const at = Date.parse('2026-12-01T12:00:00Z')
    const units = [0, 1, 4, 5, 6, 10, 11]
    const skus = units.map((_, index) => `SKU-00${index}-JIT`)
    await f.seed(skus.length, 'g1', at)
    f.sqlite.exec("UPDATE inventory_source_rows SET sellable=0,listing_status='active'")
    await recordRollingTestSales(
      f,
      units.map((quantity, index) => ({
        sku: skus[index],
        units: quantity,
        purchasedAt: at - 60_000,
      })),
    )
    await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, at - 1)
    f.sqlite.exec('UPDATE inventory_automatic_settings SET rolling_sales_enabled=1')
    expect(await salesRules(f.DB)).toMatchObject({
      days: 3,
      bands: [
        { min: 1, max: 4, target: 5 },
        { min: 6, max: 10, target: 10 },
        { min: 11, max: null, target: 15 },
      ],
    })
    await f.service.plan(at)
    for (const [index, stock] of [0, 2, 5, 0, 9, 10, 13].entries()) f.stocks.set(skus[index], stock)
    const { job } = await f.service.claim(device, at + 1, { bulk: true })
    const input = { jobId: job!.id, leaseId: job!.leaseId }
    await f.service.prepare(device, input, at + 2)
    const { job: permit } = await f.service.prepare(device, input, at + 3)
    expect(permit.rows.map((row) => [row.sku, row.quantity])).toEqual([
      [skus[1], 3],
      [skus[4], 1],
      [skus[6], 2],
    ])
  } finally {
    f.sqlite.close()
  }
})

it('validates rule edits and takes the saved sales window and target into the next patrol', async () => {
  const f = fixture()
  try {
    const at = Date.parse('2026-12-01T12:00:00Z')
    const bands = [{ min: 1, max: 5, target: 8 }]
    await expect(
      saveSalesRules(
        f.DB,
        { days: 2, revision: 1, bands: [...bands, { min: 5, max: 6, target: 10 }] },
        at - 1,
      ),
    ).rejects.toThrow('销量区间不能重叠')
    await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, at - 2)
    await saveSalesRules(f.DB, { days: 2, bands, revision: 1 }, at - 1)
    await f.seed(2, 'g1', at)
    await recordRollingTestSales(f, [
      { sku: 'SKU-000-JIT', units: 5, purchasedAt: at - 24 * 3600_000 },
      { sku: 'SKU-001-JIT', units: 1, purchasedAt: at - 60 * 3600_000 },
    ])
    f.stocks.set('SKU-000-JIT', 6)
    await f.service.plan(at)
    const { job } = await f.service.claim(device, at + 1)
    const { job: permit } = await f.service.prepare(
      device,
      { jobId: job!.id, leaseId: job!.leaseId },
      at + 2,
    )
    expect(permit.rows.map((row) => [row.sku, row.quantity])).toEqual([['SKU-000-JIT', 2]])
  } finally {
    f.sqlite.close()
  }
})

it('waits for the configured sales window to be covered by the order sync', async () => {
  const f = fixture()
  try {
    const at = Date.parse('2026-12-01T12:00:00Z')
    const { identity } = await sourceConnection(f.env)
    const sku = 'SKU-000-JIT'
    const from = new Date(at - 24 * 3600_000).toISOString()
    const through = new Date(at - 180_000).toISOString()
    f.sqlite
      .prepare('INSERT INTO performance_sync_state VALUES(?,?,?,?,?)')
      .run(identity.seller, identity.revision, from, through, through)
    await recordRollingTestSales(f, [{ sku, units: 2, purchasedAt: at - 60_000 }])
    expect(await rollingSalesTargets(f.DB, identity.seller, identity.revision, at)).toEqual(new Map())
    await saveSalesRules(f.DB, { days: 1, revision: 1, bands: [{ min: 1, max: 4, target: 7 }] }, at)
    expect(await rollingSalesTargets(f.DB, identity.seller, identity.revision, at)).toEqual(
      new Map([[sku, 7]]),
    )
  } finally {
    f.sqlite.close()
  }
})

it('selects exact listed SKUs and protects a claimed batch before giving out a file', async () => {
  const f = fixture()
  try {
    await f.seed(2)
    f.sqlite.exec('UPDATE inventory_source_rows SET listings_chunk=0')
    await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
    await f.service.plan(now)
    const { job } = await f.service.claim(device, now + 1)
    const sku = 'SKU-000-JIT'
    f.sqlite.exec(`INSERT INTO product_sales_products(seller,marketplace,code,name)
      VALUES('SELLER','ATVPDKIKX0DER','PRODUCT','统一品名');
      INSERT INTO product_sales_sku_links VALUES('SELLER','ATVPDKIKX0DER','sku','SKU-000-JIT','PRODUCT');`)
    expect((await searchListedSkus(f.DB, { query: 'sku-000' })).rows).toEqual([
      { sku, name: '统一品名' },
    ])
    await expect(
      changeBlockedSkus(f.DB, { seller: 'SELLER', add: ['NONEXISTENT-JIT'] }),
    ).rejects.toThrow('上架清单')
    expect((await changeBlockedSkus(f.DB, { seller: 'SELLER', add: [sku] })).rows).toEqual([
      { sku, appliesToVariants: false },
    ])
    const { job: previous } = await f.service.prepare(
      device,
      { jobId: job!.id, leaseId: job!.leaseId },
      now + 2,
    )
    expect(previous.state).toBe('EXPIRED')
    const { job: next } = await f.service.claim(device, now + 3)
    expect(next?.rows.map((row) => row.sku)).toEqual(['SKU-001-JIT'])
    expect((await changeBlockedSkus(f.DB, { seller: 'SELLER', remove: [sku] })).rows).toEqual([])
  } finally {
    f.sqlite.close()
  }
})

it('selects a carried-forward listing from the current catalog and excludes removed SKUs', async () => {
  const f = fixture()
  try {
    await f.seed(2)
    await f.seed(0, 'g2', now + 1)
    f.sqlite.exec(`INSERT INTO inventory_catalog_runs (seq,generation,scope,parent)
      VALUES(1,'g1','catalog-scope',NULL),(2,'g2','catalog-scope','g1');
      UPDATE inventory_source_rows SET catalog_scope='catalog-scope',catalog_seq=1,listings_chunk=0;
      INSERT INTO inventory_source_rows
        (generation,sku,channel,catalog_scope,catalog_seq,catalog_deleted)
      VALUES('g2','SKU-001-JIT','JIT','catalog-scope',2,1)`)
    const current = await searchListedSkus(f.DB, { query: 'sku' })
    expect(current.rows.map((row) => row.sku)).toEqual(['SKU-000-JIT'])
    await expect(changeBlockedSkus(f.DB, { seller: 'SELLER', add: ['SKU-001-JIT'] })).rejects.toThrow(
      '上架清单',
    )
    expect((await changeBlockedSkus(f.DB, { seller: 'SELLER', add: ['SKU-000-JIT'] })).rows).toEqual([
      { sku: 'SKU-000-JIT', appliesToVariants: false },
    ])
  } finally {
    f.sqlite.close()
  }
})

it('uses rolling sales bands for source planning and the live upload quantity', async () => {
  const f = fixture()
  const at = Date.parse('2026-12-01T12:00:00Z')
  const skus = [5, 6, 10, 11, 4].map((_, index) => `SKU-00${index}-JIT`)
  await f.seed(5, 'g1', at)
  f.sqlite.exec("UPDATE inventory_source_rows SET sellable=4,listing_status='active'")
  await recordRollingTestSales(f, [
    ...[5, 6, 10, 11, 4].map((units, index) => ({ units, sku: skus[index], purchasedAt: at - 60_000 })),
    { sku: skus[0], units: 50, purchasedAt: at - 60_000, cancelled: true },
    { sku: skus[4], units: 50, purchasedAt: at - 72 * 60 * 60_000 - 1 },
  ])
  f.sqlite
    .prepare("INSERT INTO inventory_high_sales_skus VALUES('SELLER',?,10,'2026-11-28')")
    .run(skus[0])
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    at - 1,
  )
  f.sqlite.exec('UPDATE inventory_automatic_settings SET rolling_sales_enabled=1')
  await f.service.plan(at)
  for (const [index, stock] of [4, 8, 8, 13, 7].entries()) f.stocks.set(skus[index], stock)
  const { job } = await f.service.claim(device, at + 1, { bulk: true })
  const command = { jobId: job!.id, leaseId: job!.leaseId }
  await f.service.prepare(device, command, at + 2)
  const { job: permit } = await f.service.prepare(device, command, at + 3)
  expect(permit.rows.map((row) => [row.sku, row.quantity])).toEqual([
    [skus[1], 2],
    [skus[2], 2],
    [skus[3], 2],
  ])
  f.sqlite.close()
})

it('checks rolling high-selling SKUs outside the peak window and expires the higher target', async () => {
  const f = fixture()
  const at = Date.parse('2026-12-01T12:00:00Z')
  const sku = 'SKU-000-JIT'
  await f.seed(1, 'g1', at)
  f.sqlite.exec("UPDATE inventory_source_rows SET sellable=7,listing_status='active'")
  await recordRollingTestSales(f, [{ sku, units: 6, purchasedAt: at - 72 * 60 * 60_000 }])
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    at - 1,
  )
  await f.service.plan(at)
  f.sqlite.exec('UPDATE inventory_automatic_settings SET rolling_sales_enabled=1')
  f.stocks.set(sku, 7)
  expect(await f.service.refreshPriorityStock(at + 1)).toMatchObject({ checked: 1, queued: 1 })
  const { job } = await f.service.claim(device, at + 300_000)
  const { job: prepared } = await f.service.prepare(
    device,
    { jobId: job!.id, leaseId: job!.leaseId },
    at + 300_001,
  )
  expect(prepared.state).toBe('SKIPPED')
  f.sqlite.close()
})

it('reuses the rolling sales cache within the slot and picks up corrected sales on the next one', async () => {
  const f = fixture()
  const at = Date.parse('2026-12-01T12:00:00Z')
  const sku = 'SKU-000-J1T'
  const { identity } = await sourceConnection(f.env)
  await recordRollingTestSales(f, [{ sku, units: 6, purchasedAt: at - 60_000 }])
  const readTargets = (time: number) =>
    rollingSalesTargets(f.DB, identity.seller, identity.revision, time)
  expect((await readTargets(at)).get(sku)).toBe(10)
  f.sqlite.exec('UPDATE performance_order_lines SET quantity=11')
  expect((await readTargets(at + 1)).get(sku)).toBe(10)
  expect((await readTargets(at + 300_000)).get(sku)).toBe(15)
  expect(await rollingSalesTargets(f.DB, identity.seller, 'earlier-credentials', at + 300_000)).toEqual(
    new Map(),
  )
  f.sqlite.close()
})

it('fences upload permits from jobs claimed before the rolling policy was activated', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const before = (await f.service.claim(device, now + 1)).job!
  f.sqlite.exec('UPDATE inventory_automatic_settings SET rolling_sales_enabled=1')
  const permit = f.sqlite.prepare(
    "UPDATE inventory_replenishment_jobs SET state='SUBMITTING' WHERE id=?",
  )
  expect(permit.run(before.id).changes).toBe(0)
  const after = (await f.service.claim(device, now + 2)).job!
  expect(after.id).not.toEqual(before.id)
  expect(
    f.sqlite.prepare('SELECT state FROM inventory_replenishment_jobs WHERE id=?').get(before.id),
  ).toMatchObject({ state: 'EXPIRED' })
  expect(
    f.sqlite
      .prepare('SELECT rolling_sales_enabled FROM inventory_automatic_jobs WHERE job_id=?')
      .get(after.id),
  ).toMatchObject({ rolling_sales_enabled: 1 })
  f.sqlite.close()
})

it('exports the separate automatic service', () =>
  expect(automatic.InventoryAutomatic).toBeTypeOf('function'))
it('refreshes targeted stock during the peak window and protects unverified receipts', async () => {
  const f = fixture()
  const at = Date.parse('2026-11-29T12:00:00Z')
  const seasonal = 'HUAB-BD-JIT-3613'
  const registered = 'SKU-001-JIT'
  await f.seed(3, 'g1', at)
  f.sqlite.prepare("UPDATE inventory_source_rows SET sku=? WHERE sku='SKU-000-JIT'").run(seasonal)
  f.sqlite.exec("UPDATE inventory_source_rows SET sellable=10,listing_status='active'")
  f.sqlite
    .prepare("INSERT INTO inventory_high_sales_skus VALUES('SELLER',?,10,'2026-11-28')")
    .run(registered)
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    at - 1,
  )
  await f.service.plan(at)
  f.stocks.set(seasonal, 12)
  f.stocks.set(registered, 17)
  await f.service.refreshPriorityStock(at + 1)
  const job = (await f.service.claim(device, at + 2, { bulk: true })).job!
  expect(job.rows.map((r) => r.sku).sort()).toEqual([seasonal, registered])
  const command = { jobId: job.id, leaseId: job.leaseId }
  await f.service.prepare(device, command, at + 3)
  const { job: permit } = await f.service.prepare(device, command, at + 4)
  expect(permit.rows.map((r) => r.quantity)).toEqual([3, 3])
  await f.service.results(
    device,
    {
      ...command,
      eventId: 'peak-receipt',
      filename: permit.filename,
      sha256: permit.sha256,
      warehouseCode: 'A1C5',
      status: 'COMPLETED',
      errorCount: 0,
      evidence: { rowText: 'Completed None', observedAt: at + 5 },
    },
    at + 5,
  )
  f.stocks.set(seasonal, 14)
  f.stocks.set(registered, 20)
  await f.service.refreshPriorityStock(at + 300_000)
  expect((await f.service.claim(device, at + 300_001, { bulk: true })).job).toBeNull()
  expect(
    f.sqlite
      .prepare(
        `SELECT json_extract(observation_json,'$.sku') sku FROM inventory_replenishment_rows WHERE active=1`,
      )
      .all(),
  ).toEqual([{ sku: seasonal }])
  await expect(
    f.service.refreshPriorityStock(Date.parse('2026-12-01T00:00:00Z')),
  ).resolves.toMatchObject({ checked: 0 })
  f.sqlite.close()
})
it('adds newly sold and newly low-stock SKUs to the active queue without a new full snapshot', async () => {
  const f = fixture()
  await f.seed(2)
  f.sqlite.exec("UPDATE inventory_source_rows SET sellable=5,listing_status='active'")
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    now - 1,
  )
  await f.service.plan(now)
  expect((await f.service.status()).counts?.candidates).toBe(0)
  expect(
    await recordInventoryDelta(f.env, 'g1', 'SELLER', 'stock', now + 1, [
      { sku: 'SKU-001-JIT', sellable: 2 },
      { sku: 'UNSOLD-JIT', sellable: 0 },
    ]),
  ).toBe(1)
  expect(
    await recordInventoryDelta(f.env, 'g1', 'SELLER', 'orders', now + 1, [
      { sku: 'RECENT-JIT', sellable: null },
    ]),
  ).toBe(1)
  expect((await f.service.claim(device, now + 2, { bulk: true })).job?.rows.map((r) => r.sku)).toEqual([
    'RECENT-JIT',
    'SKU-001-JIT',
  ])
  expect(
    await recordInventoryDelta(f.env, 'previous-generation', 'SELLER', 'orders', now + 3, [
      { sku: 'IGNORE-JIT', sellable: null },
    ]),
  ).toBe(0)
  f.sqlite.close()
})
it('uses only unique and explicitly scoped Low-Cost Store available stock from Amazon deltas', () => {
  const stock = (sellerSku: string, stores = ['Low-Cost Store'], updatedAt = now) => ({
    sellerSku,
    stores,
    condition: 'NewItem',
    lastUpdatedTime: new Date(updatedAt).toISOString(),
    inventoryDetails: { fulfillableQuantity: 0 },
  })
  expect(
    lowCostStockChanges(
      [
        stock('VALID-JIT'),
        stock('MAIN-JIT', ['US']),
        stock('MIXED-JIT', ['Low-Cost Store', 'US']),
        stock('DUP-JIT'),
        stock('DUP-JIT'),
        stock('LATER-JIT', ['Low-Cost Store'], now + 1),
      ],
      now,
    ),
  ).toEqual([{ sku: 'VALID-JIT', sellable: 0 }])
})
it('uploads 2,900 ordered SKUs in a single file, records every row and retains the remainder', async () => {
  const f = fixture()
  await f.seed(2_901)
  f.sqlite.exec(
    "UPDATE inventory_source_rows SET sku=replace(sku,'-JIT','-J1T'),channel='J1T' WHERE sku='SKU-000-JIT'",
  )
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    now - 1,
  )
  while (!(await f.service.plan(now, 500)).complete) {
    /* Build all candidates. */
  }
  const job = (await f.service.claim(device, now + 1, { bulk: true })).job!
  expect(job.rows).toHaveLength(2_900)
  expect(job.rows.some(({ sku }) => sku.endsWith('J1T'))).toBe(true)
  const command = { jobId: job.id, leaseId: job.leaseId }
  let time = now + 2
  let prepared = await f.service.prepare(device, command, time++)
  expect(prepared).toMatchObject({ pending: true })
  for (let page = 0; 'pending' in prepared && page < 160; page++)
    prepared = await f.service.prepare(device, command, time++)
  const { job: permitted } = prepared
  expect(permitted.state).toBe('SUBMITTING')
  expect(permitted.rows).toHaveLength(2_900)
  expect(permitted.filename).toBe(`receive-2900SKU-5800PCS-040000-${job.id.slice(0, 8)}.csv`)
  expect(permitted).toHaveProperty('csv', expect.stringContaining('SKU-000-J1T'))
  expect((await f.service.prepare(device, command, time++)).job).not.toHaveProperty('csv')
  const result = {
    ...command,
    eventId: 'bulk-receipt',
    filename: permitted.filename,
    sha256: permitted.sha256,
    warehouseCode: 'A1C5',
    status: 'COMPLETED',
    errorCount: 0,
    evidence: { rowText: 'Completed None', observedAt: time },
  }
  expect((await f.service.results(device, result, time++)).job.state).toBe('SUCCEEDED')
  expect((await f.service.results(device, result, time++)).replay).toBe(true)
  expect(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM inventory_replenishment_rows WHERE outcome='SUCCEEDED' AND file_row IS NOT NULL",
      )
      .get(),
  ).toMatchObject({ n: 2_900 })
  expect((await f.service.claim(device, time, { bulk: true })).job?.rows).toHaveLength(1)
  f.sqlite.close()
}, 40_000)
it('keeps identical patrol updates and rechecks only changed stock before issuing one bulk upload', async () => {
  const f = fixture()
  await f.seed(3)
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    now - 1,
  )
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1, { bulk: true })).job!
  const command = { jobId: job.id, leaseId: job.leaseId }
  expect(await f.service.prepare(device, command, now + 2)).toMatchObject({ pending: true })

  const patrol = f.sqlite.prepare(`UPDATE inventory_replenishment_demands SET
    observation_json=json_set(observation_json,'$.observedAt',?,'$.sellable',?),
    observed_at=?,quantity=?,action=? WHERE json_extract(observation_json,'$.sku')=?`)
  patrol.run(now + 3, 3, now + 3, 2, 'receive', 'SKU-000-JIT')
  patrol.run(now + 3, 4, now + 3, 1, 'receive', 'SKU-001-JIT')
  patrol.run(now + 3, 5, now + 3, 0, 'skip', 'SKU-002-JIT')
  f.stocks.set('SKU-001-JIT', 4)
  f.stocks.set('SKU-002-JIT', 5)

  let prepared = await f.service.prepare(device, command, now + 4)
  if ('pending' in prepared) prepared = await f.service.prepare(device, command, now + 5)
  expect(prepared.job.state).toBe('SUBMITTING')
  expect(prepared.job.rows.map(({ sku, quantity }) => [sku, quantity])).toEqual([
    ['SKU-000-JIT', 2],
    ['SKU-001-JIT', 1],
  ])
  expect(
    f.sqlite
      .prepare(`SELECT preflight_at AS at FROM inventory_replenishment_rows
    WHERE job_id=? ORDER BY inventory_key`)
      .all(job.id),
  ).toEqual([{ at: now + 2 }, { at: now + 4 }, { at: now + 4 }])
  expect((await f.service.prepare(device, command, now + 6)).job).not.toHaveProperty('csv')
  f.sqlite.close()
})
it('plans only ordered stock below five and new-only stock below two, preserving ordered priority', async () => {
  const f = fixture()
  await f.seed(8)
  f.sqlite
    .prepare("UPDATE inventory_source_rows SET ordered=NULL,listing_status='active',created_at=?")
    .run(now - 30 * 86400000)
  const cases = [
    [0, 1, 0, 3], // ordered: +2
    [1, 1, 1, 1], // overlap: +4
    [2, null, 1, 0], // new only: +2
    [3, null, 1, 1], // new only: +1
    [4, null, 1, 2], // new target met
    [5, null, 0, 1], // old unsold
    [6, null, 0, 0], // old unsold zero
    [7, null, 1, null], // unknown stock: fresh API required
  ] as const
  for (const [i, ordered, isNew, stock] of cases) {
    const sku = `SKU-${String(i).padStart(3, '0')}-JIT`
    f.sqlite
      .prepare('UPDATE inventory_source_rows SET ordered=?,new_listing=?,sellable=? WHERE sku=?')
      .run(ordered, isNew, stock, sku)
    f.stocks.set(sku, stock ?? 1)
  }
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  expect((await f.service.status()).counts!.candidates).toBe(5)
  const job = (await f.service.claim(device, now + 1)).job!
  const prepared = (await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, now + 2))
    .job
  expect(prepared.rows.map((r) => [r.sku, r.quantity])).toEqual([
    ['SKU-000-JIT', 2],
    ['SKU-001-JIT', 4],
    ['SKU-002-JIT', 2],
    ['SKU-003-JIT', 1],
    ['SKU-007-JIT', 1],
  ])
  f.sqlite.close()
})
it('uses ERP groups for new-listing targets at planning and fresh stock at preflight', async () => {
  const f = fixture()
  await f.seed(0)
  f.sqlite.exec(`
    INSERT INTO accounts(id,username,role,salt,password_hash) VALUES
      ('ops-a','ops-a','operator','salt','hash'),('ops-c','ops-c','operator','salt','hash');
    INSERT INTO daily_sales_team_members VALUES ('a','ops-a'),('c','ops-c');
    INSERT INTO weekly_feedback_owner_rules VALUES
      ('SELLER','ATVPDKIKX0DER','prefix','RULE-',1,'ops-a','ops-a');
    INSERT INTO weekly_feedback_owners VALUES
      ('SELLER','ATVPDKIKX0DER','RULE-C-JIT','ops-c','manual','ops-a','2026-11-16');
    INSERT INTO daily_sales_sku_teams VALUES ('DIRECT-B-JIT','b'),('AT-TARGET-C-JIT','c');
    INSERT INTO inventory_source_rows
      (generation,sku,channel,sellable,listing_status,ordered,new_listing) VALUES
      ('g1','RULE-A-JIT','JIT',3,'active',NULL,1),
      ('g1','DIRECT-B-JIT','JIT',2,'active',NULL,1),
      ('g1','RULE-C-JIT','JIT',1,'active',NULL,1),
      ('g1','RULE-JIMEI-J1T','J1T',1,'active',NULL,1),
      ('g1','AT-TARGET-C-JIT','JIT',2,'active',NULL,1),
      ('g1','RULE-AT-TARGET-JIT','JIT',5,'active',NULL,1),
      ('g1','RULE-UNSOLD-OLD-JIT','JIT',0,'active',NULL,0);
  `)
  f.stocks.set('RULE-A-JIT', 2)
  f.stocks.set('DIRECT-B-JIT', 4)
  f.stocks.set('RULE-C-JIT', 1)
  f.stocks.set('RULE-JIMEI-J1T', 0)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  expect(await f.service.plan(now, 1)).toMatchObject({ complete: false, rows: 0 })
  await f.service.plan(now)
  expect((await f.service.status()).counts!.candidates).toBe(4)

  const quantities = new Map<string, number>()
  for (let i = 0; i < 2; i++) {
    const at = now + 10 + i * 10
    const claimed = (await f.service.claim(device, at)).job!
    const keys = { jobId: claimed.id, leaseId: claimed.leaseId }
    const { job } = await f.service.prepare(device, keys, at + 1)
    for (const row of job.rows) quantities.set(row.sku, row.quantity)
    await f.service.results(
      device,
      {
        ...keys,
        eventId: `receipt-${i}`,
        filename: job.filename,
        sha256: job.sha256,
        warehouseCode: 'A1C5',
        status: 'UNKNOWN',
        errorCount: null,
        evidence: { rowText: 'unknown receipt', observedAt: at + 2 },
      },
      at + 2,
    )
  }
  expect(quantities).toEqual(
    new Map([
      ['RULE-A-JIT', 3],
      ['DIRECT-B-JIT', 1],
      ['RULE-C-JIT', 1],
      ['RULE-JIMEI-J1T', 2],
    ]),
  )
  const { rows } = await inventorySourceCandidates(f.DB)
  expect(
    rows.filter((row) => row.candidateEligible).map((row) => [row.sku, row.candidateQuantity]),
  ).toEqual([
    ['RULE-JIMEI-J1T', 1],
    ['DIRECT-B-JIT', 3],
    ['RULE-A-JIT', 2],
    ['RULE-C-JIT', 1],
  ])
  f.sqlite.close()
})
it('rechecks operator groups before issuing a CSV when new SKUs change groups after planning', async () => {
  const f = fixture()
  await f.seed(0)
  f.sqlite.exec(`
    INSERT INTO daily_sales_sku_teams VALUES ('LOWER-JIT','a'),('RAISE-JIT','c');
    INSERT INTO inventory_source_rows
      (generation,sku,channel,sellable,listing_status,new_listing) VALUES
      ('g1','LOWER-JIT','JIT',3,'active',1),
      ('g1','RAISE-JIT','JIT',1,'active',1);
  `)
  f.stocks.set('LOWER-JIT', 3)
  f.stocks.set('RAISE-JIT', 1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const claimed = (await f.service.claim(device, now + 1)).job!
  expect(claimed.rows.map(({ sku }) => sku)).toEqual(['LOWER-JIT', 'RAISE-JIT'])

  f.sqlite.exec(`UPDATE daily_sales_sku_teams SET team=CASE sku WHEN 'LOWER-JIT' THEN 'c' ELSE 'b' END`)
  const { job } = await f.service.prepare(
    device,
    { jobId: claimed.id, leaseId: claimed.leaseId },
    now + 2,
  )
  expect(job.rows.map(({ sku, quantity }) => [sku, quantity])).toEqual([['RAISE-JIT', 4]])
  expect(job.rowStates).toContainEqual({ sku: 'LOWER-JIT', outcome: 'SKIPPED', active: false })
  f.sqlite.close()
})
it('keeps ordered replenishment active while excluding unsold new listings', async () => {
  const f = fixture()
  await f.seed(2)
  f.sqlite
    .prepare(`UPDATE inventory_source_rows SET ordered=NULL,new_listing=1,sellable=1
    WHERE sku='SKU-000-JIT'`)
    .run()
  f.stocks.set('SKU-000-JIT', 1)
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    now - 1,
  )
  await f.service.plan(now)
  expect(await f.service.status()).toMatchObject({
    enabled: true,
    newListingsEnabled: false,
    counts: { candidates: 1 },
  })
  const job = (await f.service.claim(device, now + 1)).job!
  expect(job.rows.map(({ sku }) => sku)).toEqual(['SKU-001-JIT'])
  const prepared = await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, now + 2)
  expect(prepared.job.rows).toMatchObject([{ sku: 'SKU-001-JIT', quantity: 2 }])
  f.sqlite.close()
})
it('rechecks a pause on unsold new listings after a mixed batch was claimed', async () => {
  const f = fixture()
  await f.seed(2)
  f.sqlite
    .prepare(`UPDATE inventory_source_rows SET ordered=NULL,new_listing=1,sellable=1
    WHERE sku='SKU-000-JIT'`)
    .run()
  f.stocks.set('SKU-000-JIT', 1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!
  expect(job.rows).toHaveLength(2)
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, newListingsEnabled: false },
    now + 2,
  )
  expect(() =>
    f.sqlite
      .prepare("UPDATE inventory_replenishment_jobs SET state='SUBMITTING' WHERE id=?")
      .run(job.id),
  ).toThrow('AUTOMATIC_NEW_LISTINGS_PAUSED')
  const prepared = await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, now + 3)
  expect(prepared.job.rows.map(({ sku }) => sku)).toEqual(['SKU-001-JIT'])
  expect(prepared.job.rowStates).toContainEqual({
    sku: 'SKU-000-JIT',
    outcome: 'SKIPPED',
    active: false,
  })
  f.sqlite.close()
})
it('starts disabled, pages a complete generation before claiming, serializes claims and issues one fresh CSV', async () => {
  const f = fixture()
  await f.seed()
  expect((await f.service.status()).enabled).toBe(false)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now, 5)
  expect((await f.service.claim(device, now + 1)).job).toBeNull()
  await f.service.plan(now, 5)
  await f.service.plan(now, 5)
  const claims = await Promise.all([f.service.claim(device, now + 2), f.service.claim(device, now + 2)])
  const job = claims.find((c) => c.job)!.job!
  expect(job.mode).toBe('AUTO_REPLENISH')
  expect(job.rows).toHaveLength(10)
  expect(new Set(claims.filter((c) => c.job).map((c) => c.job!.id)).size).toBe(1)
  f.stocks.set('SKU-000-JIT', 4)
  const keys = { jobId: job.id, leaseId: job.leaseId }
  const prepared = (await f.service.prepare(device, keys, now + 3)).job
  expect('csv' in prepared).toBe(true)
  expect(prepared.rows[0].quantity).toBe(1)
  expect('csv' in (await f.service.prepare(device, keys, now + 4)).job).toBe(false)
  const receipt = {
    ...keys,
    eventId: 'receipt-1',
    filename: prepared.filename,
    sha256: prepared.sha256,
    warehouseCode: 'A1C5',
    status: 'UNKNOWN',
    errorCount: null,
    evidence: { rowText: 'unknown receipt', observedAt: now + 5 },
  }
  expect((await f.service.results(device, receipt, now + 6)).receipt.state).toBe('RECORDED')
  expect(f.archives.length).toBeGreaterThan(0)
  const next = await f.service.claim(device, now + 7, {
    previousJobId: job.id,
    previousLeaseId: job.leaseId,
  })
  expect(next.previousJob).toMatchObject({ state: 'RECORDED', eventId: 'receipt-1' })
  expect(next.job!.rows).toHaveLength(2)
  f.sqlite.close()
})

it('stages over 100,000 candidates in one generation using bounded bulk writes and resumes before replacing it', async () => {
  const f = fixture()
  await f.seed(0)
  f.sqlite.exec(`
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<100005)
    INSERT INTO inventory_source_rows(generation,sku,channel,sellable,listing_status,ordered)
    SELECT 'g1',printf('LOAD-%06d-JIT',i),'JIT',3,'active',1 FROM seq;
  `)
  const later = now + 3600_000
  const started: string[] = []
  const RUNNER = {
    create: async ({ id }: { id: string }) => {
      started.push(id)
      return { id }
    },
  } as unknown as Workflow
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  const before = f.statementCount()
  await f.service.plan(now, 500)
  expect(f.statementCount() - before).toBeLessThan(100)
  expect(await launchInventoryPatrol({ DB: f.DB, RUNNER }, later)).toBeNull()
  expect((await f.service.claim(device, later)).job).toBeNull()

  let result = { complete: false, rows: 0 }
  for (let page = 1; page <= 200 && !result.complete; page++) result = await f.service.plan(later, 500)
  expect(result).toMatchObject({ complete: true, rows: 5 })
  expect((await f.service.status()).counts!.candidates).toBe(100005)
  expect((await f.service.claim(device, later)).job?.rows).toHaveLength(10)
  expect(await launchInventoryPatrol({ DB: f.DB, RUNNER }, later)).toBeNull()
  expect(await launchInventoryPatrol({ DB: f.DB, RUNNER }, now + 86400000)).toMatch(/^inventory-patrol-/)
  expect(started).toHaveLength(1)
  f.sqlite.close()
}, 60000)
it('isolates failed API reads and disables a pending permit', async () => {
  const f = fixture()
  await f.seed(2)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!
  f.broken.add('SKU-000-JIT')
  const keys = { jobId: job.id, leaseId: job.leaseId }
  const prepared = (await f.service.prepare(device, keys, now + 2)).job
  expect(prepared.rows.map((r) => r.sku)).toEqual(['SKU-001-JIT'])
  const f2 = fixture()
  await f2.seed(1)
  await f2.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f2.service.plan(now)
  const j = (await f2.service.claim(device, now + 1)).job!
  await f2.service.configure('admin', { enabled: false, intervalMinutes: 60 }, now + 2)
  await expect(
    f2.service.prepare(device, { jobId: j.id, leaseId: j.leaseId }, now + 3),
  ).rejects.toThrow()
  f.sqlite.close()
  f2.sqlite.close()
})
it('hands off automatic leases atomically with exact old-device proof; issued jobs remain watch only', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const original = (await f.service.claim(device, now + 1)).job!
  const { InventoryExecutor } = await import('../../packages/inventory-sync/executor')
  const executor = new InventoryExecutor(f.DB),
    selection = await executor.status(),
    other = { id: 'c'.repeat(64), scope_json: scope }
  f.sqlite
    .prepare('INSERT INTO inventory_devices(id,token_hash,name,scope_json,paired_at) VALUES(?,?,?,?,?)')
    .run(other.id, 'd'.repeat(64), 'Other', scope, now + 1)
  await executor.select(
    'admin',
    {
      requestId: crypto.randomUUID(),
      deviceId: other.id,
      expectedExecutorId: device.id,
      expectedVersion: selection.version,
      expectedTrialId: null,
    },
    now + 2,
  )
  const moved = (await f.service.claim(other, now + 3)).job!
  expect(moved.id).toBe(original.id)
  expect(moved.leaseId).not.toBe(original.leaseId)
  expect(
    (
      await f.service.claim(device, now + 3, {
        previousJobId: original.id,
        previousLeaseId: original.leaseId,
      })
    ).previousJob,
  ).toMatchObject({ state: 'TRANSFERRED', submitted: false, newDeviceId: other.id })
  await expect(
    f.service.prepare(device, { jobId: original.id, leaseId: original.leaseId }, now + 4),
  ).rejects.toThrow()
  const prepared = (await f.service.prepare(other, { jobId: moved.id, leaseId: moved.leaseId }, now + 4))
    .job
  expect('csv' in prepared).toBe(true)
  const latest = await executor.status()
  await executor.select(
    'admin',
    {
      requestId: crypto.randomUUID(),
      deviceId: device.id,
      expectedExecutorId: other.id,
      expectedVersion: latest.version,
      expectedTrialId: null,
    },
    now + 5,
  )
  const watch = (await f.service.claim(device, now + 6)).job!
  expect(
    'csv' in (await f.service.prepare(device, { jobId: watch.id, leaseId: watch.leaseId }, now + 7)).job,
  ).toBe(false)
  f.sqlite.close()
})
it('reconciles unknown target confirmation without reupload; explicit failures wait 120 seconds and pause independently after four', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  for (let i = 0; i < 4; i++) {
    const at = now + i * 120010 + 1,
      job = (await f.service.claim(device, at)).job!,
      keys = { jobId: job.id, leaseId: job.leaseId },
      prepared = (await f.service.prepare(device, keys, at + 1)).job
    await f.service.results(
      device,
      {
        ...keys,
        eventId: 'failure-' + i,
        filename: prepared.filename,
        sha256: prepared.sha256,
        warehouseCode: 'A1C5',
        status: 'FAILED',
        errorCount: 1,
        evidence: { rowText: 'failed', observedAt: at + 2 },
      },
      at + 3,
    )
    expect((await f.service.claim(device, at + 4)).job).toBeNull()
  }
  expect(
    f.sqlite.prepare('SELECT paused,failure_count FROM inventory_replenishment_demands').get(),
  ).toMatchObject({ paused: 1, failure_count: 4 })
  f.sqlite.close()
})
it('source NULL is never zero and latest source replacement cannot accumulate old increments', async () => {
  const f = fixture()
  await f.seed(1)
  f.sqlite.prepare('UPDATE inventory_source_rows SET sellable=NULL,new_listing=1,created_at=?').run(now)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  expect(
    JSON.parse(
      (
        f.sqlite.prepare('SELECT observation_json FROM inventory_replenishment_demands').get() as {
          observation_json: string
        }
      ).observation_json,
    ).sellable,
  ).toBeNull()
  const job = (await f.service.claim(device, now + 1)).job!
  f.stocks.set('SKU-000-JIT', 4)
  expect(
    (await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, now + 2)).job.rows[0]
      .quantity,
  ).toBe(1)
  await f.seed(1, 'g2', now + 100)
  f.sqlite.prepare("UPDATE inventory_source_rows SET sellable=9 WHERE generation='g2'").run()
  await f.service.plan(now + 100)
  expect((await f.service.status()).counts).toMatchObject({ candidates: 0 })
  f.sqlite.close()
})
it('automatic reader shares auth/inventory across rows and isolates missing inventory', async () => {
  const f = fixture()
  const calls: string[] = []
  f.sqlite.exec(
    'CREATE TABLE amazon_request_pacing(operation TEXT PRIMARY KEY,next_at INTEGER,interval_ms INTEGER,slow_until INTEGER DEFAULT 0)',
  )
  const { amazonAutomaticReader } = await import('../../packages/inventory-sync/automatic-reader')
  const request = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    calls.push(url.pathname)
    if (url.hostname === 'api.amazon.com') return Response.json({ access_token: 'token' })
    if (url.pathname.includes('/fba/'))
      return Response.json({
        payload: {
          inventorySummaries: [
            {
              sellerSku: 'SKU-000-JIT',
              stores: ['Low-Cost Store'],
              condition: 'NewItem',
              inventoryDetails: { fulfillableQuantity: 4 },
            },
          ],
        },
      })
    return Response.json({
      sku: decodeURIComponent(url.pathname.split('/').at(-1)!),
      attributes: { purchasable_offer: [{ marketplace_id: 'ATVPDKIKX0DER', audience: 'BZR' }] },
      summaries: [{ marketplaceId: 'ATVPDKIKX0DER', status: ['BUYABLE', 'DISCOVERABLE'] }],
    })
  }) as typeof fetch
  const { identity } = await sourceConnection(f.env),
    snapshot = await amazonAutomaticReader(f.env, request)(identity, ['SKU-000-JIT', 'MISSING-JIT'], now)
  expect(snapshot.observations.map((r) => r.sellable)).toEqual([4, null])
  expect(snapshot.observations.map((r) => r.listingStatus)).toEqual(['active', 'unknown'])
  expect(calls.filter((p) => p === '/auth/o2/token')).toHaveLength(1)
  expect(calls.filter((p) => p.includes('/fba/'))).toHaveLength(1)
  f.sqlite.close()
})
it('automatically skips ended and unreadable offers while preparing the out-of-stock SKU without manual approval', async () => {
  const f = fixture()
  f.sqlite.exec(
    'CREATE TABLE amazon_request_pacing(operation TEXT PRIMARY KEY,next_at INTEGER,interval_ms INTEGER,slow_until INTEGER DEFAULT 0)',
  )
  const { amazonAutomaticReader } = await import('../../packages/inventory-sync/automatic-reader')
  const request = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.amazon.com') return Response.json({ access_token: 'fixture-token' })
    if (url.pathname.includes('/fba/'))
      return Response.json({
        payload: {
          inventorySummaries: url.searchParams
            .get('sellerSkus')!
            .split(',')
            .map((sku) => ({
              sellerSku: sku,
              stores: ['Low-Cost Store'],
              condition: 'NewItem',
              inventoryDetails: { fulfillableQuantity: sku === 'SKU-000-JIT' ? 2 : 0 },
            })),
        },
      })
    expect(url.searchParams.get('includedData')).toBe('summaries,issues,attributes')
    const sku = decodeURIComponent(url.pathname.split('/').at(-1)!)
    return Response.json({
      sku,
      summaries: [{ marketplaceId: 'ATVPDKIKX0DER', status: ['DISCOVERABLE'] }],
      issues: [],
      attributes:
        sku === 'SKU-002-JIT'
          ? undefined
          : {
              purchasable_offer: [
                {
                  marketplace_id: 'ATVPDKIKX0DER',
                  audience: 'BZR',
                  ...(sku === 'SKU-000-JIT' ? { end_at: { value: '2026-10-28T11:23:57.642Z' } } : {}),
                },
              ],
            },
    })
  }) as typeof fetch
  try {
    await f.seed(3)
    const service = new automatic.InventoryAutomatic(f.env, amazonAutomaticReader(f.env, request))
    await service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
    await service.plan(now)
    const claimed = (await service.claim(device, now + 1)).job!
    const prepared = (
      await service.prepare(device, { jobId: claimed.id, leaseId: claimed.leaseId }, now + 2)
    ).job
    expect(prepared.rows.map((r) => ({ sku: r.sku, quantity: r.quantity }))).toEqual([
      { sku: 'SKU-001-JIT', quantity: 5 },
    ])
    expect('csv' in prepared && prepared.csv).toContain('SKU-001-JIT,5,GOOD')
    expect('csv' in prepared && prepared.csv).not.toContain('SKU-000-JIT')
    expect('csv' in prepared && prepared.csv).not.toContain('SKU-002-JIT')
    expect(prepared.rowStates.filter((r) => r.outcome === 'SKIPPED')).toHaveLength(2)
  } finally {
    f.sqlite.close()
  }
})
it('NEXT_PATROL skips current and already-running generations and preserves activation cutoff on interval edits', async () => {
  const f = fixture()
  await f.seed(1, 'old', now)
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 60, startFrom: 'NEXT_PATROL' },
    now + 10,
  )
  await f.service.plan(now + 11)
  expect((await f.service.claim(device, now + 12)).job).toBeNull()
  await f.seed(1, 'inflight', now + 5)
  await f.service.plan(now + 15)
  expect((await f.service.claim(device, now + 16)).job).toBeNull()
  await f.seed(1, 'next-patrol', now + 20)
  await f.service.plan(now + 21)
  await f.service.configure(
    'admin',
    { enabled: true, intervalMinutes: 90, startFrom: 'NEXT_PATROL' },
    now + 30,
  )
  expect((await f.service.claim(device, now + 31)).job).not.toBeNull()
  f.sqlite.close()
})
it('disable during an API read fences SQL permit while receipt recording remains available after disable', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!,
    keys = { jobId: job.id, leaseId: job.leaseId }
  const reader = async () => {
    await f.service.configure('admin', { enabled: false, intervalMinutes: 60 }, now + 2)
    return {
      observations: [
        {
          sellerAccountId: 'SELLER',
          marketplaceId: 'ATVPDKIKX0DER',
          warehouseCode: 'A1C5',
          binCode: 'Default',
          inventoryType: 'GOOD',
          sku: 'SKU-000-JIT',
          sellable: 3,
          listingStatus: 'active' as const,
          hasOrdered: null,
          createdAt: null,
          observedAt: now + 3,
        },
      ],
      updatedAt: {},
    }
  }
  const racing = new automatic.InventoryAutomatic(f.env, reader)
  await expect(racing.prepare(device, keys, now + 3)).rejects.toThrow(
    'AUTOMATIC_PERMIT_DISABLED_OR_CHANGED',
  )
  expect(
    f.sqlite.prepare('SELECT submitted_at FROM inventory_replenishment_jobs').get()?.submitted_at,
  ).toBeNull()
  f.sqlite.close()
})
it('lost receipt acknowledgement replays exactly, archive failure cannot unlock next work, UNKNOWN confirms only at target', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!,
    keys = { jobId: job.id, leaseId: job.leaseId },
    prepared = (await f.service.prepare(device, keys, now + 2)).job
  const result = {
    ...keys,
    eventId: 'unknown',
    filename: prepared.filename,
    sha256: prepared.sha256,
    warehouseCode: 'A1C5',
    status: 'UNKNOWN',
    errorCount: null,
    evidence: { rowText: 'unknown', observedAt: now + 3 },
  }
  const archive = f.env.ARCHIVE.put
  f.env.ARCHIVE.put = (async () => {
    throw Error('archive unavailable')
  }) as typeof archive
  await expect(f.service.results(device, result, now + 4)).rejects.toThrow('archive unavailable')
  expect(
    f.sqlite.prepare('SELECT receipt_event_id FROM inventory_automatic_jobs').get()?.receipt_event_id,
  ).toBeNull()
  f.env.ARCHIVE.put = archive
  await f.service.configure('admin', { enabled: false, intervalMinutes: 60 }, now + 5)
  expect((await f.service.results(device, result, now + 6)).accepted).toBe(true)
  expect((await f.service.results(device, result, now + 7)).replay).toBe(true)
  expect((await f.service.reconcile(now + 8)).reconciled).toBe(0)
  f.stocks.set('SKU-000-JIT', 5)
  expect((await f.service.reconcile(now + 120009)).reconciled).toBe(1)
  expect(f.sqlite.prepare('SELECT active FROM inventory_replenishment_rows').get()?.active).toBe(0)
  f.sqlite.close()
})
it('reconciles a complete batch with one shared reader call and excludes simultaneous duplicate reads', async () => {
  const f = fixture()
  await f.seed(2)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!,
    keys = { jobId: job.id, leaseId: job.leaseId },
    prepared = (await f.service.prepare(device, keys, now + 2)).job
  await f.service.results(
    device,
    {
      ...keys,
      eventId: 'complete',
      filename: prepared.filename,
      sha256: prepared.sha256,
      warehouseCode: 'A1C5',
      status: 'COMPLETED',
      errorCount: 0,
      evidence: { rowText: 'complete', observedAt: now + 3 },
    },
    now + 4,
  )
  const calls: string[][] = []
  const reader = async (_identity: unknown, skus: string[], at: number) => {
    calls.push(skus)
    return {
      observations: skus.map((sku) => ({
        sellerAccountId: 'SELLER',
        marketplaceId: 'ATVPDKIKX0DER',
        warehouseCode: 'A1C5',
        binCode: 'Default',
        inventoryType: 'GOOD',
        sku,
        sellable: 5,
        listingStatus: 'active' as const,
        hasOrdered: null,
        createdAt: null,
        observedAt: at,
      })),
      updatedAt: {},
    }
  }
  const service = new automatic.InventoryAutomatic(f.env, reader)
  const results = await Promise.all([service.reconcile(now + 5), service.reconcile(now + 5)])
  expect(calls).toHaveLength(1)
  expect(calls[0]).toHaveLength(2)
  expect(results.reduce((sum, r) => sum + r.reconciled, 0)).toBe(2)
  f.sqlite.close()
})
it('only COMPLETE historical order evidence qualifies zero inventory, while banned sources never enter the candidate set', async () => {
  const f = fixture()
  await f.seed(3)
  f.sqlite.prepare('UPDATE inventory_source_rows SET sellable=0,ordered=NULL').run()
  f.sqlite
    .prepare("UPDATE inventory_source_rows SET listing_status='banned' WHERE sku='SKU-002-JIT'")
    .run()
  f.sqlite
    .prepare(
      "INSERT INTO inventory_order_history_runs(id,seller,window_from,window_through,state,created_at) VALUES('history','SELLER',?,?,'RUNNING',?)",
    )
    .run(now - 1000, now - 1, now)
  for (const sku of ['SKU-000-JIT', 'SKU-001-JIT', 'SKU-002-JIT'])
    f.sqlite
      .prepare("INSERT INTO inventory_order_history_qualifications VALUES('SELLER',?,'history',?)")
      .run(sku, now)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  expect((await f.service.status()).counts).toMatchObject({ candidates: 0 })
  f.sqlite.prepare("UPDATE inventory_order_history_runs SET state='COMPLETE'").run()
  await f.seed(3, 'g2', now + 1)
  f.sqlite
    .prepare("UPDATE inventory_source_rows SET sellable=0,ordered=NULL WHERE generation='g2'")
    .run()
  f.sqlite
    .prepare(
      "UPDATE inventory_source_rows SET listing_status='banned' WHERE generation='g2' AND sku='SKU-002-JIT'",
    )
    .run()
  await f.service.plan(now + 1)
  expect((await f.service.status()).counts).toMatchObject({ candidates: 2 })
  f.stocks.set('SKU-000-JIT', 0)
  f.stocks.set('SKU-001-JIT', 0)
  const job = (await f.service.claim(device, now + 2)).job!
  expect(
    (await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, now + 3)).job.rows.map(
      (r) => r.quantity,
    ),
  ).toEqual([5, 5])
  f.sqlite.close()
})
it('does not seed while disabled and excludes already-seeded old candidates after re-enabling NEXT_PATROL', async () => {
  const f = fixture()
  await f.seed(1)
  expect(await f.service.plan(now)).toMatchObject({ complete: true, rows: 0, disabled: true })
  expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM inventory_replenishment_demands').get()?.n).toBe(0)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  await f.service.configure('admin', { enabled: false, intervalMinutes: 60 }, now + 1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now + 2)
  expect((await f.service.status()).counts).toMatchObject({ candidates: 0, pending: 0 })
  expect((await f.service.claim(device, now + 3)).job).toBeNull()
  f.sqlite.close()
})

it('retires unsubmitted obsolete generations despite heartbeats while retaining issued files', async () => {
  const f = fixture()
  await f.seed(2)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const old = (await f.service.claim(device, now + 1)).job!
  await f.seed(2, 'new-patrol', now + 100)
  await f.service.plan(now + 100)
  await f.service.heartbeat(device, { jobId: old.id, leaseId: old.leaseId }, now + 101)
  const next = await f.service.claim(device, now + 102, {
    previousJobId: old.id,
    previousLeaseId: old.leaseId,
  })
  expect(next.previousJob).toMatchObject({ state: 'EXPIRED', submitted: false })
  expect(next.job!.id).not.toBe(old.id)
  const issued = (
    await f.service.prepare(device, { jobId: next.job!.id, leaseId: next.job!.leaseId }, now + 103)
  ).job
  await f.seed(2, 'later-patrol', now + 200)
  await f.service.plan(now + 200)
  await f.service.heartbeat(device, { jobId: issued.id, leaseId: issued.leaseId }, now + 201)
  const retained = (await f.service.claim(device, now + 202)).job!
  expect(retained.id).toBe(issued.id)
  expect(retained.needsReconciliation).toBe(true)
  f.sqlite.close()
})

it('reconciles whole batches without starving the tail behind another unresolved job', async () => {
  const f = fixture()
  await f.seed(20)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const issued = []
  for (let n = 0; n < 2; n++) {
    const at = now + 1 + n * 10,
      job = (await f.service.claim(device, at)).job!
    const keys = { jobId: job.id, leaseId: job.leaseId }
    const prepared = (await f.service.prepare(device, keys, at + 1)).job
    await f.service.results(
      device,
      {
        ...keys,
        eventId: 'unknown-' + n,
        filename: prepared.filename,
        sha256: prepared.sha256,
        warehouseCode: 'A1C5',
        status: 'UNKNOWN',
        errorCount: null,
        evidence: { rowText: 'unknown', observedAt: at + 2 },
      },
      at + 3,
    )
    issued.push(prepared)
  }
  for (const row of issued[0].rows.slice(1)) f.stocks.set(row.sku, 5)
  expect((await f.service.reconcile(now + 30)).reconciled).toBe(9)
  f.sqlite.prepare('UPDATE inventory_automatic_jobs SET reconcile_at=0').run()
  const tail = issued[1].rows.at(-1)!.sku
  f.stocks.set(tail, 5)
  let resolved = 0
  for (let n = 0; n < 3; n++) resolved += (await f.service.reconcile(now + 40 + n * 120001)).reconciled
  expect(resolved).toBe(1)
  expect(
    f.sqlite
      .prepare(
        "SELECT active FROM inventory_replenishment_rows WHERE json_extract(observation_json,'$.sku')=?",
      )
      .get(tail)?.active,
  ).toBe(0)
  f.sqlite.close()
})

it('compacts obsolete source-only staging while retaining current targets, qualification and submitted evidence', async () => {
  const f = fixture()
  await f.seed(3)
  f.sqlite.prepare("UPDATE inventory_source_rows SET ordered=1 WHERE sku='SKU-000-JIT'").run()
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!
  await f.service.prepare(device, { jobId: job.id, leaseId: job.leaseId }, now + 2)
  for (let n = 2; n <= 4; n++) {
    await f.seed(3, 'g' + n, now + n * 100)
    await f.service.plan(now + n * 100)
  }
  for (let n = 0; n < 20; n++) {
    const p = await f.service.prune(2)
    if (!p.removed && !p.scansRemoved) break
  }
  expect(f.sqlite.prepare('SELECT count(*) n FROM inventory_automatic_candidates').get()?.n).toBe(6)
  expect(
    f.sqlite
      .prepare(
        'SELECT count(*) n FROM inventory_replenishment_observations o JOIN inventory_automatic_scans a ON a.scan_id=o.scan_id',
      )
      .get()?.n,
  ).toBe(6)
  expect(
    f.sqlite
      .prepare(
        'SELECT count(*) n FROM inventory_replenishment_eligibility WHERE ordered_scan_id IS NOT NULL',
      )
      .get()?.n,
  ).toBe(3)
  expect(f.sqlite.prepare('SELECT count(*) n FROM inventory_replenishment_demands').get()?.n).toBe(3)
  expect(
    f.sqlite.prepare('SELECT count(*) n FROM inventory_replenishment_rows WHERE active=1').get()?.n,
  ).toBe(3)
  expect(f.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  f.sqlite.close()
})

it('reconciles submitted evidence with rotated credentials for the same seller', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  await f.service.plan(now)
  const job = (await f.service.claim(device, now + 1)).job!,
    keys = { jobId: job.id, leaseId: job.leaseId }
  const prepared = (await f.service.prepare(device, keys, now + 2)).job
  await f.service.results(
    device,
    {
      ...keys,
      eventId: 'rotation',
      filename: prepared.filename,
      sha256: prepared.sha256,
      warehouseCode: 'A1C5',
      status: 'UNKNOWN',
      errorCount: null,
      evidence: { rowText: 'unknown', observedAt: now + 3 },
    },
    now + 4,
  )
  f.env.SP_REFRESH_TOKEN = 'rotated-refresh'
  f.stocks.set('SKU-000-JIT', 5)
  expect((await f.service.reconcile(now + 5)).reconciled).toBe(1)
  f.sqlite.close()
})

it('resumes an interrupted candidate page after new historical qualifications arrive', async () => {
  const f = fixture()
  await f.seed(1)
  await f.service.configure('admin', { enabled: true, intervalMinutes: 60 }, now - 1)
  const prepare = f.DB.prepare.bind(f.DB)
  let interrupt = true
  f.DB.prepare = ((sql: string) => {
    if (interrupt && sql.startsWith('UPDATE inventory_automatic_generations SET cursor')) {
      interrupt = false
      throw Error('interrupted cursor')
    }
    return prepare(sql)
  }) as typeof f.DB.prepare
  await expect(f.service.plan(now)).rejects.toThrow('interrupted cursor')
  f.sqlite
    .prepare(
      "INSERT INTO inventory_order_history_runs(id,seller,window_from,window_through,state,created_at) VALUES('hist','SELLER',0,1,'COMPLETE',?)",
    )
    .run(now)
  f.sqlite
    .prepare(
      "INSERT INTO inventory_order_history_qualifications VALUES('SELLER','SKU-000-JIT','hist',?)",
    )
    .run(now)
  expect((await f.service.plan(now + 1)).complete).toBe(true)
  expect((await f.service.claim(device, now + 2)).job?.rows).toHaveLength(1)
  f.sqlite.close()
})
