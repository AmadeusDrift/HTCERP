import { wecomTextBytes } from '../group-notifications/delivery'
import {
  erpSalesProductCode,
  explicitSalesProductCode,
  isErpSalesProductCode,
} from '../product-data/sales-identities'
import { individualSalesOperator } from '../product-data/team-prefixes'
import { beijingSalesTime, cTeamProductName, jimeiProductName } from './c-team'
import { type DailySalesReport, skuIsJimei } from './daily'
import attributeNames from './product-attribute-names.json'

// Match Haul order SKU families to the workbook's second-level product names.
// For families absent from the workbook, use the category verified in Amazon order titles.
const productFamilies = new Map([
  ['HUAB-BD', '木质杯垫'],
  ['HUAB-DC', '花盆地插'],
  ['HUAB-GRD', '隔热垫'],
  ['HUAB-MKB', '陶瓷马克杯'],
  ['HUAB-YKLBD', '亚克力杯垫'],
  ['HUC.DFLYH-BAI', '多分离药盒'],
  ['HUC.SFLYH-LAN', '三格药盒'],
  ['HUC.SJFCS', '3手机防尘塞'],
  ['HUC.YSH-BAI', '牙刷漱口杯'],
  ['HUC.YST', '3牙刷套'],
  ['HUC.YXSJBL', '圆形水晶挂件'],
  ['HUDC20.JA', '3亚克力地插'],
  ['HUDK1515.JA', '2帆布画1515内绷框'],
  ['HUDK1624.JA', '2帆布画1624内绷框'],
  ['HUDK2020.JA', '2帆布画2020内绷框'],
  ['HUGZFBH2030.JA', '挂轴画2030'],
  ['HUHX3030.JA', '2帆布画3030画芯'],
  ['HUHX3045.JA', '2帆布画3045画芯'],
  ['HUHX3090.JA', '2帆布画3090画芯'],
  ['HUNI-FLPH', '1铝皮2030'],
  ['HUNI-FLPH1040', '1铝皮1040'],
  ['HUNI-FLPH2030', '1铝皮2030'],
  ['HUNI-FZLPH2020', '1铝皮20方'],
  ['HUNI-GT70100', '挂毯70*100'],
  ['HUNI-HX3060', '2帆布画3060画芯'],
  ['HUNI-HYQ3045', '户外旗3045'],
  ['HUNI-MHZ1313', '收纳盒'],
  ['HUNI-MKH', '木框画1919'],
  ['HUNI-ML90180', '门帘90180'],
  ['HUNI-ML90180SD', '门帘90180'],
  ['HUNI-MT10070', '法兰绒毯100*70'],
  ['HUNI-MT150100', '法兰绒毯150*100'],
  ['HUNI-TLB7575', '塔罗布7575'],
  ['HUNI-YLPH', '1铝皮20圆'],
  ['HUNI-YLPH2020', '1铝皮20圆'],
  ['HUNI-ZB90140', '桌布90140'],
  ['HUNI-ZBY150', '圆形桌布150'],
  ['HUVT-CSJ4060', '擦手巾4060'],
  ['HUVT-CWD-4030', '硅藻泥宠物垫'],
  ['HUVT-FBB3540', '帆布包'],
  ['HUVT-FBHZB', '帆布化妆包'],
  ['HUVT-LSD-5030', '沥水垫'],
  ['HUVT-MBGJ-1020H', '长方形木板门牌'],
  ['HUVT-MBGJ-1520', '木板门牌1520'],
  ['HUVT-MBGJ-1520H', '木板门牌1520'],
  ['HUVT-MBGJ-1520S', '木板门牌1520'],
  ['HUVT-MBGJ-FX18', '方形木板门牌'],
  ['HUVT-SBD-2025H', '鼠标垫2025横'],
  ['HUVT-SBD-2025S', '鼠标垫2025竖'],
  ['HUVT-SBD-20Y', '圆形鼠标垫20'],
  ['HUVT-ZT', '抱枕套'],
  ['HUVT-ZT-4545', '抱枕套'],
  ['HUVT-ZT-ZMXR', '抱枕套'],
  ['HUVT.DD-3860', '地垫'],
  ['HUVT.MP', '木板门牌'],
  ['HUVT.MP-18Y', '圆形木板门牌'],
  ['HUVT.YKL-FXBJ10', '3亚克力方形'],
  ['HUVT.YKL-GJ08-ZMLR', '3亚克力圆形小挂件'],
  ['HUVT.YKL-GJ08Y', '3亚克力圆形小挂件'],
  ['HUVT.YKL-YX', '3亚克力异形挂件'],
  ['HUVT.YKL-ZSW', '钻石纹圆形挂件'],
  ['HUWE-QT', '墙贴'],
  ['HUWE-ZQ', '桌旗'],
  ['HUWE-ZQ33183', '桌旗33183'],
  ['HUXZZMC10.JA', '3亚克力旋转桌面插'],
  ['HUXZZMC14.JA', '3亚克力地插'],
  ['HUYKLYX18.JA', '3亚克力圆形'],
  ['HUZMC14.JA', '3亚克力桌面插'],
])

