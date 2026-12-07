import { wecomTextBytes } from '../group-notifications/delivery'
import { explicitSalesProductCode } from '../product-data/sales-identities'
import { individualSalesOperator } from '../product-data/team-prefixes'
import { type DailySalesReport, dailySalesWindow, salesComparison } from './daily'

const productNames: [prefix: string, name: string][] = [
  ['HUBTX-BLACK', 'T恤'],
  ['HUCTCGJ', '陶瓷挂件'],
  ['HUCXZ-BH', '胸针'],
  ['HUCXZ1-BH', '胸针'],
  ['HUCYXJP-YIN', '圆形军牌（银色）'],
  ['HUC.YXJP-YIN', '圆形军牌（银色）'],
  ['HUCYXYKL', '圆形PET 2件套'],
  ['HUC.YXYKL', '圆形PET 2件套'],
  ['HUCWKH', '伪框画'],
  ['HUC.WKH', '伪框画'],
  ['HUC.DKH', '多框画（20cm×20cm）'],
  ['HUC.DFLYH-LV', '多分离药盒'],
  ['HUC.FXTC', '方形陶瓷挂件'],
  ['HUC.FXJP-HEI', '方形军牌（黑色）'],
  ['HUC.FXJP-YIN', '方形军牌（银色）'],
  ['HUC.SLFBHHX-3040', '三联帆布画画芯3040'],
  ['HUC.SLNKFBH-1624', '三联内框画1624'],
  ['HUC.SLNKH-1624', '三联内框画1624'],
  ['HUC.TX-BLACK', '男士T恤黑色'],
  ['HUC.XZZMC', '旋转桌面插'],
  ['HUC.MNZDJ-JIT-WHITE', '迷你折叠镜（白色）'],
  ['HUC.PJKPQ', '啤酒开瓶器'],
  ['HUC.FGGXHK', '拱形画框'],
  ['HUC.XXTC', '心形陶瓷挂件'],
  ['HUC.XXSJBL', '心形水晶挂件'],
  ['HUC.YXSJBL', '圆形水晶挂件'],
]

const specialtyProductNames: [prefix: string, name: string][] = [
  ['HUC.BGMP', '壁挂木牌'],
  ['HUC.FXJP-JIT-GD', '方形军牌（金色）'],
  ['HUC.FXJP-JIT-RG', '方形军牌（玫瑰金）'],
  ['HUC.TX-WHITE', '男士T恤（白色）'],
  ['HUC.NVTX-BIACK', '女士T恤（黑色）'],
  ['HUC.NVTX-WHITE', '女士T恤（白色）'],
  ['HUC.NVTX-WHITEHUC.NVTX-WHITE', '女士T恤（白色）'],
  ['HUCTCGJ', '圆形陶瓷挂件'],
  ['HUC.TCGJ', '圆形陶瓷挂件'],
  ['HUC.YST', '牙刷保护套'],
  ['HUC.TTL', '亚克力弹弹乐'],
  ['HUC.YSH-BAI', '牙刷漱口杯'],
  ['HUC.YSH-FEN', '牙刷漱口杯'],
  ['HUC.YSH-HEI', '牙刷漱口杯'],
  ['HUC.YSH-JIT', '牙刷漱口杯'],
  ['HUC.DFLYH-BAI', '多分离药盒'],
  ['HUC.DFLYH-JIT', '多分离药盒'],
  ['HUC.SJFCS', '手机防尘塞'],
  ['HUC.SFLYH-LAN', '三格药盒'],
  ['HUC.EJBHT', '透明耳机保护套'],
  ['HUC.HB', '金属怀表'],
  ['HUC.MNZDJ', '迷你折叠镜'],
  ['HUC.SLNKFBH-1624', '三联帆布内框画1624'],
  ['HUC.SLNKH-1624', '三联帆布内框画1624'],
  ['HUC.YXJP-HEI', '圆形军牌（黑色）'],
]

