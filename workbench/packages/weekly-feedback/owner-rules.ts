import { z } from 'zod'
import { type listingPage, marketplace } from './model'

type Listing = z.infer<typeof listingPage>['items'][number]
const haulAttributes = z.object({
  marketplace_id: z.string().nullish(),
  value: z.unknown().optional(),
  audience: z.unknown().optional(),
})

export function isHaulListing(item: Pick<Listing, 'attributes' | 'offers'>) {
  const attributes = item.attributes
  const includes = (key: string, field: 'value' | 'audience', value: boolean | string) => {
    const entries = attributes?.[key]
    return (
      Array.isArray(entries) &&
      entries.some((raw: unknown) => {
        const entry = haulAttributes.safeParse(raw)
        return (
          entry.success &&
          (!entry.data.marketplace_id || entry.data.marketplace_id === marketplace) &&
          entry.data[field] === value
        )
      })
    )
  }
  return (
    includes('is_value_stores_item', 'value', true) ||
    includes('is_value_store_item', 'value', true) ||
    includes('purchasable_offer', 'audience', 'BZR') ||
    item.offers?.some(
      (offer) => offer.marketplaceId === marketplace && offer.audience?.value === 'BZR',
    ) === true
  )
}

type OwnerRule = {
  match_type: 'prefix' | 'prefix_suffix' | 'contains_suffix'
  pattern: string
  priority: number
  account_id: string
  configured_by: string
  active: number
}

const defaultU2Seller = 'A39SUWL7QNLD9M'

export async function resolveInheritedU2Seller(db: D1Database, seller: string): Promise<string | null> {
  try {
    const isU4 = await db
      .prepare(`SELECT 1 FROM remote_amazon_u4 u
        WHERE u.seller=? AND NOT EXISTS(SELECT 1 FROM title_audit_store s WHERE s.singleton=1 AND s.seller=u.seller)
        UNION ALL
        SELECT 1 FROM remote_amazon_devices d
        WHERE d.shop='U4' AND d.seller=? AND NOT EXISTS(SELECT 1 FROM title_audit_store s WHERE s.singleton=1 AND s.seller=d.seller)
        LIMIT 1`)
      .bind(seller, seller)
      .first()
    if (!isU4) return null
    const direct = await db
      .prepare('SELECT seller FROM title_audit_store WHERE singleton=1 AND seller<>? LIMIT 1')
      .bind(seller)
      .first<{ seller: string }>()
    if (direct?.seller) return direct.seller
    return seller !== defaultU2Seller ? defaultU2Seller : null
  } catch {
    return null
  }
}

export function deriveU4SkuPattern(pattern: string): string | null {
  const upper = pattern.toUpperCase()
  return upper.startsWith('HU') && upper.length > 2 ? 'H4' + upper.slice(2) : null
}

export async function feedbackOwnerRules(db: D1Database, seller: string) {
  const own = (
    await db
      .prepare(`SELECT r.*, a.active AND a.role IN ('operator','admin') active
    FROM weekly_feedback_owner_rules r JOIN accounts a ON a.id=r.account_id
    WHERE r.seller=? AND r.marketplace=?
    AND NOT EXISTS(SELECT 1 FROM sku_team_prefixes t
      WHERE t.seller=r.seller AND t.marketplace=r.marketplace AND t.prefix=r.pattern AND t.team IN ('c','jimei') AND r.match_type='prefix')
    ORDER BY r.priority`)
      .bind(seller, marketplace)
      .all<OwnerRule>()
  ).results
  const u2Seller = await resolveInheritedU2Seller(db, seller)
  if (!u2Seller) return own

  const [inherited, ownCPrefixes] = await Promise.all([
    db
      .prepare(`SELECT r.*, a.active AND a.role IN ('operator','admin') active
      FROM weekly_feedback_owner_rules r JOIN accounts a ON a.id=r.account_id
      WHERE r.seller=? AND r.marketplace=?
      AND NOT EXISTS(SELECT 1 FROM sku_team_prefixes t
        WHERE t.seller=r.seller AND t.marketplace=r.marketplace AND t.prefix=r.pattern AND t.team IN ('c','jimei') AND r.match_type='prefix')
      ORDER BY r.priority`)
      .bind(u2Seller, marketplace)
      .all<OwnerRule>(),
    db
      .prepare(
        `SELECT prefix FROM sku_team_prefixes WHERE seller=? AND marketplace=? AND team IN ('c','jimei')`,
      )
      .bind(seller, marketplace)
      .all<{ prefix: string }>(),
  ])
  const blockedC = new Set(ownCPrefixes.results.map((row) => row.prefix.toUpperCase()))
  const seen = new Set(own.map((rule) => `${rule.match_type}|${rule.pattern.toUpperCase()}`))
  const merged = [...own]
  const pushRule = (rule: OwnerRule, pattern: string) => {
    const key = `${rule.match_type}|${pattern.toUpperCase()}`
    if (seen.has(key)) return
    if (rule.match_type === 'prefix' && blockedC.has(pattern.toUpperCase())) return
    seen.add(key)
    merged.push({ ...rule, pattern })
  }
  for (const rule of inherited.results) {
    if (rule.match_type !== 'contains_suffix') {
      const h4Pattern = deriveU4SkuPattern(rule.pattern)
      if (h4Pattern) pushRule(rule, h4Pattern)
    }
    pushRule(rule, rule.pattern)
  }
  return merged.sort((a, b) => a.priority - b.priority || a.pattern.localeCompare(b.pattern))
}

export function matchFeedbackOwner(sku: string, rules: OwnerRule[]) {
  const key = sku.toUpperCase()
  const matches = rules.filter((rule) => {
    const index =
      rule.match_type === 'contains_suffix'
        ? key.indexOf(rule.pattern)
        : key.startsWith(rule.pattern)
          ? 0
          : -1
    return index >= 0 && (rule.match_type === 'prefix' || index + rule.pattern.length < key.length)
  })
  const candidates = matches.filter((rule) => rule.priority === matches[0]?.priority)
  const owner = candidates[0]
  if (!owner?.active || candidates.some((rule) => rule.account_id !== owner.account_id)) return null
  return owner
}

export function automaticFeedbackOwner(db: D1Database, seller: string, sku: string, rules: OwnerRule[]) {
  const owner = matchFeedbackOwner(sku, rules)
  if (!owner) return null
  return db
    .prepare(`INSERT INTO weekly_feedback_owners(seller,marketplace,sku,account_id,source,updated_by,updated_at)
    VALUES(?,?,?,?,'haul-owner-rule',?,?) ON CONFLICT(seller,marketplace,sku) DO NOTHING`)
    .bind(seller, marketplace, sku, owner.account_id, owner.configured_by, new Date().toISOString())
}
