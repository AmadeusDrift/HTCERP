export const u2InventorySeller = 'A39SUWL7QNLD9M'
const maxObservationAge = 10 * 60_000
export type SellableObservation = { sku: string; sellable: number; sourceAt: number }

export async function cacheSellableStock(
  db: D1Database,
  seller: string,
  revision: string,
  rows: SellableObservation[],
) {
  if (seller !== u2InventorySeller || !rows.length) return
  // Only the orders lane consumes this cache. Once its watermark passes an
  // observation's freshness window, no subsequent order batch can use it.
  await db
    .prepare(`INSERT INTO u2_stock_observation_cache(seller,revision,sku,sellable,source_at)
    SELECT ?1,?2,value->>'$.sku',value->>'$.sellable',value->>'$.sourceAt' FROM json_each(?3)
    WHERE value->>'$.sourceAt' >= COALESCE((SELECT watermark-?4 FROM inventory_delta_cursors
      WHERE seller=?1 AND revision=?2 AND lane='orders' AND last_success_at>0),0)
    ON CONFLICT(seller,revision,sku) DO UPDATE SET sellable=excluded.sellable,source_at=excluded.source_at
    WHERE excluded.source_at>u2_stock_observation_cache.source_at`)
    .bind(seller, revision, JSON.stringify(rows), maxObservationAge)
    .run()
}

export async function recentSellableStock(
  db: D1Database,
  seller: string,
  revision: string,
  skus: string[],
  through: number,
) {
  if (seller !== u2InventorySeller || !skus.length) return new Map<string, number>()
  const { results } = await db
    .prepare(`SELECT c.sku,c.sellable FROM json_each(?) s
    JOIN u2_stock_observation_cache c ON c.sku=s.value
    WHERE c.seller=? AND c.revision=? AND c.source_at BETWEEN ? AND ?`)
    .bind(JSON.stringify(skus), seller, revision, through - maxObservationAge, through)
    .all<{ sku: string; sellable: number }>()
  return new Map(results.map((row) => [row.sku, row.sellable]))
}
