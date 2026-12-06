import { type SourceIdentity, sourceConnection } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import { type ResolvedProductInfo, resolveProductCatalogInfo } from '../product-data/records'
import { remotePerformanceIdentity, remotePerformanceState } from '../remote-amazon/performance'
import { marketplace } from '../weekly-feedback/model'
import {
  type CatalogSnapshotRow,
  readCatalogSnapshots,
  syncLatestCatalogSnapshotFromRuns,
} from './catalog-snapshots'
import { dailySalesWindow } from './daily'
import { type DailySkuFactRow, readDailyFactsRange } from './daily-facts'
import {
  currentPerformanceSettings,
  listWeeklyFulfillmentFees,
  type PerformanceSettings,
  resolveFulfillmentFeeCents,
  type WeeklyFulfillmentFee,
} from './performance-settings'
import { daysBefore, salesDay, skuIsJit } from './report'

export type WorkbenchShopFilter = 'all' | 'U2' | 'U4'
export type WorkbenchEntityFilter = 'all' | 'c' | 'jimei'
export type WorkbenchRangePreset = 'yesterday' | '7d' | '14d' | '30d' | 'custom'

export type EntitySummary = {
  entity: 'c' | 'jimei'
  label: string
  units: number
  cancelledUnits: number
  salesUsd: number
  salesCny: number
  avgPriceUsd: number | null
  grossProfitCny: number
  grossMarginRate: number | null
  costCoveredSalesUsd: number
  missingCostSkuCount: number
  missingCostUnits: number
  jitUnits: number
  jitShare: number
  sellableQty: number
  inboundQty: number
  reservedQty: number
  inventoryValueCny: number
  activeSkuCount: number
  zeroSaleInStockCount: number
}

export type WorkbenchDailyPoint = {
  date: string
  cUnits: number
  cSalesUsd: number
  cProfitCny: number
  jimeiUnits: number
  jimeiSalesUsd: number
  jimeiProfitCny: number
  fbaUnits: number
  fbaSalesUsd: number
  fbaProfitCny: number
  jitUnits: number
  jitSalesUsd: number
  jitProfitCny: number
  u2Units: number
  u2SalesUsd: number
  u2ProfitCny: number
  u4Units: number
  u4SalesUsd: number
  u4ProfitCny: number
  totalUnits: number
  totalSalesUsd: number
  totalProfitCny: number
}

export type WorkbenchOperatorRow = {
  operator: string
  entity: 'c' | 'jimei'
  units: number
  salesUsd: number
  grossProfitCny: number
  grossMarginRate: number | null
  missingCostSkuCount: number
  jitUnits: number
  skuCount: number
}

export type WorkbenchProductGroupRow = {
  code: string
  name: string
  entity: 'c' | 'jimei'
  operators: string[]
  factory: string | null
  craft: string | null
  skuCount: number
  units: number
  salesUsd: number
  avgPriceUsd: number | null
  grossProfitCny: number
  grossMarginRate: number | null
  missingCostSkuCount: number
  jitUnits: number
  sellableQty: number
  inboundQty: number
  daysOfSupply: number | null
}

export type WorkbenchSkuRow = {
  shop: 'U2' | 'U4'
  sku: string
  asin: string | null
  code: string
  name: string
  entity: 'c' | 'jimei'
  operator: string
  factory: string | null
  craft: string | null
  material: string | null
  weightGrams: number | null
  channel: 'JIT' | 'FBA'
  units: number
  cancelledUnits: number
  salesUsd: number
  avgPriceUsd: number | null
  referralFeeUsd: number
  fulfillmentFeeUsd: number
  fulfillmentFeeSource: 'weekly-auto' | 'weekly-manual' | 'default'
  purchaseUnitCny: number | null
  freightUnitCny: number | null
  purchaseCostCny: number | null
  firstLegFreightCny: number | null
  grossProfitCny: number | null
  unitProfitCny: number | null
  grossMarginRate: number | null
  costMissing: boolean
  costMonth: string
  sellableQty: number | null
  reservedQty: number | null
  inboundQty: number | null
  dailyRate14d: number
  daysOfSupply: number | null
  stockAlert: 'stockout' | 'urgent' | 'safety' | 'overstock' | 'healthy' | 'unknown'
  firstListedAt: string | null
  ageDays: number | null
  monthlyStorageUsd: number | null
  spark7: number[]
}

export type WorkbenchJitRow = {
  shop: 'U2' | 'U4'
  sku: string
  code: string
  name: string
  entity: 'c' | 'jimei'
  operator: string
  units7d: number
  units14d: number
  unitsWindow: number
  salesUsd: number
  sellableQty: number | null
  recommendation: 'transfer_to_fba' | 'zero_stock_alert' | 'watching'
}

export type WorkbenchNewProductRow = {
  shop: 'U2' | 'U4'
  sku: string
  code: string
  name: string
  entity: 'c' | 'jimei'
  operator: string
  firstListedAt: string
  ageDays: number
  units: number
  salesUsd: number
  dailyAvg: number
  targetMet: boolean
  sellableQty: number | null
}

export type WorkbenchMonthlyPoint = {
  month: string
  cUnits: number
  cSalesUsd: number
  jimeiUnits: number
  jimeiSalesUsd: number
  totalUnits: number
  totalSalesUsd: number
}

export type ShopSyncInfo = {
  shop: 'U2' | 'U4'
  configured: boolean
  seller: string | null
  status: 'idle' | 'queued' | 'running' | 'complete' | 'failed' | 'not_configured'
  coverageFrom: string | null
  through: string | null
  catalogUpdatedAt: string | null
}

