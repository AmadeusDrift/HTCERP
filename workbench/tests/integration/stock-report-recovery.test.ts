import type { WorkflowStep } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, it } from 'vitest'
import {
  recoverStockReport,
  stockReportReady,
} from '../../packages/inventory-sync/stock-report-recovery'
import { resumeStockWindow } from '../../packages/inventory-sync/stock-window'

const seller = 'u2',
  revision = 'r',
  generation = 'g',
  market = 'US'
const start = Date.parse('2026-11-26T00:00:00Z'),
  reportAt = start + 4 * 86400000,
  end = reportAt + 3600000
const header = 'sku\tstore\tcondition\tafn-fulfillable-quantity\n'
const line = (s: string, q: number) => s + '\tLow-Cost Store\tNew\t' + q + '\r\n'
function fixture(raw = header + line('first-JIT', 0) + line('第二-JIT', 2) + 'other\tMAIN\tNew\t5\n') {
  const sql = new DatabaseSync(':memory:')
  sql.exec(`CREATE TABLE inventory_delta_cursors(seller,revision,lane,lease_id,lease_until,watermark,last_success_at,tracked_rows,page_generation,page_through,page_token,page_count);
    CREATE TABLE inventory_source_current(seller,generation); CREATE TABLE inventory_source_runs(id,seller,connection_revision,state);
    CREATE TABLE inventory_automatic_settings(singleton,enabled,new_listings_enabled DEFAULT 0,rolling_sales_enabled DEFAULT 0);CREATE TABLE inventory_delta_settings(singleton,enabled);
    CREATE TABLE u2_inventory_refresh_runs(id,seller,revision,report_id,report_created_at,state);
    CREATE TABLE inventory_replenishment_demands(inventory_key TEXT PRIMARY KEY,observation_json,observed_at);
    CREATE TABLE inventory_automatic_candidates(generation,inventory_key);CREATE TABLE inventory_source_qualifications(seller,sku,ordered_generation,new_generation);
CREATE TABLE inventory_high_sales_skus(seller,sku); CREATE TABLE inventory_order_history_qualifications(seller,sku);
CREATE TABLE inventory_replenishment_eligibility(sku_key,ordered_scan_id);
CREATE TABLE inventory_source_rows(generation,sku,ordered,new_listing,catalog_scope,catalog_seq);
CREATE TABLE inventory_catalog_runs(generation,scope,seq);CREATE TABLE performance_order_lines(seller,connection_revision,sku);
CREATE TABLE inventory_rolling_sales_cache(seller,connection_revision,targets_json);
    INSERT INTO inventory_high_sales_skus VALUES('u2','first-JIT'); INSERT INTO inventory_source_qualifications VALUES('u2','第二-JIT','g',NULL); INSERT INTO inventory_source_current VALUES('u2','g'); INSERT INTO inventory_source_runs VALUES('g','u2','r','COMPLETE');
    INSERT INTO inventory_automatic_settings(singleton,enabled) VALUES(1,1);INSERT INTO inventory_delta_settings VALUES(1,1);`)
  sql.exec(readFileSync('migrations/0091_inventory_stock_report_recovery.sql', 'utf8'))
  sql
    .prepare(
      "INSERT INTO inventory_delta_cursors VALUES('u2','r','stock','owner',0,?,0,0,'g',1,'expired',999)",
    )
    .run(start)
  sql
    .prepare(
      "INSERT INTO u2_inventory_refresh_runs VALUES('u2-inventory-refresh-fixture','u2','r','report',?,'complete')",
    )
    .run(new Date(reportAt).toISOString())
  const prep = (q: string, args: SQLInputValue[] = []) => ({
    bind: (...v: SQLInputValue[]) => prep(q, v),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => ({ meta: sql.prepare(q).run(...args) }),
  })
  const bytes = new TextEncoder().encode(raw)
  let etag = 'original'
  const db = { prepare: prep } as unknown as D1Database
  const bucket = {
    head: async () => ({ size: bytes.length, etag }),
    get: async (_k: string, opts?: R2GetOptions) => {
      if ((opts?.onlyIf as R2Conditional)?.etagMatches !== etag) return { etag }
      const range = opts?.range as { offset: number; length: number } | undefined
      const slice = range ? bytes.slice(range.offset, range.offset + range.length) : bytes
      return {
        etag,
        size: bytes.length,
        body: new Response(slice).body,
        arrayBuffer: async () => slice.buffer,
      }
    },
  } as unknown as R2Bucket
  const step = {
    do: (_n: string, _o: unknown, fn: () => Promise<unknown>) => fn(),
  } as WorkflowStep
  const input = {
    seller,
    revision,
    generation,
    owner: 'owner',
    market,
    watermark: start,
    end,
    maxTarget: 20,
  }
  const run = (
    apply: (r: { sku: string; sellable: number }[], at: number) => Promise<number>,
    size = 1024,
  ) =>
    recoverStockReport(
      db,
      bucket,
      step,
      input,
      (s) => s.includes('JIT'),
      apply,
      async () => {},
      size,
    )
  return {
    sql,
    run,
    input,
    db,
    bucket,
    step,
    rotate: () => {
      etag = 'changed'
    },
    state: () => sql.prepare('SELECT watermark,page_token FROM inventory_delta_cursors').get(),
  }
}
it('hands a long live scan to an eligible completed archive without advancing its watermark or losing its token', async () => {
  const f = fixture()
  try {
    const ready = () => stockReportReady(f.db, f.bucket, seller, revision, start, end)
    expect(await ready()).toBe(true)
    expect(await stockReportReady(f.db, f.bucket, seller, 'other', start, end)).toBe(false)
    expect(await stockReportReady(f.db, f.bucket, seller, revision, start, reportAt - 1)).toBe(false)
    f.sql.exec("UPDATE u2_inventory_refresh_runs SET state='running'")
    expect(await ready()).toBe(false)
    f.sql.exec("UPDATE inventory_delta_cursors SET page_count=99,page_through=1,page_token='page100'")
    let fetched = 0
    await resumeStockWindow(
      f.db,
      f.step,
      seller,
      revision,
      generation,
      'owner',
      start - 300000,
      end,
      async (_, token) => {
        expect(token).toBe('page100')
        fetched++
        f.sql.exec("UPDATE u2_inventory_refresh_runs SET state='complete'")
        return { rows: [], nextToken: 'page101' }
      },
      async () => ({ matches: 0, added: 0 }),
      ready,
    )
    expect(fetched).toBe(1)
    expect(f.state()).toEqual({ watermark: start, page_token: 'page101' })
    expect(f.sql.prepare('SELECT lease_until FROM inventory_delta_cursors').get()?.lease_until).toBe(0)
    await f.run(async () => 0)
    expect(f.state()).toEqual({ watermark: reportAt, page_token: null })
  } finally {
    f.sql.close()
  }
})

