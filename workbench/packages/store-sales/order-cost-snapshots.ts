import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import {
  addNullableMicros,
  assertSafeIntegerBigInt,
  computeOrderProfitMicros,
  costMicrosToCny,
  MAX_MONTHLY_COST_UNITS,
  microsToCentsNumber,
  microsToNumber,
  multiplyMicrosByInt,
  parseRateToMicros,
  parseToCents,
  parseToMicros,
} from '../contracts/money'
import { readProductRecords, resolveProductCatalogInfo } from '../product-data/records'
import { marketplace } from '../weekly-feedback/model'
import {
  currentPerformanceSettings,
  isoWeekWindow,
  listWeeklyFulfillmentFees,
  resolveFulfillmentFeeCents,
} from './performance-settings'
import { salesDay } from './report'

export type SnapshotStage = 'estimated' | 'actual' | 'settled' | 'adjustment'
export type SnapshotCostStatus = 'complete' | 'partial' | 'missing'

export type OrderCostSnapshotRecord = {
  snapshotId: string
  platform: string
  shop: 'U2' | 'U4' | 'TK' | 'OTHER'
  seller: string
  connectionRevision: string
  orderId: string
  itemId: string
  snapshotVersion: number
  snapshotStage: SnapshotStage
  costStatus: SnapshotCostStatus
  orderPurchasedAt: string
  saleDate: string
  costMonth: string
  sku: string | null
  productId: string | null
  skuId: string | null
  productCode: string | null
  productRevision: number | null
  factoryName: string | null
  craft: string | null
  weightGrams: number | null
  quantity: number
  revenueCents: number | null
  revenueCurrency: string
  costStore: string | null
  costRevision: number | null
  purchasePriceMicros: number | null
  unitFreightMicros: number | null
  purchasePrice: number | null
  unitFreight: number | null
  costCurrency: string | null
  taxBasis: 'inclusive' | 'exclusive' | 'unknown' | null
  fxPair: string
  fxRateMicros: number
  fxRate: number
  fxEffectiveFrom: string
  fxSource: string
  referralFeeRateMicros: number
  fulfillmentFeeCents: number
  fulfillmentFeeSource: 'weekly-auto' | 'weekly-manual' | 'default' | 'actual'
  fulfillmentFeeWeek: string | null
  unitCostCnyMicros: number | null
  totalCostCnyMicros: number | null
  estimatedProfitCnyMicros: number | null
  estimatedProfitCny: number | null
  supersedesSnapshotId: string | null
  adjustmentReason: string | null
  idempotencyKey: string
  source: string
  capturedBy: string
  capturedAt: string
}

export type OrderLineCaptureInput = {
  orderId: string
  itemId: string
  purchasedAt: string
  sku: string | null
  quantity: number
  cancelled: boolean
  itemCents: number | null
  shippingCents: number | null
  discountCents: number | null
  knownCents: number | null
}

export type SnapshotCoverageSummary = {
  totalLines: number
  completeLines: number
  partialLines: number
  missingLines: number
  frozenGrossProfitCny: number | null
  frozenTotalCostCny: number | null
}

type SnapshotDbRow = {
  snapshot_id: string
  platform: string
  shop: 'U2' | 'U4' | 'TK' | 'OTHER'
  seller: string
  connection_revision: string
  order_id: string
  item_id: string
  snapshot_version: number
  snapshot_stage: SnapshotStage
  cost_status: SnapshotCostStatus
  order_purchased_at: string
  sale_date: string
  cost_month: string
  sku: string | null
  product_id: string | null
  sku_id: string | null
  product_code: string | null
  product_revision: number | null
  factory_name: string | null
  craft: string | null
  weight_grams: number | null
  quantity: number
  revenue_cents: number | null
  revenue_currency: string
  cost_store: string | null
  cost_revision: number | null
  purchase_price_micros: number | null
  unit_freight_micros: number | null
  cost_currency: string | null
  tax_basis: 'inclusive' | 'exclusive' | 'unknown' | null
  fx_pair: string
  fx_rate_micros: number
  fx_effective_from: string
  fx_source: string
  referral_fee_rate_micros: number
  fulfillment_fee_cents: number
  fulfillment_fee_source: 'weekly-auto' | 'weekly-manual' | 'default' | 'actual'
  fulfillment_fee_week: string | null
  unit_cost_cny_micros: number | null
  total_cost_cny_micros: number | null
  estimated_profit_cny_micros: number | null
  supersedes_snapshot_id: string | null
  adjustment_reason: string | null
  idempotency_key: string
  source: string
  captured_by: string
  captured_at: string
}

type CostLookupRow = {
  store: string
  month: string
  sku: string
  product_code: string | null
  revision: number
  purchase_price_micros: number | null
  unit_freight_micros: number | null
  currency: string
  tax_basis: 'inclusive' | 'exclusive' | 'unknown' | null
}

