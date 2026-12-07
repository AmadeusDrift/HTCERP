import { explicitSalesProductCode } from '../product-data/sales-identities'
import { individualSalesOperator } from '../product-data/team-prefixes'
import workbookNames from './ab-product-names.json'
import { beijingSalesTime, cTeamProductName, jimeiProductName } from './c-team'
import { type DailySalesReport, dailySalesWindow, skuIsJimei } from './daily'
import {
  addRankedSale,
  attributeProductName,
  type RankedSalesProducts,
  rankedProductName,
  salesRankingMessage,
  salesShare,
} from './jit-ranking'
import { skuIsJit } from './report'

// SKU and family names from 双店业绩汇总_公式版_修正21.xlsx.
const exactNames = new Map<string, string>(Object.entries(workbookNames.skus))
const familyNames = new Map<string, string>([
  ...Object.entries(workbookNames.families),
  ['HUVT-LSD', '沥水垫'],
])
const number = new Intl.NumberFormat('en-US')

export function abProductName(sku: string) {
  const key = sku.toUpperCase()
  if (skuIsJimei(key)) return jimeiProductName(key)
  const reviewed = cTeamProductName(key) ?? rankedProductName(key)
  if (reviewed) return reviewed
  const exact = exactNames.get(key)
  if (exact) return exact
  for (let end = key.length - 1; end > 0; end--) {
    if (key[end] !== '-' && key[end] !== '.') continue
    const name = familyNames.get(key.slice(0, end))
    if (name) return name
  }
  return attributeProductName(key)
}

export function abTeamSalesMessages(report: DailySalesReport, trial = false) {
  if (!report.abSkuUnits || !report.a || !report.b) return null
  const allUnits = report.a.units + report.b.units
  if (report.abSkuUnits.reduce((sum, [, units]) => sum + units, 0) !== allUnits) return null

  const products: RankedSalesProducts = new Map()
  let total = 0
  for (const [sku, units, operator] of report.abSkuUnits) {
    if (!skuIsJit(sku) && !skuIsJimei(sku)) continue
    total += units
    const identity = report.salesProductIdentitiesBySku?.[sku]
    const name = identity?.name ?? report.productNamesBySku?.[sku] ?? abProductName(sku)
    if (name)
      addRankedSale(
        products,
        name,
        units,
        report.productOperatorsBySku?.[sku] || individualSalesOperator(operator) || '未分配',
        explicitSalesProductCode(identity),
      )
  }
  const { start, end } = report.window ?? dailySalesWindow(report.date)
  const header = [
    `${trial ? '【测试】' : ''}【AB组专项｜美国站 Haul U2 · JIT TOP 20】`,
    `统计时段：${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`,
    `AB 组 JIT：${number.format(total)} 件 · 占 AB 组总销量 ${salesShare(total, allUnits)}`,
  ].join('\n')
  return [
    salesRankingMessage(
      header,
      products,
      total,
      '占 AB 组 JIT 销量',
      '单品占比按 AB 组同期 JIT 件数计算。',
    ),
  ]
}
