import type { WorkflowStep } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import {
  configureInventorySource,
  inventorySourceCandidates,
  inventorySourceSettings,
  SourceStore,
} from '../../packages/inventory-sync/source'
import {
  inventoryPatrolWorkflow,
  launchInventoryPatrol,
  type SourceDependencies,
} from '../../packages/inventory-sync/source-jobs'
import { sourceShardPlans, stageSourceShard } from '../../packages/inventory-sync/source-pages'
import type { OpsBindings } from '../../packages/operations/model'
import { inventory as readPartnerInventory } from '../../packages/partner-api/reads'
import { objectKey } from '../../packages/remote-amazon/archive'
import {
  remoteInventoryWorkflow,
  scheduleRemoteInventory,
} from '../../packages/remote-amazon/inventory-snapshot'
import { remoteU4Revision } from '../../packages/remote-amazon/performance'

const now = Date.parse('2026-11-16T10:00:00Z')
function fixture() {
  const sqlite = new DatabaseSync(':memory:')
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
    '0050_performance_facts.sql',
    '0051_performance_sync.sql',
    '0056_partner_inventory_fnskus.sql',
    '0057_infringement_team_mentions.sql',
    '0058_inventory_new_listing_pause.sql',
    '0063_c_team_product_ownership.sql',
    '0064_inventory_source_priority.sql',
    '0065_inventory_item_versions.sql',
    '0072_inventory_high_sales_skus.sql',
    '0090_inventory_rolling_sales_stock.sql',
  ])
    sqlite.exec(readFileSync('migrations/' + file, 'utf8'))
  sqlite.exec(
    "CREATE TABLE title_audit_store(singleton INTEGER,seller TEXT); INSERT INTO title_audit_store VALUES(1,'SELLER');",
  )
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const s = sqlite.prepare(sql)
    return {
      bind: (...v: SQLInputValue[]) => prepare(sql, v),
      first: () => s.get(...values) ?? null,
      all: () => ({ results: s.all(...values) }),
      run: () => ({ meta: s.run(...values) }),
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
  const objects = new Map<string, string>(),
    cache = new Map<string, unknown>()
  const ARCHIVE = {
    put: async (key: string, value: string | Uint8Array) => {
      objects.set(key, typeof value === 'string' ? value : new TextDecoder().decode(value))
    },
    get: async (key: string) =>
      objects.has(key)
        ? { body: new Response(objects.get(key)).body, json: async () => JSON.parse(objects.get(key)!) }
        : null,
  } as unknown as R2Bucket
  const create = vi.fn(async () => ({ id: 'x' })),
    RUNNER = {
      create,
      get: async () => {
        throw new Error('missing')
      },
    }
  const env = { DB, ARCHIVE, RUNNER } as unknown as OpsBindings
  const step = {
    do: async (name: string, ...args: unknown[]) => {
      if (cache.has(name)) return cache.get(name)
      const r = await (args.at(-1) as () => Promise<unknown>)()
      cache.set(name, r)
      return r
    },
    sleep: vi.fn(async () => {}),
  } as unknown as WorkflowStep
  const client: SourceDependencies['client'] = {
    create: vi.fn(async (kind) => kind),
    poll: vi.fn(async (id) => ({ status: 'DONE', documentId: id, sourceAt: '2026-11-16T09:59:00Z' })),
    download: vi.fn(async (id, _bucket, key) => {
      objects.set(
        key,
        id === 'inventory'
          ? 'sku\tafn-fulfillable-quantity\tstore\nA-J1T\t3\tLow-Cost Store\nB-JIT\t0\tLow-Cost Store\n'
          : 'seller-sku\tstatus\topen-date\nA-J1T\tActive\t2026-11-15T10:00:00Z\nB-JIT\tInactive\t\n',
      )
    }),
  }
  const orders = vi.fn(async () => ({
    orders: [
      { id: 'o', createdTime: '2026-11-16T09:00:00Z', items: [{ id: 'i', sku: 'B-JIT', units: 1 }] },
    ],
    nextToken: null as string | null,
  }))
  return { sqlite, DB, env, step, client, orders, cache, objects, create, store: new SourceStore(DB) }
}

