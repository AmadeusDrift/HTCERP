import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
  buildFulfillmentRows,
  pendingFulfillmentRules,
  saveFulfillmentRule,
} from '../../packages/order-sorting/fulfillment-rules'
import type { OrderRow } from '../../packages/order-sorting/rules'

const mixed: OrderRow[] = [
  ['Art', 'HUC.ART-JIT-1', 'X123', 'shared', 2],
  ['Shirt', 'HUBTX-BLACK-1', 'X234', 'shared', 1],
  ['Other', 'HUVT-01', 'X567', 'shared', 1],
  ['Pending', 'HUC.NEW', 'X678', 'pending', 1],
  ['Excluded', 'HUC.FGGXHK-01', 'X789', 'excluded', 1],
]

test('persists purchase multiples and rejects two edits based on the same rule', async () => {
  const sqlite = new DatabaseSync(':memory:')
  try {
    for (const name of ['0076_order_fulfillment_rules', '0086_fulfillment_pieces_per_sale'])
      sqlite.exec(readFileSync('migrations/' + name + '.sql', 'utf8'))
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: SQLInputValue[]) => ({
          first: async () => sqlite.prepare(sql).get(...args) ?? null,
        }),
      }),
    } as unknown as D1Database
    const rule = await saveFulfillmentRule(db, {
      code: 'HUC.QA',
      factory: '高璐工厂',
      craft: 'UV',
      pod: true,
      piecesPerSale: 2,
    })
    expect(rule.piecesPerSale).toBe(2)
    const changed = await saveFulfillmentRule(db, { ...rule, craft: '帆布画' })
    await expect(saveFulfillmentRule(db, { ...rule, piecesPerSale: 3 })).rejects.toMatchObject({
      status: 409,
    })
    expect(changed.piecesPerSale).toBe(2)
  } finally {
    sqlite.close()
  }
})

test('routes Gao Lu UV to 八点半 even if a saved rule has a false flag', () => {
  const items: OrderRow[] = [
    ['多框画', 'HUC.DKH-JIT-2020-03017', 'X123', 'one', 1],
    ['Shirt', 'HUC.TX-BLACK-JIT-01', 'X234', 'two', 1],
    ['Other UV', 'HUC.OTHER-JIT-01', 'X345', 'three', 1],
    ['Canvas', 'HUC.SLFBHHX-3040-JIT-01', 'X456', 'four', 1],
  ]
  const rules = [
    { code: 'HUC.DKH', factory: '高璐工厂', craft: 'UV', pod: false },
    { code: 'HUC.TX-BLACK', factory: '高璐工厂', craft: '烫画', pod: false },
    { code: 'HUC.OTHER', factory: '王总工厂', craft: 'UV', pod: false },
    { code: 'HUC.SLFBHHX-3040', factory: '高璐工厂', craft: '帆布画', pod: true },
  ] as const
  expect(buildFulfillmentRows(items, items, [], [], [...rules]).map((row) => row.pod)).toEqual([
    true,
    false,
    false,
    true,
  ])
})

test('saving a manually supplied Gao Lu UV rule enables 八点半', async () => {
  const writes: unknown[][] = []
  const db = {
    prepare: () => ({
      bind: (...args: unknown[]) => ({
        first: () => {
          writes.push(args)
          return {
            code: args[0],
            factory: args[1],
            craft: args[2],
            pod: args[3],
            excluded: args[4],
            pieces_per_sale: 1,
          }
        },
      }),
    }),
  } as unknown as D1Database
  const rule = await saveFulfillmentRule(db, {
    code: 'huc.dkh',
    factory: '高璐工厂',
    craft: 'UV',
    pod: false,
  })
  expect(writes).toEqual([['HUC.DKH', '高璐工厂', 'UV', 1, 0, null]])
  expect(rule.pod).toBe(true)
})

