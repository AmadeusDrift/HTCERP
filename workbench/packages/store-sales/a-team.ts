import { explicitSalesProductCode } from '../product-data/sales-identities'
import { individualSalesOperator } from '../product-data/team-prefixes'
import { abProductName } from './ab-team'
import { beijingSalesTime } from './c-team'
import { type DailySalesReport, dailySalesWindow, skuIsJimei } from './daily'
import { addRankedSale, type RankedSalesProducts, salesRankingMessage, salesShare } from './jit-ranking'
import { skuIsJit } from './report'

const number = new Intl.NumberFormat('en-US')
const groupARankingLimit = 20

export function aTeamSalesMessages(report: DailySalesReport, trial = false) {
  if (!report.aSkuUnits || !report.a) return null
  const allUnits = report.a.units
  if (report.aSkuUnits.reduce((sum, [, units]) => sum + units, 0) !== allUnits) return null

  const jitProducts: RankedSalesProducts = new Map()
  const fbaProducts: RankedSalesProducts = new Map()
  let jitTotal = 0
  let fbaTotal = 0

  for (const [sku, units, operator] of report.aSkuUnits) {
    const isJit = skuIsJit(sku) || skuIsJimei(sku)
    if (isJit) jitTotal += units
    else fbaTotal += units
    const identity = report.salesProductIdentitiesBySku?.[sku]
    const name = identity?.name ?? report.productNamesBySku?.[sku] ?? abProductName(sku)
    if (!name) continue
    addRankedSale(
      isJit ? jitProducts : fbaProducts,
      name,
      units,
      report.productOperatorsBySku?.[sku] || individualSalesOperator(operator) || '未分配',
      explicitSalesProductCode(identity),
    )
  }

  const { start, end } = report.window ?? dailySalesWindow(report.date)
  const prefix = trial ? '【测试】' : ''
  const period = `统计时段：${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`

  const jitHeader = [
    `${prefix}【A组销量排行｜美国站 Haul U2 · JIT TOP ${groupARankingLimit}】`,
    period,
    `A 组 JIT：${number.format(jitTotal)} 件 · 占 A 组总销量 ${salesShare(jitTotal, allUnits)}（A 组总计 ${number.format(allUnits)} 件）`,
  ].join('\n')
  const fbaHeader = [
    `${prefix}【A组销量排行｜美国站 Haul U2 · FBA TOP ${groupARankingLimit}】`,
    period,
    `A 组 FBA：${number.format(fbaTotal)} 件 · 占 A 组总销量 ${salesShare(fbaTotal, allUnits)}（A 组总计 ${number.format(allUnits)} 件）`,
  ].join('\n')

  return [
    jitProducts.size
      ? salesRankingMessage(
          jitHeader,
          jitProducts,
          jitTotal,
          '占 A 组 JIT 销量',
          '单品占比按 A 组同期 JIT 件数计算。',
          groupARankingLimit,
        )
      : `${jitHeader}\n\n${jitTotal ? '本时段 A 组 JIT 商品暂无已确认品名。' : '本时段暂无 A 组 JIT 销量。'}`,
    fbaProducts.size
      ? salesRankingMessage(
          fbaHeader,
          fbaProducts,
          fbaTotal,
          '占 A 组 FBA 销量',
          '单品占比按 A 组同期 FBA 件数计算。',
          groupARankingLimit,
        )
      : `${fbaHeader}\n\n${fbaTotal ? '本时段 A 组 FBA 商品暂无已确认品名。' : '本时段暂无 A 组 FBA 销量。'}`,
  ]
}