it('publishes a U4 stock snapshot through the shared source workflow using only device reports and U4 orders', async () => {
  const f = fixture()
  try {
    f.sqlite.exec(readFileSync('migrations/0069_captainbi_connection.sql', 'utf8'))
    f.sqlite.exec(`INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture');
      INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
      VALUES('fixture',6535,'REMOTESELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1);`)
    for (const file of [
      '0101_remote_amazon.sql',
      '0102_remote_amazon_exports.sql',
      '0104_remote_amazon_reads.sql',
    ])
      f.sqlite.exec(readFileSync('migrations/' + file, 'utf8'))
    f.sqlite.exec(`INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
      VALUES('u4-device','fixture','REMOTESELLER','ATVPDKIKX0DER','Win10',${now},3);
      INSERT INTO remote_amazon_jobs(id,device_id,kind,status,created_at,window_start,window_end,order_basis,performance_sync)
      VALUES('fixture-orders','u4-device','orders','ready',${now},'2026-11-10T00:00:00.000Z','2026-11-16T09:57:00.000Z','created',1);`)
    const insert = f.sqlite.prepare(`INSERT INTO performance_order_lines
      (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,status,cancelled,raw_json,observed_at)
      VALUES(?,?,'order','item','2026-11-15T18:00:00.000Z','2026-11-15T18:00:00.000Z',?,'title',1,'SHIPPED',0,'{}','2026-11-15T19:00:00.000Z')`)
    insert.run('REMOTESELLER', remoteU4Revision, 'U4-JIT')
    insert.run('SELLER', 'u2-fixture', 'U2-JIT')
    await configureInventorySource(f.DB, 'admin', { enabled: true }, now)
    const run = await scheduleRemoteInventory(f.env, now)
    expect(run).toMatch(/^remote-u4-inventory-patrol-/)

    vi.mocked(f.step.sleep).mockImplementation(async () => {
      const task = f.sqlite
        .prepare(
          "SELECT id,kind FROM remote_amazon_jobs WHERE device_id='u4-device' AND status='pending'",
        )
        .get() as { id: string; kind: string }
      const content =
        task.kind === 'inventory'
          ? 'sku\tafn-fulfillable-quantity\tstore\tfnsku\nU4-JIT\t3\tLow-Cost Store\tX000000004\nU4-JIT\t999\tMAIN\tX000000005\n'
          : 'seller-sku\tstatus\topen-date\nU4-JIT\tActive\t2026-11-14T10:00:00Z\n'
      f.objects.set(objectKey(task.id, 'fixture'), content)
      f.sqlite
        .prepare(
          "UPDATE remote_amazon_jobs SET status='ready',report_id=?,report_hash='fixture',report_source_at='2026-11-16T09:59:00Z' WHERE id=?",
        )
        .run('AMAZON-' + task.kind, task.id)
    })
    await remoteInventoryWorkflow(f.env, run!, f.step)
    const current = f.sqlite
      .prepare(`SELECT seller,connection_revision AS revision,inventory_count,listings_count,inventory_report
      FROM inventory_source_runs WHERE id=? AND state='COMPLETE'`)
      .get(run!)
    expect(current).toMatchObject({
      seller: 'REMOTESELLER',
      revision: remoteU4Revision,
      inventory_count: 1,
      listings_count: 1,
      inventory_report: 'AMAZON-inventory',
    })
    const stock = await readPartnerInventory(
      f.DB,
      { seller: 'REMOTESELLER', amazon_revision: remoteU4Revision },
      'U4-JIT',
    )
    expect(stock).toMatchObject({
      item: { sku: 'U4-JIT', sellable: 3, fnsku: 'X000000004', listing_status: 'active' },
    })
    expect(
      f.sqlite
        .prepare(
          "SELECT sku FROM inventory_source_qualifications WHERE seller='REMOTESELLER' AND ordered_generation IS NOT NULL",
        )
        .all(),
    ).toEqual([{ sku: 'U4-JIT' }])
    expect(
      f.sqlite.prepare("SELECT COUNT(*) AS n FROM inventory_source_current WHERE seller='SELLER'").get(),
    ).toMatchObject({ n: 0 })
    expect(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM inventory_automatic_generations').get(),
    ).toMatchObject({ n: 0 })
    expect(f.client.create).not.toHaveBeenCalled()
  } finally {
    f.sqlite.close()
  }
})