export function rankedProductName(sku: string) {
  for (let end = sku.length; end > 0; end = sku.lastIndexOf('-', end - 1)) {
    const name = productFamilies.get(sku.slice(0, end))
    if (name) return name
  }
}

const attributeProductNames = new Map(Object.entries(attributeNames))
const jitProductFamily = (sku: string) =>
  sku
    .toUpperCase()
    .split(/J[1I]T/, 1)[0]
    .replace(/[-._ ]+$/, '') || sku

export function attributeProductName(sku: string) {
  return attributeProductNames.get(jitProductFamily(sku))
}

const number = new Intl.NumberFormat('en-US')
const encoder = new TextEncoder()
const fullStoreRankingLimit = 30
const units = (value: number) => number.format(value) + ' 件'
export const salesShare = (value: number, total: number) =>
  total ? ((value / total) * 100).toFixed(2) + '%' : '0.00%'

function compactName(name: string, budget: number) {
  if (encoder.encode(name).length <= budget) return name
  let clipped = ''
  for (const char of name) {
    if (encoder.encode(clipped + char).length > budget - 3) break
    clipped += char
  }
  return clipped + '…'
}

export function rankingProductName(sku: string) {
  return (
    (skuIsJimei(sku) ? jimeiProductName(sku) : cTeamProductName(sku)) ??
    productFamilies.get(jitProductFamily(sku)) ??
    attributeProductName(sku)
  )
}

export type RankedSalesProducts = Map<
  string,
  { name?: string; units: number; operators: Map<string, number> }
>

export function addRankedSale(
  products: RankedSalesProducts,
  name: string,
  count: number,
  operator: string,
  key = name,
) {
  const product = products.get(key) ?? { name, units: 0, operators: new Map<string, number>() }
  product.units += count
  product.operators.set(operator, (product.operators.get(operator) ?? 0) + count)
  products.set(key, product)
}

export function jitSalesRankingMessage(report: DailySalesReport) {
  if (!report.window || !report.jitSkuUnits) return null
  const total = report.jit.units
  const products: RankedSalesProducts = new Map()
  for (const [sku, count, operator] of report.jitSkuUnits) {
    const identity = report.salesProductIdentitiesBySku?.[sku]
    const name =
      identity?.name ??
      report.productNamesBySku?.[sku] ??
      rankingProductName(sku) ??
      `待确认品名（${jitProductFamily(sku)}）`
    const owner = report.productOperatorsBySku?.[sku] || individualSalesOperator(operator) || '未分配'
    addRankedSale(products, name, count, owner, explicitSalesProductCode(identity))
  }
  if ([...products.values()].reduce((sum, product) => sum + product.units, 0) !== total) return null
  const { start, end } = report.window
  const header = [
    `【销量排行榜｜美国站 Haul U2 · JIT TOP ${fullStoreRankingLimit}】`,
    `统计时段：${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`,
    `全店 JIT：${units(total)} · 占全店总销量 ${salesShare(total, report.haul.units)}`,
  ].join('\n')
  return salesRankingMessage(
    header,
    products,
    total,
    '占全部 JIT 销量',
    '单品占比按全店同期 JIT 件数计算，含集美 J1T。',
    fullStoreRankingLimit,
  )
}

