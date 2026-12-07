import { type FulfillmentRule, fulfillmentRules } from '../order-sorting/fulfillment-rules'
import { type AttributeRow, type Cell, productCode } from '../order-sorting/rules'
import { salesSkuOwners, salesTeamMembers } from '../store-sales/assignments'
import { cSalesOwners, cSalesProductName, jimeiProductName } from '../store-sales/c-team'
import { dailySalesSkuTeam, skuIsJimei } from '../store-sales/daily'
import { type ProductFactory, resolvedProductFactory } from './factory'
import { productIdForCode, readStructuredAttributeRowsAtRevision } from './master-store'
import { productWeightColumn } from './measurements'
import {
  buildProductCodeMatcher,
  readSalesProductIdentities,
  type SalesSellerLinksCache,
} from './sales-identities'
import { isCGroupProduct } from './sku'
import {
  individualSalesOperator,
  type ProductTeam,
  productTeamKeys,
  type SkuTeamPrefix,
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

type AttributeBucketResult = { row: AttributeRow; conflict: false } | { row: null; conflict: true }

type PrefixTrieNode = {
  children: Map<string, PrefixTrieNode>
  team?: ProductTeam
}

export type SharedProductCatalogContext = {
  matchAttribute: (sku: string) => AttributeRow | null
  matchRule: (ruleTarget: string) => FulfillmentRule | undefined
  matchCOwner: (sku: string) => string | undefined
  teamByAccount: Map<string, ProductTeam>
  accountNames: Map<string, string>
  sellerLinksCache?: SalesSellerLinksCache
}

const cellText = (value: Cell | undefined): string =>
  value == null ? 'None' : value === true ? 'True' : value === false ? 'False' : String(value)

function resolveAttributeBucket(matches: readonly AttributeRow[]): AttributeBucketResult {
  let firstGroup: Cell | undefined
  let hasGroup = false
  for (const row of matches) {
    const group = row[0]
    if (group) {
      if (!hasGroup) {
        firstGroup = group
        hasGroup = true
      } else if (group !== firstGroup) {
        return { row: null, conflict: true }
      }
    }
  }
  const winner = matches.find((row) => row[0]) ?? matches[0]
  return { row: winner, conflict: false }
}

/**
 * Builds an O(dashes) indexed attribute matcher semantically equivalent to
 * `matchAttribute(sku, rows)` with U4 `H4 -> HU` fallback.
 */
function buildAttributeMatcher(rows: readonly AttributeRow[]): (sku: string) => AttributeRow | null {
  if (!rows.length) return () => null
  const exactBuckets = new Map<string, { bestLength: number; matches: AttributeRow[] }>()
  const codeBuckets = new Map<string, AttributeRow[]>()

  for (const row of rows) {
    if (!row[2]) continue
    const code = cellText(row[2]).trim().toUpperCase()
    const sampleSku = cellText(row[3]).trim().toUpperCase()

    const exactBucket = exactBuckets.get(sampleSku)
    if (!exactBucket || code.length > exactBucket.bestLength) {
      exactBuckets.set(sampleSku, { bestLength: code.length, matches: [row] })
    } else if (code.length === exactBucket.bestLength) {
      exactBucket.matches.push(row)
    }

    const codeList = codeBuckets.get(code)
    if (codeList) codeList.push(row)
    else codeBuckets.set(code, [row])
  }

  const exactMap = new Map<string, AttributeBucketResult>()
  for (const [sampleSku, bucket] of exactBuckets) {
    exactMap.set(sampleSku, resolveAttributeBucket(bucket.matches))
  }
  const codeMap = new Map<string, AttributeBucketResult>()
  for (const [code, bucket] of codeBuckets) {
    codeMap.set(code, resolveAttributeBucket(bucket))
  }

  const lookupKey = (key: string, originalSku: string): AttributeRow | null => {
    const exact = exactMap.get(key)
    if (exact) {
      if (exact.conflict) throw new Error(`属性清单有冲突分类：${originalSku}`)
      return exact.row
    }
    const directCode = codeMap.get(key)
    if (directCode) {
      if (directCode.conflict) throw new Error(`属性清单有冲突分类：${originalSku}`)
      return directCode.row
    }
    let pos = key.lastIndexOf('-')
    while (pos >= 0) {
      const dashHit = codeMap.get(key.slice(0, pos))
      if (dashHit) {
        if (dashHit.conflict) throw new Error(`属性清单有冲突分类：${originalSku}`)
        return dashHit.row
      }
      if (
        pos >= 3 &&
        key.charCodeAt(pos - 3) === 46 &&
        key.charCodeAt(pos - 2) === 74 &&
        key.charCodeAt(pos - 1) === 65
      ) {
        const jaHit = codeMap.get(key.slice(0, pos - 3))
        if (jaHit) {
          if (jaHit.conflict) throw new Error(`属性清单有冲突分类：${originalSku}`)
          return jaHit.row
        }
      }
      pos = pos > 0 ? key.lastIndexOf('-', pos - 1) : -1
    }
    return null
  }

  return (sku: string) => {
    const upper = sku.toUpperCase()
    const direct = lookupKey(upper, sku)
    if (direct) return direct
    if (upper.startsWith('H4') && upper.length > 2) {
      const fallbackSku = `HU${sku.slice(2)}`
      return lookupKey(`HU${upper.slice(2)}`, fallbackSku)
    }
    return null
  }
}

function buildTeamPrefixMatcher(
  prefixes: readonly SkuTeamPrefix[],
): (uppercaseSku: string) => ProductTeam | undefined {
  if (!prefixes.length) return () => undefined
  const root: PrefixTrieNode = { children: new Map() }
  for (const { prefix, team } of prefixes) {
    const upperPrefix = prefix.toUpperCase()
    let node = root
    for (let i = 0; i < upperPrefix.length; i++) {
      const ch = upperPrefix.charAt(i)
      let next = node.children.get(ch)
      if (!next) {
        next = { children: new Map() }
        node.children.set(ch, next)
      }
      node = next
    }
    if (node.team === undefined) node.team = team
  }
  return (uppercaseSku: string) => {
    let node: PrefixTrieNode | undefined = root
    let bestTeam = root.team
    for (let i = 0; i < uppercaseSku.length; i++) {
      node = node.children.get(uppercaseSku.charAt(i))
      if (!node) break
      if (node.team !== undefined) bestTeam = node.team
    }
    return bestTeam
  }
}

function buildCOwnerMatcher(
  cOwners: readonly { prefix: string; owner: string }[],
): (sku: string) => string | undefined {
  if (!cOwners.length) return () => undefined
  const sorted = [...cOwners].sort((a, b) => b.prefix.length - a.prefix.length)
  const byPrefix = new Map<string, string>()
  for (const { prefix, owner } of sorted) {
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, owner)
  }
  const matchKey = (key: string): string | undefined => {
    const exact = byPrefix.get(key)
    if (exact !== undefined) return exact
    let pos = key.lastIndexOf('-')
    while (pos >= 0) {
      const hit = byPrefix.get(key.slice(0, pos))
      if (hit !== undefined) return hit
      pos = pos > 0 ? key.lastIndexOf('-', pos - 1) : -1
    }
    return undefined
  }
  return (sku: string) => {
    const key = sku.toUpperCase()
    const direct = matchKey(key)
    if (direct !== undefined) return direct
    if (key.startsWith('H4') && key.length > 2) return matchKey(`HU${key.slice(2)}`)
    return undefined
  }
}