function mapSnapshotRow(row: SnapshotDbRow): OrderCostSnapshotRecord {
  return {
    snapshotId: row.snapshot_id,
    platform: row.platform,
    shop: row.shop,
    seller: row.seller,
    connectionRevision: row.connection_revision,
    orderId: row.order_id,
    itemId: row.item_id,
    snapshotVersion: row.snapshot_version,
    snapshotStage: row.snapshot_stage,
    costStatus: row.cost_status,
    orderPurchasedAt: row.order_purchased_at,
    saleDate: row.sale_date,
    costMonth: row.cost_month,
    sku: row.sku,
    productId: row.product_id,
    skuId: row.sku_id,
    productCode: row.product_code,
    productRevision: row.product_revision,
    factoryName: row.factory_name,
    craft: row.craft,
    weightGrams: row.weight_grams,
    quantity: row.quantity,
    revenueCents: row.revenue_cents,
    revenueCurrency: row.revenue_currency,
    costStore: row.cost_store,
    costRevision: row.cost_revision,
    purchasePriceMicros: row.purchase_price_micros,
    unitFreightMicros: row.unit_freight_micros,
    purchasePrice: microsToNumber(row.purchase_price_micros),
    unitFreight: microsToNumber(row.unit_freight_micros),
    costCurrency: row.cost_currency,
    taxBasis: row.tax_basis,
    fxPair: row.fx_pair,
    fxRateMicros: row.fx_rate_micros,
    fxRate: microsToNumber(row.fx_rate_micros) ?? 0,
    fxEffectiveFrom: row.fx_effective_from,
    fxSource: row.fx_source,
    referralFeeRateMicros: row.referral_fee_rate_micros,
    fulfillmentFeeCents: row.fulfillment_fee_cents,
    fulfillmentFeeSource: row.fulfillment_fee_source,
    fulfillmentFeeWeek: row.fulfillment_fee_week,
    unitCostCnyMicros: row.unit_cost_cny_micros,
    totalCostCnyMicros: row.total_cost_cny_micros,
    estimatedProfitCnyMicros: row.estimated_profit_cny_micros,
    estimatedProfitCny: microsToCentsNumber(row.estimated_profit_cny_micros),
    supersedesSnapshotId: row.supersedes_snapshot_id,
    adjustmentReason: row.adjustment_reason,
    idempotencyKey: row.idempotency_key,
    source: row.source,
    capturedBy: row.captured_by,
    capturedAt: row.captured_at,
  }
}

export async function hasOrderCostSnapshotTable(db: D1Database): Promise<boolean> {
  try {
    const found = await db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='order_line_cost_snapshots'",
      )
      .first<{ ok: number }>()
    return found?.ok === 1
  } catch {
    return false
  }
}

export function inferShopFromConnectionRevision(connectionRevision: string): 'U2' | 'U4' {
  return /:U4(?::|$)/i.test(connectionRevision) ? 'U4' : 'U2'
}

function settledRevenueCents(line: OrderLineCaptureInput): number | null {
  if (line.knownCents !== null) return line.knownCents
  if (line.itemCents !== null) {
    return Math.max(0, line.itemCents + (line.shippingCents ?? 0) - (line.discountCents ?? 0))
  }
  return null
}

async function loadMonthlyCostsForMonths(
  db: D1Database,
  seller: string,
  shop: 'U2' | 'U4',
  months: readonly string[],
) {
  const uniqueMonths = [...new Set(months)].sort()
  const byMonthSku = new Map<string, CostLookupRow>()
  const byMonthCode = new Map<string, CostLookupRow>()
  if (!uniqueMonths.length) return { byMonthSku, byMonthCode }

  const { results } = await db
    .prepare(
      `SELECT r.store, r.month, r.sku, r.product_code, r.revision,
         r.purchase_price_micros, r.unit_freight_micros, r.currency, r.tax_basis
       FROM product_monthly_cost_revisions r
       JOIN (
         SELECT store, month, sku, MAX(revision) AS max_rev
         FROM product_monthly_cost_revisions
         WHERE seller=?1 AND marketplace=?2 AND store=?3 AND month IN (SELECT value FROM json_each(?4))
         GROUP BY store, month, sku
       ) latest
         ON latest.store=r.store AND latest.month=r.month AND latest.sku=r.sku AND latest.max_rev=r.revision
       WHERE r.seller=?1 AND r.marketplace=?2 AND r.store=?3`,
    )
    .bind(seller, marketplace, shop, JSON.stringify(uniqueMonths))
    .all<CostLookupRow>()

  for (const row of results) {
    byMonthSku.set(`${row.month}::${row.sku.toUpperCase()}`, row)
    if (row.product_code) {
      const codeKey = `${row.month}::${row.product_code.toUpperCase()}`
      if (!byMonthCode.has(codeKey)) byMonthCode.set(codeKey, row)
    }
  }
  return { byMonthSku, byMonthCode }
}

/**
 * Capture immutable initial (`snapshot_version = 1`, `estimated`) cost snapshots
 * for the given order lines. Strictly idempotent: lines that already have a
 * snapshot are never overwritten.
 */
