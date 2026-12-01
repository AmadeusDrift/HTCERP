import type { Actor } from '../../apps/api/src/access'
import { salesSkuOwners, salesTeamMembers } from './assignments'
import { matchSkuTeam, salesSkuTeamPrefixes } from './team-rules'
export async function visibleOrderRows<T extends { sku: string | null }>(
  db: D1Database,
  actor: Actor,
  seller: string,
  results: T[],
) {
  let rows = results
  if (actor.role !== 'admin') {
    const skus = [...new Set(rows.flatMap((r) => (r.sku ? [r.sku] : [])))]
    const [owners, teams, prefixes] = await Promise.all([
      salesSkuOwners(db, seller, skus),
      salesTeamMembers(db),
      salesSkuTeamPrefixes(db, seller),
    ])
    rows = rows.filter((r) => {
      if (!r.sku) return false
      const team = matchSkuTeam(r.sku, prefixes)
      return team ? teams[team].includes(actor.id) : owners(r.sku) === actor.id
    })
  }
  return rows
}
