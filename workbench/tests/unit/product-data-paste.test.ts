import { describe, expect, it } from 'vitest'
import { buildProductPastePlan, serializeProductRowsToTsv } from '../../apps/web/src/product-data-paste'
import type { AttributeRow } from '../../packages/order-sorting/rules'
import { productFactoryColumn } from '../../packages/product-data/factory'
import { productWeightColumn } from '../../packages/product-data/measurements'

const sampleRows: AttributeRow[] = [
  [
    'HUC-SS',
    '家宇',
    'HUC.TX-BLACK',
    'HUC.TX-BLACK-L-001',
    '纯棉黑T恤',
    null,
    '纯棉',
    18,
    'OPP',
    null,
    null,
    null,
    null,
    null,
    300,
    220,
    20,
    '石狮工厂',
    220,
  ],
]

describe('product data Excel TSV paste planner', () => {
  it('parses headered TSV, computes field diffs, preserves blank cells, and creates new rows', () => {
    const tsv = [
      '产品代码\t名称\t生产工厂\t重量（g）\t备注',
      'HUC.TX-BLACK\t升级纯棉黑T恤\t\t235\t新款',
      'HUC.NEW-MUG\t陶瓷马克杯\t王总工厂\t340\t首单',
    ].join('\n')

    const plan = buildProductPastePlan(tsv, sampleRows)
    expect(plan.hasHeader).toBe(true)
    expect(plan.counts).toEqual({ update: 1, create: 1, unchanged: 0, error: 0 })

    const updated = plan.items[0]
    expect(updated.status).toBe('update')
    expect(updated.rowIndex).toBe(0)
    expect(updated.nextRow?.[4]).toBe('升级纯棉黑T恤')
    // Blank cell must preserve original factory
    expect(updated.nextRow?.[productFactoryColumn]).toBe('石狮工厂')
    expect(updated.nextRow?.[productWeightColumn]).toBe(235)
    expect(updated.changes.map((c) => c.field)).toEqual(['name', 'weight', 'notes'])

    const created = plan.items[1]
    expect(created.status).toBe('create')
    expect(created.rowIndex).toBeNull()
    expect(created.nextRow?.[2]).toBe('HUC.NEW-MUG')
    expect(created.nextRow?.[productFactoryColumn]).toBe('王总工厂')
  })

  it('rejects duplicate codes, invalid factory names, and non-positive weight/dimensions', () => {
    const tsv = [
      '产品代码\t生产工厂\t重量（g）\t长（mm）',
      'HUC.TX-BLACK\t不存在工厂\t-10\t0',
      'HUC.TX-BLACK\t高璐工厂\t100\t100',
    ].join('\n')

    const plan = buildProductPastePlan(tsv, sampleRows)
    expect(plan.counts.error).toBe(2)
    expect(plan.items[0].message).toContain('未知工厂')
    expect(plan.items[0].message).toContain('重量')
    expect(plan.items[1].message).toContain('重复')
  })

  it('serializes rows to Excel-ready TSV and round-trips cleanly', () => {
    const tsv = serializeProductRowsToTsv(sampleRows)
    const plan = buildProductPastePlan(tsv, sampleRows)
    expect(plan.counts).toEqual({ update: 0, create: 0, unchanged: 1, error: 0 })
  })
})