export async function captureOrderCostSnapshots(
  db: D1Database,
  options: {
    seller: string
    connectionRevision: string
    shop?: 'U2' | 'U4'
    lines: readonly OrderLineCaptureInput[]
    capturedBy?: string
    capturedAt?: string
    source?: string
  },
): Promise<{ captured: number; skipped: number }> {
  if (!options.lines.length) return { captured: 0, skipped: 0 }
  if (!(await hasOrderCostSnapshotTable(db))) return { captured: 0, skipped: options.lines.length }

  const shop = options.shop ?? inferShopFromConnectionRevision(options.connectionRevision)
  const capturedBy = options.capturedBy ?? 'system'
  const capturedAt = options.capturedAt ?? new Date().toISOString()
  const source = options.source ?? 'order-ingest'

  const activeLines = options.lines.filter((line) => !line.cancelled && line.quantity > 0)
  let skipped = options.lines.length - activeLines.length
  if (!activeLines.length) return { captured: 0, skipped }

  const lineDates = activeLines.map((line) => {
    const ms = Date.parse(line.purchasedAt)
    const saleDate = Number.isFinite(ms) ? salesDay(new Date(ms)) : line.purchasedAt.slice(0, 10)
    return { line, saleDate, costMonth: saleDate.slice(0, 7) }
  })

  const uniqueSkus = [...new Set(activeLines.map((l) => l.sku?.trim()).filter((v): v is string => !!v))]
  const uniqueDates = [...new Set(lineDates.map((d) => d.saleDate))].sort()
  const uniqueMonths = [...new Set(lineDates.map((d) => d.costMonth))].sort()

  const [productRecords, catalogInfo, weeklyFees, costMaps, settingsByDate] = await Promise.all([
    readProductRecords(db).catch(() => null),
    uniqueSkus.length
      ? resolveProductCatalogInfo(db, options.seller, uniqueSkus).catch(() => new Map())
      : Promise.resolve(new Map()),
    listWeeklyFulfillmentFees(db, shop).catch(() => []),
    loadMonthlyCostsForMonths(db, options.seller, shop, uniqueMonths).catch(() => ({
      byMonthSku: new Map<string, CostLookupRow>(),
      byMonthCode: new Map<string, CostLookupRow>(),
    })),
    Promise.all(
      uniqueDates.map(async (date) => [date, await currentPerformanceSettings(db, date)] as const),
    ).then((pairs) => new Map(pairs)),
  ])

  const productRevision = productRecords?.revision ?? null
  let captured = 0

  const statements: D1PreparedStatement[] = []
  for (const { line, saleDate, costMonth } of lineDates) {
    const sku = line.sku?.trim() || null
    const info = sku ? catalogInfo.get(sku) : undefined
    const settings = settingsByDate.get(saleDate)!
    const fxRateMicrosBig = parseRateToMicros(settings.usdToCny) ?? 6_700_000n
    const referralRateMicrosBig =
      parseRateToMicros(settings.referralFeeRate, { allowZero: true }) ?? 150_000n

    const feeRes = sku
      ? resolveFulfillmentFeeCents(weeklyFees, shop, sku, saleDate, settings)
      : {
          cents: parseToCents(settings.defaultFulfillmentFeeUsd, { roundExcessDecimals: true }) ?? 50,
          source: 'default' as const,
          seriesLabel: null,
        }
    const feeWeek = feeRes.source === 'default' ? null : isoWeekWindow(saleDate).effectiveWeek

    const costRec = sku
      ? (costMaps.byMonthSku.get(`${costMonth}::${sku.toUpperCase()}`) ??
        (info?.code ? costMaps.byMonthCode.get(`${costMonth}::${info.code.toUpperCase()}`) : undefined))
      : undefined

    const purchaseMicros = costRec?.purchase_price_micros ?? null
    const freightMicros = costRec?.unit_freight_micros ?? null
    const costCurrency = costRec?.currency ?? null
    const revenueCents = settledRevenueCents(line)

    const purchaseCnyMicros = costMicrosToCny(purchaseMicros, costCurrency, fxRateMicrosBig)
    const freightCnyMicros = costMicrosToCny(freightMicros, costCurrency, fxRateMicrosBig)
    const unitCostCnyMicrosBig = addNullableMicros(purchaseCnyMicros, freightCnyMicros)
    const totalCostCnyMicrosBig = multiplyMicrosByInt(unitCostCnyMicrosBig, line.quantity)

    const profitCalc = computeOrderProfitMicros({
      revenueUsdCents: revenueCents,
      settledUnits: revenueCents !== null && !line.cancelled ? line.quantity : 0,
      totalUnits: line.quantity,
      referralFeeRateMicros: referralRateMicrosBig,
      totalFulfillmentFeeUsdCents: feeRes.cents * line.quantity,
      usdToCnyMicros: fxRateMicrosBig,
      purchaseUnitMicros: purchaseMicros,
      freightUnitMicros: freightMicros,
      costCurrency,
    })

    const idempotencyKey = `initial:${options.seller}:${options.connectionRevision}:${line.orderId}:${line.itemId}`
    const snapshotId = crypto.randomUUID()

    statements.push(
      db
        .prepare(
          `INSERT INTO order_line_cost_snapshots(
            snapshot_id, platform, shop, seller, connection_revision, order_id, item_id,
            snapshot_version, snapshot_stage, cost_status,
            order_purchased_at, sale_date, cost_month,
            sku, product_id, sku_id, product_code, product_revision, factory_name, craft, weight_grams,
            quantity, revenue_cents, revenue_currency,
            cost_store, cost_revision, purchase_price_micros, unit_freight_micros, cost_currency, tax_basis,
            fx_pair, fx_rate_micros, fx_effective_from, fx_source,
            referral_fee_rate_micros, fulfillment_fee_cents, fulfillment_fee_source, fulfillment_fee_week,
            unit_cost_cny_micros, total_cost_cny_micros, estimated_profit_cny_micros,
            supersedes_snapshot_id, adjustment_reason, idempotency_key, source, captured_by, captured_at
          ) VALUES(
            ?, 'amazon_haul', ?, ?, ?, ?, ?,
            1, 'estimated', ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, 'USD',
            ?, ?, ?, ?, ?, ?,
            'USD/CNY', ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?,
            NULL, NULL, ?, ?, ?, ?
          )
          ON CONFLICT DO NOTHING`,
        )
        .bind(
          snapshotId,
          shop,
          options.seller,
          options.connectionRevision,
          line.orderId,
          line.itemId,
          profitCalc.costStatus,
          line.purchasedAt,
          saleDate,
          costMonth,
          sku,
          info?.productId ?? null,
          info?.skuId ?? null,
          info?.code || null,
          productRevision,
          info?.factory ?? null,
          info?.craft ?? null,
          info?.weightGrams ?? null,
          line.quantity,
          revenueCents,
          costRec ? shop : null,
          costRec?.revision ?? null,
          purchaseMicros,
          freightMicros,
          costCurrency,
          costRec?.tax_basis ?? null,
          assertSafeIntegerBigInt(fxRateMicrosBig, 'fx_rate_micros'),
          settings.effectiveFrom,
          `performance_settings#${settings.id}`,
          assertSafeIntegerBigInt(referralRateMicrosBig, 'referral_fee_rate_micros'),
          feeRes.cents,
          feeRes.source,
          feeWeek,
          unitCostCnyMicrosBig !== null
            ? assertSafeIntegerBigInt(unitCostCnyMicrosBig, 'unit_cost_cny_micros')
            : null,
          totalCostCnyMicrosBig !== null
            ? assertSafeIntegerBigInt(totalCostCnyMicrosBig, 'total_cost_cny_micros')
            : null,
          profitCalc.grossProfitCnyMicros !== null
            ? assertSafeIntegerBigInt(profitCalc.grossProfitCnyMicros, 'estimated_profit_cny_micros')
            : null,
          idempotencyKey,
          source,
          capturedBy,
          capturedAt,
        ),
    )
  }

  for (let offset = 0; offset < statements.length; offset += 50) {
    const results = await db.batch(statements.slice(offset, offset + 50))
    for (const res of results) {
      if (Number(res.meta?.changes ?? 0) > 0) captured++
      else skipped++
    }
  }

  return { captured, skipped }
}