export function allProductSalesRankingMessage(report: DailySalesReport) {
  if (!report.window || !report.allSkuUnits) return null
  const total = report.haul.units
  const products: RankedSalesProducts = new Map()
  for (const [sku, count, operator] of report.allSkuUnits) {
    const identity = report.salesProductIdentitiesBySku?.[sku]
    const name =
      identity?.name ??
      report.productNamesBySku?.[sku] ??
      rankingProductName(sku) ??
      rankedProductName(sku.toUpperCase()) ??
      `待确认品名（${jitProductFamily(sku)}）`
    const owner = report.productOperatorsBySku?.[sku] || individualSalesOperator(operator) || '未分配'
    const key = report.salesProductIdentitiesBySku
      ? identity
        ? (explicitSalesProductCode(identity) ?? erpSalesProductCode(identity.name))
        : `SKU:${jitProductFamily(sku)}`
      : name
    addRankedSale(products, name, count, owner, key)
  }
  const missingUnits = total - [...products.values()].reduce((sum, product) => sum + product.units, 0)
  const { start, end } = report.window
  const header = [
    `【销量排行榜｜美国站 Haul U2 · 全商品 TOP ${fullStoreRankingLimit}】`,
    `统计时段：${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`,
    `全店销量：${units(total)}`,
    ...(missingUnits > 0 ? [`缺少 SKU：${units(missingUnits)}（计入全店销量）`] : []),
  ].join('\n')
  return salesRankingMessage(
    header,
    products,
    total,
    '占全店销量',
    '单品占比按全店同期总件数计算。',
    fullStoreRankingLimit,
    Boolean(report.salesProductIdentitiesBySku),
  )
}

export function salesRankingMessage(
  header: string,
  products: RankedSalesProducts,
  total: number,
  shareLabel: string,
  note: string,
  limit = 20,
  compactColumns = false,
) {
  const ranked = [...products]
    .sort(
      ([a, x], [b, y]) =>
        y.units - x.units || (x.name ?? a).localeCompare(y.name ?? b, 'zh-CN') || a.localeCompare(b),
    )
    .slice(0, limit)
  if (!ranked.length) return header
  const rankedUnits = ranked.reduce((sum, [, product]) => sum + product.units, 0)
  const footer = [
    `榜单合计：${units(rankedUnits)} · ${shareLabel} ${salesShare(rankedUnits, total)}`,
    note,
  ].join('\n\n')
  const rankedOwners = (owners: Map<string, number>) =>
    [...owners].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN'))
  const render = (rowBudget: number) =>
    ranked
      .map(([key, product], index) => {
        const prefix = `${index + 1}. `
        const suffix = `｜${units(product.units)}｜${salesShare(product.units, total)}｜运营：`
        const owners = rankedOwners(product.operators)
          .map(([owner]) => owner)
          .join('、')
        const textBudget = rowBudget - encoder.encode(prefix + suffix).length
        const label = compactName(
          product.name ?? key,
          Math.min(48, Math.max(3, Math.floor(textBudget / 2))),
        )
        return (
          prefix +
          label +
          suffix +
          compactName(owners, Math.max(3, textBudget - encoder.encode(label).length))
        )
      })
      .join('\n')
  if (compactColumns) {
    const nameCounts = new Map<string, number>()
    for (const [key, product] of ranked) {
      const name = product.name ?? key
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
    }
    const rows = ranked.map(([key, product], index) => {
      const owners = rankedOwners(product.operators).map(([owner, count], _, all) =>
        all.length > 1 ? `${owner} ${count}` : owner,
      )
      const name = product.name ?? key
      const code = isErpSalesProductCode(key) ? 'ERP' : key.replace(/^SKU:/, '')
      const label = (nameCounts.get(name) ?? 0) > 1 ? `${name} (${code})` : name
      return `${index + 1}. ${label} | ${number.format(product.units)} | ${salesShare(product.units, total)} | ${owners.join('、')}`
    })
    const compact = [header, ['商品 | 件数 | 占比 | 运营', ...rows].join('\n'), footer].join('\n\n')
    if (encoder.encode(compact).length <= wecomTextBytes) return compact
  }
  const message = [header, render(Number.POSITIVE_INFINITY), footer].join('\n\n')
  if (encoder.encode(message).length <= wecomTextBytes) return message
  const available =
    wecomTextBytes - encoder.encode([header, '', footer].join('\n\n')).length - (ranked.length - 1)
  return [header, render(Math.floor(available / ranked.length)), footer].join('\n\n')
}
