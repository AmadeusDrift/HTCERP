import { readFileSync } from 'node:fs'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { expect, it } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import {
  pruneCatalog,
  publishCatalog,
  reconcileCatalogPage,
  startCatalog,
} from '../../packages/inventory-sync/catalog'
import type { CatalogItem } from '../../packages/inventory-sync/catalog-input'
import { SourceStore, sourceReportCoverage } from '../../packages/inventory-sync/source'

it('writes zero SKU and label rows for 10,000 unchanged items in the D1 runtime', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      compatibilityDate: '2026-10-01',
      script: 'export default {fetch(){return new Response("ok")}}',
      d1Databases: { DB: 'catalog-db' },
    }),
  )
  try {
    const db = await mf.getD1Database('DB')
    for (const file of [
      '0042_inventory_source.sql',
      '0056_partner_inventory_fnskus.sql',
      '0064_inventory_source_priority.sql',
      '0065_inventory_item_versions.sql',
    ]) {
      for (const sql of unstable_splitSqlQuery(readFileSync('migrations/' + file, 'utf8')))
        await db.prepare(sql).run()
    }
    const sku = (i: number) => 'ITEM-' + String(i).padStart(6, '0') + '-JIT'
    const rows: CatalogItem[] = Array.from({ length: 10_000 }, (_, i) => ({
      sku: sku(i),
      sellable: 5,
      inventoryChunk: 0,
      listingsChunk: 0,
      status: 'active',
      statusRaw: 'Active',
      fnsku: 'X' + String(i).padStart(9, '0'),
    }))
    const counts: { sku: number; labels: number; total: number }[] = []
    let meter = { sku: 0, labels: 0, total: 0 }
    const record = (sql: string, w: number) => {
      meter.total += w
      if (/^INSERT INTO inventory_source_rows/i.test(sql)) meter.sku += w
      if (/^INSERT OR IGNORE INTO inventory_source_fnskus/i.test(sql)) meter.labels += w
    }
    function wrap(sql: string, raw: ReturnType<typeof db.prepare>) {
      return {
        raw,
        sql,
        bind: (...v: unknown[]) => wrap(sql, raw.bind(...v)),
        first: () => raw.first(),
        all: () => raw.all(),
        run: async () => {
          const r = await raw.run()
          record(sql, r.meta.rows_written)
          return r
        },
      }
    }
    const observed = {
      prepare: (sql: string) => wrap(sql, db.prepare(sql)),
      batch: async (ss: ReturnType<typeof wrap>[]) => {
        const out = await db.batch(ss.map((s) => s.raw))
        out.forEach((r, i) => {
          record(ss[i].sql, r.meta.rows_written)
        })
        return out
      },
    } as unknown as D1Database
    const store = new SourceStore(observed)
    const sync = async (id: string, day: number, items: CatalogItem[]) => {
      meter = { sku: 0, labels: 0, total: 0 }
      const at = 1_800_000_000_000 + day * 86400000
      await store.begin(id, 'SELLER', at, at - 7 * 86400000, at)
      const run = await startCatalog(observed, id)
      let cursor: string | null = null,
        inventory = 0
      for (let i = 0; i <= Math.ceil(items.length / 500) * 500; i += 500) {
        const page = items.slice(i, i + 500)
        for (;;) {
          const step = await reconcileCatalogPage(store, id, run, 0, cursor, page, at - 180000, at)
          cursor = step.after
          inventory += step.inventory
          if (step.done) break
        }
      }
      expect(inventory).toBe(items.length)
      const part = {
        report: 'sample',
        rows: items.length,
        sourceAt: null,
        coverage: sourceReportCoverage(),
      }
      await publishCatalog(observed, id, run, part, part, 1)
      await pruneCatalog(observed, id)
      counts.push({ ...meter })
    }
    await sync('one', 1, rows)
    await sync('two', 2, rows)
    expect(counts[0].sku).toBeGreaterThanOrEqual(rows.length)
    expect(counts[1]).toMatchObject({ sku: 0, labels: 0 })
    expect(counts[1].total).toBeLessThan(20)
    const changed = rows.slice(1)
    changed[1] = { ...changed[1], sellable: 4 }
    changed[2] = { ...changed[2], fnsku: 'X999999999' }
    changed.push({ ...rows[0], sku: sku(10_000) })
    await sync('three', 3, changed)
    expect(counts[2].sku).toBeLessThan(30)
    const three = await db
      .prepare("SELECT count(*) n FROM inventory_source_rows WHERE generation='three'")
      .first<{ n: number }>()
    expect(three?.n).toBe(4)
    const unchanged = await db
      .prepare(
        "SELECT count(*) n FROM inventory_published_rows WHERE generation='three' AND physical_generation='one'",
      )
      .first<{ n: number }>()
    expect(unchanged?.n).toBe(9997)
    const prior = await db
      .prepare("SELECT sellable FROM inventory_published_rows WHERE generation='two' AND sku=?")
      .bind(sku(2))
      .first<{ sellable: number }>()
    expect(prior?.sellable).toBe(5)
    console.info('D1 catalog billing rows, 10,000 SKUs', JSON.stringify(counts))
  } finally {
    await mf.dispose()
  }
}, 120_000)