it('defaults disabled and preserves first activation when interval or enablement changes', async () => {
  const f = fixture()
  expect(await inventorySourceSettings(f.DB)).toEqual({
    enabled: false,
    mode: 'READ_ONLY',
    intervalMinutes: 60,
    activatedAt: null,
  })
  expect(await launchInventoryPatrol(f.env, now)).toBeNull()
  await expect(configureInventorySource(f.DB, 'operator', { enabled: true })).rejects.toThrow()
  await expect(
    configureInventorySource(f.DB, 'admin', { enabled: true, mode: 'LIVE' }),
  ).rejects.toThrow()
  await configureInventorySource(f.DB, 'admin', { enabled: true }, now)
  await configureInventorySource(f.DB, 'admin', { enabled: false, intervalMinutes: 15 }, now + 1000)
  await configureInventorySource(f.DB, 'admin', { enabled: true, intervalMinutes: 30 }, now + 2000)
  expect((await inventorySourceSettings(f.DB)).activatedAt).toBe(now)
  expect(await launchInventoryPatrol(f.env, now + 3000)).toMatch(/^inventory-patrol-/)
  f.sqlite.close()
})

it('ingests both reports and orders; replay reuses checkpoints without re-fetching or changing current generation', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now - 180000)
  await inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders })
  const result = await inventorySourceCandidates(f.DB, { limit: 1 })
  expect(result.rows[0]).toMatchObject({
    sku: 'A-J1T',
    sellable: 3,
    createdAt: now - 86400000,
    candidateQuantity: 0,
    executionEligible: false,
    inventoryReport: 'inventory',
    hold: 'TARGET_MET',
    candidateEligible: false,
    stockAuthority: 'AMAZON_SP_API',
  })
  const second = await inventorySourceCandidates(f.DB, { after: result.next!, limit: 1 })
  expect(second.rows[0]).toMatchObject({
    sku: 'B-JIT',
    status: 'unknown',
    ordered: true,
    hold: 'LISTING_STATUS_UNKNOWN',
  })
  await inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders })
  expect(f.client.create).toHaveBeenCalledTimes(2)
  expect(f.orders).toHaveBeenCalledTimes(1)
  expect(f.sqlite.prepare("SELECT state FROM inventory_source_runs WHERE id='r'").get()).toMatchObject({
    state: 'COMPLETE',
  })
  f.sqlite.close()
})

