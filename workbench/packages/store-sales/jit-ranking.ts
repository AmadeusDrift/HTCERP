import { beijingSalesTime, cTeamProductName, jimeiProductName } from './c-team'
import { wecomTextBytes } from '../group-notifications/delivery'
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
  ['HUNI-MT150100', '法兰绒毯150*100'],
  ['HUNI-TLB7575', '塔罗布7575'],
  ['HUNI-YLPH', '1铝皮20圆'],
  ['HUNI-YLPH2020', '1铝皮20圆'],
  ['HUNI-ZB90140', '桌布90140'],
  ['HUNI-ZBY150', '圆形桌布150'],
  ['HUVT-FBB3540', '帆布包'],
  ['HUVT-FBHZB', '帆布化妆包'],
  ['HUVT-MBGJ-1020H', '长方形木板门牌'],
  ['HUVT-MBGJ-FX18', '方形木板门牌'],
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
const jitProductFamily = (sku: string) => sku.toUpperCase().split(/J[1I]T/, 1)[0].replace(/[-._ ]+$/, '') || sku

export function attributeProductName(sku: string) {
  return attributeProductNames.get(jitProductFamily(sku))
}

const number = new Intl.NumberFormat('en-US')
const encoder = new TextEncoder()
const fullStoreRankingLimit = 30
const units = (value: number) => number.format(value) + ' 件'
export const salesShare = (value: number, total: number) => total ? (value / total * 100).toFixed(2) + '%' : '0.00%'

function compactName(name: string, budget: number) {
  if (encoder.encode(name).length <= budget) return name
  let clipped = ''
  for (const char of name) {
    if (encoder.encode(clipped + char).length > budget - 3) break
    clipped += char
  }
  return clipped + '…'
}

function productName(sku: string) {
  const family = jitProductFamily(sku)
  return (skuIsJimei(sku) ? jimeiProductName(sku) : cTeamProductName(sku))
    ?? productFamilies.get(family) ?? attributeProductNames.get(family) ?? `待确认品名（${family}）`
}

export type RankedSalesProducts = Map<string, { units: number; operators: Map<string, number> }>

export function addRankedSale(products: RankedSalesProducts, name: string, count: number, operator: string) {
  const product = products.get(name) ?? { units: 0, operators: new Map<string, number>() }
  product.units += count
  product.operators.set(operator, (product.operators.get(operator) ?? 0) + count)
  products.set(name, product)
}

export function jitSalesRankingMessage(report: DailySalesReport) {
  if (!report.window || !report.jitSkuUnits) return null
  const total = report.jit.units
  const products: RankedSalesProducts = new Map()
  for (const [sku, count, operator] of report.jitSkuUnits) {
    const name = productName(sku)
    const owner = operator?.replace(/\s+/g, ' ').trim() || (skuIsJimei(sku) ? '集美' : '未分配')
    addRankedSale(products, name, count, owner)
  }
  if ([...products.values()].reduce((sum, product) => sum + product.units, 0) !== total) return null
  const { start, end } = report.window
  const header = [
    `【销量排行榜｜美国站 Haul U2 · JIT TOP ${fullStoreRankingLimit}】`,
    `统计时段：${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`,
    `全店 JIT：${units(total)} · 占全店总销量 ${salesShare(total, report.haul.units)}`,
  ].join('\n')
  return salesRankingMessage(header, products, total, '占全部 JIT 销量', '单品占比按全店同期 JIT 件数计算，含集美 J1T。', fullStoreRankingLimit)
}

export function salesRankingMessage(
  header: string, products: RankedSalesProducts, total: number, shareLabel: string, note: string, limit = 20,
) {
  const ranked = [...products].sort(([a, x], [b, y]) => y.units - x.units || a.localeCompare(b, 'zh-CN')).slice(0, limit)
  if (!ranked.length) return header
  const rankedUnits = ranked.reduce((sum, [, product]) => sum + product.units, 0)
  const footer = [
    `榜单合计：${units(rankedUnits)} · ${shareLabel} ${salesShare(rankedUnits, total)}`,
    note,
  ].join('\n\n')
  const render = (rowBudget: number) => ranked.map(([name, product], index) => {
    const prefix = `${index + 1}. `
    const suffix = `｜${units(product.units)}｜${salesShare(product.units, total)}｜运营：`
    const owners = [...product.operators].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN'))
      .map(([owner]) => owner).join('、')
    const textBudget = rowBudget - encoder.encode(prefix + suffix).length
    const label = compactName(name, Math.min(48, Math.max(3, Math.floor(textBudget / 2))))
    return prefix + label + suffix + compactName(owners, Math.max(3, textBudget - encoder.encode(label).length))
  }).join('\n')
  const message = [header, render(Number.POSITIVE_INFINITY), footer].join('\n\n')
  if (encoder.encode(message).length <= wecomTextBytes) return message
  const available = wecomTextBytes - encoder.encode([header, '', footer].join('\n\n')).length - (ranked.length - 1)
  return [header, render(Math.floor(available / ranked.length)), footer].join('\n\n')
}