/**
 * Capture missing initial snapshots for historical rows already stored in `performance_order_lines`.
 */
export async function backfillOrderCostSnapshotsForRange(
  db: D1Database,
  options: {
    seller: string
    connectionRevision: string
    shop: 'U2' | 'U4'
    fromIso: string
    toIso: string
    capturedBy: string
  },
) {
  const { results } = await db
    .prepare(
      `SELECT order_id, item_id, purchased_at, sku, quantity, cancelled,
         item_cents, shipping_cents, discount_cents, known_cents
       FROM performance_order_lines
       WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<?
         AND cancelled=0 AND quantity>0
       ORDER BY purchased_at ASC`,
    )
    .bind(options.seller, options.connectionRevision, options.fromIso, options.toIso)
    .all<{
      order_id: string
      item_id: string
      purchased_at: string
      sku: string | null
      quantity: number
      cancelled: number
      item_cents: number | null
      shipping_cents: number | null
      discount_cents: number | null
      known_cents: number | null
    }>()

  return captureOrderCostSnapshots(db, {
    seller: options.seller,
    connectionRevision: options.connectionRevision,
    shop: options.shop,
    lines: results.map((r) => ({
      orderId: r.order_id,
      itemId: r.item_id,
      purchasedAt: r.purchased_at,
      sku: r.sku,
      quantity: r.quantity,
      cancelled: r.cancelled === 1,
      itemCents: r.item_cents,
      shippingCents: r.shipping_cents,
      discountCents: r.discount_cents,
      knownCents: r.known_cents,
    })),
    capturedBy: options.capturedBy,
    source: 'manual-backfill',
  })
}

