import { describe, expect, it } from 'vitest'
import type { AttributeRow } from '../../packages/order-sorting/rules'
import {
  buildProductBatchImportPlan,
  countProductBatchTemplateRows,
  createProductBatchTemplate,
  describeProductMissingFields,
  parseCsvToGrid,
  parseProductBatchFile,
} from '../../packages/product-data/batch-workbook'
import {
  batchSaveProductSkuIdentities,
  listProductSkuIdentities,
  readSalesProductIdentities,
  saveProductSkuIdentity,
} from '../../packages/product-data/sales-identities'
import { investigationFixture } from './assistant-run-fixture'

const completeRow: AttributeRow = [
  'HUC-SS',
  '家宇',
  'HUC.COMPLETE-01',
  'HUC.COMPLETE-01-JIT-001',
  '完整产品',
  '正面印花',
  '帆布',
  18.5,
  '纸盒',
  '挂钩',
  '资料已齐全',
  null,
  null,
  12,
  240,
  160,
  36,
  '石狮工厂',
  450,
]

const incompleteRow: AttributeRow = [
  'HUC-SS',
  null,
  'HUC.SLNKFBH-1624',
  'HUC.SLNKFBH-1624-JIT-00055-B',
  '三联内框帆布画1624',
  '每幅正面',
  '帆布',
  null,
  null,
  null,
  null,
  null,
  null,
  12,
  160,
  240,
  null,
  null,
  null,
]

