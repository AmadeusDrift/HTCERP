import { marketplace } from '../weekly-feedback/model'
import type { DailySalesGroups } from './daily'

export type SkuTeamPrefix = { prefix: string; team: keyof DailySalesGroups }

export const skuTeamNames = { a: 'A组', b: 'B组', c: 'C组' } as const

export async function salesSkuTeamPrefixes(db: D1Database, seller: string) {
  const { results } = await db.prepare(`SELECT prefix,team FROM sku_team_prefixes
    WHERE seller=? AND marketplace=? ORDER BY length(prefix) DESC,prefix`)
    .bind(seller, marketplace).all<SkuTeamPrefix>()
  return results
}

export function matchSkuTeam(sku: string, prefixes: readonly SkuTeamPrefix[]) {
  const key = sku.toUpperCase()
  return prefixes.find(({ prefix }) => key.startsWith(prefix))?.team
}
