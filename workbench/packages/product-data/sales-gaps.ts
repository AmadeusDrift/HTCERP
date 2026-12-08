import { productCode } from '../order-sorting/rules'
import { abProductName } from '../store-sales/ab-team'
import { salesSkuOwners, salesTeamMembers } from '../store-sales/assignments'
import { cSalesOwner, cSalesOwners, cSalesProductName, jimeiProductName } from '../store-sales/c-team'
import { type DailySalesReport, skuIsJimei } from '../store-sales/daily'
import { rankingProductName } from '../store-sales/jit-ranking'
import { skuIsJit } from '../store-sales/report'
import { readProductSalesAttributes } from './records'
import { readSalesProductIdentities } from './sales-identities'
import {
  individualSalesOperator,
  matchSkuTeam,
  type ProductTeam,
  productTeamKeys,
  salesSkuTeamPrefixes,
} from './team-prefixes'

type Source = 'c' | 'jimei' | 'ab' | 'ranking'
const nameResolvers = {
  c: cSalesProductName,
  jimei: jimeiProductName,
  ab: abProductName,
  ranking: rankingProductName,
}
type Observation = { sku: string; units: number; seenAt: string; source: Source }

export type PendingSalesProduct = {
  sku: string
  code: string
  seriesKey: string
  team: ProductTeam | null
  name: string | null
  units: number
  seenAt: string
  missingName: boolean
  missingOwner: boolean
}

const variantTailPattern =
  /-(?:BLACK|WHITE|GRAY|GREY|RED|BLUE|GREEN|PINK|YELLOW|ORANGE|PURPLE|BROWN|BEIGE|NAVY|GOLD|SILVER|CLEAR|MIX|MULTI|COLOR|XS|S|M|L|XL|2XL|3XL|4XL|5XL|XXL|XXXL|\d{1,5}[A-Z]?|[A-Z]\d{1,4}|[A-Z])$/i

export function deriveSeriesKey(sku: string, matchedCode?: string | null): string {
  const explicit = matchedCode?.trim().toUpperCase()
  if (explicit) return explicit
  let base = productCode(sku.trim().toUpperCase())
    .replace(/-J[1I]T(?:-[A-Z0-9._-]+)?$/i, '')
    .replace(/\.JA(?:-[A-Z0-9._-]+)?$/i, '')
  for (let step = 0; step < 3; step++) {
    const next = base.replace(variantTailPattern, '')
    if (next === base || next.length < 4) break
    base = next
  }
  return base || sku.trim().toUpperCase()
}

function reportProducts(id: string, report: DailySalesReport) {
  const abOnly = id.startsWith('daily-sales-slot-ab-')
  const aOnly = id.startsWith('daily-sales-slot-a-')
  if (aOnly) return [['ab', report.aSkuUnits]] as const
  return [
    ['c', abOnly ? [] : report.cSkuUnits],
    ['jimei', abOnly ? [] : report.jimeiSkuUnits],
    [
      'ab',
      abOnly || report.jitSkuUnits
        ? report.abSkuUnits?.filter(([sku]) => skuIsJit(sku) || skuIsJimei(sku))
        : [],
    ],
    ['ranking', report.jitSkuUnits],
  ] as const
}

export async function prepareSalesGapWrite(
  db: D1Database,
  id: string,
  seller: string,
  seenAt: string,
  report: DailySalesReport,
) {
  const cOwners = await cSalesOwners(db)
  cOwners.sort((a, b) => b.prefix.length - a.prefix.length)
  const gaps: [string, Source, number][] = []
  for (const [source, rows] of reportProducts(id, report)) {
    for (const [sku, units, operator] of rows ?? []) {
      if (!sku || units <= 0) continue
      const missingName =
        !report.salesProductIdentitiesBySku?.[sku]?.name &&
        !report.productNamesBySku?.[sku] &&
        !nameResolvers[source](sku)
      const missingOwner =
        !report.productOperatorsBySku?.[sku] &&
        (source === 'c'
          ? !cSalesOwner(sku, cOwners)
          : source === 'jimei' || skuIsJimei(sku) || !individualSalesOperator(operator))
      if (missingName || missingOwner) gaps.push([sku, source, units])
    }
  }
  if (!gaps.length) return []
  return [
    db
      .prepare(`INSERT INTO product_sales_gaps(seller,sku_key,source,sku,units,seen_at)
    SELECT ?1,upper(json_extract(value,'$[0]')),json_extract(value,'$[1]'),json_extract(value,'$[0]'),
      json_extract(value,'$[2]'),?2 FROM json_each(?3) WHERE 1
    ON CONFLICT(seller,sku_key,source) DO UPDATE SET sku=excluded.sku,units=excluded.units,seen_at=excluded.seen_at
      WHERE excluded.seen_at>=product_sales_gaps.seen_at`)
      .bind(seller, seenAt, JSON.stringify(gaps)),
  ]
}

