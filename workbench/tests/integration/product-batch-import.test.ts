import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import {
  batchSaveFulfillmentRules,
  type FulfillmentRule,
  fulfillmentRules,
} from '../../packages/order-sorting/fulfillment-rules'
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
import {
  batchSaveSalesSkuTeamPrefixes,
  salesSkuTeamPrefixes,
} from '../../packages/product-data/team-prefixes'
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

const completeRule: FulfillmentRule = {
  code: 'HUC.COMPLETE-01',
  factory: '石狮工厂',
  craft: '帆布画',
  pod: false,
  excluded: false,
}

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
  it('exports incomplete template with Excel dropdown lists for all select/checkbox columns', async () => {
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

    expect(describeProductMissingFields(completeRow, completeRule, 'c')).toEqual([])
    expect(describeProductMissingFields(incompleteRow, undefined, 'c')).toEqual([
      '归属运营',
      '生产工厂',
      '生产工艺',
      '重量',
      '长宽高',
      '含贴标单价',
    ])
    expect(
      countProductBatchTemplateRows(
        existingRows,
        pendingSales,
        [completeRule],
        [{ prefix: 'HUC.COMPLETE-01', team: 'c' }],
      ),
    ).toEqual({
      incompleteRows: 1,
      pendingSalesRows: 1,
      allRows: 2,
    })

    const bytes = await createProductBatchTemplate({
      mode: 'incomplete',
      rows: existingRows,
      identities: existingIdentities,
      pendingSales,
      fulfillmentRules: [completeRule],
      salesPrefixes: [{ prefix: 'HUC.COMPLETE-01', team: 'c' }],
      teamOwners: {
        a: ['Abby'],
        b: ['Jack'],
        c: ['家宇', '凯歌'],
        jimei: ['Miya'],
      },
    })

    // Inspect raw ExcelJS workbook to confirm dropdown DataValidations exist on both data & blank rows
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(bytes.slice().buffer as ArrayBuffer)
    const sheet = workbook.getWorksheet('产品资料补全')!
    for (const rowNum of [2, 3, 50]) {
      expect(sheet.getCell(rowNum, 3).dataValidation).toMatchObject({
        type: 'list',
        formulae: ['"A组,B组,C组,集美"'],
      })
      expect(sheet.getCell(rowNum, 4).dataValidation).toMatchObject({
        type: 'list',
        formulae: ['"Abby,Jack,家宇,凯歌,Miya"'],
      })
      expect(sheet.getCell(rowNum, 5).dataValidation).toMatchObject({
        type: 'list',
        formulae: ['"高璐工厂,王总工厂,石狮工厂"'],
      })
      expect(sheet.getCell(rowNum, 6).dataValidation).toMatchObject({
        type: 'list',
        formulae: ['"UV,水晶标,烫画,帆布画"'],
      })
      expect(sheet.getCell(rowNum, 7).dataValidation).toMatchObject({
        type: 'list',
        formulae: ['"是,否"'],
      })
      expect(sheet.getCell(rowNum, 8).dataValidation).toMatchObject({
        type: 'list',
        formulae: ['"是,否"'],
      })
    }

    const { grid, format } = await parseProductBatchFile('补全模板.xlsx', bytes)
    expect(format).toBe('xlsx')
    expect(grid).toHaveLength(3)
    expect(grid[1][0]).toBe('HUC.SLNKFBH-1624')
    expect(grid[1][2]).toBe('C组')
    expect(grid[1][21]).toContain('HUC.SLNKFBH-1624-JIT-00055-B')
    expect(grid[1][22]).toContain('HUC.SLNKFBH-1624')
    expect(grid[2][0]).toBe('HUJM.BHT001')
    expect(grid[2][2]).toBe('集美')
    expect(grid[2][21]).toContain('HUJM.BHT001-BLACK-J1T-02689')
    expect(grid[2][21]).toContain('HUJM.BHT001-BLACK-J1T-00557')

    const untouchedPlan = buildProductBatchImportPlan(grid, existingRows, existingIdentities)
    expect(untouchedPlan.items[0]).toMatchObject({
      code: 'HUC.SLNKFBH-1624',
      status: 'unchanged',
      attributeChanged: false,
      skuIdentityUpdate: null,
      teamPrefixUpdate: null,
      fulfillmentRuleUpdate: null,
    })
    expect(untouchedPlan.items[1]).toMatchObject({
      code: 'HUJM.BHT001',
      status: 'error',
    })
    expect(untouchedPlan.items[1].message).toContain('名称')
  })

  it('parses dropdown/checkbox columns and CSV multi-SKU lists, preserving blanks and validating rules', async () => {
    const csv = [
      '\uFEFF产品代码,名称,运营组,归属运营,生产工厂,生产工艺,同时加入八点半,排除分拣,重量（g）,长（mm）,宽（mm）,高（mm）,含贴标单价,关联完整SKU,关联SKU前缀,当前缺失项（参考，导入忽略）',
      'HUC.SLNKFBH-1624,,C组,家宇,石狮工厂,帆布画,是,否,450,,240,36,18.5,"HUC.SLNKH-1624-JIT-00421-A, HUC.SLNKH-1624-JIT-00421-B","HUC.SLNKH-1624\nUC.SLNKH-1624",缺：重量',
      'HUJM.BHT001,集美手提包,集美,凯歌,高璐工厂,,,,320,280,200,90,25.5,"HUJM.BHT001-Black-J1T-02689；HUJM.BHT001-Black-J1T-00557",HUJM.BHT001,待补销量建档',
      'HUC.BAD-POD,错误八点半,C组,凯歌,高璐工厂,水晶标,是,否,100,50,50,10,5,,,',
    ].join('\n')

    expect(parseCsvToGrid(csv)).toHaveLength(4)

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
      teamUpdates: 0,
      ruleUpdates: 1,
      unchanged: 0,
      error: 1,
    })

    const updated = plan.items[0]
    expect(updated.status).toBe('update')
    expect(updated.nextRow?.[4]).toBe('三联内框帆布画1624')
    expect(updated.nextRow?.[14]).toBe(160)
    expect(updated.nextRow?.[16]).toBe(36)
    expect(updated.nextRow?.[7]).toBe(18.5)
    expect(updated.fulfillmentRuleUpdate).toEqual({
      code: 'HUC.SLNKFBH-1624',
      factory: '石狮工厂',
      craft: '帆布画',
      pod: true,
      excluded: false,
    })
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

    const badPod = plan.items[2]
    expect(badPod.status).toBe('error')
    expect(badPod.message).toContain('八点半')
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

  it('persists batch team prefixes, fulfillment rules, and multi-SKU identities in D1', async () => {
    const { db, env } = investigationFixture()
    try {
      await saveProductSkuIdentity(env.DB, 'SELLERA', {
        code: 'HUC.SLNKFBH-1624',
        name: '三联内框帆布画1624',
        revision: 0,
        skus: ['HUC.SLNKFBH-1624-JIT-00055-B'],
        prefixes: ['HUC.SLNKFBH-1624'],
      })

      const teamRes = await batchSaveSalesSkuTeamPrefixes(env.DB, 'SELLERA', {
        items: [
          { prefix: 'HUC.SLNKFBH-1624', team: 'c' },
          { prefix: 'HUJM.BHT001', team: 'jimei' },
        ],
      })
      expect(teamRes.savedCount).toBe(2)
      expect(await salesSkuTeamPrefixes(env.DB, 'SELLERA')).toEqual(
        expect.arrayContaining([
          { prefix: 'HUC.SLNKFBH-1624', team: 'c' },
          { prefix: 'HUJM.BHT001', team: 'jimei' },
        ]),
      )

      const ruleRes = await batchSaveFulfillmentRules(env.DB, {
        items: [
          {
            code: 'HUC.SLNKFBH-1624',
            factory: '石狮工厂',
            craft: '帆布画',
            pod: true,
            excluded: false,
          },
          {
            code: 'HUC.SKIP-01',
            factory: null,
            craft: null,
            pod: false,
            excluded: true,
          },
        ],
      })
      expect(ruleRes.savedCount).toBe(2)
      const storedRules = await fulfillmentRules(env.DB)
      expect(storedRules.find((r) => r.code === 'HUC.SLNKFBH-1624')).toMatchObject({
        factory: '石狮工厂',
        craft: '帆布画',
        pod: true,
        excluded: false,
      })
      expect(storedRules.find((r) => r.code === 'HUC.SKIP-01')).toMatchObject({
        factory: null,
        craft: null,
        pod: false,
        excluded: true,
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
