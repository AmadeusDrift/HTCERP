import { expect, test } from 'vitest'
import { buildFulfillmentRows, pendingFulfillmentRules } from '../../packages/order-sorting/fulfillment-rules'
import type { OrderRow } from '../../packages/order-sorting/rules'

const mixed: OrderRow[] = [
  ['Art', 'HUC.ART-JIT-1', 'X123', 'shared', 2],
  ['Shirt', 'HUBTX-BLACK-1', 'X234', 'shared', 1],
  ['Other', 'HUVT-01', 'X567', 'shared', 1],
  ['Pending', 'HUC.NEW', 'X678', 'pending', 1],
  ['Excluded', 'HUC.FGGXHK-01', 'X789', 'excluded', 1],
]

test('keeps eligible C rows and their quantities while deferring unsafe Pack IDs', () => {
  const rows = buildFulfillmentRows(mixed, mixed, [], [
    { prefix: 'HUBTX-', team: 'c' },
    { prefix: 'HUC.', team: 'c' },
    { prefix: 'HUVT', team: 'a' },
  ], [
    { code: 'HUC.ART', factory: '高璐工厂', craft: 'UV', pod: true },
    { code: 'HUBTX-BLACK', factory: '王总工厂', craft: '烫画', pod: false },
    { code: 'HUVT', factory: '王总工厂', craft: '水晶标', pod: false },
    { code: 'HUC.FGGXHK', factory: null, craft: null, pod: false, excluded: true },
  ])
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
  expect(buildFulfillmentRows(rows, rows, [], [{ prefix: 'HUJM.', team: 'c' }], [
    { code: 'HUC.ART', factory: '高璐工厂', craft: 'UV', pod: true },
    { code: 'HUJM.AMA020', factory: '王总工厂', craft: '烫画', pod: false },
  ])).toMatchObject([{ sku: 'HUC.ART-JIT-1', factory: '高璐工厂', pending: ['混组订单'] }])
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
  expect(pendingFulfillmentRules(rows, attributes, [...rules])).toEqual([{
    code: 'HUC.FXJP-JIT-GD', name: '方形军牌', skus: ['HUC.FXJP-JIT-GD-001', 'HUC.FXJP-JIT-GD-002'], units: 5,
    suggestion: { factory: '高璐工厂', craft: '水晶标', pod: false }, relatedCodes: ['HUC.FXJP-HEI', 'HUC.FXJP-YIN'],
  }])
  expect(pendingFulfillmentRules(rows, attributes, [...rules, { ...rules[0], code: 'HUC.FXJP-W', factory: '王总工厂' }])[0].suggestion).toBeNull()
})