export type PerformanceWorkbenchResponse = {
  generatedAt: string
  yesterday: string
  range: {
    preset: WorkbenchRangePreset
    from: string
    to: string
    days: number
  }
  filters: {
    shop: WorkbenchShopFilter
    entity: WorkbenchEntityFilter
  }
  settings: PerformanceSettings
  weeklyFees: WeeklyFulfillmentFee[]
  shops: ShopSyncInfo[]
  totals: {
    units: number
    cancelledUnits: number
    salesUsd: number
    salesCny: number
    avgPriceUsd: number | null
    grossProfitCny: number
    grossMarginRate: number | null
    costCoveredSalesUsd: number
    missingCostSkuCount: number
    missingCostUnits: number
    missingCostSalesUsd: number
    jitUnits: number
    jitShare: number
    sellableQty: number
    inboundQty: number
    reservedQty: number
    inventoryValueCny: number
    activeSkuCount: number
    zeroSaleInStockCount: number
    alertCounts: {
      stockout: number
      urgent: number
      safety: number
      overstock: number
    }
  }
  entities: {
    c: EntitySummary
    jimei: EntitySummary
  }
  dailyTrend: WorkbenchDailyPoint[]
  operators: WorkbenchOperatorRow[]
  productGroups: WorkbenchProductGroupRow[]
  skuRows: WorkbenchSkuRow[]
  jitMonitor: WorkbenchJitRow[]
  inventoryAlerts: WorkbenchSkuRow[]
  newProducts: WorkbenchNewProductRow[]
  monthlyReview: WorkbenchMonthlyPoint[]
}

type ShopScope = {
  shop: 'U2' | 'U4'
  identity: SourceIdentity
  syncInfo: ShopSyncInfo
}

