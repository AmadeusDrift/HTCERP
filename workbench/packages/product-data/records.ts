import { type FulfillmentRule, fulfillmentRules } from '../order-sorting/fulfillment-rules'
import { type AttributeRow, matchAttribute, productCode } from '../order-sorting/rules'
import { salesSkuOwners, salesTeamMembers } from '../store-sales/assignments'
import { cSalesOwner, cSalesOwners, cSalesProductName, jimeiProductName } from '../store-sales/c-team'
import { dailySalesSkuTeam, skuIsJimei } from '../store-sales/daily'
import { type ProductFactory, resolvedProductFactory } from './factory'
import { productIdForCode, readStructuredAttributeRowsAtRevision } from './master-store'
import { productWeightColumn } from './measurements'
import { readSalesProductIdentities } from './sales-identities'
import { isCGroupProduct, isSkuInProductCode } from './sku'
import {
  individualSalesOperator,
  matchSkuTeam,
  type ProductTeam,
  productTeamKeys,
  salesSkuTeamPrefixes,
} from './team-prefixes'

type StoredProductRecords = {
  revision: number
  rows_json: string
  attribute_key: string
  template_key: string
  updated_at: number
  structured_rows?: AttributeRow[] | null
}

export type ResolvedProductInfo = {
  sku: string
  productId: string | null
  skuId: string | null
  code: string
  name: string
  entity: 'c' | 'jimei' | 'a' | 'b' | 'unassigned'
  team: ProductTeam | null
  isJimei: boolean
  operator: string | null
  factory: ProductFactory | null
  craft: string | null
  material: string | null
  weightGrams: number | null
  thicknessMm: number | null
  lengthMm: number | null
  widthMm: number | null
  heightMm: number | null
  labelPriceCny: number | null
}

// Keep readers on the same revision of the ERP product records.
// Uses structured master tables when synchronized at the current revision,
// falling back transparently to legacy `rows_json` for unmigrated/direct-inserted rows.
export async function readProductRecords(db: D1Database) {
  const row = await db
    .prepare(`
    SELECT revision, rows_json, attribute_key, template_key, updated_at
    FROM order_sorting_config WHERE singleton=1
  `)
    .first<StoredProductRecords>()
  if (!row) return null
  const structured = await readStructuredAttributeRowsAtRevision(db, row.revision)
  if (structured) {
    return { ...row, structured_rows: structured }
  }
  return row
}

export function productAttributeRows(records: StoredProductRecords | null): AttributeRow[] {
  if (!records) return []
  if (records.structured_rows) return records.structured_rows.map((row) => [...row])
  return JSON.parse(records.rows_json) as AttributeRow[]
}

function matchAttributeWithU4Fallback(sku: string, rows: AttributeRow[]) {
  const direct = matchAttribute(sku, rows)
  if (direct) return direct
  if (/^H4/i.test(sku) && sku.length > 2) return matchAttribute(`HU${sku.slice(2)}`, rows)
  return direct
}

export async function readProductSalesAttributes(db: D1Database, skus: Iterable<string>) {
  const rows = productAttributeRows(await readProductRecords(db))
  const records = new Map<string, { code: string; name: string; operator: string }>()
  for (const sku of new Set(skus)) {
    try {
      const row = matchAttributeWithU4Fallback(sku, rows)
      if (!row) continue
      const code = String(row[2]).trim()
      const name = typeof row[4] === 'string' ? row[4].trim() : ''
      const owner = typeof row[1] === 'string' ? row[1].trim() : ''
      const operator = individualSalesOperator(owner) ?? ''
      records.set(sku, { code, name, operator })
    } catch {
      // A conflicted product record has no reliable name for a sales snapshot.
    }
  }
  return records
}

export async function readProductNames(db: D1Database, seller: string, skus: readonly string[]) {
  const records = await readProductSalesAttributes(db, skus)
  const identities = await readSalesProductIdentities(db, seller, skus, records)
  return new Map([...identities].map(([sku, { name }]) => [sku, name]))
}