it('waits for a newer pending report only after a lost token, with a bounded fallback', async () => {
  const f = fixture()
  const t = f.input.end
  f.input.watermark = t - 5 * 3600_000
  f.sql.exec('ALTER TABLE u2_inventory_refresh_runs ADD COLUMN upstream_requested_at INTEGER')
  f.sql
    .prepare("UPDATE u2_inventory_refresh_runs SET state='running',upstream_requested_at=?")
    .run(t - 5 * 60_000)
  f.sql
    .prepare(
      'UPDATE inventory_delta_cursors SET watermark=?,page_through=?,page_count=0,page_token=NULL,lease_until=99',
    )
    .run(f.input.watermark, t - 75 * 60_000)
  const apply = async () => {
    throw Error('unexpected publish')
  }
  expect(await f.run(apply)).toMatchObject({ waitingForReport: true })
  expect(f.state()?.watermark).toBe(f.input.watermark)
  expect(f.sql.prepare('SELECT lease_until FROM inventory_delta_cursors').get()?.lease_until).toBe(0)
  f.sql.exec("UPDATE inventory_delta_cursors SET page_token='valid',page_count=1")
  expect(await f.run(apply)).toBeNull()
  f.sql.exec(
    "UPDATE inventory_delta_cursors SET page_token=NULL,page_count=0; UPDATE u2_inventory_refresh_runs SET state='failed'",
  )
  expect(await f.run(apply)).toBeNull()
  f.sql.exec("UPDATE u2_inventory_refresh_runs SET state='running'")
  f.input.end += 2 * 3600_000
  expect(await f.run(apply)).toBeNull()
  f.sql.close()
})
it('holds the old watermark on interruption, resumes immutable byte ranges and clears the Amazon token only on completion', async () => {
  const f = fixture(),
    applied: string[] = []
  let calls = 0
  await expect(
    f.run(async (rows) => {
      if (++calls === 2) throw Error('interrupted')
      applied.push(...rows.map((r) => r.sku))
      return 0
    }, 45),
  ).rejects.toThrow('interrupted')
  expect(f.state()).toEqual({ watermark: start, page_token: 'expired' })
  const progress = f.sql.prepare('SELECT next_offset FROM inventory_stock_report_recovery').get()
  expect(Number(progress?.next_offset)).toBeGreaterThan(0)
  await f.run(async (rows, at) => {
    expect(at).toBe(reportAt)
    applied.push(...rows.map((r) => r.sku))
    return 0
  }, 45)
  expect(applied).toEqual(['first-JIT', '第二-JIT'])
  expect(f.state()).toEqual({ watermark: reportAt, page_token: null })
})
it('rejects duplicates, malformed or empty coverage before applying any row', async () => {
  for (const data of [
    header + line('a-JIT', 1) + line('a-JIT', 2),
    header,
    header + 'a-JIT\tLow-Cost Store\tNew\tabc',
  ]) {
    const f = fixture(data)
    await expect(
      f.run(async () => {
        throw Error('unexpected apply')
      }),
    ).rejects.toThrow(/STOCK_REPORT_/)
    expect(f.state()?.watermark).toBe(start)
  }
})
it('does not promote replaced objects, disconnected generations or newer live inventory', async () => {
  const f = fixture()
  f.sql
    .prepare('INSERT INTO inventory_replenishment_demands VALUES(?,?,?)')
    .run(
      JSON.stringify([seller, market, 'A1C5', 'Default', 'GOOD', 'first-JIT']),
      JSON.stringify({ sellable: 9 }),
      end,
    )
  const seen: string[] = []
  await f.run(async (rows) => {
    seen.push(...rows.map((r) => r.sku))
    f.sql.exec("UPDATE inventory_source_current SET generation='other'")
    return 0
  })
  expect(seen).toEqual(['第二-JIT'])
  expect(f.state()?.watermark).toBe(start)
  const replaced = fixture()
  await expect(
    replaced.run(async () => {
      throw Error('pause')
    }),
  ).rejects.toThrow('pause')
  replaced.rotate()
  await expect(replaced.run(async () => 0)).rejects.toThrow(/STOCK_REPORT_/)
  expect(replaced.state()?.watermark).toBe(start)
})