const optionalMicrosInput = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) return undefined
    if (value === null || (typeof value === 'string' && !value.trim())) return null
    const parsed = parseToMicros(value, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
    if (parsed === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Invalid amount' })
      return z.NEVER
    }
    return parsed
  })

const adjustmentSchema = z.strictObject({
  seller: z.string().trim().min(1).max(120),
  connectionRevision: z.string().trim().min(1).max(200),
  orderId: z.string().trim().min(1).max(120),
  itemId: z.string().trim().min(1).max(120),
  expectedVersion: z.number().int().positive().optional(),
  stage: z.enum(['actual', 'settled', 'adjustment']),
  purchasePrice: optionalMicrosInput,
  unitFreight: optionalMicrosInput,
  costCurrency: z
    .string()
    .trim()
    .regex(/^[a-z]{3}$/i)
    .toUpperCase()
    .optional(),
  costRevision: z.number().int().positive().nullable().optional(),
  fxRate: z.union([z.number(), z.string()]).optional(),
  fulfillmentFeeUsd: z.union([z.number(), z.string()]).optional(),
  revenueCents: z.number().int().nonnegative().nullable().optional(),
  adjustmentReason: z.string().trim().min(1).max(400),
  idempotencyKey: z.string().trim().min(4).max(200),
  source: z.string().trim().min(1).max(120).optional(),
})

/**
 * Append an immutable new version (`actual`, `settled`, or `adjustment`) on top of
 * an existing order line snapshot. Never modifies or deletes prior versions.
 */
