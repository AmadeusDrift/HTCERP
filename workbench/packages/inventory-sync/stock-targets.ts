import { peakStockTarget } from './peak-stock'
import { highSalesStockTarget, type OrderedStockTarget } from './rules'

type ElevatedStockTarget = 10 | 15

export type AutomaticStockTargets = {
  rolling: boolean
  bySku: ReadonlyMap<string, OrderedStockTarget>
}

export function automaticOrderedTarget(sku: string, now: number, policy?: AutomaticStockTargets): OrderedStockTarget {
  return policy?.bySku.get(sku) ?? (policy?.rolling === false ? peakStockTarget(sku, now, true) : 5)
}

const salesWindowMs = 72 * 60 * 60_000
const refreshMs = 5 * 60_000

/** Use the shared ERP order facts and publish one target map per seller and connection per five-minute slot. */
export async function rollingSalesTargets(db: D1Database, seller: string, revision: string, now: number) {
  const end = Math.floor(now / refreshMs) * refreshMs
  const read = () => db.prepare(`SELECT targets_json FROM inventory_rolling_sales_cache
    WHERE seller=? AND connection_revision=? AND window_end>=?`)
    .bind(seller, revision, end).first<{ targets_json: string }>()
  let cached = await read()
  if (!cached) {
    cached = await db.prepare(`INSERT INTO inventory_rolling_sales_cache
        (seller,connection_revision,window_end,orders_through,targets_json)
      SELECT ?1,?2,?3,
        (SELECT through_at FROM performance_sync_state WHERE seller=?1 AND connection_revision=?2),
        (SELECT json_group_object(sku,target) FROM (
          SELECT sku,CASE WHEN SUM(quantity)>10 THEN 15 ELSE 10 END AS target
          FROM performance_order_lines
          WHERE seller=?1 AND connection_revision=?2 AND purchased_at>=?4 AND purchased_at<?5
            AND cancelled=0 AND quantity>0
            AND (instr(upper(sku),'JIT')>0 OR instr(upper(sku),'J1T')>0)
          GROUP BY sku HAVING SUM(quantity)>5
        ))
      WHERE NOT EXISTS (SELECT 1 FROM inventory_rolling_sales_cache
        WHERE seller=?1 AND connection_revision=?2 AND window_end>=?3)
      ON CONFLICT(seller,connection_revision) DO UPDATE SET window_end=excluded.window_end,
        orders_through=excluded.orders_through,targets_json=excluded.targets_json
      WHERE excluded.window_end>inventory_rolling_sales_cache.window_end
      RETURNING targets_json`)
      .bind(seller, revision, end, new Date(end - salesWindowMs).toISOString(), new Date(end).toISOString())
      .first<{ targets_json: string }>() ?? await read()
  }
  return new Map(Object.entries(JSON.parse(cached!.targets_json) as Record<string, ElevatedStockTarget>))
}

export async function loadAutomaticStockTargets(
  db: D1Database, seller: string, revision: string, skus: readonly string[], now: number, rolling: boolean,
): Promise<AutomaticStockTargets> {
  if (!skus.length) return { rolling, bySku: new Map() }
  if (rolling) return { rolling, bySku: await rollingSalesTargets(db, seller, revision, now) }
  const { results } = await db.prepare(`SELECT sku FROM inventory_high_sales_skus
    WHERE seller=? AND sku IN (SELECT value FROM json_each(?))`)
    .bind(seller, JSON.stringify(skus)).all<{ sku: string }>()
  return { rolling, bySku: new Map(results.map(({ sku }) => [sku, highSalesStockTarget])) }
}
