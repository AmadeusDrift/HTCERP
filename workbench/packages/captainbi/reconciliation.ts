// Published Captain data covers the store. SP-API performance facts cover US Amazon Haul only.
// Both sides store ordered units and the USD subtotal for the entire item line.
export const comparisonSql = `, captain AS MATERIALIZED (
  SELECT l.order_id,l.item_id,l.sku,l.quantity,l.item_cents
  FROM published p JOIN captainbi_sales_lines l ON l.run_id=p.id
), amazon AS MATERIALIZED (
  SELECT order_id,item_id,sku,quantity,item_cents FROM performance_order_lines
  WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<?
    AND EXISTS(SELECT 1 FROM published)
), coverage AS (
  SELECT coverage_from,through_at FROM performance_sync_state WHERE seller=? AND connection_revision=?
), pairs AS MATERIALIZED (
  SELECT a.order_id,a.item_id,1 AS has_amazon,c.item_id IS NOT NULL AS has_captain,
    a.quantity AS amazon_units,c.quantity AS captain_units,
    c.item_id IS NOT NULL AND (a.sku IS NOT c.sku) AS sku_diff,
    c.item_id IS NOT NULL AND a.quantity<>c.quantity AS quantity_diff,
    a.item_cents IS NOT NULL AND c.item_cents IS NOT NULL AND a.item_cents<>c.item_cents AS amount_diff,
    c.item_id IS NOT NULL AND (a.item_cents IS NULL OR c.item_cents IS NULL) AS amount_unknown
  FROM amazon a LEFT JOIN captain c ON c.order_id=a.order_id AND c.item_id=a.item_id
  UNION ALL
  SELECT c.order_id,c.item_id,0,1,NULL,c.quantity,0,0,0,0 FROM captain c
  WHERE NOT EXISTS(SELECT 1 FROM amazon a WHERE a.order_id=c.order_id AND a.item_id=c.item_id)
), issues AS (
  SELECT order_id,item_id,CASE
    WHEN NOT has_amazon THEN '仅船长有记录，Haul 归属待核实'
    WHEN NOT has_captain THEN '仅 Amazon Haul 有记录'
    ELSE rtrim(CASE WHEN sku_diff THEN 'SKU 不一致、' ELSE '' END ||
      CASE WHEN quantity_diff THEN '件数不一致、' ELSE '' END ||
      CASE WHEN amount_diff THEN '商品行金额不一致、' ELSE '' END ||
      CASE WHEN amount_unknown THEN '商品行金额缺失、' ELSE '' END,'、')
    END AS reason,
    CASE WHEN sku_diff OR quantity_diff OR amount_diff THEN 1 WHEN NOT has_captain THEN 2
      WHEN amount_unknown THEN 3 ELSE 4 END AS priority
  FROM pairs WHERE NOT has_amazon OR NOT has_captain OR sku_diff OR quantity_diff OR amount_diff OR amount_unknown
), examples AS (
  SELECT order_id,item_id,reason,priority,
    ROW_NUMBER() OVER(PARTITION BY order_id ORDER BY priority,item_id) AS position FROM issues
)
SELECT COUNT(*) FILTER(WHERE has_amazon) AS amazonLines,
  COUNT(DISTINCT order_id) FILTER(WHERE has_amazon) AS amazonOrders,
  COALESCE(SUM(amazon_units),0) AS amazonUnits,
  COUNT(*) FILTER(WHERE has_amazon AND has_captain) AS matchedLines,
  COUNT(DISTINCT order_id) FILTER(WHERE has_amazon AND has_captain) AS matchedOrders,
  COALESCE(SUM(amazon_units) FILTER(WHERE has_captain),0) AS matchedAmazonUnits,
  COALESCE(SUM(captain_units) FILTER(WHERE has_amazon),0) AS matchedCaptainUnits,
  COUNT(*) FILTER(WHERE NOT has_captain) AS amazonOnlyLines,
  COUNT(*) FILTER(WHERE NOT has_amazon) AS captainOnlyLines,
  COUNT(*) FILTER(WHERE sku_diff OR quantity_diff OR amount_diff) AS differentLines,
  COUNT(*) FILTER(WHERE sku_diff) AS skuDifferenceLines,
  COUNT(*) FILTER(WHERE quantity_diff) AS quantityDifferenceLines,
  COUNT(*) FILTER(WHERE amount_diff) AS amountDifferenceLines,
  COUNT(*) FILTER(WHERE amount_unknown) AS missingAmountLines,
  (SELECT coverage_from FROM coverage) AS amazonCoverageFrom,(SELECT through_at FROM coverage) AS amazonThrough,
  (SELECT json_group_array(json_object('orderId',order_id,'itemId',item_id,'reason',reason)) FROM
    (SELECT order_id,item_id,reason FROM examples WHERE position=1 ORDER BY priority,order_id,item_id LIMIT 12)
  ) AS samples
FROM pairs`

export type ComparisonRow = {
  amazonLines: number
  amazonOrders: number
  amazonUnits: number
  matchedLines: number
  matchedOrders: number
  matchedAmazonUnits: number
  matchedCaptainUnits: number
  amazonOnlyLines: number
  captainOnlyLines: number
  differentLines: number
  skuDifferenceLines: number
  quantityDifferenceLines: number
  amountDifferenceLines: number
  missingAmountLines: number
  amazonCoverageFrom: string | null
  amazonThrough: string | null
  samples: string
}

export function unpackComparison(row: ComparisonRow, window: { start: string; end: string }) {
  return {
    ...row,
    amazonComplete:
      row.amazonCoverageFrom !== null &&
      row.amazonCoverageFrom <= window.start &&
      row.amazonThrough !== null &&
      row.amazonThrough >= window.end,
    samples: JSON.parse(row.samples) as { orderId: string; itemId: string; reason: string }[],
  }
}
