import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { OrderSorting } from '../../packages/order-sorting/service'
import {
  backfillProductMasterFromLegacy,
  readStructuredProducts,
  reconcileProductMaster,
} from '../../packages/product-data/master-store'
import { productWeightColumn } from '../../packages/product-data/measurements'
import { productAttributeRows, readProductRecords } from '../../packages/product-data/records'
import { investigationFixture } from './assistant-run-fixture'

function wrapD1(db: DatabaseSync): D1Database {
  function prepare(sql: string, values: SQLInputValue[] = []) {
    const statement = db.prepare(sql)
    return {
      bind: (...args: SQLInputValue[]) => prepare(sql, args),
      first: (field?: string) => {
        const row = statement.get(...values)
        return (field ? row?.[field] : row) ?? null
      },
      all: () => ({ results: statement.all(...values) }),
      run: () =>
        statement.columns().length > 0
          ? { results: statement.all(...values), meta: { changes: 0 } }
          : { meta: statement.run(...values) },
    }
  }
  return {
    prepare,
    batch: (statements: ReturnType<typeof prepare>[]) => {
      db.exec('BEGIN')
      try {
        const values = statements.map((s) => s.run())
        db.exec('COMMIT')
        return values
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as D1Database
}

describe('product master data structured tables & compatibility layer', () => {
  it('initializes clean empty database with seed factories and aliases', async () => {
    const { db, env } = investigationFixture()
    try {
      const factories = db
        .prepare('SELECT factory_id, name FROM product_factories ORDER BY factory_id')
        .all()
      expect(factories).toHaveLength(3)

      const aliases = db.prepare('SELECT alias_code, primary_code FROM product_aliases').all()
      expect(aliases.length).toBeGreaterThanOrEqual(10)

      const backfill = await backfillProductMasterFromLegacy(env.DB)
      expect(backfill.synced).toBe(false)
      expect(backfill.revision).toBe(0)

      const report = await reconcileProductMaster(env.DB)
      expect(report.ok).toBe(true)
      expect(report.mismatches).toEqual([])
    } finally {
      db.close()
    }
  })

  it('upgrades an existing pre-0109 database, backfills legacy rows idempotently, and reconciles cleanly', async () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('PRAGMA foreign_keys = ON')
      const files = readdirSync('migrations')
        .filter((f) => f.endsWith('.sql'))
        .sort()
      const pre0109 = files.filter((f) => f < '0109_')
      const migration0109 = files.find((f) => f.startsWith('0109_'))
      expect(migration0109).toBeDefined()

      for (const file of pre0109) {
        db.exec(readFileSync('migrations/' + file, 'utf8'))
      }

      const now = Date.now()
      const legacyRows = [
        // Classic 11-column legacy Excel row with combined material/thickness and spec dimensions
        [
          'HUC-SS',
          '家宇',
          'HUC.TX-BLACK',
          'HUC.TX-BLACK-L-001',
          '纯棉黑T恤',
          '20×30 cm',
          '纯棉 2.5mm',
          18.5,
          'OPP',
          null,
          '主力款',
        ],
        [
          'HUC-SS',
          '家宇',
          'HUC.TX-BLACK',
          'HUC.TX-BLACK-XL-002',
          '纯棉黑T恤 XL',
          null,
          '纯棉',
          '=H2*1.1',
          'OPP',
          null,
          null,
          null,
          null,
          2.5,
          220,
          320,
          null,
          '石狮工厂',
          240,
        ],
        [
          'HUC-GL',
          '凯歌',
          'HUBTX-BLACK',
          'HUBTX-BLACK-L-001',
          '纯棉黑T恤',
          null,
          '纯棉',
          18.5,
          'OPP',
          null,
          null,
          null,
          null,
          2.5,
          200,
          300,
          null,
          '高璐工厂',
          220,
        ],
      ]

      db.prepare(
        "INSERT INTO order_sorting_assets VALUES('a1','attrs.xlsx','attributes','h1','h1',?),('t1','tpl.xlsx','template','h2','h2',?)",
      ).run(now, now)
      db.prepare('INSERT INTO order_sorting_config VALUES(1,7,?,?,?,?)').run(
        JSON.stringify(legacyRows),
        'a1',
        't1',
        now,
      )

      // Apply 0109 upgrade migration on top of populated legacy database
      db.exec(readFileSync('migrations/' + migration0109!, 'utf8'))
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

      const wrapped = wrapD1(db)
      const beforeReport = await reconcileProductMaster(wrapped)
      expect(beforeReport.ok).toBe(false)
      expect(beforeReport.configRevision).toBe(7)
      expect(beforeReport.syncedRevision).toBeNull()

      const firstSync = await backfillProductMasterFromLegacy(wrapped)
      expect(firstSync.synced).toBe(true)
      expect(firstSync.revision).toBe(7)
      expect(firstSync.productCount).toBe(2) // HUC.TX-BLACK + HUBTX-BLACK
      expect(firstSync.skuCount).toBe(3)

      // Second backfill must be a no-op
      const secondSync = await backfillProductMasterFromLegacy(wrapped)
      expect(secondSync.synced).toBe(false)

      const afterReport = await reconcileProductMaster(wrapped)
      expect(afterReport.ok).toBe(true)
      expect(afterReport.mismatches).toEqual([])

      // Verify alias table linked to primary master product
      const aliasRow = db
        .prepare("SELECT product_id FROM product_aliases WHERE alias_code='HUBTX-BLACK'")
        .get() as { product_id: string | null }
      expect(aliasRow.product_id).toBe('prod:HUC.TX-BLACK')

      // Verify structured query filters & label_price_micros / formula preservation
      const allStructured = await readStructuredProducts(wrapped, { productCode: 'HUC.TX-BLACK' })
      expect(allStructured.items).toHaveLength(2)
      expect(allStructured.items[0].labelPriceMicros).toBe(18_500_000)
      expect(allStructured.items[0].material).toBe('纯棉')
      expect(allStructured.items[0].thicknessMm).toBe(2.5)
      expect(allStructured.items[0].lengthMm).toBe(200)
      expect(allStructured.items[0].widthMm).toBe(300)
      expect(allStructured.items[1].labelPriceMicros).toBeNull()
      expect(allStructured.items[1].labelPriceRaw).toBe('=H2*1.1')

      const byFactory = await readStructuredProducts(wrapped, { factory: '石狮工厂' })
      expect(byFactory.items).toHaveLength(1)
      expect(byFactory.items[0].sampleSku).toBe('HUC.TX-BLACK-XL-002')
      expect(byFactory.items[0].weightGrams).toBe(240)

      // Compatibility reader reconstructs AttributeRow[] from structured tables cleanly
      const compatRecords = await readProductRecords(wrapped)
      expect(compatRecords?.structured_rows).toHaveLength(3)
      const compatRows = productAttributeRows(compatRecords)
      expect(compatRows[0][2]).toBe('HUC.TX-BLACK')
      expect(compatRows[0][7]).toBe(18.5)
      expect(compatRows[1][7]).toBe('=H2*1.1')
      expect(compatRows[1][productWeightColumn]).toBe(240)
    } finally {
      db.close()
    }
  })

  it('synchronizes structured master tables atomically on single and batch writes and rolls back on conflict', async () => {
    const { db, env } = investigationFixture()
    try {
      const now = Date.now()
      const seedRows = [
        [
          'HUC-GL',
          '家宇',
          'HUC.CUP',
          'HUC.CUP-001',
          '陶瓷杯',
          null,
          '陶瓷',
          12.5,
          '纸盒',
          null,
          null,
          null,
          null,
          3,
          80,
          80,
          95,
          '高璐工厂',
          320,
        ],
      ]
      await env.DB.prepare(
        "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
      )
        .bind(now, now)
        .run()
      await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
        .bind(JSON.stringify(seedRows), 'a', 't', now)
        .run()

      const sorting = new OrderSorting(env)

      // Batch update existing row + insert new row atomically
      const editedRow = [...seedRows[0]]
      editedRow[4] = '升级陶瓷杯'
      editedRow[productWeightColumn] = 350

      const insertedRow = [
        'HUC-WZ',
        '凯歌',
        'HUC.PLATE',
        'HUC.PLATE-001',
        '圆形铝板',
        null,
        '铝板',
        9.25,
        '袋装',
        null,
        '新上架',
        null,
        null,
        2,
        150,
        150,
        2,
        '王总工厂',
        180,
      ]

      const batchResult = await sorting.batchSaveItems(
        'operator',
        {
          revision: 1,
          items: [
            { index: 0, row: editedRow },
            { index: null, row: insertedRow },
          ],
        },
        'op@example.com',
      )

      expect(batchResult.revision).toBe(2)
      expect(batchResult.updatedCount).toBe(1)
      expect(batchResult.insertedCount).toBe(1)
      expect(batchResult.totalRows).toBe(2)

      const report = await reconcileProductMaster(env.DB)
      expect(report.ok).toBe(true)
      expect(report.syncedRevision).toBe(2)
      expect(report.structuredProductCount).toBe(2)
      expect(report.structuredSkuCount).toBe(2)

      // Stale revision must fail with 409 and leave structured tables untouched
      await expect(
        sorting.batchSaveItems(
          'operator',
          { revision: 1, items: [{ index: 0, row: editedRow }] },
          'op@example.com',
        ),
      ).rejects.toThrow(/版本已变化/)

      const structuredAfterConflict = await readStructuredProducts(env.DB)
      expect(structuredAfterConflict.revision).toBe(2)
      expect(structuredAfterConflict.items).toHaveLength(2)
      expect(structuredAfterConflict.items[0].name).toBe('升级陶瓷杯')
      expect(structuredAfterConflict.items[1].labelPriceMicros).toBe(9_250_000)
    } finally {
      db.close()
    }
  })
})