it('carries unchanged items and labels across daily runs with zero product writes, and versions only differences', async () => {
  const f = fixture()
  f.sqlite.exec(`CREATE TABLE item_writes(sku TEXT);
    CREATE TRIGGER item_insert AFTER INSERT ON inventory_source_rows BEGIN INSERT INTO item_writes VALUES(NEW.sku); END;
    CREATE TRIGGER item_update AFTER UPDATE ON inventory_source_rows BEGIN INSERT INTO item_writes VALUES(NEW.sku); END;
    CREATE TABLE label_writes(sku TEXT);
    CREATE TRIGGER label_insert AFTER INSERT ON inventory_source_fnskus BEGIN INSERT INTO label_writes VALUES(NEW.sku); END;`)
  let stock = ['A-JIT\t5\tLow-Cost Store\tX000000001', 'B-JIT\t3\tLow-Cost Store\tX000000002']
  let listings = ['A-JIT\tActive\t', 'B-JIT\tActive\t']
  f.orders.mockImplementation(async () => ({ orders: [], nextToken: null }))
  f.client.download = async (kind, _bucket, key) => {
    f.objects.set(
      key,
      kind === 'inventory'
        ? ['sku\tafn-fulfillable-quantity\tstore\tfnsku', ...stock].join('\n')
        : ['seller-sku\tstatus\topen-date', ...listings].join('\n'),
    )
  }
  const daily = async (id: string, day: number) => {
    f.cache.clear()
    await f.store.begin(id, 'SELLER', now + day * 86400000, now, now + day * 86400000 - 180000)
    await inventoryPatrolWorkflow(f.env, id, f.step, { client: f.client, orders: f.orders })
  }
  const visible = (id: string) =>
    f.sqlite
      .prepare(`SELECT r.sku,r.sellable,r.listing_status,f.fnsku FROM inventory_published_rows r
    LEFT JOIN inventory_source_fnskus f ON f.generation=r.physical_generation AND f.sku=r.sku WHERE r.generation=? ORDER BY r.sku`)
      .all(id)
  await daily('day1', 0)
  const first = visible('day1')
  stock.reverse()
  listings.reverse()
  f.sqlite.exec('DELETE FROM item_writes; DELETE FROM label_writes')
  await daily('day2', 1)
  expect(visible('day2')).toEqual(first)
  f.sqlite.exec("UPDATE inventory_source_runs SET connection_revision='rev' WHERE id='day2'")
  expect(
    (await readPartnerInventory(f.DB, { seller: 'SELLER', amazon_revision: 'rev' }, 'A-JIT')).item,
  ).toMatchObject({ sku: 'A-JIT', sellable: 5, fnsku: 'X000000001' })
  f.sqlite.exec("UPDATE inventory_source_runs SET connection_revision=NULL WHERE id='day2'")
  expect(f.sqlite.prepare('SELECT * FROM item_writes').all()).toEqual([])
  expect(f.sqlite.prepare('SELECT * FROM label_writes').all()).toEqual([])
  stock = ['A-JIT\t4\tLow-Cost Store\tX000000001', 'C-J1T\t1\tLow-Cost Store\tX000000003']
  listings = ['A-JIT\tActive\t', 'C-J1T\tClosed\t']
  await daily('day3', 2)
  expect(f.sqlite.prepare('SELECT sku FROM item_writes ORDER BY sku').all()).toEqual([
    { sku: 'A-JIT' },
    { sku: 'B-JIT' },
    { sku: 'C-J1T' },
  ])
  expect(visible('day2')).toEqual(first)
  expect(visible('day1')).toEqual([])
  const changed = visible('day3')
  expect(changed).toEqual([
    { sku: 'A-JIT', sellable: 4, listing_status: 'active', fnsku: 'X000000001' },
    { sku: 'C-J1T', sellable: 1, listing_status: 'closed', fnsku: 'X000000003' },
  ])
  // Abort after reports are reconciled, before the atomic publish. Old readers stay on day3.
  stock = ['A-JIT\t99\tLow-Cost Store\tX000000001']
  const before = f.step.do.bind(f.step)
  f.step.do = ((name: string, ...args: unknown[]) => {
    if (name === 'source-publish') throw Error('injected crash')
    return (before as (...a: unknown[]) => unknown)(name, ...args)
  }) as typeof f.step.do
  await expect(daily('failed', 3)).rejects.toThrow('SOURCE_SYNC_FAILED')
  expect(visible('day3')).toEqual(changed)
  f.step.do = before
  stock = []
  listings = []
  await daily('empty', 4)
  expect(visible('empty')).toEqual([])
  expect(visible('day3')).toEqual(changed)
  stock = ['A-JIT\t0\tLow-Cost Store\tX000000009']
  await daily('returned', 5)
  expect(visible('returned')).toEqual([
    { sku: 'A-JIT', sellable: 0, listing_status: 'unknown', fnsku: 'X000000009' },
  ])
  expect((await inventorySourceCandidates(f.DB)).rows[0]).toMatchObject({
    sku: 'A-JIT',
    sellable: 0,
    generation: 'returned',
  })
  f.sqlite.close()
})