export async function pendingSalesProducts(
  db: D1Database,
  seller: string,
  now = new Date(),
): Promise<PendingSalesProduct[]> {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString()
  const [history, saved] = await Promise.all([
    db
      .prepare(`SELECT id,report_json,updated_at FROM daily_sales_runs
      WHERE updated_at>=? AND status='ready'
        AND (id GLOB 'daily-sales-slot-*' OR id GLOB 'daily-sales-auto-*')
        AND json_extract(report_json,'$.seller')=?`)
      .bind(since, seller)
      .all<{ id: string; report_json: string; updated_at: string }>(),
    db
      .prepare('SELECT sku,source,units,seen_at AS seenAt FROM product_sales_gaps WHERE seller=?')
      .bind(seller)
      .all<Observation>(),
  ])
  const candidates = new Map<string, Omit<Observation, 'source'> & { sources: Set<Source> }>()
  function add({ sku, units, seenAt, source }: Observation) {
    if (!sku || units <= 0) return
    const key = sku.toUpperCase()
    const existing = candidates.get(key)
    const sources = existing?.sources ?? new Set<Source>()
    sources.add(source)
    if (!existing || seenAt > existing.seenAt) candidates.set(key, { sku, units, seenAt, sources })
  }
  for (const row of saved.results) add(row)
  for (const run of history.results) {
    const report = JSON.parse(run.report_json) as DailySalesReport
    for (const [source, rows] of reportProducts(run.id, report)) {
      for (const [sku, units] of rows ?? []) {
        add({ sku, units, source, seenAt: report.window?.end ?? run.updated_at })
      }
    }
  }
  if (!candidates.size) return []
  const skus = [...candidates.values()].map(({ sku }) => sku)
  const [attributes, ownerOf, groups, prefixes, cOwners] = await Promise.all([
    readProductSalesAttributes(db, skus),
    salesSkuOwners(db, seller, skus),
    salesTeamMembers(db),
    salesSkuTeamPrefixes(db, seller),
    cSalesOwners(db),
  ])
  const teamByAccount = new Map<string, ProductTeam>()
  for (const teamKey of productTeamKeys) {
    for (const accountId of groups[teamKey]) teamByAccount.set(accountId, teamKey)
  }
  const identities = await readSalesProductIdentities(db, seller, skus, attributes)
  cOwners.sort((a, b) => b.prefix.length - a.prefix.length)
  const pending: PendingSalesProduct[] = []
  for (const { sku, units, seenAt, sources } of candidates.values()) {
    const attr = attributes.get(sku)
    const identity = identities.get(sku)
    const knownNames = [...sources].map((source) => nameResolvers[source](sku))
    const missingName = !identity?.name && !attr?.name && knownNames.some((name) => !name)
    const prefixTeam = matchSkuTeam(sku, prefixes)
    const ownerAccountId = ownerOf(sku)
    const ownerTeam = ownerAccountId ? teamByAccount.get(ownerAccountId) : undefined
    const resolvedCode = attr?.code || productCode(sku.toUpperCase())
    const upperSku = sku.toUpperCase()
    const legacyJimei =
      skuIsJimei(sku) ||
      resolvedCode.startsWith('HUJM') ||
      resolvedCode.startsWith('H4JM') ||
      upperSku.startsWith('HUJM') ||
      upperSku.startsWith('H4JM')
    const entityTeam: PendingSalesProduct['team'] =
      prefixTeam === 'jimei'
        ? 'jimei'
        : skuIsJimei(sku) && (!prefixTeam || prefixTeam === 'c')
          ? 'jimei'
          : (prefixTeam ??
            (ownerTeam === 'c' && legacyJimei ? 'jimei' : ownerTeam) ??
            (legacyJimei || sources.has('jimei') ? 'jimei' : sources.has('c') ? 'c' : null))
    const missingOwner =
      !attr?.operator &&
      (entityTeam === 'c'
        ? !cSalesOwner(sku, cOwners)
        : entityTeam === 'jimei'
          ? ownerTeam !== 'jimei'
          : !!prefixTeam || !ownerAccountId)
    if (missingName || missingOwner) {
      pending.push({
        sku,
        units,
        seenAt,
        missingName,
        missingOwner,
        code: resolvedCode,
        seriesKey: deriveSeriesKey(sku, attr?.code),
        team: entityTeam,
        name: identity?.name || attr?.name || knownNames.find(Boolean) || null,
      })
    }
  }
  return pending.sort(
    (a, b) => b.seenAt.localeCompare(a.seenAt) || b.units - a.units || a.sku.localeCompare(b.sku),
  )
}
