import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { readProductNames } from '../product-data/records'
import { sourceMarket } from './source'

const band = z
  .object({
    min: z.number().int().min(1),
    max: z.number().int().min(1).nullable(),
    target: z.number().int().min(1),
  })
  .strict()
const rulesInput = z
  .object({
    days: z.number().int().min(1).max(30),
    bands: z.array(band).min(1).max(20),
    revision: z.number().int().positive(),
  })
  .strict()

const invalid = (message: string) => new PublicError('INVALID_INPUT', message, 400)
const conflict = (message: string) => new PublicError('CONFLICT', message, 409)
const skuSchema = z.string().trim().min(1).max(512)

export async function salesRules(db: D1Database) {
  const saved = await db
    .prepare(`SELECT sales_window_days AS days,sales_bands_json AS bands,sales_rules_revision AS revision
    FROM inventory_automatic_settings WHERE singleton=1`)
    .first<{
      days: number
      bands: string
      revision: number
    }>()
  if (!saved) throw conflict('补货规则暂不可用。')
  return { ...saved, bands: z.array(band).parse(JSON.parse(saved.bands)) }
}

export async function saveSalesRules(db: D1Database, input: unknown, now = Date.now()) {
  const parsed = rulesInput.safeParse(input)
  if (!parsed.success) throw invalid('请填写 1–30 天的统计周期、有效销量区间和正整数目标库存。')
  const { days, bands, revision } = parsed.data
  bands.sort((a, b) => a.min - b.min)
  for (const [index, current] of bands.entries()) {
    const previous = bands[index - 1]
    if (current.max !== null && current.max < current.min) throw invalid('销量上限须大于或等于下限。')
    if (previous && (previous.max === null || previous.max >= current.min))
      throw invalid('销量区间不能重叠。')
  }
  const [result] = await db.batch([
    db
      .prepare(`UPDATE inventory_automatic_settings
      SET sales_window_days=?,sales_bands_json=?,sales_rules_revision=sales_rules_revision+1,
          rolling_sales_enabled=1,activated_after=MAX(COALESCE(activated_after,0),?),updated_at=?
      WHERE singleton=1 AND sales_rules_revision=?`)
      .bind(days, JSON.stringify(bands), now, now, revision),
    db.prepare('DELETE FROM inventory_rolling_sales_cache WHERE changes()=1'),
  ])
  if (!result.meta.changes) throw conflict('补货规则已被更新，请刷新页面后重试。')
  return { days, bands, revision: revision + 1 }
}

async function activeSeller(db: D1Database) {
  return (
    (
      await db
        .prepare('SELECT seller FROM title_audit_store WHERE singleton=1')
        .first<{ seller: string }>()
    )?.seller ?? null
  )
}

// Bind the published snapshot before walking the SKU index so the query can stop after one page.
const currentCatalog = `SELECT c.generation,snap.scope,snap.seq FROM inventory_source_current c
  JOIN inventory_source_runs run ON run.id=c.generation AND run.state='COMPLETE' AND run.marketplace=?2
  LEFT JOIN inventory_catalog_runs snap ON snap.generation=c.generation
  WHERE c.seller=?1 AND COALESCE(snap.retained,1)=1`
const listed = `r.listings_chunk IS NOT NULL AND r.channel IN('JIT','J1T') AND r.catalog_deleted=0`