it('materializes both reports once per SKU, including one-sided SKUs and FNSKU labels', async () => {
  const f = fixture()
  f.sqlite.exec(`CREATE TABLE report_updates(sku TEXT);
    CREATE TRIGGER report_update AFTER UPDATE OF sellable,listing_status ON inventory_source_rows
    BEGIN INSERT INTO report_updates VALUES(NEW.sku); END;`)
  f.client.download = async (kind, _bucket, key) => {
    f.objects.set(
      key,
      kind === 'inventory'
        ? 'sku\tafn-fulfillable-quantity\tstore\tfnsku\nB-JIT\t0\tLow-Cost Store\t\nA-J1T\t4\tLow-Cost Store\tX000000001\n'
        : 'seller-sku\tstatus\topen-date\nC-JIT\tClosed\t\nA-J1T\tActive\t2026-11-15T10:00:00Z\n',
    )
  }
  await f.store.begin('merged', 'SELLER', now, now, now - 180000)
  await inventoryPatrolWorkflow(f.env, 'merged', f.step, { client: f.client, orders: f.orders })
  expect(f.sqlite.prepare('SELECT sku FROM report_updates').all()).toEqual([])
  expect(
    f.sqlite
      .prepare(`SELECT sku,sellable,listing_status,ordered,new_listing,
    inventory_chunk IS NOT NULL AS inventory,listings_chunk IS NOT NULL AS listing
    FROM inventory_source_rows ORDER BY sku`)
      .all(),
  ).toEqual([
    {
      sku: 'A-J1T',
      sellable: 4,
      listing_status: 'active',
      ordered: null,
      new_listing: 1,
      inventory: 1,
      listing: 1,
    },
    {
      sku: 'B-JIT',
      sellable: 0,
      listing_status: 'unknown',
      ordered: 1,
      new_listing: 0,
      inventory: 1,
      listing: 0,
    },
    {
      sku: 'C-JIT',
      sellable: null,
      listing_status: 'closed',
      ordered: null,
      new_listing: 0,
      inventory: 0,
      listing: 1,
    },
  ])
  expect(f.sqlite.prepare('SELECT sku,fnsku FROM inventory_source_fnskus').all()).toEqual([
    { sku: 'A-J1T', fnsku: 'X000000001' },
  ])
  f.sqlite.close()
})

it('replays joined batches without writes and only updates changed order evidence', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now)
  f.sqlite.exec(`INSERT INTO inventory_source_qualifications VALUES ('SELLER','R0-JIT','older',NULL);
    CREATE TABLE mutations(sku TEXT);
    CREATE TRIGGER row_update AFTER UPDATE ON inventory_source_rows BEGIN INSERT INTO mutations VALUES(NEW.sku); END;
    CREATE TRIGGER row_insert AFTER INSERT ON inventory_source_rows BEGIN INSERT INTO mutations VALUES(NEW.sku); END;`)
  const rows = Array.from({ length: 500 }, (_, n) => ({ sku: 'R' + n + '-JIT', sellable: 3 }))
  f.objects.set('inventory/chunk-0.json', JSON.stringify(rows))
  f.objects.set('inventory/chunk-1.json', JSON.stringify([{ sku: 'tail-JIT', sellable: 0 }]))
  f.objects.set(
    'listings/chunk-3.json',
    JSON.stringify([{ sku: 'R0-JIT', status: 'active', createdAt: now }]),
  )
  const pages = [
    { key: 'inventory', kind: 'inventory' as const, index: 0 },
    { key: 'inventory', kind: 'inventory' as const, index: 1 },
    { key: 'listings', kind: 'listings' as const, index: 3 },
  ]
  // Simulate an eviction after the first D1 batch committed, before the Workflow checkpoint.
  const stage = vi.spyOn(f.store, 'stageMerged')
  const real = SourceStore.prototype.stageMerged.bind(f.store)
  stage.mockImplementationOnce(real).mockRejectedValueOnce(new Error('evicted'))
  await expect(stageSourceShard(f.env.ARCHIVE, f.store, 'r', pages)).rejects.toThrow('evicted')
  stage.mockRestore()
  f.sqlite.exec('DELETE FROM mutations')
  await stageSourceShard(f.env.ARCHIVE, f.store, 'r', pages)
  await stageSourceShard(f.env.ARCHIVE, f.store, 'r', pages)
  expect(f.sqlite.prepare('SELECT * FROM mutations').all()).toEqual([{ sku: 'tail-JIT' }])
  expect(
    f.sqlite
      .prepare(
        "SELECT ordered,new_listing,inventory_chunk,listings_chunk FROM inventory_source_rows WHERE sku='R0-JIT'",
      )
      .get(),
  ).toEqual({ ordered: 1, new_listing: 1, inventory_chunk: 0, listings_chunk: 3 })
  await f.store.ordered('r', ['R0-JIT'], 'page-1')
  await f.store.ordered('r', ['R0-JIT'], 'page-1')
  await f.store.ordered('r', ['R0-JIT'], 'page-2')
  expect(f.sqlite.prepare("SELECT count(*) n FROM mutations WHERE sku='R0-JIT'").get()).toEqual({ n: 2 })
  f.objects.set('inventory/chunk-1.json', JSON.stringify([rows[0]]))
  await expect(stageSourceShard(f.env.ARCHIVE, f.store, 'r', pages)).rejects.toThrow(
    'SOURCE_REPORT_COUNT_MISMATCH',
  )
  f.sqlite.close()
})