const jimeiProductNames = new Map([
  ['HUJM.AMA013', '钱包'],
  ['HUJM.AMA014', '钱包'],
  ['HUJM.AMA015', '钱包'],
  ['HUJM.AMA017', '钱包'],
  ['HUJM.AMA019', '钱包'],
  ['HUJM.AMA020', '钱包'],
  ['HUJM.AMA022', '钱包'],
  ['HUJM.AMA023', '钱包'],
])

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
export const beijingSalesTime = (value: string) => {
  const parts = Object.fromEntries(
    beijing.formatToParts(new Date(value)).map(({ type, value: part }) => [type, part]),
  )
  return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`
}
const number = new Intl.NumberFormat('en-US')
const encoder = new TextEncoder()
const unknownName = (sku: string) =>
  `待确认品名（${[...sku.replace(/\s+/g, ' ')].slice(0, 160).join('')}）`
type ProductOwner = { prefix: string; owner: string }
const matchesProduct = (sku: string, prefix: string) => sku === prefix || sku.startsWith(prefix + '-')
const skuMatchKeys = (sku: string) => {
  const key = sku.toUpperCase()
  return key.startsWith('H4') && key.length > 2 ? [key, 'HU' + key.slice(2)] : [key]
}

export function cTeamProductName(sku: string) {
  for (const key of skuMatchKeys(sku)) {
    if (key === 'HUC.TCGJ-JIT-00241') return '圆形陶瓷挂件'
    const matched = productNames.find(([prefix]) => matchesProduct(key, prefix))?.[1]
    if (matched) return matched
  }
  return undefined
}

export function jimeiProductName(sku: string) {
  for (const key of skuMatchKeys(sku)) {
    if (key.startsWith('HUJM.PD')) return '皮带'
    if (key.startsWith('HUJM.XXYSK001-SILVER-')) return '心形钥匙扣（银色）'
    const matched = jimeiProductNames.get(key.split('-', 1)[0])
    if (matched) return matched
  }
  return undefined
}

export async function cSalesOwners(db: D1Database) {
  const { results } = await db
    .prepare(`SELECT prefix.value AS prefix, p.owner_name AS owner
    FROM c_team_sales_product_owners p, json_each(p.prefixes_json) prefix`)
    .all<ProductOwner>()
  return results
}

export function cSalesOwner(sku: string, rules: readonly ProductOwner[]) {
  for (const key of skuMatchKeys(sku)) {
    const owner = rules.find(({ prefix }) => matchesProduct(key, prefix))?.owner
    if (owner) return owner
  }
  return undefined
}

export function cSalesProductName(sku: string) {
  for (const key of skuMatchKeys(sku)) {
    const matched = specialtyProductNames.find(([prefix]) => key.startsWith(prefix + '-'))?.[1]
    if (matched) return matched
  }
  return cTeamProductName(sku)
}

export async function renderCTeamSales(db: D1Database, report: DailySalesReport, trial = false) {
  return cTeamSalesMessages(report, trial, await cSalesOwners(db))
}

export function cTeamSalesMessages(
  report: DailySalesReport,
  trial = false,
  productOwners: readonly ProductOwner[] = [],
) {
  const hasC = Boolean(report.cSkuUnits && report.c)
  const hasJimei = Boolean(report.jimeiSkuUnits && (report.jimei?.units ?? 0) > 0)
  if (!hasC && !hasJimei) return null
  const products = new Map<string, { name: string; units: number }>()
  function addProduct(key: string, name: string, units: number) {
    const product = products.get(key) ?? { name, units: 0 }
    product.units += units
    products.set(key, product)
  }
  const rules = [...productOwners].sort((a, b) => b.prefix.length - a.prefix.length)
  const ownerUnits = new Map(rules.map(({ owner }) => [owner, 0]))
  let unassignedUnits = 0
  for (const [sku, units] of report.cSkuUnits ?? []) {
    const identity = report.salesProductIdentitiesBySku?.[sku]
    const name =
      identity?.name ?? report.productNamesBySku?.[sku] ?? cSalesProductName(sku) ?? unknownName(sku)
    addProduct(explicitSalesProductCode(identity) ?? name, name, units)
    const owner = report.productOperatorsBySku?.[sku] ?? cSalesOwner(sku, rules)
    if (owner) ownerUnits.set(owner, (ownerUnits.get(owner) ?? 0) + units)
    else unassignedUnits += units
  }
  const cUnits = report.c?.units ?? 0
  if ([...products.values()].reduce((sum, product) => sum + product.units, 0) !== cUnits) return null
  const jimeiUnits = report.jimei?.units ?? 0
  let namedJimeiUnits = 0
  let unassignedJimeiUnits = 0
  for (const [sku, units, rowOperator] of report.jimeiSkuUnits ?? []) {
    const identity = report.salesProductIdentitiesBySku?.[sku]
    const name =
      '集美·' +
      (identity?.name ?? report.productNamesBySku?.[sku] ?? jimeiProductName(sku) ?? unknownName(sku))
    const explicitCode = explicitSalesProductCode(identity)
    addProduct(explicitCode ? '集美:' + explicitCode : name, name, units)
    namedJimeiUnits += units
    const owner =
      individualSalesOperator(report.productOperatorsBySku?.[sku]) ??
      individualSalesOperator(rowOperator)
    if (owner) ownerUnits.set(owner, (ownerUnits.get(owner) ?? 0) + units)
    else unassignedJimeiUnits += units
  }
  if (namedJimeiUnits > jimeiUnits) return null
  if (namedJimeiUnits < jimeiUnits)
    addProduct('集美·待补商品明细', '集美·待补商品明细', jimeiUnits - namedJimeiUnits)
  const total = cUnits + jimeiUnits
  const { start, end } = report.window ?? dailySalesWindow(report.date)
  const comparison = salesComparison(total, '昨天同期', report.previousCSpecialtyUnits)
  const title = [
    `${trial ? '【测试】' : ''}【C组集美专项｜美国站 Haul U2】`,
    `统计时段：${beijingSalesTime(start)} 至 ${beijingSalesTime(end)}（北京时间）`,
    `累计销量：${number.format(total)} 件${comparison ? `（${comparison}）` : ''}`,
  ].join('\n')
  if (!total) return [title]
  const header = `${title} · ${products.size} 项销量明细`
  const footer = '占比按 C 组和集美本时段合计件数计算。'
  const salesRow = ([name, units]: [string, number]) =>
    `${name}｜${number.format(units)} 件｜${((units / total) * 100).toFixed(2)}%`
  const missingJimeiUnits = unassignedJimeiUnits + jimeiUnits - namedJimeiUnits
  const ownerSummary = [
    '负责人销量（按专项合计）',
    ...[...ownerUnits].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN')).map(salesRow),
    ...(missingJimeiUnits ? [salesRow(['集美待分配运营', missingJimeiUnits])] : []),
    ...(unassignedUnits ? [salesRow(['待分配负责人', unassignedUnits])] : []),
  ].join('\n')
  const rows = [...products.values()]
    .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name, 'zh-CN'))
    .map(({ name, units }) => salesRow([name, units]))
  const chunks: string[][] = [[]]
  let chunk = chunks[0] as string[]
  for (const row of rows) {
    const intro = chunks.length === 1 && ownerSummary ? [header, ownerSummary] : [header]
    const length = encoder.encode([...intro, ...chunk, row, footer].join('\n\n')).length
    if (chunk.length && length > wecomTextBytes - 48) {
      chunk = []
      chunks.push(chunk)
    }
    chunk.push(row)
  }
  return chunks.map((lines, index) =>
    [
      chunks.length > 1 ? `${header}\n第 ${index + 1}/${chunks.length} 条` : header,
      ...(index === 0 && ownerSummary ? [ownerSummary] : []),
      ...lines,
      footer,
    ].join('\n\n'),
  )
}
