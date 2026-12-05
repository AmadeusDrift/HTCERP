import { salesSkuOwners, salesTeamMembers } from './assignments'
import { aggregateDailySales, type DailySalesGroups } from './daily'
import { salesSkuTeamPrefixes } from './team-rules'

export type SyncedSale = { sku: string | null; units: number }

export async function aggregateSyncedSales(
  db: D1Database,
  seller: string,
  date: string,
  sales: SyncedSale[],
  collectJitDetails = false,
  useLegacySkuTeams = true,
) {
  const skus = sales.flatMap(({ sku }) => (sku ? [sku] : []))
  const [ownerOf, { results }, groups, teamPrefixes] = await Promise.all([
    salesSkuOwners(db, seller, skus),
    useLegacySkuTeams
      ? db
          .prepare('SELECT sku,team FROM daily_sales_sku_teams')
          .all<{ sku: string; team: keyof DailySalesGroups }>()
      : { results: [] },
    salesTeamMembers(db),
    salesSkuTeamPrefixes(db, seller),
  ])
  const confirmed = new Map(results.map(({ sku, team }) => [sku, team]))
  const orders = [
    { id: 'cached-sales-by-sku', items: sales.map((line, index) => ({ ...line, id: String(index) })) },
  ]
  const value = aggregateDailySales(
    date,
    orders,
    ownerOf,
    groups,
    (sku) => confirmed.get(sku),
    collectJitDetails,
    teamPrefixes,
  )
  return { value, ownerOf, teamPrefixes }
}
