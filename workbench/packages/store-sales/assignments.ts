import { marketplace } from '../weekly-feedback/model'
import { feedbackOwnerRules, matchFeedbackOwner } from '../weekly-feedback/owner-rules'
import type { DailySalesGroups, DailySalesTeam } from './daily'

export async function salesTeamMembers(db: D1Database) {
  const { results } = await db
    .prepare(`SELECT t.team,t.account_id FROM daily_sales_team_members t
      JOIN accounts a ON a.id=t.account_id WHERE a.active=1 AND a.role IN ('operator','admin')`)
    .all<{ team: DailySalesTeam; account_id: string }>()
  const groups: DailySalesGroups = { a: [], b: [], c: [], jimei: [] }
  for (const row of results) groups[row.team].push(row.account_id)
  return groups
}

export async function salesSkuOwners(db: D1Database, seller: string, skus: readonly string[]) {
  const rules = await feedbackOwnerRules(db, seller)
  const assignments = new Map<string, { id: string; source: string }>()
  const unique = [...new Set(skus)]
  const batches: string[][] = []
  for (let offset = 0; offset < unique.length; offset += 500) {
    batches.push(unique.slice(offset, offset + 500))
  }
  const pages = await Promise.all(
    batches.map((batch) =>
      db
        .prepare(`SELECT o.sku,a.id,o.source FROM weekly_feedback_owners o
          JOIN json_each(?3) k ON k.value=o.sku
          JOIN accounts a ON a.id=o.account_id
          WHERE o.seller=?1 AND o.marketplace=?2 AND a.active=1 AND a.role IN ('operator','admin')`)
        .bind(seller, marketplace, JSON.stringify(batch))
        .all<{ sku: string; id: string; source: string }>(),
    ),
  )
  for (const { results } of pages) {
    for (const row of results) assignments.set(row.sku, row)
  }
  return (sku: string) => {
    const saved = assignments.get(sku)
    return saved?.source === 'manual'
      ? saved.id
      : (matchFeedbackOwner(sku, rules)?.account_id ?? saved?.id ?? null)
  }
}
