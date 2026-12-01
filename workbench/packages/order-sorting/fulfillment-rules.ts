import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { matchSkuTeam, type SkuTeamPrefix } from '../store-sales/team-rules'
import { matchAttribute, productCode, type AttributeRow, type Cell, type OrderRow } from './rules'

export const fulfillmentFactories = ['高璐工厂', '王总工厂', '石狮工厂'] as const
export const fulfillmentCrafts = ['UV', '水晶标', '烫画', '帆布画'] as const
const ruleSchema = z.object({
  code: z.string().trim().min(1).max(120).regex(/^[A-Z0-9._-]+$/i).transform(code => code.toUpperCase()),
  factory: z.enum(fulfillmentFactories).nullable(),
  craft: z.enum(fulfillmentCrafts).nullable(),
  pod: z.boolean(),
  excluded: z.boolean().optional(),
}).refine(rule => rule.excluded
  ? !rule.factory && !rule.craft && !rule.pod
  : !!rule.factory && !!rule.craft && (!rule.pod || rule.craft === 'UV' || rule.craft === '帆布画'))
export type FulfillmentRule = z.output<typeof ruleSchema> & { piecesPerSale?: number }
export type FulfillmentRow = {
  title: string; sku: string; fnsku: string; transferId: string; units: number
  procurementUnits?: number
  factory: FulfillmentRule['factory']; craft: FulfillmentRule['craft']; pod: boolean
  pending: string[]
  attributes: Cell[]
}
type StoredRule = Omit<FulfillmentRule, 'pod' | 'excluded' | 'piecesPerSale'> & {
  pod: number; excluded: number; pieces_per_sale: number
}

export async function fulfillmentRules(db: D1Database): Promise<FulfillmentRule[]> {
  const { results } = await db.prepare('SELECT code,factory,craft,pod,excluded,pieces_per_sale FROM order_fulfillment_rules ORDER BY length(code) DESC,code').all<StoredRule>()
  return results.map(({ pieces_per_sale, ...rule }) => ({ ...rule, pod: !!rule.pod, excluded: !!rule.excluded,
    piecesPerSale: pieces_per_sale }))
}

export async function saveFulfillmentRule(db: D1Database, input: unknown) {
  const parsed = ruleSchema.safeParse(input)
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请核对产品代码、工厂、工艺和八点半设置。', 400)
  const rule = parsed.data
  await db.prepare(`INSERT INTO order_fulfillment_rules(code,factory,craft,pod,excluded) VALUES(?,?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET factory=excluded.factory,craft=excluded.craft,pod=excluded.pod,excluded=excluded.excluded`)
    .bind(rule.code, rule.factory, rule.craft, Number(rule.pod), Number(rule.excluded ?? false)).run()
  return rule
}

export const fulfillmentIdentity = (row: OrderRow) => JSON.stringify([row[3], row[1], row[2]])

const family = (code: string) => /^HUC\.?([A-Z0-9]{3,})(?:[.-]|$)/.exec(code)?.[1]

export function pendingFulfillmentRules(rows: FulfillmentRow[], attributes: AttributeRow[], rules: FulfillmentRule[]) {
  const missing = new Map<string, { name: string; skus: Set<string>; units: number }>()
  for (const row of rows) {
    if (row.factory && row.craft) continue
    let fromAttributes: Cell | undefined
    if (!row.pending.includes('属性清单匹配冲突')) fromAttributes = matchAttribute(row.sku, attributes)?.[2]
    const sku = row.sku.trim().toUpperCase()
    const code = String(fromAttributes || productCode(sku)).trim().toUpperCase()
    const item = missing.get(code) ?? { name: String(row.attributes[0] || row.title), skus: new Set<string>(), units: 0 }
    item.skus.add(row.sku)
    item.units += row.units
    missing.set(code, item)
  }
  return [...missing].map(([code, item]) => {
    const key = family(code)
    const related = key ? rules.filter(rule => family(rule.code) === key) : []
    const first = related[0]
    const suggestion = first && first.factory && first.craft && related.every(rule =>
      !rule.excluded && rule.factory === first.factory && rule.craft === first.craft && rule.pod === first.pod)
      ? { factory: first.factory, craft: first.craft, pod: first.pod } : null
    return { code, name: item.name, skus: [...item.skus].sort(), units: item.units,
      suggestion, relatedCodes: related.map(rule => rule.code).sort() }
  }).sort((a, b) => b.units - a.units || a.code.localeCompare(b.code))
}

export function buildFulfillmentRows(
  selected: OrderRow[], all: OrderRow[], attributes: AttributeRow[],
  teams: SkuTeamPrefix[], rules: FulfillmentRule[],
): FulfillmentRow[] {
  const sorted = [...rules].sort((a, b) => b.code.length - a.code.length)
  const classified = new Map<string, { row: FulfillmentRow; c: boolean; excluded: boolean }>()
  const transfers = new Map<string, { factories: Set<string>; mixed: boolean; pending: boolean }>()
  for (const line of [...all, ...selected]) {
    const identity = fulfillmentIdentity(line)
    if (classified.has(identity)) continue
    const [title, sku, fnsku, transferId, units] = line
    const upper = sku.trim().toUpperCase()
    const rule = sorted.find(item => upper === item.code || upper.startsWith(item.code + '-') || upper.startsWith(item.code + '.JA-'))
    let attribute: AttributeRow | null = null
    let attributeConflict = false
    if (!rule?.excluded) {
      try { attribute = matchAttribute(sku, attributes) } catch { attributeConflict = true }
    }
    const team = matchSkuTeam(sku, teams)
    const c = !upper.startsWith('HUJM') && Boolean(
      /^HUC(?:-|$)/i.test(String(attribute?.[0] ?? '')) || team === 'c' || !team && upper.startsWith('HUC'),
    )
    const factory = rule?.factory ?? null
    const craft = rule?.craft ?? null
    const pending = c && !rule?.excluded && (!factory || !craft) ? ['缺工厂或工艺规则'] : []
    if (c && attributeConflict) pending.push('属性清单匹配冲突')
    const piecesPerSale = rule?.piecesPerSale ?? 1
    const row = { title: String(title ?? ''), sku, fnsku, transferId, units, factory, craft, pod: rule?.pod ?? false,
      ...(factory === '高璐工厂' && piecesPerSale > 1 ? { procurementUnits: units * piecesPerSale } : {}),
      pending, attributes: attribute?.slice(4, 11) ?? [] }
    classified.set(identity, { row, c, excluded: rule?.excluded ?? false })
    const transfer = transfers.get(transferId) ?? { factories: new Set<string>(), mixed: false, pending: false }
    if (c && factory) transfer.factories.add(factory)
    if (!c) transfer.mixed = true
    if (c && (pending.length || rule?.excluded)) transfer.pending = true
    transfers.set(transferId, transfer)
  }
  return selected.flatMap(line => {
    const item = classified.get(fulfillmentIdentity(line))
    if (!item?.c || item.excluded) return []
    const row = item.row
    const transfer = transfers.get(row.transferId)!
    const pending = [...row.pending]
    if (transfer.factories.size > 1) pending.push('跨工厂')
    if (transfer.mixed) pending.push('混组订单')
    if (transfer.pending && !pending.length) pending.push('同一订单有待核对明细')
    return [{ ...row, pending }]
  })
}
