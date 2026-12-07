import { salesSkuOwners, salesTeamMembers } from '../store-sales/assignments'
import {
  type DailySalesTeam,
  dailySalesSkuTeam,
  dailySalesTeams,
  skuIsJimei,
} from '../store-sales/daily'
import { matchSkuTeam, salesSkuTeamPrefixes } from '../store-sales/team-rules'

export async function fiveUnitNewListings(db: D1Database, seller: string, skus: string[]) {
  if (!skus.length) return new Set<string>()
  const [ownerOf, groups, prefixes, { results }] = await Promise.all([
    salesSkuOwners(db, seller, skus),
    salesTeamMembers(db),
    salesSkuTeamPrefixes(db, seller),
    db
      .prepare(
        'SELECT sku,team FROM daily_sales_sku_teams WHERE sku IN (SELECT value FROM json_each(?))',
      )
      .bind(JSON.stringify(skus))
      .all<{ sku: string; team: DailySalesTeam }>(),
  ])
  const confirmed = new Map(results.map(({ sku, team }) => [sku, team]))
  return new Set(
    skus.filter((sku) => {
      const explicit = matchSkuTeam(sku, prefixes)
      if (explicit) return explicit === 'a' || explicit === 'b'
      if (skuIsJimei(sku)) return false
      const owner = ownerOf(sku)
      const assigned = owner
        ? dailySalesTeams.find((team) => groups[team].includes(owner))
        : confirmed.get(sku)
      const team = dailySalesSkuTeam(sku, assigned)
      return team === 'a' || team === 'b'
    }),
  )
}