it('forwards every source of eligibility and leaves ineligible, identical and high-stock rows out', async () => {
  const names = [
    'order',
    'regular',
    'new',
    'catalog',
    'legacy',
    'known',
    'evidence',
    'historic',
    'cached',
    'sales',
    'absent',
    'same',
    'plenty',
  ]
  const f = fixture(header + names.map((n) => line(n + '-JIT', n === 'plenty' ? 25 : 1)).join(''))
  f.sql.exec(`UPDATE inventory_automatic_settings SET rolling_sales_enabled=1,new_listings_enabled=1;
 INSERT INTO inventory_source_qualifications VALUES('u2','order-JIT','g',NULL),('u2','new-JIT',NULL,'g');
 INSERT INTO inventory_high_sales_skus VALUES('u2','regular-JIT');
 INSERT INTO inventory_catalog_runs VALUES('g','scope',2); INSERT INTO inventory_source_rows VALUES('old','catalog-JIT',1,0,'scope',1),('g','legacy-JIT',0,1,NULL,NULL);
 INSERT INTO inventory_order_history_qualifications VALUES('u2','historic-JIT');
 INSERT INTO inventory_rolling_sales_cache VALUES('u2','r','{"cached-JIT":10}'); INSERT INTO performance_order_lines VALUES('u2','r','sales-JIT');`)
  f.sql
    .prepare('INSERT INTO inventory_replenishment_eligibility VALUES(?,?)')
    .run(JSON.stringify([seller, market, 'A1C5', 'evidence-JIT']), 'observed')
  for (const [name, qty] of [
    ['known', 5],
    ['same', 1],
  ]) {
    const k = JSON.stringify([seller, market, 'A1C5', 'Default', 'GOOD', name + '-JIT'])
    f.sql
      .prepare('INSERT INTO inventory_replenishment_demands VALUES(?,?,?)')
      .run(k, JSON.stringify({ sellable: qty }), start)
    f.sql.prepare('INSERT INTO inventory_automatic_candidates VALUES(?,?)').run('g', k)
  }
  const actual: string[] = []
  await f.run(async (rows) => {
    actual.push(...rows.map((r) => r.sku))
    return 0
  })
  expect(actual.sort()).toEqual(
    names
      .slice(0, 10)
      .map((n) => n + '-JIT')
      .sort(),
  )
  expect(f.state()?.watermark).toBe(reportAt)
})
