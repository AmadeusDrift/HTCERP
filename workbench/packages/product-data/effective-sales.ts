import { salesSkuOwners, salesTeamMembers } from '../store-sales/assignments'
import { cSalesOwner, cSalesOwners } from '../store-sales/c-team'
import { dailySalesSkuTeam, skuIsJimei } from '../store-sales/daily'
import { productAttributeRows, readProductRecords } from './records'
import { isCGroupProduct } from './sku'
import {
  individualSalesOperator,
  matchSkuTeam,
  type ProductTeam,
  type SkuTeamPrefix,
  salesSkuTeamPrefixes,
} from './team-prefixes'

export type ProductSalesAttributions = Record<string, { team?: ProductTeam; operator?: string }>

export async function productSalesAttributions(
  db: D1Database,
  seller: string | null,
): Promise<ProductSalesAttributions> {
  const products = productAttributeRows(await readProductRecords(db)).flatMap((row) => {
    const code = String(row[2] ?? '')
      .trim()
      .toUpperCase()
    const sku = String(row[3] || code).trim()
    return code && sku ? [{ row, code, sku }] : []
  })
  const keys = [...new Set(products.map(({ sku }) => sku))]
  const [ownerOf, groups, prefixes, cOwners, confirmed, accounts] = await Promise.all([
    seller ? salesSkuOwners(db, seller, keys) : Promise.resolve(() => undefined),
    salesTeamMembers(db),
    seller ? salesSkuTeamPrefixes(db, seller) : Promise.resolve([] as SkuTeamPrefix[]),
    cSalesOwners(db),
    db.prepare('SELECT sku,team FROM daily_sales_sku_teams').all<{ sku: string; team: ProductTeam }>(),
    db
      .prepare("SELECT id,username FROM accounts WHERE active=1 AND role IN ('operator','admin')")
      .all<{ id: string; username: string }>(),
  ])
  const teamByAccount = new Map(
    Object.entries(groups).flatMap(([team, ids]) => ids.map((id) => [id, team as ProductTeam] as const)),
  )
  const legacyTeamBySku = new Map(confirmed.results.map(({ sku, team }) => [sku.toUpperCase(), team]))
  const accountNames = new Map(accounts.results.map(({ id, username }) => [id, username]))
  cOwners.sort((a, b) => b.prefix.length - a.prefix.length)
  return Object.fromEntries(
    products.map(({ row, code, sku }) => {
      const key = sku.toUpperCase()
      const matchedPrefixTeam = matchSkuTeam(sku, prefixes)
      const legacyJimei =
        skuIsJimei(sku) ||
        code.startsWith('HUJM') ||
        code.startsWith('H4JM') ||
        key.startsWith('HUJM') ||
        key.startsWith('H4JM')
      const account = ownerOf(sku)
      const priorTeam = account ? teamByAccount.get(account) : legacyTeamBySku.get(key)
      const fallbackC = isCGroupProduct(
        code,
        String(row[0] ?? '')
          .trim()
          .toUpperCase(),
        matchedPrefixTeam,
      )
      const team: ProductTeam | undefined =
        matchedPrefixTeam === 'jimei'
          ? 'jimei'
          : skuIsJimei(sku) && (!matchedPrefixTeam || matchedPrefixTeam === 'c')
            ? 'jimei'
            : (matchedPrefixTeam ??
              (priorTeam === 'jimei'
                ? 'jimei'
                : priorTeam === 'c' && legacyJimei
                  ? 'jimei'
                  : (dailySalesSkuTeam(sku, priorTeam) ??
                    (legacyJimei ? 'jimei' : fallbackC ? 'c' : undefined))))
      const operator =
        individualSalesOperator(typeof row[1] === 'string' ? row[1] : undefined) ??
        (team === 'c'
          ? cSalesOwner(sku, cOwners)
          : team === 'jimei' && priorTeam !== 'jimei'
            ? undefined
            : accountNames.get(account ?? ''))
      return [key, { team, operator }]
    }),
  )
}