type MonthlyCostRecord = {
  store: string
  month: string
  sku: string
  product_code: string | null
  purchase_price_micros: number | null
  unit_freight_micros: number | null
  currency: string
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function listDateRange(from: string, to: string): string[] {
  const out: string[] = []
  let current = from
  for (let guard = 0; guard < 120 && current <= to; guard++) {
    out.push(current)
    current = daysBefore(current, -1)
  }
  return out
}

function resolveDateRange(
  yesterday: string,
  preset: WorkbenchRangePreset,
  customFrom?: string,
  customTo?: string,
) {
  if (preset === 'yesterday') return { preset, from: yesterday, to: yesterday }
  if (preset === '7d') return { preset, from: daysBefore(yesterday, 6), to: yesterday }
  if (preset === '14d') return { preset, from: daysBefore(yesterday, 13), to: yesterday }
  if (preset === '30d') return { preset, from: daysBefore(yesterday, 29), to: yesterday }
  const validFrom =
    customFrom && /^\d{4}-\d{2}-\d{2}$/.test(customFrom) ? customFrom : daysBefore(yesterday, 6)
  const validTo = customTo && /^\d{4}-\d{2}-\d{2}$/.test(customTo) ? customTo : yesterday
  return validFrom <= validTo
    ? { preset: 'custom' as const, from: validFrom, to: validTo }
    : { preset: 'custom' as const, from: validTo, to: validFrom }
}

async function resolveShopScopes(db: D1Database, env: OpsBindings, shopFilter: WorkbenchShopFilter) {
  const scopes: ShopScope[] = []
  const shopInfos: ShopSyncInfo[] = []

  if (shopFilter === 'all' || shopFilter === 'U2') {
    const u2 = await sourceConnection(env).catch(() => null)
    if (
      u2 &&
      u2.credentials.SP_REFRESH_TOKEN &&
      u2.credentials.SP_CLIENT_ID &&
      u2.credentials.SP_CLIENT_SECRET
    ) {
      const [state, latest, catLatest] = await Promise.all([
        db
          .prepare(
            'SELECT coverage_from,through_at FROM performance_sync_state WHERE seller=? AND connection_revision=?',
          )
          .bind(u2.identity.seller, u2.identity.revision)
          .first<{ coverage_from: string; through_at: string | null }>(),
        db
          .prepare(
            'SELECT status FROM performance_sync_runs WHERE seller=? AND connection_revision=? ORDER BY started_at DESC,rowid DESC LIMIT 1',
          )
          .bind(u2.identity.seller, u2.identity.revision)
          .first<{ status: ShopSyncInfo['status'] }>(),
        db
          .prepare(
            'SELECT MAX(updated_at) AS updated_at FROM performance_sku_catalog_snapshots WHERE shop=? AND seller=?',
          )
          .bind('U2', u2.identity.seller)
          .first<{ updated_at: string | null }>(),
      ])
      const info: ShopSyncInfo = {
        shop: 'U2',
        configured: true,
        seller: u2.identity.seller,
        status: latest?.status ?? (state?.through_at ? 'complete' : 'idle'),
        coverageFrom: state?.coverage_from ?? null,
        through: state?.through_at ?? null,
        catalogUpdatedAt: catLatest?.updated_at ?? null,
      }
      shopInfos.push(info)
      scopes.push({ shop: 'U2', identity: u2.identity, syncInfo: info })
    } else {
      shopInfos.push({
        shop: 'U2',
        configured: false,
        seller: null,
        status: 'not_configured',
        coverageFrom: null,
        through: null,
        catalogUpdatedAt: null,
      })
    }
  }

  if (shopFilter === 'all' || shopFilter === 'U4') {
    const u4 = await remotePerformanceIdentity(db).catch(() => null)
    if (u4) {
      const [state, catLatest] = await Promise.all([
        remotePerformanceState(db, u4.seller),
        db
          .prepare(
            'SELECT MAX(updated_at) AS updated_at FROM performance_sku_catalog_snapshots WHERE shop=? AND seller=?',
          )
          .bind('U4', u4.seller)
          .first<{ updated_at: string | null }>(),
      ])
      const info: ShopSyncInfo = {
        shop: 'U4',
        configured: true,
        seller: u4.seller,
        status: state?.through_at ? 'complete' : 'idle',
        coverageFrom: state?.coverage_from ?? null,
        through: state?.through_at ?? null,
        catalogUpdatedAt: catLatest?.updated_at ?? null,
      }
      shopInfos.push(info)
      scopes.push({ shop: 'U4', identity: u4, syncInfo: info })
    } else {
      shopInfos.push({
        shop: 'U4',
        configured: false,
        seller: null,
        status: 'not_configured',
        coverageFrom: null,
        through: null,
        catalogUpdatedAt: null,
      })
    }
  }

  return { scopes, shopInfos }
}

async function loadLatestMonthlyCosts(
  db: D1Database,
  seller: string,
  store: 'U2' | 'U4',
  months: readonly string[],
) {
  const uniqueMonths = [...new Set(months)].sort()
  if (!uniqueMonths.length) return new Map<string, MonthlyCostRecord>()
  const { results } = await db
    .prepare(
      `SELECT r.store, r.month, r.sku, r.product_code, r.purchase_price_micros, r.unit_freight_micros, r.currency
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
    .bind(seller, marketplace, store, JSON.stringify(uniqueMonths))
    .all<MonthlyCostRecord>()
  const byMonthSku = new Map<string, MonthlyCostRecord>()
  const byMonthCode = new Map<string, MonthlyCostRecord>()
  for (const row of results) {
    byMonthSku.set(`${row.month}::${row.sku.toUpperCase()}`, row)
    if (row.product_code) {
      const codeKey = `${row.month}::CODE::${row.product_code.toUpperCase()}`
      if (!byMonthCode.has(codeKey)) byMonthCode.set(codeKey, row)
    }
  }
  return new Map([...byMonthSku, ...byMonthCode])
}

function emptyEntitySummary(entity: 'c' | 'jimei'): EntitySummary {
  return {
    entity,
    label: entity === 'c' ? 'C 组' : '集美',
    units: 0,
    cancelledUnits: 0,
    salesUsd: 0,
    salesCny: 0,
    avgPriceUsd: null,
    grossProfitCny: 0,
    grossMarginRate: null,
    costCoveredSalesUsd: 0,
    missingCostSkuCount: 0,
    missingCostUnits: 0,
    jitUnits: 0,
    jitShare: 0,
    sellableQty: 0,
    inboundQty: 0,
    reservedQty: 0,
    inventoryValueCny: 0,
    activeSkuCount: 0,
    zeroSaleInStockCount: 0,
  }
}

export async function buildPerformanceWorkbench(
  env: OpsBindings,
  options: {
    shop?: WorkbenchShopFilter
    entity?: WorkbenchEntityFilter
    range?: WorkbenchRangePreset
    from?: string
    to?: string
    now?: Date
  } = {},
): Promise<PerformanceWorkbenchResponse> {
  const now = options.now ?? new Date()
  const yesterday = daysBefore(salesDay(now), 1)
  const shopFilter: WorkbenchShopFilter = options.shop ?? 'all'
  const entityFilter: WorkbenchEntityFilter = options.entity ?? 'all'
  const range = resolveDateRange(yesterday, options.range ?? '7d', options.from, options.to)
  const windowDates = listDateRange(range.from, range.to)
  const trailing14Dates = listDateRange(daysBefore(yesterday, 13), yesterday)
  const trailing7Set = new Set(listDateRange(daysBefore(yesterday, 6), yesterday))
  const trailing7Dates = listDateRange(daysBefore(yesterday, 6), yesterday)
  const allReadDates = [...new Set([...windowDates, ...trailing14Dates])].sort()
  const windowDateSet = new Set(windowDates)
  const trailing14Set = new Set(trailing14Dates)
  const windowMonths = [...new Set(windowDates.map((d) => d.slice(0, 7)))]
  const targetCostMonth = range.to.slice(0, 7)

  const [{ scopes, shopInfos }, settings, weeklyFees] = await Promise.all([
    resolveShopScopes(env.DB, env, shopFilter),
    currentPerformanceSettings(env.DB, range.to),
    listWeeklyFulfillmentFees(env.DB),
  ])

  const dailyMap = new Map<string, WorkbenchDailyPoint>()
  for (const date of windowDates) {
    dailyMap.set(date, {
      date,
      cUnits: 0,
      cSalesUsd: 0,
      cProfitCny: 0,
      jimeiUnits: 0,
      jimeiSalesUsd: 0,
      jimeiProfitCny: 0,
      fbaUnits: 0,
      fbaSalesUsd: 0,
      fbaProfitCny: 0,
      jitUnits: 0,
      jitSalesUsd: 0,
      jitProfitCny: 0,
      u2Units: 0,
      u2SalesUsd: 0,
      u2ProfitCny: 0,
      u4Units: 0,
      u4SalesUsd: 0,
      u4ProfitCny: 0,
      totalUnits: 0,
      totalSalesUsd: 0,
      totalProfitCny: 0,
    })
  }
  const monthlyMap = new Map<string, WorkbenchMonthlyPoint>()
  const skuRows: WorkbenchSkuRow[] = []
  const jitMonitor: WorkbenchJitRow[] = []
  const newProducts: WorkbenchNewProductRow[] = []

  const entitySummaries = {
    c: emptyEntitySummary('c'),
    jimei: emptyEntitySummary('jimei'),
  }
  const entityPriced = {
    c: { salesUsd: 0, units: 0 },
    jimei: { salesUsd: 0, units: 0 },
  }
  const skuPricedUnitsMap = new Map<WorkbenchSkuRow, number>()

  for (const scope of scopes) {
    // Opportunistically ingest latest completed R2 inventory/listings snapshot if not yet processed
    await syncLatestCatalogSnapshotFromRuns(
      env.DB,
      env.ARCHIVE,
      scope.shop,
      scope.identity.seller,
    ).catch(() => null)

    const sixMonthsAgo = daysBefore(yesterday, 180)
    const windowStartIso = dailySalesWindow(range.from).start
    const windowEndIso = dailySalesWindow(range.to).end
    const [facts, snapshots, monthlyFactsRaw, monthlyCosts, settledRaw] = await Promise.all([
      readDailyFactsRange(env.DB, scope.identity, allReadDates),
      readCatalogSnapshots(env.DB, scope.shop, scope.identity.seller),
      env.DB.prepare(
        `SELECT substr(sale_date,1,7) AS month, sku, SUM(units) AS units,
           SUM(MAX(known_cents_sum, MAX(0, item_cents + shipping_cents - discount_cents))) AS settled_cents_sum
         FROM performance_daily_sku_facts
         WHERE seller=? AND connection_revision=? AND sale_date>=? AND sale_date<=? AND sku IS NOT NULL
         GROUP BY substr(sale_date,1,7), sku`,
      )
        .bind(scope.identity.seller, scope.identity.revision, sixMonthsAgo, yesterday)
        .all<{ month: string; sku: string; units: number; settled_cents_sum: number }>(),
      loadLatestMonthlyCosts(env.DB, scope.identity.seller, scope.shop, windowMonths),
      Promise.resolve()
        .then(() =>
          env.DB.prepare(
            `SELECT sku,
               SUM(CASE
                 WHEN known_cents IS NOT NULL THEN known_cents
                 WHEN item_cents IS NOT NULL THEN MAX(0, item_cents + COALESCE(shipping_cents, 0) - COALESCE(discount_cents, 0))
                 ELSE 0
               END) AS settled_cents,
               SUM(CASE WHEN known_cents IS NOT NULL OR item_cents IS NOT NULL THEN quantity ELSE 0 END) AS settled_units
             FROM performance_order_lines
             WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? AND sku IS NOT NULL
             GROUP BY sku`,
          )
            .bind(scope.identity.seller, scope.identity.revision, windowStartIso, windowEndIso)
            .all<{ sku: string; settled_cents: number; settled_units: number }>(),
        )
        .catch(() => ({
          results: [] as { sku: string; settled_cents: number; settled_units: number }[],
        })),
    ])
    const settledBySku = new Map(settledRaw.results.map((r) => [r.sku, r]))

    const allSkus = new Set<string>()
    for (const f of facts) {
      if (f.sku) allSkus.add(f.sku)
    }
    for (const snap of snapshots.values()) {
      if (snap.sku) allSkus.add(snap.sku)
    }
    for (const mf of monthlyFactsRaw.results) {
      if (mf.sku) allSkus.add(mf.sku)
    }

    const catalogInfo = await resolveProductCatalogInfo(env.DB, scope.identity.seller, [...allSkus])

    // Monthly review aggregation (filtered to C group & Jimei)
    for (const mf of monthlyFactsRaw.results) {
      const info = catalogInfo.get(mf.sku)
      if (!info || (info.entity !== 'c' && info.entity !== 'jimei')) continue
      if (entityFilter !== 'all' && info.entity !== entityFilter) continue
      const point = monthlyMap.get(mf.month) ?? {
        month: mf.month,
        cUnits: 0,
        cSalesUsd: 0,
        jimeiUnits: 0,
        jimeiSalesUsd: 0,
        totalUnits: 0,
        totalSalesUsd: 0,
      }
      const usd = mf.settled_cents_sum / 100
      if (info.entity === 'c') {
        point.cUnits += mf.units
        point.cSalesUsd = round2(point.cSalesUsd + usd)
      } else {
        point.jimeiUnits += mf.units
        point.jimeiSalesUsd = round2(point.jimeiSalesUsd + usd)
      }
      point.totalUnits += mf.units
      point.totalSalesUsd = round2(point.totalSalesUsd + usd)
      monthlyMap.set(mf.month, point)
    }

    // Group facts by SKU
    const factsBySku = new Map<string, DailySkuFactRow[]>()
    for (const f of facts) {
      if (!f.sku) continue
      const list = factsBySku.get(f.sku) ?? []
      list.push(f)
      factsBySku.set(f.sku, list)
    }

    // Include all C-group / Jimei SKUs that either sold in window/14d OR have catalog snapshot
    const relevantSkus = new Set<string>()
    for (const [sku, info] of catalogInfo.entries()) {
      if (info.entity !== 'c' && info.entity !== 'jimei') continue
      if (entityFilter !== 'all' && info.entity !== entityFilter) continue
      if (factsBySku.has(sku) || snapshots.has(sku.toUpperCase())) {
        relevantSkus.add(sku)
      }
    }

    for (const sku of relevantSkus) {
      const info: ResolvedProductInfo = catalogInfo.get(sku)!
      const entity = info.entity as 'c' | 'jimei'
      const snap: CatalogSnapshotRow | undefined = snapshots.get(sku.toUpperCase())
      const skuFacts = factsBySku.get(sku) ?? []

      let units = 0
      let cancelledUnits = 0
      let factSettledCents = 0
      let factKnownUnits = 0
      let units14d = 0
      let units7d = 0
      let fulfillmentFeeCentsSum = 0
      let feeSource: WorkbenchSkuRow['fulfillmentFeeSource'] = 'default'
      let latestTitle = ''
      let latestAsin: string | null = snap?.asin ?? null
      const dayUnitsMap = new Map<string, number>()

      // Lookup cost for target month (or per-day month)
      const costLookup = (month: string) =>
        monthlyCosts.get(`${month}::${sku.toUpperCase()}`) ??
        (info.code ? monthlyCosts.get(`${month}::CODE::${info.code.toUpperCase()}`) : undefined)

      const primaryCost = costLookup(targetCostMonth)
      const purchaseUnitCny =
        primaryCost?.purchase_price_micros != null ? primaryCost.purchase_price_micros / 1_000_000 : null
      const freightUnitCny =
        primaryCost?.unit_freight_micros != null ? primaryCost.unit_freight_micros / 1_000_000 : null
      const primaryCostComplete = purchaseUnitCny !== null && freightUnitCny !== null

      let totalPurchaseCny = 0
      let totalFreightCny = 0
      let allSoldDaysHaveCost = true

      for (const f of skuFacts) {
        if (!latestTitle && f.title) latestTitle = f.title
        if (!latestAsin && f.asin) latestAsin = f.asin
        if (trailing14Set.has(f.sale_date)) units14d += f.units
        if (trailing7Set.has(f.sale_date)) {
          units7d += f.units
          dayUnitsMap.set(f.sale_date, (dayUnitsMap.get(f.sale_date) ?? 0) + f.units)
        }
        if (!windowDateSet.has(f.sale_date)) continue

        units += f.units
        cancelledUnits += f.cancelled_units
        const daySettledCents = Math.max(
          f.known_cents_sum,
          Math.max(0, f.item_cents + f.shipping_cents - f.discount_cents),
        )
        factSettledCents += daySettledCents
        const dayPricedUnits =
          daySettledCents === f.known_cents_sum
            ? f.known_cents_units
            : Math.min(f.units, Math.max(f.known_cents_units, f.units - f.cancelled_units))
        factKnownUnits += dayPricedUnits

        const feeRes = resolveFulfillmentFeeCents(weeklyFees, scope.shop, sku, f.sale_date, settings)
        feeSource = feeRes.source
        const dayFeeCents = feeRes.cents * f.units
        fulfillmentFeeCentsSum += dayFeeCents

        const dayMonth = f.sale_date.slice(0, 7)
        const dayCost = costLookup(dayMonth)
        const dayPurchase =
          dayCost?.purchase_price_micros != null ? dayCost.purchase_price_micros / 1_000_000 : null
        const dayFreight =
          dayCost?.unit_freight_micros != null ? dayCost.unit_freight_micros / 1_000_000 : null
        let dayProfitCny = 0
        if (dayPurchase !== null && dayFreight !== null) {
          const pCny = dayPurchase * f.units
          const frCny = dayFreight * f.units
          totalPurchaseCny += pCny
          totalFreightCny += frCny
          if (daySettledCents > 0 && dayPricedUnits > 0) {
            const pricedRatio = f.units > 0 ? Math.min(1, dayPricedUnits / f.units) : 0
            const daySalesUsd = daySettledCents / 100
            dayProfitCny =
              (daySalesUsd * (1 - settings.referralFeeRate) - (dayFeeCents * pricedRatio) / 100) *
                settings.usdToCny -
              pCny * pricedRatio -
              frCny * pricedRatio
          }
        } else if (f.units > 0) {
          allSoldDaysHaveCost = false
        }

        const trendPoint = dailyMap.get(f.sale_date)
        if (trendPoint) {
          const daySalesUsd = daySettledCents / 100
          const dayIsJit = skuIsJit(sku) || /j1t/i.test(sku)
          if (entity === 'c') {
            trendPoint.cUnits += f.units
            trendPoint.cSalesUsd = round2(trendPoint.cSalesUsd + daySalesUsd)
            trendPoint.cProfitCny = round2(trendPoint.cProfitCny + dayProfitCny)
          } else {
            trendPoint.jimeiUnits += f.units
            trendPoint.jimeiSalesUsd = round2(trendPoint.jimeiSalesUsd + daySalesUsd)
            trendPoint.jimeiProfitCny = round2(trendPoint.jimeiProfitCny + dayProfitCny)
          }
          if (dayIsJit) {
            trendPoint.jitUnits += f.units
            trendPoint.jitSalesUsd = round2(trendPoint.jitSalesUsd + daySalesUsd)
            trendPoint.jitProfitCny = round2(trendPoint.jitProfitCny + dayProfitCny)
          } else {
            trendPoint.fbaUnits += f.units
            trendPoint.fbaSalesUsd = round2(trendPoint.fbaSalesUsd + daySalesUsd)
            trendPoint.fbaProfitCny = round2(trendPoint.fbaProfitCny + dayProfitCny)
          }
          if (scope.shop === 'U2') {
            trendPoint.u2Units += f.units
            trendPoint.u2SalesUsd = round2(trendPoint.u2SalesUsd + daySalesUsd)
            trendPoint.u2ProfitCny = round2(trendPoint.u2ProfitCny + dayProfitCny)
          } else {
            trendPoint.u4Units += f.units
            trendPoint.u4SalesUsd = round2(trendPoint.u4SalesUsd + daySalesUsd)
            trendPoint.u4ProfitCny = round2(trendPoint.u4ProfitCny + dayProfitCny)
          }
          trendPoint.totalUnits += f.units
          trendPoint.totalSalesUsd = round2(trendPoint.totalSalesUsd + daySalesUsd)
          trendPoint.totalProfitCny = round2(trendPoint.totalProfitCny + dayProfitCny)
        }
      }

      const exactSettled = settledBySku.get(sku)
      const settledCents = exactSettled
        ? Math.max(exactSettled.settled_cents, factSettledCents)
        : factSettledCents
      const settledUnits = exactSettled
        ? Math.min(units, Math.max(exactSettled.settled_units, 0))
        : Math.min(units, factKnownUnits)
      const pricedRatio = units > 0 && settledUnits > 0 ? Math.min(1, settledUnits / units) : 0

      const salesUsd = round2(settledCents / 100)
      const avgPriceUsd =
        settledUnits > 0
          ? round2(salesUsd / settledUnits)
          : snap?.price_cents != null
            ? round2(snap.price_cents / 100)
            : null
      const referralFeeUsd = round2(salesUsd * settings.referralFeeRate)
      const fulfillmentFeeUsd = round2(
        (fulfillmentFeeCentsSum * (settledUnits > 0 ? pricedRatio : 1)) / 100,
      )
      const pricedPurchaseCny = totalPurchaseCny * pricedRatio
      const pricedFreightCny = totalFreightCny * pricedRatio
      const costMissing = units > 0 ? !allSoldDaysHaveCost : !primaryCostComplete
      const grossProfitCny =
        settledUnits > 0 && !costMissing && settledCents > 0
          ? round2(
              (salesUsd * (1 - settings.referralFeeRate) - fulfillmentFeeUsd) * settings.usdToCny -
                pricedPurchaseCny -
                pricedFreightCny,
            )
          : null
      const unitProfitCny =
        grossProfitCny !== null && settledUnits > 0 ? round2(grossProfitCny / settledUnits) : null
      const grossMarginRate =
        grossProfitCny !== null && salesUsd > 0
          ? round2((grossProfitCny / (salesUsd * settings.usdToCny)) * 100)
          : null

      const sellableQty = snap?.sellable_qty ?? null
      const reservedQty = snap?.reserved_qty ?? null
      const inboundQty = snap?.inbound_qty ?? null
      const dailyRate14d = round2(units14d / 14)
      const daysOfSupply =
        sellableQty !== null && dailyRate14d > 0 ? round2(sellableQty / dailyRate14d) : null

      const firstListedAt = snap?.first_listed_at ?? null
      const ageDays = firstListedAt
        ? Math.max(0, Math.floor((now.getTime() - Date.parse(firstListedAt)) / 86_400_000))
        : null

      const isJitChannel = skuIsJit(sku) || /j1t/i.test(sku)
      let stockAlert: WorkbenchSkuRow['stockAlert'] = 'unknown'
      if (sellableQty !== null) {
        if (sellableQty === 0 && dailyRate14d > 0) stockAlert = 'stockout'
        else if (daysOfSupply !== null && daysOfSupply < settings.urgentDays) stockAlert = 'urgent'
        else if (daysOfSupply !== null && daysOfSupply < settings.safetyDays) stockAlert = 'safety'
        else if (
          (daysOfSupply !== null && daysOfSupply > settings.overstockDays) ||
          (sellableQty > 0 &&
            dailyRate14d === 0 &&
            ageDays !== null &&
            ageDays >= settings.slowSaleAgeDays)
        ) {
          stockAlert = 'overstock'
        } else {
          stockAlert = 'healthy'
        }
      }

      const monthlyStorageUsd =
        snap?.unit_volume_cuft != null && sellableQty !== null
          ? round2(sellableQty * snap.unit_volume_cuft * settings.storageFeeUsdPerCuft)
          : null

      const spark7 = trailing7Dates.map((d) => dayUnitsMap.get(d) ?? 0)
      const displayName = info.name || latestTitle || info.code || sku
      const displayOperator =
        entity === 'jimei' ? info.operator || '集美' : info.operator || '待分配运营'

      // Update entity summary
      const es = entitySummaries[entity]
      es.units += units
      es.cancelledUnits += cancelledUnits
      es.salesUsd = round2(es.salesUsd + salesUsd)
      es.salesCny = round2(es.salesUsd * settings.usdToCny)
      if (settledUnits > 0) {
        entityPriced[entity].salesUsd = round2(entityPriced[entity].salesUsd + salesUsd)
        entityPriced[entity].units += settledUnits
      }
      if (isJitChannel) es.jitUnits += units
      if (units > 0) es.activeSkuCount++
      if (sellableQty !== null) {
        es.sellableQty += sellableQty
        if (units === 0 && sellableQty > 0) es.zeroSaleInStockCount++
        if (purchaseUnitCny !== null) {
          es.inventoryValueCny = round2(
            es.inventoryValueCny + sellableQty * (purchaseUnitCny + (freightUnitCny ?? 0)),
          )
        }
      }
      if (inboundQty !== null) es.inboundQty += inboundQty
      if (reservedQty !== null) es.reservedQty += reservedQty
      if (units > 0) {
        if (grossProfitCny !== null) {
          es.grossProfitCny = round2(es.grossProfitCny + grossProfitCny)
          es.costCoveredSalesUsd = round2(es.costCoveredSalesUsd + salesUsd)
        } else if (costMissing) {
          es.missingCostSkuCount++
          es.missingCostUnits += units
        }
      }

      const skuRow: WorkbenchSkuRow = {
        shop: scope.shop,
        sku,
        asin: latestAsin,
        code: info.code || sku,
        name: displayName,
        entity,
        operator: displayOperator,
        factory: info.factory,
        craft: info.craft,
        material: info.material,
        weightGrams: info.weightGrams,
        channel: isJitChannel ? 'JIT' : 'FBA',
        units,
        cancelledUnits,
        salesUsd,
        avgPriceUsd,
        referralFeeUsd,
        fulfillmentFeeUsd,
        fulfillmentFeeSource: feeSource,
        purchaseUnitCny,
        freightUnitCny,
        purchaseCostCny: settledUnits > 0 && !costMissing ? round2(pricedPurchaseCny) : null,
        firstLegFreightCny: settledUnits > 0 && !costMissing ? round2(pricedFreightCny) : null,
        grossProfitCny,
        unitProfitCny,
        grossMarginRate,
        costMissing,
        costMonth: targetCostMonth,
        sellableQty,
        reservedQty,
        inboundQty,
        dailyRate14d,
        daysOfSupply,
        stockAlert,
        firstListedAt,
        ageDays,
        monthlyStorageUsd,
        spark7,
      }
      skuRows.push(skuRow)
      skuPricedUnitsMap.set(skuRow, settledUnits)

      if (isJitChannel && (units > 0 || units14d > 0 || (sellableQty !== null && sellableQty === 0))) {
        const recommendation: WorkbenchJitRow['recommendation'] =
          sellableQty === 0 && units7d > 0
            ? 'zero_stock_alert'
            : units14d >= 10 || units7d >= 5
              ? 'transfer_to_fba'
              : 'watching'
        jitMonitor.push({
          shop: scope.shop,
          sku,
          code: info.code || sku,
          name: displayName,
          entity,
          operator: displayOperator,
          units7d,
          units14d,
          unitsWindow: units,
          salesUsd,
          sellableQty,
          recommendation,
        })
      }

      if (firstListedAt && ageDays !== null && ageDays <= Math.max(settings.newProductDays, 30)) {
        const effectiveAge = Math.max(1, ageDays)
        const dailyAvg = round2(units / Math.min(effectiveAge, windowDates.length))
        newProducts.push({
          shop: scope.shop,
          sku,
          code: info.code || sku,
          name: displayName,
          entity,
          operator: displayOperator,
          firstListedAt,
          ageDays,
          units,
          salesUsd,
          dailyAvg,
          targetMet: dailyAvg >= settings.newProductDailyTarget,
          sellableQty,
        })
      }
    }
  }

  // Finalize entity rates (compute avgPriceUsd over settled/priced units, never dividing by unpriced PENDING units)
  for (const entityKey of ['c', 'jimei'] as const) {
    const es = entitySummaries[entityKey]
    const ep = entityPriced[entityKey]
    es.avgPriceUsd = ep.units > 0 ? round2(ep.salesUsd / ep.units) : null
    es.jitShare = es.units > 0 ? round2((es.jitUnits / es.units) * 100) : 0
    es.grossMarginRate =
      es.costCoveredSalesUsd > 0
        ? round2((es.grossProfitCny / (es.costCoveredSalesUsd * settings.usdToCny)) * 100)
        : null
  }

  // Operator breakdown
  const operatorMap = new Map<string, WorkbenchOperatorRow & { coveredSalesUsd: number }>()
  for (const row of skuRows) {
    if (row.units === 0 && (row.sellableQty ?? 0) === 0) continue
    const key = `${row.entity}::${row.operator}`
    const op = operatorMap.get(key) ?? {
      operator: row.operator,
      entity: row.entity,
      units: 0,
      salesUsd: 0,
      grossProfitCny: 0,
      grossMarginRate: null,
      missingCostSkuCount: 0,
      jitUnits: 0,
      skuCount: 0,
      coveredSalesUsd: 0,
    }
    op.skuCount++
    op.units += row.units
    op.salesUsd = round2(op.salesUsd + row.salesUsd)
    if (row.channel === 'JIT') op.jitUnits += row.units
    if (row.grossProfitCny !== null) {
      op.grossProfitCny = round2(op.grossProfitCny + row.grossProfitCny)
      op.coveredSalesUsd = round2(op.coveredSalesUsd + row.salesUsd)
    } else if (row.units > 0 && row.costMissing) {
      op.missingCostSkuCount++
    }
    operatorMap.set(key, op)
  }
  const operators: WorkbenchOperatorRow[] = [...operatorMap.values()]
    .map(({ coveredSalesUsd, ...rest }) => ({
      ...rest,
      grossMarginRate:
        coveredSalesUsd > 0
          ? round2((rest.grossProfitCny / (coveredSalesUsd * settings.usdToCny)) * 100)
          : null,
    }))
    .sort((a, b) => b.salesUsd - a.salesUsd || b.units - a.units)

  // Product-code grouping ("品名业绩")
  const groupMap = new Map<
    string,
    WorkbenchProductGroupRow & {
      operatorSet: Set<string>
      coveredSalesUsd: number
      pricedSalesUsd: number
      pricedUnits: number
      rateSum: number
    }
  >()
  for (const row of skuRows) {
    const key = `${row.entity}::${row.code}`
    const g = groupMap.get(key) ?? {
      code: row.code,
      name: row.name,
      entity: row.entity,
      operators: [],
      operatorSet: new Set<string>(),
      factory: row.factory,
      craft: row.craft,
      skuCount: 0,
      units: 0,
      salesUsd: 0,
      avgPriceUsd: null,
      grossProfitCny: 0,
      grossMarginRate: null,
      missingCostSkuCount: 0,
      jitUnits: 0,
      sellableQty: 0,
      inboundQty: 0,
      daysOfSupply: null,
      coveredSalesUsd: 0,
      pricedSalesUsd: 0,
      pricedUnits: 0,
      rateSum: 0,
    }
    g.skuCount++
    g.operatorSet.add(row.operator)
    g.units += row.units
    g.salesUsd = round2(g.salesUsd + row.salesUsd)
    const rowPricedUnits = skuPricedUnitsMap.get(row) ?? 0
    if (rowPricedUnits > 0) {
      g.pricedSalesUsd = round2(g.pricedSalesUsd + row.salesUsd)
      g.pricedUnits += rowPricedUnits
    }
    if (row.channel === 'JIT') g.jitUnits += row.units
    if (row.sellableQty !== null) g.sellableQty += row.sellableQty
    if (row.inboundQty !== null) g.inboundQty += row.inboundQty
    g.rateSum += row.dailyRate14d
    if (row.grossProfitCny !== null) {
      g.grossProfitCny = round2(g.grossProfitCny + row.grossProfitCny)
      g.coveredSalesUsd = round2(g.coveredSalesUsd + row.salesUsd)
    } else if (row.units > 0 && row.costMissing) {
      g.missingCostSkuCount++
    }
    groupMap.set(key, g)
  }
  const productGroups: WorkbenchProductGroupRow[] = [...groupMap.values()]
    .map(({ operatorSet, coveredSalesUsd, pricedSalesUsd, pricedUnits, rateSum, ...rest }) => ({
      ...rest,
      operators: [...operatorSet],
      avgPriceUsd: pricedUnits > 0 ? round2(pricedSalesUsd / pricedUnits) : null,
      grossMarginRate:
        coveredSalesUsd > 0
          ? round2((rest.grossProfitCny / (coveredSalesUsd * settings.usdToCny)) * 100)
          : null,
      daysOfSupply: rateSum > 0 && rest.sellableQty > 0 ? round2(rest.sellableQty / rateSum) : null,
    }))
    .sort((a, b) => b.salesUsd - a.salesUsd || b.units - a.units || b.sellableQty - a.sellableQty)

  // Totals across selected entities
  const totalUnits = entitySummaries.c.units + entitySummaries.jimei.units
  const totalSalesUsd = round2(entitySummaries.c.salesUsd + entitySummaries.jimei.salesUsd)
  const totalPricedUnits = entityPriced.c.units + entityPriced.jimei.units
  const totalPricedSalesUsd = round2(entityPriced.c.salesUsd + entityPriced.jimei.salesUsd)
  const totalGrossProfitCny = round2(
    entitySummaries.c.grossProfitCny + entitySummaries.jimei.grossProfitCny,
  )
  const totalCoveredSalesUsd = round2(
    entitySummaries.c.costCoveredSalesUsd + entitySummaries.jimei.costCoveredSalesUsd,
  )
  const missingCostSalesUsd = round2(
    skuRows.filter((r) => r.units > 0 && r.costMissing).reduce((sum, r) => sum + r.salesUsd, 0),
  )

  const inventoryAlerts = skuRows
    .filter((r) => ['stockout', 'urgent', 'safety', 'overstock'].includes(r.stockAlert))
    .sort((a, b) => {
      const order = { stockout: 0, urgent: 1, safety: 2, overstock: 3, healthy: 4, unknown: 5 }
      return order[a.stockAlert] - order[b.stockAlert] || b.dailyRate14d - a.dailyRate14d
    })

  const alertCounts = {
    stockout: inventoryAlerts.filter((r) => r.stockAlert === 'stockout').length,
    urgent: inventoryAlerts.filter((r) => r.stockAlert === 'urgent').length,
    safety: inventoryAlerts.filter((r) => r.stockAlert === 'safety').length,
    overstock: inventoryAlerts.filter((r) => r.stockAlert === 'overstock').length,
  }

  skuRows.sort(
    (a, b) =>
      b.salesUsd - a.salesUsd || b.units - a.units || (b.sellableQty ?? 0) - (a.sellableQty ?? 0),
  )
  jitMonitor.sort((a, b) => {
    const rank = { zero_stock_alert: 0, transfer_to_fba: 1, watching: 2 }
    return rank[a.recommendation] - rank[b.recommendation] || b.units14d - a.units14d
  })
  newProducts.sort((a, b) => a.ageDays - b.ageDays || b.units - a.units)

  return {
    generatedAt: now.toISOString(),
    yesterday,
    range: {
      ...range,
      days: windowDates.length,
    },
    filters: {
      shop: shopFilter,
      entity: entityFilter,
    },
    settings,
    weeklyFees,
    shops: shopInfos,
    totals: {
      units: totalUnits,
      cancelledUnits: entitySummaries.c.cancelledUnits + entitySummaries.jimei.cancelledUnits,
      salesUsd: totalSalesUsd,
      salesCny: round2(totalSalesUsd * settings.usdToCny),
      avgPriceUsd: totalPricedUnits > 0 ? round2(totalPricedSalesUsd / totalPricedUnits) : null,
      grossProfitCny: totalGrossProfitCny,
      grossMarginRate:
        totalCoveredSalesUsd > 0
          ? round2((totalGrossProfitCny / (totalCoveredSalesUsd * settings.usdToCny)) * 100)
          : null,
      costCoveredSalesUsd: totalCoveredSalesUsd,
      missingCostSkuCount:
        entitySummaries.c.missingCostSkuCount + entitySummaries.jimei.missingCostSkuCount,
      missingCostUnits: entitySummaries.c.missingCostUnits + entitySummaries.jimei.missingCostUnits,
      missingCostSalesUsd,
      jitUnits: entitySummaries.c.jitUnits + entitySummaries.jimei.jitUnits,
      jitShare:
        totalUnits > 0
          ? round2(((entitySummaries.c.jitUnits + entitySummaries.jimei.jitUnits) / totalUnits) * 100)
          : 0,
      sellableQty: entitySummaries.c.sellableQty + entitySummaries.jimei.sellableQty,
      inboundQty: entitySummaries.c.inboundQty + entitySummaries.jimei.inboundQty,
      reservedQty: entitySummaries.c.reservedQty + entitySummaries.jimei.reservedQty,
      inventoryValueCny: round2(
        entitySummaries.c.inventoryValueCny + entitySummaries.jimei.inventoryValueCny,
      ),
      activeSkuCount: entitySummaries.c.activeSkuCount + entitySummaries.jimei.activeSkuCount,
      zeroSaleInStockCount:
        entitySummaries.c.zeroSaleInStockCount + entitySummaries.jimei.zeroSaleInStockCount,
      alertCounts,
    },
    entities: entitySummaries,
    dailyTrend: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    operators,
    productGroups,
    skuRows,
    jitMonitor,
    inventoryAlerts,
    newProducts,
    monthlyReview: [...monthlyMap.values()].sort((a, b) => a.month.localeCompare(b.month)),
  }
}
