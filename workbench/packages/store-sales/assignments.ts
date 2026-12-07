import { marketplace } from '../weekly-feedback/model'
import { feedbackOwnerRules } from '../weekly-feedback/owner-rules'
import type { DailySalesGroups, DailySalesTeam } from './daily'

const OWNER_LOOKUP_BATCH_SIZE = 500
const OWNER_LOOKUP_MAX_CONCURRENCY = 4
const OWNER_FULL_SCAN_LIMIT = 10000

type LoadedOwnerRule = Awaited<ReturnType<typeof feedbackOwnerRules>>[number]

type PriorityRuleTier = {
  prefixByFirstChar: Map<string, LoadedOwnerRule[]>
  containsRules: LoadedOwnerRule[]
}

function buildFeedbackOwnerMatcher(rules: readonly LoadedOwnerRule[]) {
  if (!rules.length) return () => null as string | null
  const tiers: PriorityRuleTier[] = []
  let currentPriority: number | null = null
  let currentTier: PriorityRuleTier | null = null
  for (const rule of rules) {
    if (currentTier === null || rule.priority !== currentPriority) {
      currentPriority = rule.priority
      currentTier = { prefixByFirstChar: new Map(), containsRules: [] }
      tiers.push(currentTier)
    }
    if (rule.match_type === 'contains_suffix') {
      currentTier.containsRules.push(rule)
    } else {
      const firstChar = rule.pattern.charAt(0)
      const list = currentTier.prefixByFirstChar.get(firstChar)
      if (list) list.push(rule)
      else currentTier.prefixByFirstChar.set(firstChar, [rule])
    }
  }

  return (sku: string): string | null => {
    const key = sku.toUpperCase()
    const keyLen = key.length
    const firstChar = key.charAt(0)
    for (const tier of tiers) {
      let anyMatch = false
      let accountId: string | null = null
      let active = false
      let conflict = false

      const prefixList = tier.prefixByFirstChar.get(firstChar)
      if (prefixList) {
        for (const rule of prefixList) {
          if (!key.startsWith(rule.pattern)) continue
          if (rule.match_type !== 'prefix' && rule.pattern.length >= keyLen) continue
          if (!anyMatch) {
            anyMatch = true
            accountId = rule.account_id
            active = Boolean(rule.active)
          } else if (rule.account_id !== accountId) {
            conflict = true
            break
          }
        }
      }

      if (!conflict && tier.containsRules.length) {
        for (const rule of tier.containsRules) {
          const index = key.indexOf(rule.pattern)
          if (index < 0 || index + rule.pattern.length >= keyLen) continue
          if (!anyMatch) {
            anyMatch = true
            accountId = rule.account_id
            active = Boolean(rule.active)
          } else if (rule.account_id !== accountId) {
            conflict = true
            break
          }
        }
      }

      if (anyMatch) {
        return active && !conflict ? accountId : null
      }
    }
    return null
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await worker(items[index])
    }
  }
  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, runWorker))
  return results
}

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
  const unique = [...new Set(skus)]
  const loadAssignments = async () => {
    const assignments = new Map<string, { id: string; source: string }>()
    if (!unique.length) return assignments

    if (unique.length <= OWNER_LOOKUP_BATCH_SIZE) {
      const { results } = await db
        .prepare(`SELECT o.sku,a.id,o.source FROM weekly_feedback_owners o
          JOIN accounts a ON a.id=o.account_id
          WHERE o.seller=?1 AND o.marketplace=?2 AND o.sku IN (SELECT value FROM json_each(?3))
            AND a.active=1 AND a.role IN ('operator','admin')`)
        .bind(seller, marketplace, JSON.stringify(unique))
        .all<{ sku: string; id: string; source: string }>()
      for (const row of results) assignments.set(row.sku, row)
      return assignments
    }

    // Fast path: when a seller has <= 10,000 saved owners, one indexed scan avoids dozens of batched D1 round-trips.
    const { results: probe } = await db
      .prepare(`SELECT o.sku,a.id,o.source FROM weekly_feedback_owners o
        JOIN accounts a ON a.id=o.account_id
        WHERE o.seller=?1 AND o.marketplace=?2 AND a.active=1 AND a.role IN ('operator','admin')
        LIMIT ?3`)
      .bind(seller, marketplace, OWNER_FULL_SCAN_LIMIT + 1)
      .all<{ sku: string; id: string; source: string }>()
    if (probe.length <= OWNER_FULL_SCAN_LIMIT) {
      for (const row of probe) assignments.set(row.sku, row)
      return assignments
    }

    const batches: string[][] = []
    for (let offset = 0; offset < unique.length; offset += OWNER_LOOKUP_BATCH_SIZE) {
      batches.push(unique.slice(offset, offset + OWNER_LOOKUP_BATCH_SIZE))
    }
    const pages = await runWithConcurrency(batches, OWNER_LOOKUP_MAX_CONCURRENCY, (batch) =>
      db
        .prepare(`SELECT o.sku,a.id,o.source FROM weekly_feedback_owners o
          JOIN accounts a ON a.id=o.account_id
          WHERE o.seller=?1 AND o.marketplace=?2 AND o.sku IN (SELECT value FROM json_each(?3))
            AND a.active=1 AND a.role IN ('operator','admin')`)
        .bind(seller, marketplace, JSON.stringify(batch))
        .all<{ sku: string; id: string; source: string }>(),
    )
    for (const { results } of pages) {
      for (const row of results) assignments.set(row.sku, row)
    }
    return assignments
  }

  const [rules, assignments] = await Promise.all([feedbackOwnerRules(db, seller), loadAssignments()])
  const matchRuleAccount = buildFeedbackOwnerMatcher(rules)
  return (sku: string) => {
    const saved = assignments.get(sku)
    return saved?.source === 'manual' ? saved.id : (matchRuleAccount(sku) ?? saved?.id ?? null)
  }
}