function buildFulfillmentRuleMatcher(
  rules: readonly FulfillmentRule[],
): (ruleTarget: string) => FulfillmentRule | undefined {
  if (!rules.length) return () => undefined
  const sorted = [...rules].sort((a, b) => b.code.length - a.code.length || a.code.localeCompare(b.code))
  const matchCode = buildProductCodeMatcher(sorted, (r) => r.code)
  return (ruleTarget: string) => {
    const direct = matchCode(ruleTarget)
    const hu =
      ruleTarget.startsWith('H4') && ruleTarget.length > 2
        ? matchCode(`HU${ruleTarget.slice(2)}`)
        : undefined
    if (direct && hu) {
      return hu.code.length > direct.code.length ||
        (hu.code.length === direct.code.length && hu.code < direct.code)
        ? hu
        : direct
    }
    return direct ?? hu
  }
}

function resolveTeamForSku(
  sku: string,
  upper: string,
  matchedPrefixTeam: ProductTeam | undefined,
  ownerTeam: ProductTeam | undefined,
  code: string,
  groupKey: string,
): ProductTeam | null {
  const legacyJimei =
    skuIsJimei(sku) ||
    code.startsWith('HUJM') ||
    code.startsWith('H4JM') ||
    upper.startsWith('HUJM') ||
    upper.startsWith('H4JM')
  return matchedPrefixTeam === 'jimei'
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

export async function readProductSalesAttributes(db: D1Database, skus: Iterable<string>) {
  const rows = productAttributeRows(await readProductRecords(db))
  const matchIndexed = buildAttributeMatcher(rows)
  const records = new Map<string, { code: string; name: string; operator: string }>()
  for (const sku of new Set(skus)) {
    try {
      const row = matchIndexed(sku)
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
 * Loads shop-independent product master, fulfillment rule, C-owner, team member and
 * account lookups once so multi-shop workbench queries share the prebuilt indexes.
 */
export async function preloadSharedProductCatalogContext(
  db: D1Database,
): Promise<SharedProductCatalogContext> {
  const [stored, rules, cOwners, teamMembers, accounts] = await Promise.all([
    readProductRecords(db),
    fulfillmentRules(db),
    cSalesOwners(db),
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
  return {
    matchAttribute: buildAttributeMatcher(rows),
    matchRule: buildFulfillmentRuleMatcher(rules),
    matchCOwner: buildCOwnerMatcher(cOwners),
    teamByAccount,
    accountNames,
    sellerLinksCache: new Map(),
  }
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
  sharedContext?: SharedProductCatalogContext,
): Promise<Map<string, ResolvedProductInfo>> {
  const uniqueSkus = [...new Set(skus.map((s) => s.trim()).filter(Boolean))]
  const result = new Map<string, ResolvedProductInfo>()
  if (!uniqueSkus.length) return result

  const ctx = sharedContext ?? (await preloadSharedProductCatalogContext(db))
  const [prefixes, ownerOf] = await Promise.all([
    salesSkuTeamPrefixes(db, seller),
    salesSkuOwners(db, seller, uniqueSkus),
  ])
  const matchTeamPrefix = buildTeamPrefixMatcher(prefixes)

  const attrBySku = new Map<string, AttributeRow>()
  const salesAttr = new Map<string, { code: string; name: string; operator: string }>()
  for (const sku of uniqueSkus) {
    try {
      const row = ctx.matchAttribute(sku)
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
  const identities = await readSalesProductIdentities(
    db,
    seller,
    uniqueSkus,
    salesAttr,
    ctx.sellerLinksCache,
  )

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
    const matchedPrefixTeam = matchTeamPrefix(upper)
    const ownerAccountId = ownerOf(sku)
    const ownerTeam = ownerAccountId ? ctx.teamByAccount.get(ownerAccountId) : undefined
    const team = resolveTeamForSku(sku, upper, matchedPrefixTeam, ownerTeam, code, groupKey)
    const isJimei = team === 'jimei'
    const entity: ResolvedProductInfo['entity'] = team ?? 'unassigned'

    const attrOwner = row && typeof row[1] === 'string' ? individualSalesOperator(row[1]) : undefined
    const fallbackOwner =
      entity === 'c'
        ? ctx.matchCOwner(sku)
        : entity === 'jimei' && ownerTeam !== 'jimei'
          ? null
          : (ctx.accountNames.get(ownerAccountId ?? '') ?? null)
    const operator = attrOwner ?? fallbackOwner ?? null

    const ruleTarget = code || upper
    const matchedRule = ctx.matchRule(ruleTarget)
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

/**
 * Split resolver for Performance Workbench:
 * - Runs full attribute, identity, operator, factory/craft and measurement resolution ONLY for `detailSkus`
 *   (SKUs active in the selected window / trailing 14d / catalog snapshot).
 * - Resolves ONLY `entity` (with identical four-team semantics) for `entityOnlySkus`
 *   (pure historical 6-month monthly-review SKUs), short-circuiting prefix/Jimei/owner matches
 *   before touching attribute or identity lookups.
 */
export async function resolveWorkbenchProductCatalog(
  db: D1Database,
  seller: string,
  options: {
    detailSkus: readonly string[]
    entityOnlySkus: readonly string[]
    sharedContext?: SharedProductCatalogContext
  },
): Promise<{
  details: Map<string, ResolvedProductInfo>
  entities: Map<string, ResolvedProductInfo['entity']>
}> {
  const uniqueDetailSkus = [...new Set(options.detailSkus.map((s) => s.trim()).filter(Boolean))]
  const detailSkuSet = new Set(uniqueDetailSkus)
  const uniqueEntityOnlySkus: string[] = []
  const seenEntityOnly = new Set<string>()
  for (const raw of options.entityOnlySkus) {
    const sku = raw.trim()
    if (!sku || detailSkuSet.has(sku) || seenEntityOnly.has(sku)) continue
    seenEntityOnly.add(sku)
    uniqueEntityOnlySkus.push(sku)
  }

  const details = new Map<string, ResolvedProductInfo>()
  const entities = new Map<string, ResolvedProductInfo['entity']>()
  if (!uniqueDetailSkus.length && !uniqueEntityOnlySkus.length) {
    return { details, entities }
  }

  const ctx = options.sharedContext ?? (await preloadSharedProductCatalogContext(db))
  const prefixes = await salesSkuTeamPrefixes(db, seller)
  const matchTeamPrefix = buildTeamPrefixMatcher(prefixes)

  // Step 1: Fast in-memory prefix / J1T short-circuit for pure historical monthly SKUs
  const ownerNeededEntitySkus: string[] = []
  for (const sku of uniqueEntityOnlySkus) {
    const upper = sku.toUpperCase()
    const matchedPrefixTeam = matchTeamPrefix(upper)
    if (matchedPrefixTeam === 'jimei') {
      entities.set(sku, 'jimei')
    } else if (skuIsJimei(sku) && (!matchedPrefixTeam || matchedPrefixTeam === 'c')) {
      entities.set(sku, 'jimei')
    } else if (matchedPrefixTeam) {
      entities.set(sku, matchedPrefixTeam)
    } else {
      ownerNeededEntitySkus.push(sku)
    }
  }

  // Step 2: Load owner assignments only for detail SKUs + unresolved historical SKUs
  const ownerQuerySkus = ownerNeededEntitySkus.length
    ? [...uniqueDetailSkus, ...ownerNeededEntitySkus]
    : uniqueDetailSkus
  const ownerOf = ownerQuerySkus.length ? await salesSkuOwners(db, seller, ownerQuerySkus) : () => null

  // Step 3: Resolve remaining historical SKUs via ownerTeam / HUJM / ERP attributes;
  // only those without an ERP product code need `product_sales_sku_links` lookup.
  const identityNeededEntitySkus: Array<{
    sku: string
    upper: string
    ownerTeam: ProductTeam | undefined
    groupKey: string
  }> = []
  for (const sku of ownerNeededEntitySkus) {
    const upper = sku.toUpperCase()
    const ownerAccountId = ownerOf(sku)
    const ownerTeam = ownerAccountId ? ctx.teamByAccount.get(ownerAccountId) : undefined
    if (ownerTeam === 'jimei' || ownerTeam === 'a' || ownerTeam === 'b') {
      entities.set(sku, ownerTeam)
      continue
    }
    if (upper.startsWith('HUJM') || upper.startsWith('H4JM')) {
      entities.set(sku, 'jimei')
      continue
    }
    let row: AttributeRow | null = null
    try {
      row = ctx.matchAttribute(sku)
    } catch {
      row = null
    }
    const rowCode = row ? String(row[2] ?? '').trim() : ''
    const groupKey = row
      ? String(row[0] ?? '')
          .trim()
          .toUpperCase()
      : ''
    if (rowCode) {
      const team = resolveTeamForSku(sku, upper, undefined, ownerTeam, rowCode.toUpperCase(), groupKey)
      entities.set(sku, team ?? 'unassigned')
    } else {
      identityNeededEntitySkus.push({ sku, upper, ownerTeam, groupKey })
    }
  }

  // Step 4: Match ERP attributes for detail SKUs
  const attrBySku = new Map<string, AttributeRow>()
  const salesAttr = new Map<string, { code: string; name: string; operator: string }>()
  for (const sku of uniqueDetailSkus) {
    try {
      const row = ctx.matchAttribute(sku)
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

  // Step 5: Load sales product identities only for detail SKUs + tiny subset of unresolved historical SKUs
  const identityQuerySkus = identityNeededEntitySkus.length
    ? [...uniqueDetailSkus, ...identityNeededEntitySkus.map((item) => item.sku)]
    : uniqueDetailSkus
  const identities = identityQuerySkus.length
    ? await readSalesProductIdentities(db, seller, identityQuerySkus, salesAttr, ctx.sellerLinksCache)
    : new Map<string, { code: string; name: string }>()

  for (const item of identityNeededEntitySkus) {
    const identity = identities.get(item.sku)
    const code = (identity?.code || productCode(item.upper)).toUpperCase()
    const team = resolveTeamForSku(item.sku, item.upper, undefined, item.ownerTeam, code, item.groupKey)
    entities.set(item.sku, team ?? 'unassigned')
  }

  for (const sku of uniqueDetailSkus) {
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
    const matchedPrefixTeam = matchTeamPrefix(upper)
    const ownerAccountId = ownerOf(sku)
    const ownerTeam = ownerAccountId ? ctx.teamByAccount.get(ownerAccountId) : undefined
    const team = resolveTeamForSku(sku, upper, matchedPrefixTeam, ownerTeam, code, groupKey)
    const isJimei = team === 'jimei'
    const entity: ResolvedProductInfo['entity'] = team ?? 'unassigned'

    const attrOwner = row && typeof row[1] === 'string' ? individualSalesOperator(row[1]) : undefined
    const fallbackOwner =
      entity === 'c'
        ? ctx.matchCOwner(sku)
        : entity === 'jimei' && ownerTeam !== 'jimei'
          ? null
          : (ctx.accountNames.get(ownerAccountId ?? '') ?? null)
    const operator = attrOwner ?? fallbackOwner ?? null

    const ruleTarget = code || upper
    const matchedRule = ctx.matchRule(ruleTarget)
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
    details.set(sku, {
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
    entities.set(sku, entity)
  }

  return { details, entities }
}