export async function searchListedSkus(db: D1Database, input: unknown) {
  const parsed = z
    .object({
      query: z.string().trim().max(512).default(''),
      after: skuSchema.optional(),
    })
    .strict()
    .safeParse(input)
  if (!parsed.success) throw invalid('请输入有效 SKU。')
  const seller = await activeSeller(db)
  const empty = { seller, rows: [], next: null }
  if (!seller) return empty
  const current = await db
    .prepare(currentCatalog)
    .bind(seller, sourceMarket)
    .first<{ generation: string; scope: string | null; seq: number | null }>()
  if (!current) return empty
  const limit = 40
  const { query, after } = parsed.data
  const filter = `${listed} AND r.sku>?3 AND instr(upper(r.sku),upper(?4))>0 ORDER BY r.sku LIMIT ?5`
  const statement =
    current.seq === null
      ? db
          .prepare(`SELECT r.sku FROM inventory_source_rows r
        WHERE r.generation=?1 AND ?2 IS NULL AND ${filter}`)
          .bind(current.generation, null, after ?? '', query, limit + 1)
      : db
          .prepare(`SELECT r.sku FROM inventory_source_rows r INDEXED BY inventory_catalog_sku
        WHERE r.catalog_scope=?1 AND r.catalog_seq<=?2
          AND EXISTS (SELECT 1 FROM inventory_source_runs origin WHERE origin.id=r.generation AND origin.state='COMPLETE')
          AND NOT EXISTS (SELECT 1 FROM inventory_source_rows newer
            JOIN inventory_source_runs origin ON origin.id=newer.generation AND origin.state='COMPLETE'
            WHERE newer.catalog_scope=r.catalog_scope AND newer.sku=r.sku
              AND newer.catalog_seq>r.catalog_seq AND newer.catalog_seq<=?2)
          AND ${filter}`)
          .bind(current.scope, current.seq, after ?? '', query, limit + 1)
  const { results } = await statement.all<{ sku: string }>()
  const page = results.slice(0, limit)
  const names = page.length
    ? await readProductNames(
        db,
        seller,
        page.map(({ sku }) => sku),
      )
    : new Map<string, string>()
  return {
    seller,
    rows: page.map(({ sku }) => ({ sku, name: names.get(sku) ?? null })),
    next: results.length > limit ? (page.at(-1)?.sku ?? null) : null,
  }
}

export async function blockedSkus(db: D1Database) {
  const seller = await activeSeller(db)
  if (!seller) return { seller, rows: [] }
  const { results } = await db
    .prepare(`SELECT sku,include_variants FROM inventory_replenishment_blocked_skus
    WHERE seller=? AND marketplace=? ORDER BY sku`)
    .bind(seller, sourceMarket)
    .all<{ sku: string; include_variants: number }>()
  return {
    seller,
    rows: results.map((row) => ({ sku: row.sku, appliesToVariants: row.include_variants === 1 })),
  }
}

export async function changeBlockedSkus(db: D1Database, input: unknown) {
  const parsed = z
    .object({
      seller: z.string().min(1).max(128),
      add: z.array(skuSchema).max(200).default([]),
      remove: z.array(skuSchema).max(200).default([]),
    })
    .strict()
    .safeParse(input)
  if (!parsed.success) throw invalid('请选择要调整的 SKU。')
  const { seller, add, remove } = parsed.data
  if (seller !== (await activeSeller(db))) throw conflict('当前店铺已切换，请重新选择 SKU。')
  const added = [...new Set(add)]
  if (added.length && remove.length) throw invalid('请分别添加和解除禁补。')
  if (added.length) {
    // The count and insert are one SQL statement so an updated catalog cannot save a partial selection.
    const { results } = await db
      .prepare(`WITH current AS (${currentCatalog}), selected AS (
      SELECT r.sku FROM current c CROSS JOIN json_each(?3) requested
      JOIN inventory_source_rows r ON r.sku=requested.value AND r.generation=CASE
        WHEN c.seq IS NULL THEN c.generation ELSE (
          SELECT v.generation FROM inventory_source_rows v
          JOIN inventory_source_runs origin ON origin.id=v.generation AND origin.state='COMPLETE'
          WHERE v.catalog_scope=c.scope AND v.sku=requested.value AND v.catalog_seq<=c.seq
          ORDER BY v.catalog_seq DESC LIMIT 1
        ) END
      WHERE ${listed}
    )
    INSERT INTO inventory_replenishment_blocked_skus(seller,marketplace,sku)
    SELECT ?1,?2,sku FROM selected WHERE (SELECT COUNT(*) FROM selected)=?4
      AND ?1=(SELECT seller FROM title_audit_store WHERE singleton=1)
    ON CONFLICT(seller,marketplace,sku) DO UPDATE SET sku=excluded.sku
    RETURNING sku`)
      .bind(seller, sourceMarket, JSON.stringify(added), added.length)
      .all<{ sku: string }>()
    if (results.length !== added.length) throw conflict('部分 SKU 已不在当前上架清单，请重新选择。')
  } else if (remove.length) {
    await db
      .prepare(`DELETE FROM inventory_replenishment_blocked_skus
      WHERE seller=?1 AND marketplace=?2 AND sku IN (SELECT value FROM json_each(?3))
        AND ?1=(SELECT seller FROM title_audit_store WHERE singleton=1)`)
      .bind(seller, sourceMarket, JSON.stringify(remove))
      .run()
  }
  return blockedSkus(db)
}
