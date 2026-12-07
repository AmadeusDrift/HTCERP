import type { InventoryRowDelta } from '../store-sales/cached-files'
import { u2InventorySeller } from './stock-cache'

export type ExportInventoryObservation = InventoryRowDelta & {
  sku: string
  sourceAt: number
}

const maxCachedDeltas = 100_000
const loadBatchSize = 5_000

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function optionalNonNegativeInt(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null
  const parsed = nonNegativeInt(value)
  return parsed === null ? undefined : parsed
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Extracts full Low-Cost Store inventory quantities from SP-API FBA Inventory Summaries
 * (`details=true`) for export merging. Formulas match GET_FBA_MYI_ALL_INVENTORY_DATA:
 * - `afn-reserved-quantity` is `totalReservedQuantity` (already includes `pendingTransfersQuantity`)
 * - `afn-warehouse-quantity` = fulfillable + unsellable + reserved + researching
 * - `afn-total-quantity` = warehouse + inboundWorking + inboundShipped + inboundReceiving
 * - `afn-onhand-buyable-quantity` = fulfillable + fcTransfer
 */
export function lowCostExportInventoryDeltas(
  rows: Record<string, unknown>[],
  through: number,
): ExportInventoryObservation[] {
  const unique = new Map<string, ExportInventoryObservation | null>()
  for (const row of rows) {
    const sku = row.sellerSku
    if (
      typeof sku !== 'string' ||
      !sku ||
      sku.trim() !== sku ||
      sku.length > 512 ||
      sku.includes(',') ||
      !Array.isArray(row.stores) ||
      row.stores.length !== 1 ||
      row.stores[0] !== 'Low-Cost Store' ||
      (row.condition !== 'NewItem' && row.condition !== 'New')
    )
      continue
    const sourceAt = Date.parse(String(row.lastUpdatedTime))
    if (!Number.isFinite(sourceAt) || sourceAt > through) continue
    const details = recordOf(row.inventoryDetails)
    if (!details) continue
    const fulfillable = nonNegativeInt(details.fulfillableQuantity)
    const inboundWorking = nonNegativeInt(details.inboundWorkingQuantity)
    const inboundShipped = nonNegativeInt(details.inboundShippedQuantity)
    const inboundReceiving = nonNegativeInt(details.inboundReceivingQuantity)
    const reservedObj = recordOf(details.reservedQuantity)
    const unsellableObj = recordOf(details.unfulfillableQuantity)
    const researchingObj = recordOf(details.researchingQuantity)
    if (
      fulfillable === null ||
      inboundWorking === null ||
      inboundShipped === null ||
      inboundReceiving === null ||
      !reservedObj ||
      !unsellableObj ||
      !researchingObj
    )
      continue
    const reserved = nonNegativeInt(reservedObj.totalReservedQuantity)
    const fcTransfer = optionalNonNegativeInt(reservedObj.pendingTransfersQuantity)
    const unsellable = nonNegativeInt(unsellableObj.totalUnfulfillableQuantity)
    const researching = nonNegativeInt(researchingObj.totalResearchingQuantity)
    if (reserved === null || fcTransfer === undefined || unsellable === null || researching === null)
      continue
    const futureObj = recordOf(details.futureSupplyQuantity)
    const reservedFutureSupply = futureObj
      ? optionalNonNegativeInt(futureObj.reservedFutureSupplyQuantity)
      : null
    const futureSupplyBuyable = futureObj
      ? optionalNonNegativeInt(futureObj.futureSupplyBuyableQuantity)
      : null
    if (reservedFutureSupply === undefined || futureSupplyBuyable === undefined) continue
    const transfer = fcTransfer ?? 0
    if (transfer > reserved) continue
    const warehouse = fulfillable + unsellable + reserved + researching
    const total = warehouse + inboundWorking + inboundShipped + inboundReceiving
    const onhandBuyable = fulfillable + transfer
    const entry: ExportInventoryObservation = {
      sku,
      sourceAt,
      fulfillable,
      unsellable,
      reserved,
      fcTransfer: transfer,
      researching,
      inboundWorking,
      inboundShipped,
      inboundReceiving,
      reservedFutureSupply,
      futureSupplyBuyable,
      warehouse,
      total,
      onhandBuyable,
    }
    const prior = unique.get(sku)
    if (prior === undefined) unique.set(sku, entry)
    else if (prior === null) continue
    else if (sourceAt > prior.sourceAt) unique.set(sku, entry)
    else if (sourceAt === prior.sourceAt) unique.set(sku, null)
  }
  return [...unique.values()].flatMap((row) => (row ? [row] : []))
}

export async function cacheExportInventoryDeltas(
  db: D1Database,
  seller: string,
  revision: string,
  rows: ExportInventoryObservation[],
) {
  if (seller !== u2InventorySeller || !rows.length) return
  await db
    .prepare(`INSERT INTO u2_inventory_export_deltas(
      seller,revision,sku,source_at,fulfillable,unsellable,reserved,fc_transfer,researching,
      inbound_working,inbound_shipped,inbound_receiving,reserved_future_supply,future_supply_buyable,
      warehouse,total,onhand_buyable
    )
    SELECT ?1,?2,
      value->>'$.sku',
      value->>'$.sourceAt',
      value->>'$.fulfillable',
      value->>'$.unsellable',
      value->>'$.reserved',
      value->>'$.fcTransfer',
      value->>'$.researching',
      value->>'$.inboundWorking',
      value->>'$.inboundShipped',
      value->>'$.inboundReceiving',
      value->>'$.reservedFutureSupply',
      value->>'$.futureSupplyBuyable',
      value->>'$.warehouse',
      value->>'$.total',
      value->>'$.onhandBuyable'
    FROM json_each(?3) WHERE 1
    ON CONFLICT(seller,revision,sku) DO UPDATE SET
      source_at=excluded.source_at,
      fulfillable=excluded.fulfillable,
      unsellable=excluded.unsellable,
      reserved=excluded.reserved,
      fc_transfer=excluded.fc_transfer,
      researching=excluded.researching,
      inbound_working=excluded.inbound_working,
      inbound_shipped=excluded.inbound_shipped,
      inbound_receiving=excluded.inbound_receiving,
      reserved_future_supply=excluded.reserved_future_supply,
      future_supply_buyable=excluded.future_supply_buyable,
      warehouse=excluded.warehouse,
      total=excluded.total,
      onhand_buyable=excluded.onhand_buyable
    WHERE excluded.source_at>=u2_inventory_export_deltas.source_at`)
    .bind(seller, revision, JSON.stringify(rows))
    .run()
}

export async function countExportInventoryDeltas(
  db: D1Database,
  seller: string,
  revision: string,
  afterMs: number,
) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM u2_inventory_export_deltas WHERE seller=? AND revision=? AND source_at>?`,
    )
    .bind(seller, revision, afterMs)
    .first<{ n: number }>()
  return row?.n ?? 0
}

export async function loadExportInventoryDeltas(
  db: D1Database,
  seller: string,
  revision: string,
  afterMs: number,
  limit = maxCachedDeltas,
): Promise<Map<string, InventoryRowDelta> | null> {
  const map = new Map<string, InventoryRowDelta>()
  let cursor = ''
  for (;;) {
    const { results } = await db
      .prepare(`SELECT sku,fulfillable,unsellable,reserved,fc_transfer,researching,
        inbound_working,inbound_shipped,inbound_receiving,reserved_future_supply,future_supply_buyable,
        warehouse,total,onhand_buyable
      FROM u2_inventory_export_deltas
      WHERE seller=? AND revision=? AND source_at>? AND sku>?
      ORDER BY sku LIMIT ?`)
      .bind(seller, revision, afterMs, cursor, loadBatchSize)
      .all<{
        sku: string
        fulfillable: number
        unsellable: number
        reserved: number
        fc_transfer: number
        researching: number
        inbound_working: number
        inbound_shipped: number
        inbound_receiving: number
        reserved_future_supply: number | null
        future_supply_buyable: number | null
        warehouse: number
        total: number
        onhand_buyable: number
      }>()
    if (!results.length) break
    for (const row of results) {
      map.set(row.sku, {
        warehouse: row.warehouse,
        fulfillable: row.fulfillable,
        unsellable: row.unsellable,
        reserved: row.reserved,
        total: row.total,
        inboundWorking: row.inbound_working,
        inboundShipped: row.inbound_shipped,
        inboundReceiving: row.inbound_receiving,
        researching: row.researching,
        reservedFutureSupply: row.reserved_future_supply,
        futureSupplyBuyable: row.future_supply_buyable,
        fcTransfer: row.fc_transfer,
        onhandBuyable: row.onhand_buyable,
      })
      if (map.size > limit) return null
    }
    if (results.length < loadBatchSize) break
    cursor = results[results.length - 1].sku
  }
  return map
}

export async function pruneExportInventoryDeltas(
  db: D1Database,
  seller: string,
  revision: string,
  olderThanMs: number,
) {
  await db
    .prepare(`DELETE FROM u2_inventory_export_deltas WHERE seller=? AND revision=? AND source_at<=?`)
    .bind(seller, revision, olderThanMs)
    .run()
}