it('finishes a pre-upgrade Workflow using its original report checkpoints', async () => {
  const f = fixture()
  await f.store.begin('legacy', 'SELLER', now, now, now)
  const cached = f.sqlite.prepare("SELECT * FROM inventory_source_runs WHERE id='legacy'").get()
  f.cache.set('inventory-source-start', { ...cached, connection: null })
  await inventoryPatrolWorkflow(f.env, 'legacy', f.step, { client: f.client, orders: f.orders })
  expect(f.cache.has('source-stage-inventory-0')).toBe(true)
  expect(f.cache.has('source-stage-listings-0')).toBe(true)
  expect(
    JSON.parse(f.objects.get('inventory-source/legacy/inventory/manifest.json')!).shards,
  ).toBeUndefined()
  expect((await inventorySourceCandidates(f.DB)).generation).toBe('legacy')
  f.sqlite.close()
})

it('handles multi-page order evidence without rewriting unchanged stock and isolates credential revisions', async () => {
  const f = fixture()
  let page = 0
  f.orders.mockImplementation(async () => ({
    orders: [
      { id: 'order', createdTime: '2026-11-16T09:00:00Z', items: [{ id: 'i', sku: 'B-JIT', units: 1 }] },
    ],
    nextToken: ++page < 12 ? 'token-' + page : null,
  }))
  const sync = async (id: string, day: number) => {
    f.cache.clear()
    page = 0
    await f.store.begin(id, 'SELLER', now + day * 86400000, now, now + day * 86400000)
    await inventoryPatrolWorkflow(f.env, id, f.step, { client: f.client, orders: f.orders })
  }
  await sync('first', 0)
  expect([...f.cache.keys()].some((key) => key.startsWith('catalog-sort-'))).toBe(true)
  await sync('next', 1)
  expect(
    f.sqlite.prepare("SELECT count(*) n FROM inventory_source_rows WHERE generation='next'").get(),
  ).toEqual({ n: 0 })
  expect(
    f.sqlite
      .prepare("SELECT ordered FROM inventory_catalog_items WHERE generation='next' AND sku='B-JIT'")
      .get(),
  ).toEqual({ ordered: 1 })
  f.orders.mockImplementation(async () => ({ orders: [], nextToken: null }))
  await sync('no-recent-orders', 2)
  expect(
    f.sqlite
      .prepare("SELECT count(*) n FROM inventory_source_rows WHERE generation='no-recent-orders'")
      .get(),
  ).toEqual({ n: 0 })
  expect(
    f.sqlite
      .prepare(
        "SELECT ordered FROM inventory_catalog_items WHERE generation='no-recent-orders' AND sku='B-JIT'",
      )
      .get(),
  ).toEqual({ ordered: 1 })
  f.sqlite.exec(
    "UPDATE inventory_source_runs SET connection_revision='old-credentials' WHERE id='no-recent-orders'",
  )
  await sync('new-credentials', 3)
  expect(
    f.sqlite
      .prepare(
        "SELECT DISTINCT physical_generation FROM inventory_catalog_items WHERE generation='new-credentials'",
      )
      .all(),
  ).toEqual([{ physical_generation: 'new-credentials' }])
  f.sqlite.close()
})