describe('product batch template export and Excel/CSV import', () => {
  it('exports only incomplete and pending-sales products in incomplete mode, preserving existing links', async () => {
    const existingRows = [completeRow, incompleteRow]
    const existingIdentities = [
      {
        code: 'HUC.SLNKFBH-1624',
        name: '三联内框帆布画1624',
        revision: 1,
        skus: ['HUC.SLNKFBH-1624-JIT-00055-B'],
        prefixes: ['HUC.SLNKFBH-1624'],
      },
    ]
    const pendingSales = [
      {
        sku: 'HUJM.BHT001-Black-J1T-02689',
        code: 'HUJM.BHT001',
        seriesKey: 'HUJM.BHT001',
        team: 'jimei' as const,
        name: null,
        units: 2,
        seenAt: '2026-12-07T03:30:00Z',
        missingName: true,
        missingOwner: true,
      },
      {
        sku: 'HUJM.BHT001-Black-J1T-00557',
        code: 'HUJM.BHT001',
        seriesKey: 'HUJM.BHT001',
        team: 'jimei' as const,
        name: null,
        units: 1,
        seenAt: '2026-12-07T03:30:00Z',
        missingName: true,
        missingOwner: true,
      },
    ]

    expect(describeProductMissingFields(completeRow)).toEqual([])
    expect(describeProductMissingFields(incompleteRow)).toEqual([
      '归属运营',
      '生产工厂',
      '重量',
      '长宽高',
      '含贴标单价',
    ])
    expect(countProductBatchTemplateRows(existingRows, pendingSales)).toEqual({
      incompleteRows: 1,
      pendingSalesRows: 1,
      allRows: 2,
    })

    const bytes = await createProductBatchTemplate({
      mode: 'incomplete',
      rows: existingRows,
      identities: existingIdentities,
      pendingSales,
    })
    const { grid, format } = await parseProductBatchFile('补全模板.xlsx', bytes)
    expect(format).toBe('xlsx')
    // Header + 1 incomplete row + 1 grouped pending-sales row (completeRow excluded)
    expect(grid).toHaveLength(3)
    expect(grid[1][0]).toBe('HUC.SLNKFBH-1624')
    expect(grid[1][17]).toContain('HUC.SLNKFBH-1624-JIT-00055-B')
    expect(grid[1][18]).toContain('HUC.SLNKFBH-1624')
    expect(grid[2][0]).toBe('HUJM.BHT001')
    expect(grid[2][17]).toContain('HUJM.BHT001-BLACK-J1T-02689')
    expect(grid[2][17]).toContain('HUJM.BHT001-BLACK-J1T-00557')

    // Re-importing the untouched exported incomplete row marks it unchanged (only pending row is create)
    const untouchedPlan = buildProductBatchImportPlan(grid, existingRows, existingIdentities)
    expect(untouchedPlan.items[0]).toMatchObject({
      code: 'HUC.SLNKFBH-1624',
      status: 'unchanged',
      attributeChanged: false,
      skuIdentityUpdate: null,
    })
    expect(untouchedPlan.items[1]).toMatchObject({
      code: 'HUJM.BHT001',
      status: 'error',
    })
    expect(untouchedPlan.items[1].message).toContain('名称')
  })

  it('parses CSV with quoted multi-SKU lists, preserves blank cells, and detects conflicts', async () => {
    const csv = [
      '\uFEFF产品代码,名称,归属运营,生产工厂,重量（g）,长（mm）,宽（mm）,高（mm）,含贴标单价,关联完整SKU,关联SKU前缀,当前缺失项（参考，导入忽略）',
      'HUC.SLNKFBH-1624,,家宇,石狮工厂,450,,240,36,18.5,"HUC.SLNKH-1624-JIT-00421-A, HUC.SLNKH-1624-JIT-00421-B","HUC.SLNKH-1624\nUC.SLNKH-1624",缺：重量',
      'HUJM.BHT001,集美手提包,凯歌,高璐工厂,320,280,200,90,25.5,"HUJM.BHT001-Black-J1T-02689；HUJM.BHT001-Black-J1T-00557",HUJM.BHT001,待补销量建档',
    ].join('\n')

    const parsed = parseCsvToGrid(csv)
    expect(parsed).toHaveLength(3)

    const { grid } = await parseProductBatchFile('batch.csv', new TextEncoder().encode(csv))
    const plan = buildProductBatchImportPlan(
      grid,
      [incompleteRow],
      [
        {
          code: 'HUC.SLNKFBH-1624',
          name: '三联内框帆布画1624',
          revision: 1,
          skus: ['HUC.SLNKFBH-1624-JIT-00055-B'],
          prefixes: ['HUC.SLNKFBH-1624'],
        },
      ],
    )

    expect(plan.counts).toEqual({
      update: 1,
      create: 1,
      skuLinkUpdates: 2,
      unchanged: 0,
      error: 0,
    })

    // Blank name and blank length preserve existing values on update
    const updated = plan.items[0]
    expect(updated.status).toBe('update')
    expect(updated.nextRow?.[4]).toBe('三联内框帆布画1624')
    expect(updated.nextRow?.[14]).toBe(160)
    expect(updated.nextRow?.[16]).toBe(36)
    expect(updated.nextRow?.[7]).toBe(18.5)
    expect(updated.skuIdentityUpdate).toEqual({
      code: 'HUC.SLNKFBH-1624',
      name: '三联内框帆布画1624',
      addedSkus: ['HUC.SLNKH-1624-JIT-00421-A', 'HUC.SLNKH-1624-JIT-00421-B'],
      addedPrefixes: ['HUC.SLNKH-1624', 'UC.SLNKH-1624'],
      mergedSkus: [
        'HUC.SLNKFBH-1624-JIT-00055-B',
        'HUC.SLNKH-1624-JIT-00421-A',
        'HUC.SLNKH-1624-JIT-00421-B',
      ],
      mergedPrefixes: ['HUC.SLNKFBH-1624', 'HUC.SLNKH-1624', 'UC.SLNKH-1624'],
    })

    const created = plan.items[1]
    expect(created.status).toBe('create')
    expect(created.skuIdentityUpdate?.mergedSkus).toEqual([
      'HUJM.BHT001-BLACK-J1T-02689',
      'HUJM.BHT001-BLACK-J1T-00557',
    ])
  })

  it('flags cross-product SKU conflicts during preview', () => {
    const grid = [
      ['产品代码', '名称', '关联完整SKU', '关联SKU前缀'],
      ['PROD-A', '产品A', 'SKU-TAKEN-BY-EXISTING', ''],
      ['PROD-B', '产品B', 'SKU-DUP-IN-BATCH', 'PFX-SHARED'],
      ['PROD-C', '产品C', 'SKU-DUP-IN-BATCH', 'PFX-SHARED'],
    ]
    const plan = buildProductBatchImportPlan(
      grid,
      [],
      [
        {
          code: 'EXISTING-PROD',
          name: '已有产品',
          revision: 1,
          skus: ['SKU-TAKEN-BY-EXISTING'],
          prefixes: [],
        },
      ],
    )
    expect(plan.counts.error).toBe(2)
    expect(plan.items[0].message).toContain('EXISTING-PROD')
    expect(plan.items[2].message).toContain('PROD-B')
  })

  it('atomically merges multi-SKU identities in D1 and rejects cross-product conflicts', async () => {
    const { db, env } = investigationFixture()
    try {
      await saveProductSkuIdentity(env.DB, 'SELLERA', {
        code: 'HUC.SLNKFBH-1624',
        name: '三联内框帆布画1624',
        revision: 0,
        skus: ['HUC.SLNKFBH-1624-JIT-00055-B'],
        prefixes: ['HUC.SLNKFBH-1624'],
      })

      const result = await batchSaveProductSkuIdentities(env.DB, 'SELLERA', {
        items: [
          {
            code: 'HUC.SLNKFBH-1624',
            name: '三联内框帆布画1624',
            skus: ['HUC.SLNKH-1624-JIT-00421-A'],
            prefixes: ['HUC.SLNKH-1624', 'UC.SLNKH-1624'],
          },
          {
            code: 'HUJM.BHT001',
            name: '集美手提包',
            skus: ['HUJM.BHT001-Black-J1T-02689', 'HUJM.BHT001-Black-J1T-00557'],
            prefixes: ['HUJM.BHT001'],
          },
        ],
      })

      expect(result.createdCount).toBe(1)
      expect(result.updatedCount).toBe(1)
      expect(result.unchangedCount).toBe(0)

      const stored = await listProductSkuIdentities(env.DB, 'SELLERA')
      expect(stored.find((item) => item.code === 'HUC.SLNKFBH-1624')).toMatchObject({
        name: '三联内框帆布画1624',
        revision: 2,
        skus: ['HUC.SLNKFBH-1624-JIT-00055-B', 'HUC.SLNKH-1624-JIT-00421-A'],
        prefixes: ['HUC.SLNKFBH-1624', 'HUC.SLNKH-1624', 'UC.SLNKH-1624'],
      })

      const resolved = await readSalesProductIdentities(env.DB, 'SELLERA', [
        'HUC.SLNKH-1624-JIT-00717-B',
        'HUJM.BHT001-Black-J1T-02689',
      ])
      expect(resolved.get('HUC.SLNKH-1624-JIT-00717-B')).toEqual({
        code: 'HUC.SLNKFBH-1624',
        name: '三联内框帆布画1624',
      })
      expect(resolved.get('HUJM.BHT001-Black-J1T-02689')).toEqual({
        code: 'HUJM.BHT001',
        name: '集美手提包',
      })

      await expect(
        batchSaveProductSkuIdentities(env.DB, 'SELLERA', {
          items: [
            {
              code: 'OTHER-PROD',
              name: '冲突产品',
              skus: ['HUC.SLNKFBH-1624-JIT-00055-B'],
              prefixes: [],
            },
          ],
        }),
      ).rejects.toThrow(/已归属产品 HUC\.SLNKFBH-1624/)
    } finally {
      db.close()
    }
  })
})
