import { wecomTextBytes } from '../group-notifications/delivery'
import {
  erpSalesProductCode,
  explicitSalesProductCode,
  isErpSalesProductCode,
  type SalesProductIdentity,
} from '../product-data/sales-identities'
import { individualSalesOperator } from '../product-data/team-prefixes'
import { beijingSalesTime } from './c-team'
import type { DailySalesReport } from './daily'
import { rankedProductName, rankingProductName, salesShare } from './jit-ranking'

export const u2SalesSeller = 'A39SUWL7QNLD9M'
const retailSandalSkus = new Set([
  'U225MMLX643.MG-PEWTER-42',
  'U225MMLX644.MG-TZ.BROWN-39',
  'U225MMLX644.MG-TZ.BROWN-42',
  'U225MMLX645.MG-TS.BROWN-42',
  'U225MMLX645.MG-TS.GREY-42',
])
const operatorLabels = new Map([
  ['abby', 'Abby'],
  ['vita', 'Vita'],
  ['jack', 'Jack'],
  ['nick', 'Nick'],
  ['miya', 'Miya'],
])
const u2RankingNumber = new Intl.NumberFormat('en-US')
const u2RankingEncoder = new TextEncoder()
type U2FullStoreInput = Pick<
  DailySalesReport,
  'seller' | 'window' | 'haul' | 'allSkuUnits' | 'productNamesBySku' | 'productOperatorsBySku'
>

function sortU2Units([a, aUnits]: [string, number], [b, bUnits]: [string, number]) {
  return bUnits - aUnits || a.localeCompare(b, 'zh-CN')
}

export function buildU2FullStoreRanking(
  report: U2FullStoreInput,
  identities: ReadonlyMap<string, SalesProductIdentity>,
) {
  if (report.seller !== u2SalesSeller || !report.window || !report.allSkuUnits) return null
  const groups = new Map<
    string,
    { units: number; names: Map<string, number>; owners: Map<string, number> }
  >()
  let excludedUnits = 0
  let keyedUnits = 0
  for (const [sku, count, username] of report.allSkuUnits) {
    const normalized = sku.trim().toUpperCase()
    if (retailSandalSkus.has(normalized)) {
      excludedUnits += count
      continue
    }
    const identity = identities.get(sku)
    const code = identity
      ? (explicitSalesProductCode(identity) ?? erpSalesProductCode(identity.name))
      : `SKU:${normalized}`
    const name =
      identity?.name ||
      report.productNamesBySku?.[sku] ||
      rankingProductName(sku) ||
      rankedProductName(normalized) ||
      normalized
    const operator =
      individualSalesOperator(username) ??
      individualSalesOperator(report.productOperatorsBySku?.[sku]) ??
      '未分配'
    const owner = operatorLabels.get(operator.toLowerCase()) ?? operator
    const group = groups.get(code) ?? {
      units: 0,
      names: new Map<string, number>(),
      owners: new Map<string, number>(),
    }
    group.units += count
    group.names.set(name, (group.names.get(name) ?? 0) + count)
    group.owners.set(owner, (group.owners.get(owner) ?? 0) + count)
    groups.set(code, group)
    keyedUnits += count
  }
  const total = report.haul.units - excludedUnits
  const missingUnits = total - keyedUnits
  if (missingUnits < 0) throw new Error('U2 full-store SKU totals exceed the Haul closing total')
  const ranked = [...groups]
    .map(([code, { units, names, owners }]) => ({
      code,
      units,
      name: [...names].sort(sortU2Units)[0][0],
      owners: [...owners].sort(sortU2Units).map(([name, units]) => ({ name, units })),
    }))
    .sort(
      (a, b) =>
        b.units - a.units || a.name.localeCompare(b.name, 'zh-CN') || a.code.localeCompare(b.code),
    )
    .slice(0, 30)
  const names = new Map<string, number>()
  for (const { name } of ranked) names.set(name, (names.get(name) ?? 0) + 1)
  const products = ranked.map((product, index) => {
    const disambiguator = isErpSalesProductCode(product.code)
      ? 'ERP'
      : product.code.startsWith('SKU:')
        ? product.code.slice(4)
        : product.code
    return {
      ...product,
      rank: index + 1,
      name: names.get(product.name) === 1 ? product.name : `${product.name}（${disambiguator}）`,
    }
  })
  return { total, excludedUnits, missingUnits, products }
}

export function renderU2FullStoreRanking(
  report: U2FullStoreInput,
  identities: ReadonlyMap<string, SalesProductIdentity>,
) {
  const ranking = buildU2FullStoreRanking(report, identities)
  if (!ranking || !report.window) return []
  const { start, end } = report.window
  const { missingUnits, products, total } = ranking
  const title = '【销量排行榜｜美国站 Haul U2 · 全商品 TOP 30】'
  const header = [
    title,
    `${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`,
    `全店销量 ${u2RankingNumber.format(total)} 件${missingUnits ? ` · 缺 SKU ${u2RankingNumber.format(missingUnits)} 件` : ''}`,
    '每行显示运营、件数和全店占比',
  ].join('\n')
  const rankedUnits = products.reduce((sum, product) => sum + product.units, 0)
  const lines = products.flatMap(({ rank, name, owners, units }) =>
    owners.map((owner, index) =>
      [
        index ? `  ${rank}.` : `${rank}. ${name}`,
        owner.name,
        u2RankingNumber.format(owner.units),
        salesShare(owner.units, total),
        ...(!index && owners.length > 1 ? [`合计${u2RankingNumber.format(units)}`] : []),
      ].join(' '),
    ),
  )
  lines.push(`榜单合计 ${u2RankingNumber.format(rankedUnits)} 件 · ${salesShare(rankedUnits, total)}`)

  const messages: string[] = []
  let message = header
  for (const line of lines) {
    const candidate = message + '\n' + line
    if (u2RankingEncoder.encode(candidate).length <= wecomTextBytes) {
      message = candidate
    } else {
      messages.push(message)
      message = title + '（续）\n' + line
    }
  }
  return [...messages, message]
}
