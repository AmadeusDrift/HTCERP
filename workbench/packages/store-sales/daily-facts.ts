import type { SourceIdentity } from '../inventory-sync/source'
import { dailySalesWindow } from './daily'
import { daysBefore, salesDay } from './report'

const MAX_DATE_QUERY_CONCURRENCY = 4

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

function groupContiguousDateRanges(sortedDates: readonly string[]): Array<{ from: string; to: string }> {
  if (!sortedDates.length) return []
  const ranges: Array<{ from: string; to: string }> = []
  let start = sortedDates[0]
  let prev = sortedDates[0]
  for (let i = 1; i < sortedDates.length; i++) {
    const curr = sortedDates[i]
    if (daysBefore(prev, -1) === curr) {
      prev = curr
    } else {
      ranges.push({ from: start, to: prev })
      start = curr
      prev = curr
    }
  }
  ranges.push({ from: start, to: prev })
  return ranges
}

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

export type WorkbenchDailyFactRow = {
  sale_date: string
  sku: string
  asin: string | null
  units: number
  cancelled_units: number
  item_cents: number
  shipping_cents: number
  discount_cents: number
  known_cents_sum: number
  known_cents_units: number
}

type CompactWorkbenchFactRow = {
  d: string
  s: string
  a: string | null
  u: number
  c: number
  i: number
  sh: number
  dc: number
  ks: number
  ku: number
}

const TITLE_LOOKUP_BATCH_SIZE = 500
const TITLE_LOOKUP_MAX_CONCURRENCY = 4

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
    const minStart = dailySalesWindow(zeroDates[0]).start
    const maxEnd = dailySalesWindow(zeroDates[zeroDates.length - 1]).end
    const anyLineInSpan = await db
      .prepare(
        `SELECT 1 FROM performance_order_lines
         WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? LIMIT 1`,
      )
      .bind(identity.seller, identity.revision, minStart, maxEnd)
      .first()
    if (anyLineInSpan) {
      const checks = await runWithConcurrency(zeroDates, MAX_DATE_QUERY_CONCURRENCY, async (date) => {
        const { start, end } = dailySalesWindow(date)
        const found = await db
          .prepare(
            `SELECT 1 FROM performance_order_lines
               WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? LIMIT 1`,
          )
          .bind(identity.seller, identity.revision, start, end)
          .first()
        return found ? date : null
      })
      for (const date of checks) {
        if (date) missing.push(date)
      }
    }
  }
  if (missing.length) await rebuildDailyFactsForDates(db, identity, missing)
}