export async function appendOrderCostAdjustment(
  db: D1Database,
  rawInput: unknown,
  actor: string,
): Promise<OrderCostSnapshotRecord> {
  const parsed = adjustmentSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new PublicError('INVALID_INPUT', '订单成本调整参数无效，请检查金额、原因和幂等键。', 400)
  }
  const input = parsed.data

  const existingByKey = await db
    .prepare('SELECT * FROM order_line_cost_snapshots WHERE idempotency_key=?')
    .bind(input.idempotencyKey)
    .first<SnapshotDbRow>()
  if (existingByKey) {
    return mapSnapshotRow(existingByKey)
  }

  const latest = await db
    .prepare(
      `SELECT * FROM order_line_cost_snapshots
       WHERE seller=? AND connection_revision=? AND order_id=? AND item_id=?
       ORDER BY snapshot_version DESC LIMIT 1`,
    )
    .bind(input.seller, input.connectionRevision, input.orderId, input.itemId)
    .first<SnapshotDbRow>()
  if (!latest) {
    throw new PublicError('NOT_FOUND', '未找到该订单行的初始成本快照，请先捕获初始快照。', 404)
  }
  if (input.expectedVersion !== undefined && latest.snapshot_version !== input.expectedVersion) {
    throw new PublicError('CONFLICT', '该订单行已有新的成本快照版本，请刷新后重试。', 409)
  }

  const fxRateMicrosBig =
    input.fxRate !== undefined ? parseRateToMicros(input.fxRate) : BigInt(latest.fx_rate_micros)
  if (!fxRateMicrosBig || fxRateMicrosBig <= 0n) {
    throw new PublicError('INVALID_INPUT', '汇率必须为大于 0 的有效数值。', 400)
  }

  const fulfillmentFeeCents =
    input.fulfillmentFeeUsd !== undefined
      ? parseToCents(input.fulfillmentFeeUsd, { roundExcessDecimals: true })
      : latest.fulfillment_fee_cents
  if (fulfillmentFeeCents == null || fulfillmentFeeCents < 0) {
    throw new PublicError('INVALID_INPUT', '尾程配送费必须为非负有效金额。', 400)
  }

  const purchaseMicros =
    input.purchasePrice !== undefined ? input.purchasePrice : latest.purchase_price_micros
  const freightMicros = input.unitFreight !== undefined ? input.unitFreight : latest.unit_freight_micros
  const costCurrency =
    input.costCurrency ??
    latest.cost_currency ??
    (purchaseMicros !== null || freightMicros !== null ? 'CNY' : null)
  const revenueCents = input.revenueCents !== undefined ? input.revenueCents : latest.revenue_cents
  const fulfillmentFeeSource =
    input.fulfillmentFeeUsd !== undefined ? 'actual' : latest.fulfillment_fee_source

  const purchaseCnyMicros = costMicrosToCny(purchaseMicros, costCurrency, fxRateMicrosBig)
  const freightCnyMicros = costMicrosToCny(freightMicros, costCurrency, fxRateMicrosBig)
  const unitCostCnyMicrosBig = addNullableMicros(purchaseCnyMicros, freightCnyMicros)
  const totalCostCnyMicrosBig = multiplyMicrosByInt(unitCostCnyMicrosBig, latest.quantity)

  const profitCalc = computeOrderProfitMicros({
    revenueUsdCents: revenueCents,
    settledUnits: revenueCents !== null ? latest.quantity : 0,
    totalUnits: latest.quantity,
    referralFeeRateMicros: BigInt(latest.referral_fee_rate_micros),
    totalFulfillmentFeeUsdCents: fulfillmentFeeCents * latest.quantity,
    usdToCnyMicros: fxRateMicrosBig,
    purchaseUnitMicros: purchaseMicros,
    freightUnitMicros: freightMicros,
    costCurrency,
  })

  const nextVersion = latest.snapshot_version + 1
  const snapshotId = crypto.randomUUID()
  const nowIso = new Date().toISOString()

  try {
    const inserted = await db
      .prepare(
        `INSERT INTO order_line_cost_snapshots(
          snapshot_id, platform, shop, seller, connection_revision, order_id, item_id,
          snapshot_version, snapshot_stage, cost_status,
          order_purchased_at, sale_date, cost_month,
          sku, product_id, sku_id, product_code, product_revision, factory_name, craft, weight_grams,
          quantity, revenue_cents, revenue_currency,
          cost_store, cost_revision, purchase_price_micros, unit_freight_micros, cost_currency, tax_basis,
          fx_pair, fx_rate_micros, fx_effective_from, fx_source,
          referral_fee_rate_micros, fulfillment_fee_cents, fulfillment_fee_source, fulfillment_fee_week,
          unit_cost_cny_micros, total_cost_cny_micros, estimated_profit_cny_micros,
          supersedes_snapshot_id, adjustment_reason, idempotency_key, source, captured_by, captured_at
        ) VALUES(
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        ) RETURNING *`,
      )
      .bind(
        snapshotId,
        latest.platform,
        latest.shop,
        latest.seller,
        latest.connection_revision,
        latest.order_id,
        latest.item_id,
        nextVersion,
        input.stage,
        profitCalc.costStatus,
        latest.order_purchased_at,
        latest.sale_date,
        latest.cost_month,
        latest.sku,
        latest.product_id,
        latest.sku_id,
        latest.product_code,
        latest.product_revision,
        latest.factory_name,
        latest.craft,
        latest.weight_grams,
        latest.quantity,
        revenueCents,
        latest.revenue_currency,
        latest.cost_store ?? latest.shop,
        input.costRevision !== undefined ? input.costRevision : latest.cost_revision,
        purchaseMicros,
        freightMicros,
        costCurrency,
        latest.tax_basis,
        latest.fx_pair,
        assertSafeIntegerBigInt(fxRateMicrosBig, 'fx_rate_micros'),
        input.fxRate !== undefined ? nowIso.slice(0, 10) : latest.fx_effective_from,
        input.fxRate !== undefined ? `manual:${actor}` : latest.fx_source,
        latest.referral_fee_rate_micros,
        fulfillmentFeeCents,
        fulfillmentFeeSource,
        latest.fulfillment_fee_week,
        unitCostCnyMicrosBig !== null
          ? assertSafeIntegerBigInt(unitCostCnyMicrosBig, 'unit_cost_cny_micros')
          : null,
        totalCostCnyMicrosBig !== null
          ? assertSafeIntegerBigInt(totalCostCnyMicrosBig, 'total_cost_cny_micros')
          : null,
        profitCalc.grossProfitCnyMicros !== null
          ? assertSafeIntegerBigInt(profitCalc.grossProfitCnyMicros, 'estimated_profit_cny_micros')
          : null,
        latest.snapshot_id,
        input.adjustmentReason,
        input.idempotencyKey,
        input.source ?? `adjustment:${input.stage}`,
        actor,
        nowIso,
      )
      .first<SnapshotDbRow>()
    if (!inserted) {
      throw new PublicError('CONFLICT', '订单成本快照版本并发冲突，请重试。', 409)
    }
    return mapSnapshotRow(inserted)
  } catch (error) {
    if (error instanceof PublicError) throw error
    if (error instanceof Error && /unique constraint/i.test(error.message)) {
      throw new PublicError('CONFLICT', '该订单行已有更新的快照版本或重复幂等键，请刷新后重试。', 409)
    }
    throw error
  }
}

/**
 * List latest (or all historical) order line cost snapshots for a seller/date range.
 */