test('keeps eligible C rows and their quantities while deferring unsafe Pack IDs', () => {
  const rows = buildFulfillmentRows(
    mixed,
    mixed,
    [],
    [
      { prefix: 'HUBTX-', team: 'c' },
      { prefix: 'HUC.', team: 'c' },
      { prefix: 'HUVT', team: 'a' },
    ],
    [
      { code: 'HUC.ART', factory: '高璐工厂', craft: 'UV', pod: true },
      { code: 'HUBTX-BLACK', factory: '王总工厂', craft: '烫画', pod: false },
      { code: 'HUVT', factory: '王总工厂', craft: '水晶标', pod: false },
      { code: 'HUC.FGGXHK', factory: null, craft: null, pod: false, excluded: true },
    ],
  )
  expect(rows).toMatchObject([
    { sku: 'HUC.ART-JIT-1', units: 2, pending: ['跨工厂', '混组订单'] },
    { sku: 'HUBTX-BLACK-1', units: 1, pending: ['跨工厂', '混组订单'] },
    { sku: 'HUC.NEW', units: 1, pending: ['缺工厂或工艺规则'] },
  ])
})

test('HUJM stays out of fulfillment even if team and rule data classify it as C', () => {
  const rows: OrderRow[] = [
    ['C print', 'HUC.ART-JIT-1', 'X123', 'shared', 1],
    ['HUJM item', 'HUJM.AMA020-J1T-01', 'X234', 'shared', 1],
    ['HUJM only', 'hujm.AMA020-J1T-02', 'X234', 'hujm-only', 1],
  ]
  expect(
    buildFulfillmentRows(
      rows,
      rows,
      [],
      [{ prefix: 'HUJM.', team: 'c' }],
      [
        { code: 'HUC.ART', factory: '高璐工厂', craft: 'UV', pod: true },
        { code: 'HUJM.AMA020', factory: '王总工厂', craft: '烫画', pod: false },
      ],
    ),
  ).toMatchObject([{ sku: 'HUC.ART-JIT-1', factory: '高璐工厂', pending: ['混组订单'] }])
})

test('fulfills HUWE-TH1212 in C independently of its A sales team', () => {
  const items: OrderRow[] = [
    ['烫画1212', 'HUWE-TH1212-JIT-01039', 'X123', 'one', 1],
    ['其他烫画', 'HUWE-TH12120-JIT-01039', 'X234', 'two', 1],
  ]
  const rows = buildFulfillmentRows(
    items,
    items,
    [],
    [{ prefix: 'HUWE', team: 'a' }],
    [{ code: 'HUWE-TH1212', factory: '高璐工厂', craft: '烫画', pod: false }],
  )
  expect(rows).toMatchObject([
    { sku: 'HUWE-TH1212-JIT-01039', factory: '高璐工厂', craft: '烫画', pending: [] },
  ])
})

test('groups new products by known code, counts units, and only suggests a consistent route', () => {
  const selected: OrderRow[] = [
    ['New military tag', 'HUC.FXJP-JIT-GD-001', 'X1', 'first', 2],
    ['New military tag', 'HUC.FXJP-JIT-GD-002', 'X2', 'second', 3],
    ['Known', 'HUC.FXJP-HEI-01', 'X3', 'first', 1],
    ['Excluded', 'HUC.OFF-1', 'X4', 'third', 1],
  ]
  const attributes = [[null, null, 'HUC.FXJP-JIT-GD', null, '方形军牌']]
  const rules = [
    { code: 'HUC.FXJP-HEI', factory: '高璐工厂', craft: '水晶标', pod: false },
    { code: 'HUC.FXJP-YIN', factory: '高璐工厂', craft: '水晶标', pod: false },
    { code: 'HUC.OFF', factory: null, craft: null, pod: false, excluded: true },
  ] as const
  const rows = buildFulfillmentRows(selected, selected, attributes, [], [...rules])
  expect(pendingFulfillmentRules(rows, attributes, [...rules])).toEqual([
    {
      code: 'HUC.FXJP-JIT-GD',
      name: '方形军牌',
      skus: ['HUC.FXJP-JIT-GD-001', 'HUC.FXJP-JIT-GD-002'],
      units: 5,
      suggestion: { factory: '高璐工厂', craft: '水晶标', pod: false },
      relatedCodes: ['HUC.FXJP-HEI', 'HUC.FXJP-YIN'],
    },
  ])
  expect(
    pendingFulfillmentRules(rows, attributes, [
      ...rules,
      { ...rules[0], code: 'HUC.FXJP-W', factory: '王总工厂' },
    ])[0].suggestion,
  ).toBeNull()
})
