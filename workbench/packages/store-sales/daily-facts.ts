import type { SourceIdentity } from '../inventory-sync/source'
import { dailySalesWindow } from './daily'
import { salesDay } from './report'

export type DailySkuFactRow = {
  sale_date: string
  sku_key: string
  sku: string | null
  asin: string | null
  title: string
  units: number
  cancelled_units: number
  line_count: number
  item_cents: number
  shipping_cents: number
  discount_cents: number
  tax_cents: number
  known_cents_sum: number
  known_cents_units: number
  known_cents_lines: number
  unknown_cents_units: number
  unknown_cents_lines: number
}

export function affectedSaleDates(timestamps: readonly string[]) {
  const dates = new Set<string>()
  for (const iso of timestamps) {
    const ms = Date.parse(iso)
    if (Number.isFinite(ms)) dates.add(salesDay(new Date(ms)))
  }
  return [...dates].sort()
}

function isMissingRollupTable(error: unknown) {
  return (
    error instanceof Error &&
    /no such table:\s*performance_daily_(?:sku_facts|rollup_dates)/i.test(error.message)
  )
}

export async function rebuildDailyFactsForDates(
  db: D1Database,
  identity: SourceIdentity,
  dates: readonly string[],
  updatedAt = new Date().toISOString(),
) {
  const uniqueDates = [...new Set(dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
  if (!uniqueDates.length) return
  try {
    const statements: D1PreparedStatement[] = []
    for (const date of uniqueDates) {
      const { start, end } = dailySalesWindow(date)
      statements.push(
        db
          .prepare(
            'DELETE FROM performance_daily_sku_facts WHERE seller=? AND connection_revision=? AND sale_date=?',
          )
          .bind(identity.seller, identity.revision, date),
        db
          .prepare(`INSERT INTO performance_daily_sku_facts(
          seller,connection_revision,sale_date,sku_key,sku,asin,title,
          units,cancelled_units,line_count,
          item_cents,shipping_cents,discount_cents,tax_cents,
          known_cents_sum,known_cents_units,known_cents_lines,
          unknown_cents_units,unknown_cents_lines,updated_at
        )
        SELECT
          ?1,?2,?3,
          COALESCE(sku, ''),
          sku,
          MAX(asin),
          MAX(title),
          SUM(quantity),
          SUM(CASE WHEN cancelled=1 THEN quantity ELSE 0 END),
          COUNT(*),
          COALESCE(SUM(COALESCE(item_cents, 0)), 0),
          COALESCE(SUM(COALESCE(shipping_cents, 0)), 0),
          COALESCE(SUM(COALESCE(discount_cents, 0)), 0),
          COALESCE(SUM(COALESCE(tax_cents, 0)), 0),
          COALESCE(SUM(CASE WHEN known_cents IS NOT NULL THEN known_cents ELSE 0 END), 0),
          COALESCE(SUM(CASE WHEN known_cents IS NOT NULL THEN quantity ELSE 0 END), 0),
          SUM(CASE WHEN known_cents IS NOT NULL THEN 1 ELSE 0 END),
          COALESCE(SUM(CASE WHEN known_cents IS NULL THEN quantity ELSE 0 END), 0),
          SUM(CASE WHEN known_cents IS NULL THEN 1 ELSE 0 END),
          ?4
        FROM performance_order_lines
        WHERE seller=?1 AND connection_revision=?2 AND purchased_at>=?5 AND purchased_at<?6
        GROUP BY COALESCE(sku, ''), sku`)
          .bind(identity.seller, identity.revision, date, updatedAt, start, end),
        db
          .prepare(`INSERT INTO performance_daily_rollup_dates(seller,connection_revision,sale_date,line_count,updated_at)
        VALUES(
          ?1,?2,?3,
          (SELECT COUNT(*) FROM performance_order_lines WHERE seller=?1 AND connection_revision=?2 AND purchased_at>=?5 AND purchased_at<?6),
          ?4
        )
        ON CONFLICT(seller,connection_revision,sale_date) DO UPDATE SET
          line_count=excluded.line_count,
          updated_at=excluded.updated_at`)
          .bind(identity.seller, identity.revision, date, updatedAt, start, end),
      )
    }
    for (let offset = 0; offset < statements.length; offset += 30) {
      await db.batch(statements.slice(offset, offset + 30))
    }
  } catch (error) {
    if (isMissingRollupTable(error)) return
    throw error
  }
}

export async function ensureDailyFacts(
  db: D1Database,
  identity: SourceIdentity,
  dates: readonly string[],
) {
  const uniqueDates = [...new Set(dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
  if (!uniqueDates.length) return
  const from = uniqueDates[0]
  const to = uniqueDates[uniqueDates.length - 1]
  const { results } = await db
    .prepare(
      `SELECT sale_date, line_count FROM performance_daily_rollup_dates
       WHERE seller=? AND connection_revision=? AND sale_date>=? AND sale_date<=?`,
    )
    .bind(identity.seller, identity.revision, from, to)
    .all<{ sale_date: string; line_count: number }>()
  const existing = new Map(results.map((r) => [r.sale_date, r.line_count]))
  const missing: string[] = []
  const zeroDates: string[] = []
  for (const date of uniqueDates) {
    const count = existing.get(date)
    if (count === undefined) missing.push(date)
    else if (count === 0) zeroDates.push(date)
  }
  if (zeroDates.length) {
    const checks = await Promise.all(
      zeroDates.map(async (date) => {
        const { start, end } = dailySalesWindow(date)
        const found = await db
          .prepare(
            `SELECT 1 FROM performance_order_lines
             WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? LIMIT 1`,
          )
          .bind(identity.seller, identity.revision, start, end)
          .first()
        return found ? date : null
      }),
    )
    for (const date of checks) {
      if (date) missing.push(date)
    }
  }
  if (missing.length) await rebuildDailyFactsForDates(db, identity, missing)
}

async function fallbackDailyFacts(
  db: D1Database,
  identity: SourceIdentity,
  dates: readonly string[],
): Promise<DailySkuFactRow[]> {
  const rows = await Promise.all(
    dates.map(async (date) => {
      const { start, end } = dailySalesWindow(date)
      const { results } = await db
        .prepare(`SELECT
          ?3 AS sale_date,
          COALESCE(sku, '') AS sku_key,
          sku,
          MAX(asin) AS asin,
          MAX(title) AS title,
          SUM(quantity) AS units,
          SUM(CASE WHEN cancelled=1 THEN quantity ELSE 0 END) AS cancelled_units,
          COUNT(*) AS line_count,
          COALESCE(SUM(COALESCE(item_cents, 0)), 0) AS item_cents,
          COALESCE(SUM(COALESCE(shipping_cents, 0)), 0) AS shipping_cents,
          COALESCE(SUM(COALESCE(discount_cents, 0)), 0) AS discount_cents,
          COALESCE(SUM(COALESCE(tax_cents, 0)), 0) AS tax_cents,
          COALESCE(SUM(CASE WHEN known_cents IS NOT NULL THEN known_cents ELSE 0 END), 0) AS known_cents_sum,
          COALESCE(SUM(CASE WHEN known_cents IS NOT NULL THEN quantity ELSE 0 END), 0) AS known_cents_units,
          SUM(CASE WHEN known_cents IS NOT NULL THEN 1 ELSE 0 END) AS known_cents_lines,
          COALESCE(SUM(CASE WHEN known_cents IS NULL THEN quantity ELSE 0 END), 0) AS unknown_cents_units,
          SUM(CASE WHEN known_cents IS NULL THEN 1 ELSE 0 END) AS unknown_cents_lines
        FROM performance_order_lines
        WHERE seller=?1 AND connection_revision=?2 AND purchased_at>=?4 AND purchased_at<?5
        GROUP BY COALESCE(sku, ''), sku`)
        .bind(identity.seller, identity.revision, date, start, end)
        .all<DailySkuFactRow>()
      return results
    }),
  )
  return rows.flat()
}

export async function readDailyFactsRange(
  db: D1Database,
  identity: SourceIdentity,
  dates: readonly string[],
): Promise<DailySkuFactRow[]> {
  if (!dates.length) return []
  const sorted = [...new Set(dates)].sort()
  try {
    await ensureDailyFacts(db, identity, sorted)
    const from = sorted[0]
    const to = sorted[sorted.length - 1]
    const { results } = await db
      .prepare(
        `SELECT sale_date,sku_key,sku,asin,title,units,cancelled_units,line_count,
          item_cents,shipping_cents,discount_cents,tax_cents,
          known_cents_sum,known_cents_units,known_cents_lines,
          unknown_cents_units,unknown_cents_lines
         FROM performance_daily_sku_facts
         WHERE seller=? AND connection_revision=? AND sale_date>=? AND sale_date<=?
         ORDER BY sale_date DESC, units DESC, sku_key ASC`,
      )
      .bind(identity.seller, identity.revision, from, to)
      .all<DailySkuFactRow>()
    return results
  } catch (error) {
    if (isMissingRollupTable(error)) return fallbackDailyFacts(db, identity, sorted)
    throw error
  }
}

export async function readAllMonthlyRollups(
  db: D1Database,
  identity: SourceIdentity,
  fromDate: string,
  toDate: string,
): Promise<DailySkuFactRow[]> {
  // Backfill any dates present in performance_order_lines that are missing from rollups
  const { results } = await db
    .prepare(
      `SELECT sale_date,sku_key,sku,asin,title,units,cancelled_units,line_count,
        item_cents,shipping_cents,discount_cents,tax_cents,
        known_cents_sum,known_cents_units,known_cents_lines,
        unknown_cents_units,unknown_cents_lines
       FROM performance_daily_sku_facts
       WHERE seller=? AND connection_revision=? AND sale_date>=? AND sale_date<=?
       ORDER BY sale_date DESC`,
    )
    .bind(identity.seller, identity.revision, fromDate, toDate)
    .all<DailySkuFactRow>()
  return results
}