export async function listOrderCostSnapshots(
  db: D1Database,
  filter: {
    seller?: string
    connectionRevision?: string
    shop?: 'U2' | 'U4'
    fromDate?: string
    toDate?: string
    sku?: string
    orderId?: string
    costStatus?: SnapshotCostStatus
    includeHistory?: boolean
    limit?: number
  } = {},
): Promise<{ items: OrderCostSnapshotRecord[]; summary: SnapshotCoverageSummary }> {
  if (!(await hasOrderCostSnapshotTable(db))) {
    return {
      items: [],
      summary: {
        totalLines: 0,
        completeLines: 0,
        partialLines: 0,
        missingLines: 0,
        frozenGrossProfitCny: null,
        frozenTotalCostCny: null,
      },
    }
  }

  const where: string[] = []
  const bindings: unknown[] = []
  if (filter.seller) {
    where.push('s.seller = ?')
    bindings.push(filter.seller)
  }
  if (filter.connectionRevision) {
    where.push('s.connection_revision = ?')
    bindings.push(filter.connectionRevision)
  }
  if (filter.shop) {
    where.push('s.shop = ?')
    bindings.push(filter.shop)
  }
  if (filter.fromDate) {
    where.push('s.sale_date >= ?')
    bindings.push(filter.fromDate)
  }
  if (filter.toDate) {
    where.push('s.sale_date <= ?')
    bindings.push(filter.toDate)
  }
  if (filter.sku) {
    where.push('UPPER(s.sku) = ?')
    bindings.push(filter.sku.trim().toUpperCase())
  }
  if (filter.orderId) {
    where.push('s.order_id = ?')
    bindings.push(filter.orderId.trim())
  }
  if (filter.costStatus) {
    where.push('s.cost_status = ?')
    bindings.push(filter.costStatus)
  }

  if (!filter.includeHistory) {
    where.push(
      `s.snapshot_version = (
        SELECT MAX(v.snapshot_version) FROM order_line_cost_snapshots v
        WHERE v.seller = s.seller AND v.connection_revision = s.connection_revision
          AND v.order_id = s.order_id AND v.item_id = s.item_id
      )`,
    )
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(2000, Math.max(1, filter.limit ?? 500))
  const { results } = await db
    .prepare(
      `SELECT s.* FROM order_line_cost_snapshots s
       ${whereSql}
       ORDER BY s.sale_date DESC, s.order_purchased_at DESC, s.snapshot_version DESC
       LIMIT ?`,
    )
    .bind(...bindings, limit)
    .all<SnapshotDbRow>()

  const items = results.map(mapSnapshotRow)
  let completeLines = 0
  let partialLines = 0
  let missingLines = 0
  let profitSumMicros = 0n
  let hasProfit = false
  let costSumMicros = 0n
  let hasCost = false

  for (const item of items) {
    if (item.costStatus === 'complete') completeLines++
    else if (item.costStatus === 'partial') partialLines++
    else missingLines++

    if (item.estimatedProfitCnyMicros !== null) {
      profitSumMicros += BigInt(item.estimatedProfitCnyMicros)
      hasProfit = true
    }
    if (item.totalCostCnyMicros !== null) {
      costSumMicros += BigInt(item.totalCostCnyMicros)
      hasCost = true
    }
  }

  return {
    items,
    summary: {
      totalLines: items.length,
      completeLines,
      partialLines,
      missingLines,
      frozenGrossProfitCny: hasProfit ? microsToCentsNumber(profitSumMicros) : null,
      frozenTotalCostCny: hasCost ? microsToCentsNumber(costSumMicros) : null,
    },
  }
}

export type SkuSnapshotRollup = {
  sku: string
  totalLines: number
  completeLines: number
  partialLines: number
  missingLines: number
  hasAnyMissing: boolean
  purchaseCostCnyMicros: bigint
  freightCostCnyMicros: bigint
  grossProfitCnyMicros: bigint
  hasProfit: boolean
  fulfillmentFeeUsdCents: number
  latestFxRateMicros: number | null
  latestPurchaseUnitCnyMicros: bigint | null
  latestFreightUnitCnyMicros: bigint | null
}

function isMissingSnapshotTable(error: unknown): boolean {
  return error instanceof Error && /no such table:\s*order_line_cost_snapshots/i.test(error.message)
}

/**
 * Load all latest immutable order cost snapshots grouped by SKU for a seller/date range
 * without pagination truncation, automatically excluding lines that were later cancelled.
 * Used by `buildPerformanceWorkbench(..., { costBasis: 'snapshot' })` so historical
 * profit reflects frozen snapshots rather than mutated live costs.
 */
export async function loadSnapshotRollupBySku(
  db: D1Database,
  identity: { seller: string; revision: string },
  fromDate: string,
  toDate: string,
): Promise<{ bySku: Map<string, SkuSnapshotRollup>; summary: SnapshotCoverageSummary }> {
  let results: Array<{
    sku: string | null
    cost_status: SnapshotCostStatus
    quantity: number
    purchase_price_micros: number | null
    unit_freight_micros: number | null
    cost_currency: string | null
    fx_rate_micros: number
    fulfillment_fee_cents: number
    total_cost_cny_micros: number | null
    estimated_profit_cny_micros: number | null
  }>
  try {
    const page = await db
      .prepare(
        `SELECT
           s.sku, s.cost_status, s.quantity, s.purchase_price_micros, s.unit_freight_micros,
           s.cost_currency, s.fx_rate_micros, s.fulfillment_fee_cents,
           s.total_cost_cny_micros, s.estimated_profit_cny_micros
         FROM order_line_cost_snapshots s
         LEFT JOIN performance_order_lines ol
           ON ol.seller = s.seller AND ol.connection_revision = s.connection_revision
          AND ol.order_id = s.order_id AND ol.item_id = s.item_id
         WHERE s.seller = ? AND s.connection_revision = ? AND s.sale_date >= ? AND s.sale_date <= ?
           AND NOT EXISTS (
             SELECT 1 FROM order_line_cost_snapshots v
             WHERE v.seller = s.seller AND v.connection_revision = s.connection_revision
               AND v.order_id = s.order_id AND v.item_id = s.item_id
               AND v.snapshot_version > s.snapshot_version
           )
           AND COALESCE(ol.cancelled, 0) = 0
         ORDER BY s.sale_date DESC, s.order_purchased_at DESC, s.snapshot_version DESC`,
      )
      .bind(identity.seller, identity.revision, fromDate, toDate)
      .all<{
        sku: string | null
        cost_status: SnapshotCostStatus
        quantity: number
        purchase_price_micros: number | null
        unit_freight_micros: number | null
        cost_currency: string | null
        fx_rate_micros: number
        fulfillment_fee_cents: number
        total_cost_cny_micros: number | null
        estimated_profit_cny_micros: number | null
      }>()
    results = page.results
  } catch (error) {
    if (isMissingSnapshotTable(error)) {
      return {
        bySku: new Map(),
        summary: {
          totalLines: 0,
          completeLines: 0,
          partialLines: 0,
          missingLines: 0,
          frozenGrossProfitCny: null,
          frozenTotalCostCny: null,
        },
      }
    }
    throw error
  }

  const bySku = new Map<string, SkuSnapshotRollup>()
  let completeLines = 0
  let partialLines = 0
  let missingLines = 0
  let profitSumMicros = 0n
  let hasProfit = false
  let costSumMicros = 0n
  let hasCost = false

  for (const item of results) {
    if (item.cost_status === 'complete') completeLines++
    else if (item.cost_status === 'partial') partialLines++
    else missingLines++

    if (item.estimated_profit_cny_micros !== null) {
      profitSumMicros += BigInt(item.estimated_profit_cny_micros)
      hasProfit = true
    }
    if (item.total_cost_cny_micros !== null) {
      costSumMicros += BigInt(item.total_cost_cny_micros)
      hasCost = true
    }

    if (!item.sku) continue
    const key = item.sku
    const acc = bySku.get(key) ?? {
      sku: key,
      totalLines: 0,
      completeLines: 0,
      partialLines: 0,
      missingLines: 0,
      hasAnyMissing: false,
      purchaseCostCnyMicros: 0n,
      freightCostCnyMicros: 0n,
      grossProfitCnyMicros: 0n,
      hasProfit: false,
      fulfillmentFeeUsdCents: 0,
      latestFxRateMicros: null,
      latestPurchaseUnitCnyMicros: null,
      latestFreightUnitCnyMicros: null,
    }
    acc.totalLines++
    if (item.cost_status === 'complete') acc.completeLines++
    else if (item.cost_status === 'partial') {
      acc.partialLines++
      acc.hasAnyMissing = true
    } else {
      acc.missingLines++
      acc.hasAnyMissing = true
    }
    acc.fulfillmentFeeUsdCents += item.fulfillment_fee_cents * item.quantity
    if (acc.latestFxRateMicros === null) acc.latestFxRateMicros = item.fx_rate_micros
    const fxBig = BigInt(item.fx_rate_micros)
    const pCnyUnit = costMicrosToCny(item.purchase_price_micros, item.cost_currency, fxBig)
    const fCnyUnit = costMicrosToCny(item.unit_freight_micros, item.cost_currency, fxBig)
    if (acc.latestPurchaseUnitCnyMicros === null && pCnyUnit !== null) {
      acc.latestPurchaseUnitCnyMicros = pCnyUnit
    }
    if (acc.latestFreightUnitCnyMicros === null && fCnyUnit !== null) {
      acc.latestFreightUnitCnyMicros = fCnyUnit
    }
    if (pCnyUnit !== null && fCnyUnit !== null) {
      acc.purchaseCostCnyMicros += multiplyMicrosByInt(pCnyUnit, item.quantity) ?? 0n
      acc.freightCostCnyMicros += multiplyMicrosByInt(fCnyUnit, item.quantity) ?? 0n
    }
    if (item.estimated_profit_cny_micros !== null) {
      acc.grossProfitCnyMicros += BigInt(item.estimated_profit_cny_micros)
      acc.hasProfit = true
    }
    bySku.set(key, acc)
  }

  return {
    bySku,
    summary: {
      totalLines: results.length,
      completeLines,
      partialLines,
      missingLines,
      frozenGrossProfitCny: hasProfit ? microsToCentsNumber(profitSumMicros) : null,
      frozenTotalCostCny: hasCost ? microsToCentsNumber(costSumMicros) : null,
    },
  }
}