it('keeps oversized shards on bounded per-page ingestion and retains both sources', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now)
  await inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders })
  const parts = (['inventory', 'listings'] as const).map((kind) => {
    const key = 'inventory-source/r/' + kind
    return { kind, key, sourceAt: null, manifest: JSON.parse(f.objects.get(key + '/manifest.json')!) }
  })
  const shard = parts[0].manifest.shards.findIndex((s: { pages: number[] }) => s.pages.length)
  parts[0].manifest.shards[shard].chars = 3 * 1024 * 1024
  const plan = sourceShardPlans(parts)[shard]
  expect(plan.join).toBe(false)
  expect(plan.pages.map((p) => p.kind)).toEqual(['inventory', 'listings'])
  f.sqlite.close()
})

it('pages across the J1T/JIT boundary and uses indexed SKU seeks after a cursor', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now)
  await inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders })
  f.sqlite.exec(`INSERT INTO inventory_source_rows(generation,sku,channel)
    VALUES ('r','A-JIT','JIT'),('r','Z-J1T','J1T'),('r','Z-JIT','JIT');
    UPDATE inventory_source_rows SET catalog_scope='r',catalog_seq=(SELECT seq FROM inventory_catalog_runs WHERE generation='r')
    WHERE generation='r' AND catalog_seq IS NULL`)
  const first = await inventorySourceCandidates(f.DB, { limit: 2 })
  const second = await inventorySourceCandidates(f.DB, { limit: 2, after: first.next })
  const third = await inventorySourceCandidates(f.DB, { limit: 2, after: second.next })
  expect([...first.rows, ...second.rows, ...third.rows].map((r) => r.sku)).toEqual([
    'A-J1T',
    'Z-J1T',
    'A-JIT',
    'B-JIT',
    'Z-JIT',
  ])
  expect(third.next).toBeNull()
  const mixed = await inventorySourceCandidates(f.DB, { limit: 3, after: { channel: 'J1T', sku: 'B' } })
  expect(mixed.rows.map((r) => r.sku)).toEqual(['Z-J1T', 'A-JIT', 'B-JIT'])
  for (const [channel, index] of [
    ['J1T', 'inventory_source_rows_j1t'],
    ['JIT', 'sqlite_autoindex_inventory_source_rows_1'],
  ]) {
    const plan = f.sqlite
      .prepare(`EXPLAIN QUERY PLAN SELECT sku FROM inventory_source_rows
      WHERE generation=? AND channel='${channel}' AND sku>? ORDER BY sku LIMIT 10`)
      .all('r', 'A')
    expect(plan.map((p) => p.detail).join(' ')).toContain(index)
  }
  f.sqlite.close()
})

it('previews completed historical orders at target five, ahead of new-only target two', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now - 180000)
  await inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders })
  f.sqlite
    .prepare(
      "INSERT INTO inventory_order_history_runs(id,seller,window_from,window_through,state,created_at) VALUES('history','SELLER',?,?,'RUNNING',?)",
    )
    .run(now - 86400000, now, now)
  f.sqlite
    .prepare("INSERT INTO inventory_order_history_qualifications VALUES('SELLER','A-J1T','history',?)")
    .run(now)
  expect((await inventorySourceCandidates(f.DB, { limit: 1 })).rows[0].candidateQuantity).toBe(0)
  f.sqlite.prepare("UPDATE inventory_order_history_runs SET state='COMPLETE'").run()
  expect((await inventorySourceCandidates(f.DB, { limit: 1 })).rows[0]).toMatchObject({
    ordered: true,
    candidateQuantity: 2,
  })
  f.sqlite.close()
})

