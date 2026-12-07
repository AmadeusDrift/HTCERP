import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { marketplace } from '../weekly-feedback/model'
import { deriveU4SkuPattern, resolveInheritedU2Seller } from '../weekly-feedback/owner-rules'

export const productTeamKeys = ['a', 'b', 'c', 'jimei'] as const
export type ProductTeam = (typeof productTeamKeys)[number]
export type SkuTeamPrefix = { prefix: string; team: ProductTeam }
export type SalesSkuTeamChange = SkuTeamPrefix & { previousTeam?: ProductTeam }
export type ProductTeamOwners = Record<ProductTeam, string[]>
export type ProductOwnerAccount = { id: string; username: string; team: ProductTeam | null }
export const skuTeamNames = { a: 'A组', b: 'B组', c: 'C组', jimei: '集美' } as const

export function individualSalesOperator(operator: string | null | undefined) {
  const name = operator?.replace(/\s+/g, ' ').trim()
  return name &&
    !/^(?:A|B|C|AB|HUC|JA|JM|NI|VT|WE|MI|AB?\s*组|[BC]\s*组|集美|未分配|待分配|待分配运营)$/.test(name)
    ? name
    : undefined
}

export async function salesSkuTeamPrefixes(db: D1Database, seller: string) {
  const { results: own } = await db
    .prepare(`SELECT prefix,team FROM sku_team_prefixes
    WHERE seller=? AND marketplace=? ORDER BY length(prefix) DESC,prefix`)
    .bind(seller, marketplace)
    .all<SkuTeamPrefix>()
  const u2Seller = await resolveInheritedU2Seller(db, seller)
  if (!u2Seller) return own

  const { results: inherited } = await db
    .prepare(`SELECT prefix,team FROM sku_team_prefixes
    WHERE seller=? AND marketplace=? ORDER BY length(prefix) DESC,prefix`)
    .bind(u2Seller, marketplace)
    .all<SkuTeamPrefix>()
  const byPrefix = new Map(own.map((row) => [row.prefix.toUpperCase(), row]))
  for (const row of inherited) {
    const h4 = deriveU4SkuPattern(row.prefix)
    if (h4 && !byPrefix.has(h4)) byPrefix.set(h4, { prefix: h4, team: row.team })
    const upper = row.prefix.toUpperCase()
    if (!byPrefix.has(upper)) byPrefix.set(upper, row)
  }
  return [...byPrefix.values()].sort(
    (a, b) => b.prefix.length - a.prefix.length || a.prefix.localeCompare(b.prefix),
  )
}

export function matchSkuTeam(sku: string, prefixes: readonly SkuTeamPrefix[]) {
  const key = sku.toUpperCase()
  return prefixes.find(({ prefix }) => key.startsWith(prefix))?.team
}

export async function productTeamOwners(db: D1Database): Promise<ProductTeamOwners> {
  const { results } = await db
    .prepare(`SELECT t.team, a.username AS name FROM daily_sales_team_members t
    JOIN accounts a ON a.id=t.account_id WHERE a.active=1 AND a.role IN ('operator','admin')
    UNION SELECT 'c', owner_name FROM c_team_sales_product_owners ORDER BY name`)
    .all<{ team: ProductTeam; name: string }>()
  const owners: ProductTeamOwners = { a: [], b: [], c: [], jimei: [] }
  for (const { team, name } of results) owners[team].push(name)
  return owners
}

export async function productOwnerAccounts(db: D1Database) {
  const { results } = await db
    .prepare(`SELECT a.id,a.username,t.team FROM accounts a
    LEFT JOIN daily_sales_team_members t ON t.account_id=a.id
    WHERE a.active=1 AND a.role IN ('operator','admin') ORDER BY a.username`)
    .all<ProductOwnerAccount>()
  return results
}

export async function saveProductOwnerAccount(db: D1Database, input: unknown) {
  const parsed = z
    .object({ accountId: z.string().min(1).max(120), team: z.enum(productTeamKeys) })
    .strict()
    .safeParse(input)
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请选择运营账号和运营组。', 400)
  const { accountId, team } = parsed.data
  const saved = await db
    .prepare(`INSERT INTO daily_sales_team_members(team,account_id)
    SELECT ?,id FROM accounts WHERE id=? AND active=1 AND role IN ('operator','admin')
    ON CONFLICT(account_id) DO UPDATE SET team=excluded.team RETURNING account_id`)
    .bind(team, accountId)
    .first()
  if (!saved) throw new PublicError('INVALID_INPUT', '请选择已启用的运营账号。', 400)
  return productOwnerAccounts(db)
}

const salesPrefixSchema = z.object({
  prefix: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[A-Z0-9._-]+$/i)
    .transform((value) => value.toUpperCase()),
  team: z.enum(productTeamKeys),
  previousTeam: z.enum(productTeamKeys).optional(),
})

export function prepareSalesSkuTeamChange(db: D1Database, seller: string, input: unknown) {
  const parsed = salesPrefixSchema.safeParse(input)
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请输入有效的 SKU 前缀并选择运营组。', 400)
  const { prefix, team, previousTeam } = parsed.data
  const guard = `COALESCE((SELECT team FROM sku_team_prefixes WHERE seller=? AND marketplace=? AND prefix=?),?)=?`
  const args = [seller, marketplace, prefix, previousTeam ? '' : team, previousTeam ?? team]
  const statement = db
    .prepare(`INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team)
    SELECT ?,?,?,? WHERE ${guard}
    ON CONFLICT(seller,marketplace,prefix) DO UPDATE SET team=excluded.team RETURNING prefix,team`)
    .bind(seller, marketplace, prefix, team, ...args)
  return { guard, args, statement, prefix, team }
}

export async function addSalesSkuTeamPrefix(db: D1Database, seller: string, input: unknown) {
  const saved = await prepareSalesSkuTeamChange(db, seller, input).statement.first<SkuTeamPrefix>()
  if (!saved) throw new PublicError('CONFLICT', '这个 SKU 前缀与已有分组冲突。', 409)
  return saved
}

const batchSalesPrefixSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            prefix: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .regex(/^[A-Z0-9._-]+$/i)
              .transform((value) => value.toUpperCase()),
            team: z.enum(productTeamKeys),
          })
          .strict(),
      )
      .min(1)
      .max(2000),
  })
  .strict()

export async function batchSaveSalesSkuTeamPrefixes(
  db: D1Database,
  seller: string,
  input: unknown,
): Promise<{ savedCount: number; prefixes: SkuTeamPrefix[] }> {
  const parsed = batchSalesPrefixSchema.safeParse(input)
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '批量运营组数据格式无效。', 400)
  const deduped = new Map<string, ProductTeam>()
  for (const item of parsed.data.items) {
    const existing = deduped.get(item.prefix)
    if (existing && existing !== item.team) {
      throw new PublicError(
        'INVALID_INPUT',
        `前缀 ${item.prefix} 在同一批导入中设置了不同的运营组。`,
        400,
      )
    }
    deduped.set(item.prefix, item.team)
  }
  const statements = [...deduped.entries()].map(([prefix, team]) =>
    db
      .prepare(
        `INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES(?,?,?,?)
        ON CONFLICT(seller,marketplace,prefix) DO UPDATE SET team=excluded.team`,
      )
      .bind(seller, marketplace, prefix, team),
  )
  if (statements.length) await db.batch(statements)
  return { savedCount: deduped.size, prefixes: await salesSkuTeamPrefixes(db, seller) }
}