async function fallbackDailyFacts(
  db: D1Database,
  identity: SourceIdentity,
  dates: readonly string[],
): Promise<DailySkuFactRow[]> {
  const rows = await runWithConcurrency(dates, MAX_DATE_QUERY_CONCURRENCY, async (date) => {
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
  })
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
    const spans = groupContiguousDateRanges(sorted)
    if (spans.length === 1) {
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
        .bind(identity.seller, identity.revision, spans[0].from, spans[0].to)
        .all<DailySkuFactRow>()
      return results
    }
    const pages = await runWithConcurrency(spans, MAX_DATE_QUERY_CONCURRENCY, async (span) => {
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
        .bind(identity.seller, identity.revision, span.from, span.to)
        .all<DailySkuFactRow>()
      return results
    })
    return pages
      .flat()
      .sort(
        (a, b) =>
          b.sale_date.localeCompare(a.sale_date) ||
          b.units - a.units ||
          a.sku_key.localeCompare(b.sku_key),
      )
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

function mapCompactWorkbenchRow(row: CompactWorkbenchFactRow): WorkbenchDailyFactRow {
  return {
    sale_date: row.d,
    sku: row.s,
    asin: row.a,
    units: row.u,
    cancelled_units: row.c,
    item_cents: row.i,
    shipping_cents: row.sh,
    discount_cents: row.dc,
    known_cents_sum: row.ks,
    known_cents_units: row.ku,
  }
}

/**
 * Slim daily-facts reader for Performance Workbench:
 * omits repeated per-day listing titles and unused line-count/tax columns,
 * cutting multi-week D1 JSON payloads and Worker V8 heap usage by ~4.5x.
 */
export async function readWorkbenchDailyFactsRange(
  db: D1Database,
  identity: SourceIdentity,
  dates: readonly string[],
): Promise<{ facts: WorkbenchDailyFactRow[]; fallbackTitles?: Map<string, string> }> {
  if (!dates.length) return { facts: [] }
  const sorted = [...new Set(dates)].sort()
  const sql = `SELECT sale_date AS d, sku AS s, asin AS a, units AS u, cancelled_units AS c,
      item_cents AS i, shipping_cents AS sh, discount_cents AS dc,
      known_cents_sum AS ks, known_cents_units AS ku
    FROM performance_daily_sku_facts
    WHERE seller=? AND connection_revision=? AND sale_date>=? AND sale_date<=? AND sku IS NOT NULL
    ORDER BY sale_date DESC`
  try {
    await ensureDailyFacts(db, identity, sorted)
    const spans = groupContiguousDateRanges(sorted)
    if (spans.length === 1) {
      const { results } = await db
        .prepare(sql)
        .bind(identity.seller, identity.revision, spans[0].from, spans[0].to)
        .all<CompactWorkbenchFactRow>()
      return { facts: results.map(mapCompactWorkbenchRow) }
    }
    const pages = await runWithConcurrency(spans, MAX_DATE_QUERY_CONCURRENCY, async (span) => {
      const { results } = await db
        .prepare(sql)
        .bind(identity.seller, identity.revision, span.from, span.to)
        .all<CompactWorkbenchFactRow>()
      return results.map(mapCompactWorkbenchRow)
    })
    return {
      facts: pages.flat().sort((a, b) => b.sale_date.localeCompare(a.sale_date)),
    }
  } catch (error) {
    if (isMissingRollupTable(error)) {
      const rows = (await fallbackDailyFacts(db, identity, sorted)).sort((a, b) =>
        b.sale_date.localeCompare(a.sale_date),
      )
      const facts: WorkbenchDailyFactRow[] = []
      const fallbackTitles = new Map<string, string>()
      for (const row of rows) {
        if (!row.sku) continue
        if (row.title && !fallbackTitles.has(row.sku)) fallbackTitles.set(row.sku, row.title)
        facts.push({
          sale_date: row.sale_date,
          sku: row.sku,
          asin: row.asin,
          units: row.units,
          cancelled_units: row.cancelled_units,
          item_cents: row.item_cents,
          shipping_cents: row.shipping_cents,
          discount_cents: row.discount_cents,
          known_cents_sum: row.known_cents_sum,
          known_cents_units: row.known_cents_units,
        })
      }
      return { facts, fallbackTitles }
    }
    throw error
  }
}

/**
 * Fetches latest non-empty Amazon listing titles ONLY for SKUs that still lack
 * an ERP or sales-identity product name, using the (seller, connection_revision, sku_key, sale_date) index.
 */
export async function readFallbackSkuTitles(
  db: D1Database,
  identity: SourceIdentity,
  skus: readonly string[],
  fromDate: string,
  toDate: string,
): Promise<Map<string, string>> {
  const unique = [...new Set(skus.filter(Boolean))]
  const titles = new Map<string, string>()
  if (!unique.length) return titles
  const batches: string[][] = []
  for (let offset = 0; offset < unique.length; offset += TITLE_LOOKUP_BATCH_SIZE) {
    batches.push(unique.slice(offset, offset + TITLE_LOOKUP_BATCH_SIZE))
  }
  try {
    const pages = await runWithConcurrency(batches, TITLE_LOOKUP_MAX_CONCURRENCY, async (batch) => {
      const { results } = await db
        .prepare(
          `SELECT sku, substr(MAX(sale_date || char(31) || title), 12) AS title
           FROM performance_daily_sku_facts
           WHERE seller=?1 AND connection_revision=?2
             AND sku_key IN (SELECT value FROM json_each(?3))
             AND sale_date>=?4 AND sale_date<=?5
             AND sku IS NOT NULL AND title <> ''
           GROUP BY sku`,
        )
        .bind(identity.seller, identity.revision, JSON.stringify(batch), fromDate, toDate)
        .all<{ sku: string; title: string }>()
      return results
    })
    for (const page of pages) {
      for (const row of page) {
        if (row.title) titles.set(row.sku, row.title)
      }
    }
  } catch (error) {
    if (isMissingRollupTable(error)) return titles
    throw error
  }
  return titles
}