it.each(['FATAL', 'IN_PROGRESS'])(
  'recovers a failed listings report without recreating inventory (%s)',
  async (status) => {
    const f = fixture()
    await f.store.begin('r', 'SELLER', now, now, now - 180000)
    let listings = 0
    f.client.create = vi.fn(async (kind) => (kind === 'listings' && ++listings === 1 ? 'bad' : kind))
    f.client.poll = vi.fn(async (id) =>
      id === 'bad'
        ? { status, documentId: null, sourceAt: null }
        : { status: 'DONE', documentId: id, sourceAt: '2026-11-16T09:59:00Z' },
    )
    for (let replay = 0; replay < 2; replay++)
      await inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders })
    expect(f.client.create).toHaveBeenCalledTimes(3)
    expect(f.sqlite.prepare('SELECT state FROM inventory_source_runs').get()).toEqual({
      state: 'COMPLETE',
    })
    f.sqlite.close()
  },
)

it.each(['FATAL', 'CANCELLED'])('never publishes %s reports', async (status) => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now - 180000)
  f.client.poll = vi.fn(async () => ({ status, documentId: null, sourceAt: null }))
  await expect(
    inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders }),
  ).rejects.toThrow(/SOURCE_/)
  expect(f.sqlite.prepare('SELECT * FROM inventory_source_current').all()).toHaveLength(0)
  expect(
    f.sqlite.prepare("SELECT state,error FROM inventory_source_runs WHERE id='r'").get(),
  ).toMatchObject({ state: 'FAILED', error: 'SOURCE_REPORT_TERMINAL_FAILURE' })
  f.sqlite.close()
})

it('rejects repeated order pagination and never promotes staged positive evidence', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now - 180000)
  f.orders.mockImplementation(async () => ({ orders: [], nextToken: 'same-token' }))
  await expect(
    inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders }),
  ).rejects.toThrow(/SOURCE_/)
  expect(f.orders).toHaveBeenCalledTimes(2)
  expect(f.sqlite.prepare('SELECT * FROM inventory_source_current').all()).toHaveLength(0)
  expect(f.sqlite.prepare('SELECT * FROM inventory_source_qualifications').all()).toHaveLength(0)
  f.sqlite.close()
})

it('a malformed second report leaves the last published snapshot visible', async () => {
  const f = fixture()
  await f.store.begin('good', 'SELLER', now, now, now - 180000)
  await inventoryPatrolWorkflow(f.env, 'good', f.step, { client: f.client, orders: f.orders })
  f.cache.clear()
  await f.store.begin('bad', 'SELLER', now + 3600000, now, now + 3400000)
  const download = f.client.download
  f.client.download = vi.fn(async (id, bucket, key) => {
    await download(id, bucket, key)
    if (id === 'listings') f.objects.set(key, 'seller-sku\tstatus\topen-date\nA-J1T\tActive\t\nB-JIT')
  })
  await expect(
    inventoryPatrolWorkflow(f.env, 'bad', f.step, { client: f.client, orders: f.orders }),
  ).rejects.toThrow(/SOURCE_/)
  expect((await inventorySourceCandidates(f.DB)).generation).toBe('good')
  expect(
    f.sqlite.prepare("SELECT count(*) AS n FROM inventory_source_rows WHERE generation='bad'").get(),
  ).toEqual({ n: 0 })
  expect(f.sqlite.prepare("SELECT state FROM inventory_source_runs WHERE id='bad'").get()).toMatchObject(
    { state: 'FAILED' },
  )
  f.sqlite.close()
})

it('bounded polling fails closed after the report never finishes', async () => {
  const f = fixture()
  await f.store.begin('r', 'SELLER', now, now, now - 180000)
  f.client.poll = vi.fn(async () => ({ status: 'IN_PROGRESS', documentId: null, sourceAt: null }))
  await expect(
    inventoryPatrolWorkflow(f.env, 'r', f.step, { client: f.client, orders: f.orders }),
  ).rejects.toThrow(/SOURCE_/)
  expect(f.client.poll).toHaveBeenCalledTimes(360)
  expect(f.sqlite.prepare('SELECT * FROM inventory_source_current').all()).toHaveLength(0)
  f.sqlite.close()
})