function numericCell(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * Single authoritative product-data resolver for performance analytics and reporting.
 * Splits C group (`c`) and Jimei (`jimei`) into independent entities while preserving
 * compatibility with A/B teams and all ERP product attributes.
 */
export async function resolveProductCatalogInfo(
  db: D1Database,
  seller: string,
  skus: readonly string[],
): Promise<Map<string, ResolvedProductInfo>> {
  const uniqueSkus = [...new Set(skus.map((s) => s.trim()).filter(Boolean))]
  const result = new Map<string, ResolvedProductInfo>()
  if (!uniqueSkus.length) return result

  const [stored, rules, prefixes, cOwners, ownerOf, teamMembers, accounts] = await Promise.all([
    readProductRecords(db),
    fulfillmentRules(db),
    salesSkuTeamPrefixes(db, seller),
    cSalesOwners(db),
    salesSkuOwners(db, seller, uniqueSkus),
    salesTeamMembers(db),
    db
      .prepare("SELECT id,username FROM accounts WHERE active=1 AND role IN ('operator','admin')")
      .all<{ id: string; username: string }>(),
  ])
  const rows = productAttributeRows(stored)
  const accountNames = new Map(accounts.results.map((a) => [a.id, a.username]))
  const teamByAccount = new Map<string, ProductTeam>()
  for (const team of productTeamKeys) {
    for (const accountId of teamMembers[team]) teamByAccount.set(accountId, team)
  }
  const sortedRules = [...rules].sort((a, b) => b.code.length - a.code.length)
  const sortedCOwners = [...cOwners].sort((a, b) => b.prefix.length - a.prefix.length)

  const attrBySku = new Map<string, AttributeRow>()
  const salesAttr = new Map<string, { code: string; name: string; operator: string }>()
  for (const sku of uniqueSkus) {
    try {
      const row = matchAttributeWithU4Fallback(sku, rows)
      if (!row) continue
      attrBySku.set(sku, row)
      const code = String(row[2] ?? '').trim()
      const name = typeof row[4] === 'string' ? row[4].trim() : ''
      const owner = typeof row[1] === 'string' ? row[1].trim() : ''
      salesAttr.set(sku, { code, name, operator: individualSalesOperator(owner) ?? '' })
    } catch {
      // Ignore conflicting attribute row
    }
  }
  const identities = await readSalesProductIdentities(db, seller, uniqueSkus, salesAttr)

  for (const sku of uniqueSkus) {
    const upper = sku.toUpperCase()
    const row = attrBySku.get(sku)
    const identity = identities.get(sku)
    const code = (
      (row ? String(row[2] ?? '').trim() : '') ||
      identity?.code ||
      productCode(upper)
    ).toUpperCase()
    const groupKey = row
      ? String(row[0] ?? '')
          .trim()
          .toUpperCase()
      : ''
    const matchedPrefixTeam = matchSkuTeam(sku, prefixes)
    const ownerAccountId = ownerOf(sku)
    const ownerTeam = ownerAccountId ? teamByAccount.get(ownerAccountId) : undefined
    const legacyJimei =
      skuIsJimei(sku) ||
      code.startsWith('HUJM') ||
      code.startsWith('H4JM') ||
      upper.startsWith('HUJM') ||
      upper.startsWith('H4JM')
    const team: ProductTeam | null =
      matchedPrefixTeam === 'jimei'
        ? 'jimei'
        : skuIsJimei(sku) && (!matchedPrefixTeam || matchedPrefixTeam === 'c')
          ? 'jimei'
          : matchedPrefixTeam
            ? matchedPrefixTeam
            : ownerTeam === 'jimei'
              ? 'jimei'
              : ownerTeam === 'c' && legacyJimei
                ? 'jimei'
                : (ownerTeam ??
                  (legacyJimei
                    ? 'jimei'
                    : isCGroupProduct(code, groupKey)
                      ? 'c'
                      : (dailySalesSkuTeam(sku) ?? null)))
    const isJimei = team === 'jimei'
    const entity: ResolvedProductInfo['entity'] = team ?? 'unassigned'

    const attrOwner = row && typeof row[1] === 'string' ? individualSalesOperator(row[1]) : undefined
    const fallbackOwner =
      entity === 'c'
        ? cSalesOwner(sku, sortedCOwners)
        : entity === 'jimei' && ownerTeam !== 'jimei'
          ? null
          : (accountNames.get(ownerAccountId ?? '') ?? null)
    const operator = attrOwner ?? fallbackOwner ?? null

    const ruleTarget = code || upper
    const matchedRule: FulfillmentRule | undefined = sortedRules.find(
      (r) =>
        isSkuInProductCode(ruleTarget, r.code) ||
        (ruleTarget.startsWith('H4') &&
          ruleTarget.length > 2 &&
          isSkuInProductCode('HU' + ruleTarget.slice(2), r.code)),
    )
    const factory = row
      ? (resolvedProductFactory(row, matchedRule) ?? null)
      : (matchedRule?.factory ?? null)
    const name =
      identity?.name ||
      (row && typeof row[4] === 'string' ? row[4].trim() : '') ||
      (isJimei ? jimeiProductName(sku) : entity === 'c' ? cSalesProductName(sku) : null) ||
      ''

    const sampleSkuNorm = row
      ? String(row[3] ?? '')
          .trim()
          .toUpperCase()
      : ''
    result.set(sku, {
      sku,
      productId: code ? productIdForCode(code) : null,
      skuId: code ? `sku:${code}::${sampleSkuNorm}` : null,
      code,
      name,
      entity,
      team,
      isJimei,
      operator,
      factory,
      craft: matchedRule?.craft ?? null,
      material: row && typeof row[6] === 'string' && row[6].trim() ? row[6].trim() : null,
      weightGrams: row ? numericCell(row[productWeightColumn]) : null,
      thicknessMm: row ? numericCell(row[13]) : null,
      lengthMm: row ? numericCell(row[14]) : null,
      widthMm: row ? numericCell(row[15]) : null,
      heightMm: row ? numericCell(row[16]) : null,
      labelPriceCny: row ? numericCell(row[7]) : null,
    })
  }
  return result
}
