import {
  applyRateMicros,
  CENTS_TO_MICROS,
  centsToNumber,
  computeOrderProfitMicros,
  convertCurrencyMicros,
  costMicrosToCny,
  microsToCentsNumber,
  microsToNumber,
  multiplyMicrosByInt,
  parseRateToMicros,
  parseToCents,
  ratioPercent,
  roundDivHalfUp,
} from '../contracts/money'
import { type SourceIdentity, sourceConnection } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import {
  preloadSharedProductCatalogContext,
  type ResolvedProductInfo,
  resolveWorkbenchProductCatalog,
} from '../product-data/records'
import { remotePerformanceIdentity, remotePerformanceState } from '../remote-amazon/performance'
import { marketplace } from '../weekly-feedback/model'
import { type CatalogSnapshotRow, readCatalogSnapshots } from './catalog-snapshots'
import { dailySalesWindow } from './daily'
import {
  readFallbackSkuTitles,
  readWorkbenchDailyFactsRange,
  type WorkbenchDailyFactRow,
} from './daily-facts'
import { loadSnapshotRollupBySku, type SnapshotCoverageSummary } from './order-cost-snapshots'
import {
  currentPerformanceSettings,
  isoWeekWindow,
  listWeeklyFulfillmentFees,
  type PerformanceSettings,
  type WeeklyFulfillmentFee,
} from './performance-settings'
import { daysBefore, salesDay, skuIsJit } from './report'

export type WorkbenchShopFilter = 'all' | 'U2' | 'U4'
export type WorkbenchEntityKey = 'a' | 'b' | 'c' | 'jimei'
export type WorkbenchEntityFilter = 'all' | 'c_jimei' | WorkbenchEntityKey
export type WorkbenchRangePreset = 'yesterday' | '7d' | '14d' | '30d' | 'custom'
export type WorkbenchCostBasis = 'live' | 'snapshot'

export type EntitySummary = {
  entity: WorkbenchEntityKey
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
  aUnits: number
  aSalesUsd: number
  aProfitCny: number
  bUnits: number
  bSalesUsd: number
  bProfitCny: number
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
  entity: WorkbenchEntityKey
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
  entity: WorkbenchEntityKey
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
  entity: WorkbenchEntityKey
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
  entity: WorkbenchEntityKey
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
  entity: WorkbenchEntityKey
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
  aUnits: number
  aSalesUsd: number
  bUnits: number
  bSalesUsd: number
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
  costBasis?: WorkbenchCostBasis
  costSnapshotSummary?: SnapshotCoverageSummary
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
  entities: Record<WorkbenchEntityKey, EntitySummary>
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

const WORKBENCH_ENTITIES: readonly WorkbenchEntityKey[] = ['a', 'b', 'c', 'jimei']

const ENTITY_LABELS: Record<WorkbenchEntityKey, string> = {
  a: 'A 组',
  b: 'B 组',
  c: 'C 组',
  jimei: '集美',
}

function isWorkbenchEntity(entity: ResolvedProductInfo['entity']): entity is WorkbenchEntityKey {
  return entity === 'a' || entity === 'b' || entity === 'c' || entity === 'jimei'
}

function matchesEntityFilter(entity: WorkbenchEntityKey, filter: WorkbenchEntityFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'c_jimei') return entity === 'c' || entity === 'jimei'
  return entity === filter
}

type DailyAccumulator = {
  date: string
  aUnits: number
  aSalesCents: bigint
  aProfitMicros: bigint
  bUnits: number
  bSalesCents: bigint
  bProfitMicros: bigint
  cUnits: number
  cSalesCents: bigint
  cProfitMicros: bigint
  jimeiUnits: number
  jimeiSalesCents: bigint
  jimeiProfitMicros: bigint
  fbaUnits: number
  fbaSalesCents: bigint
  fbaProfitMicros: bigint
  jitUnits: number
  jitSalesCents: bigint
  jitProfitMicros: bigint
  u2Units: number
  u2SalesCents: bigint
  u2ProfitMicros: bigint
  u4Units: number
  u4SalesCents: bigint
  u4ProfitMicros: bigint
  totalUnits: number
  totalSalesCents: bigint
  totalProfitMicros: bigint
}

type MonthlyAccumulator = {
  month: string
  aUnits: number
  aSalesCents: bigint
  bUnits: number
  bSalesCents: bigint
  cUnits: number
  cSalesCents: bigint
  jimeiUnits: number
  jimeiSalesCents: bigint
  totalUnits: number
  totalSalesCents: bigint
}

type EntityAccumulator = {
  salesCents: bigint
  pricedSalesCents: bigint
  pricedUnits: number
  grossProfitMicros: bigint
  coveredSalesCents: bigint
  inventoryValueMicros: bigint
}

type SkuPrecisionMeta = {
  settledCents: bigint
  settledUnits: number
  grossProfitMicros: bigint | null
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
  const loadU2 = async (): Promise<{ scope?: ShopScope; info: ShopSyncInfo } | null> => {
    if (shopFilter !== 'all' && shopFilter !== 'U2') return null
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
      return { scope: { shop: 'U2', identity: u2.identity, syncInfo: info }, info }
    }
    return {
      info: {
        shop: 'U2',
        configured: false,
        seller: null,
        status: 'not_configured',
        coverageFrom: null,
        through: null,
        catalogUpdatedAt: null,
      },
    }
  }

  const loadU4 = async (): Promise<{ scope?: ShopScope; info: ShopSyncInfo } | null> => {
    if (shopFilter !== 'all' && shopFilter !== 'U4') return null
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
      return { scope: { shop: 'U4', identity: u4, syncInfo: info }, info }
    }
    return {
      info: {
        shop: 'U4',
        configured: false,
        seller: null,
        status: 'not_configured',
        coverageFrom: null,
        through: null,
        catalogUpdatedAt: null,
      },
    }
  }

  const [u2Res, u4Res] = await Promise.all([loadU2(), loadU4()])
  const scopes: ShopScope[] = []
  const shopInfos: ShopSyncInfo[] = []
  for (const res of [u2Res, u4Res]) {
    if (!res) continue
    shopInfos.push(res.info)
    if (res.scope) scopes.push(res.scope)
  }
  return { scopes, shopInfos }
}

function buildFastFulfillmentFeeResolver(
  weeklyFees: readonly WeeklyFulfillmentFee[],
  settings: PerformanceSettings,
  windowDates: readonly string[],
) {
  const defaultCents =
    parseToCents(settings.defaultFulfillmentFeeUsd, { roundExcessDecimals: true }) ?? 0
  const enabledSeries = settings.feeMonitorSeries
    .filter((s) => s.enabled)
    .map((s) => ({
      code: s.code,
      label: s.label,
      prefixes: s.prefixes.map((p) => p.toUpperCase()),
    }))
  const weekByDate = new Map<string, string>()
  for (const d of windowDates) weekByDate.set(d, isoWeekWindow(d).effectiveWeek)

  const feesByShopSeries = new Map<string, WeeklyFulfillmentFee[]>()
  for (const fee of weeklyFees) {
    const key = `${fee.shop}::${fee.seriesCode}`
    const list = feesByShopSeries.get(key)
    if (list) list.push(fee)
    else feesByShopSeries.set(key, [fee])
  }
  for (const list of feesByShopSeries.values()) {
    list.sort((a, b) => b.effectiveWeek.localeCompare(a.effectiveWeek))
  }

  return (
    shop: 'U2' | 'U4',
    upperSku: string,
    saleDate: string,
  ): { cents: number; source: WorkbenchSkuRow['fulfillmentFeeSource'] } => {
    let seriesCode: string | null = null
    for (const s of enabledSeries) {
      if (s.prefixes.some((p) => upperSku.startsWith(p))) {
        seriesCode = s.code
        break
      }
    }
    if (seriesCode) {
      const list = feesByShopSeries.get(`${shop}::${seriesCode}`)
      if (list) {
        const targetWeek = weekByDate.get(saleDate) ?? isoWeekWindow(saleDate).effectiveWeek
        for (const fee of list) {
          if (fee.effectiveWeek <= targetWeek) {
            return {
              cents: fee.avgFeeCents,
              source: fee.source === 'manual' ? 'weekly-manual' : 'weekly-auto',
            }
          }
        }
      }
    }
    return { cents: defaultCents, source: 'default' }
  }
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

function emptyEntitySummary(entity: WorkbenchEntityKey): EntitySummary {
  return {
    entity,
    label: ENTITY_LABELS[entity],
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
    costBasis?: WorkbenchCostBasis
    now?: Date
  } = {},
): Promise<PerformanceWorkbenchResponse> {
  const now = options.now ?? new Date()
  const yesterday = daysBefore(salesDay(now), 1)
  const shopFilter: WorkbenchShopFilter = options.shop ?? 'all'
  const entityFilter: WorkbenchEntityFilter = options.entity ?? 'all'
  const costBasis: WorkbenchCostBasis = options.costBasis ?? 'live'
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
  const sharedCatalogContext = scopes.length
    ? await preloadSharedProductCatalogContext(env.DB)
    : undefined
  const resolveFastFulfillmentFee = buildFastFulfillmentFeeResolver(weeklyFees, settings, windowDates)

  const usdToCnyMicros = parseRateToMicros(settings.usdToCny) ?? 6_700_000n
  const referralFeeRateMicros =
    parseRateToMicros(settings.referralFeeRate, { allowZero: true }) ?? 150_000n
  const storageFeeMicrosPerCuft =
    parseRateToMicros(settings.storageFeeUsdPerCuft, { allowZero: true }) ?? 400_000n
  const usdToCnyFx = {
    fromCurrency: 'USD',
    toCurrency: 'CNY',
    rateMicros: usdToCnyMicros,
    direction: 'multiply' as const,
  }

  const dailyMap = new Map<string, DailyAccumulator>()
  for (const date of windowDates) {
    dailyMap.set(date, {
      date,
      aUnits: 0,
      aSalesCents: 0n,
      aProfitMicros: 0n,
      bUnits: 0,
      bSalesCents: 0n,
      bProfitMicros: 0n,
      cUnits: 0,
      cSalesCents: 0n,
      cProfitMicros: 0n,
      jimeiUnits: 0,
      jimeiSalesCents: 0n,
      jimeiProfitMicros: 0n,
      fbaUnits: 0,
      fbaSalesCents: 0n,
      fbaProfitMicros: 0n,
      jitUnits: 0,
      jitSalesCents: 0n,
      jitProfitMicros: 0n,
      u2Units: 0,
      u2SalesCents: 0n,
      u2ProfitMicros: 0n,
      u4Units: 0,
      u4SalesCents: 0n,
      u4ProfitMicros: 0n,
      totalUnits: 0,
      totalSalesCents: 0n,
      totalProfitMicros: 0n,
    })
  }
  const monthlyMap = new Map<string, MonthlyAccumulator>()
  const skuRows: WorkbenchSkuRow[] = []
  const jitMonitor: WorkbenchJitRow[] = []
  const newProducts: WorkbenchNewProductRow[] = []

  const entitySummaries: Record<WorkbenchEntityKey, EntitySummary> = {
    a: emptyEntitySummary('a'),
    b: emptyEntitySummary('b'),
    c: emptyEntitySummary('c'),
    jimei: emptyEntitySummary('jimei'),
  }
  const emptyEntityAcc = (): EntityAccumulator => ({
    salesCents: 0n,
    pricedSalesCents: 0n,
    pricedUnits: 0,
    grossProfitMicros: 0n,
    coveredSalesCents: 0n,
    inventoryValueMicros: 0n,
  })
  const entityAcc: Record<WorkbenchEntityKey, EntityAccumulator> = {
    a: emptyEntityAcc(),
    b: emptyEntityAcc(),
    c: emptyEntityAcc(),
    jimei: emptyEntityAcc(),
  }
  const skuPrecisionMap = new Map<WorkbenchSkuRow, SkuPrecisionMeta>()
  const snapshotCoverageAcc = {
    totalLines: 0,
    completeLines: 0,
    partialLines: 0,
    missingLines: 0,
    profitMicros: 0n,
    hasProfit: false,
    costMicros: 0n,
    hasCost: false,
  }

  const emptySnapshotRollup = {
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

  for (const scope of scopes) {
    // Note: R2 catalog snapshots are ingested asynchronously by the 30-min scheduled cron,
    // inventory patrol completion, and POST /performance/sync so GET /performance/workbench
    // never stalls on synchronous multi-MB R2 TSV parsing or D1 upsert storms.
    const sixMonthsAgo = daysBefore(yesterday, 180)
    const windowStartIso = dailySalesWindow(range.from).start
    const windowEndIso = dailySalesWindow(range.to).end
    const matureCutoff = daysBefore(yesterday, 5)
    const [factsResult, snapshots, monthlyFactsRaw, monthlyCosts, settledRaw, snapshotRollup] =
      await Promise.all([
        readWorkbenchDailyFactsRange(env.DB, scope.identity, allReadDates),
        readCatalogSnapshots(env.DB, scope.shop, scope.identity.seller),
        env.DB.prepare(
          `SELECT substr(sale_date,1,7) AS month, sku,
           SUM(units) AS units,
           SUM(cancelled_units) AS cancelled_units,
           SUM(MAX(known_cents_sum, MAX(0, item_cents + shipping_cents - discount_cents))) AS settled_cents_sum,
           SUM(known_cents_sum) AS known_cents_sum,
           SUM(known_cents_units) AS known_cents_units,
           SUM(unknown_cents_units) AS unknown_cents_units,
           SUM(CASE WHEN sale_date<=? THEN MAX(known_cents_sum, MAX(0, item_cents + shipping_cents - discount_cents)) ELSE 0 END) AS mature_settled_cents,
           SUM(CASE WHEN sale_date<=? THEN MAX(0, units - cancelled_units) ELSE 0 END) AS mature_active_units
         FROM performance_daily_sku_facts
         WHERE seller=? AND connection_revision=? AND sale_date>=? AND sale_date<=? AND sku IS NOT NULL
         GROUP BY substr(sale_date,1,7), sku`,
        )
          .bind(
            matureCutoff,
            matureCutoff,
            scope.identity.seller,
            scope.identity.revision,
            sixMonthsAgo,
            yesterday,
          )
          .all<{
            month: string
            sku: string
            units: number
            cancelled_units: number
            settled_cents_sum: number
            known_cents_sum: number
            known_cents_units: number
            unknown_cents_units: number
            mature_settled_cents: number
            mature_active_units: number
          }>(),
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
             WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? AND sku IS NOT NULL AND cancelled=0
             GROUP BY sku`,
            )
              .bind(scope.identity.seller, scope.identity.revision, windowStartIso, windowEndIso)
              .all<{ sku: string; settled_cents: number; settled_units: number }>(),
          )
          .catch(() => ({
            results: [] as { sku: string; settled_cents: number; settled_units: number }[],
          })),
        costBasis === 'snapshot'
          ? loadSnapshotRollupBySku(env.DB, scope.identity, range.from, range.to).catch(
              () => emptySnapshotRollup,
            )
          : Promise.resolve(emptySnapshotRollup),
      ])
    if (costBasis === 'snapshot') {
      snapshotCoverageAcc.totalLines += snapshotRollup.summary.totalLines
      snapshotCoverageAcc.completeLines += snapshotRollup.summary.completeLines
      snapshotCoverageAcc.partialLines += snapshotRollup.summary.partialLines
      snapshotCoverageAcc.missingLines += snapshotRollup.summary.missingLines
      for (const s of snapshotRollup.bySku.values()) {
        if (s.hasProfit) {
          snapshotCoverageAcc.profitMicros += s.grossProfitCnyMicros
          snapshotCoverageAcc.hasProfit = true
        }
        if (s.completeLines > 0) {
          snapshotCoverageAcc.costMicros += s.purchaseCostCnyMicros + s.freightCostCnyMicros
          snapshotCoverageAcc.hasCost = true
        }
      }
    }
    const settledBySku = new Map(settledRaw.results.map((r) => [r.sku, r]))

    // Precompute per-SKU 6-month historical average unit price (cents/unit) from settled lines.
    const histPriceAcc = new Map<string, { cents: number; units: number }>()
    const histMaturePriceAcc = new Map<string, { cents: number; units: number }>()
    for (const mf of monthlyFactsRaw.results) {
      if (!mf.sku) continue
      if (mf.known_cents_units > 0 && mf.known_cents_sum > 0) {
        const acc = histPriceAcc.get(mf.sku)
        if (acc) {
          acc.cents += mf.known_cents_sum
          acc.units += mf.known_cents_units
        } else {
          histPriceAcc.set(mf.sku, { cents: mf.known_cents_sum, units: mf.known_cents_units })
        }
      }
      if (mf.mature_active_units > 0 && mf.mature_settled_cents > 0) {
        const acc = histMaturePriceAcc.get(mf.sku)
        if (acc) {
          acc.cents += mf.mature_settled_cents
          acc.units += mf.mature_active_units
        } else {
          histMaturePriceAcc.set(mf.sku, {
            cents: mf.mature_settled_cents,
            units: mf.mature_active_units,
          })
        }
      }
    }
    const resolveFallbackUnitCents = (
      sku: string,
      snapPriceCents: number | null | undefined,
      windowSettledCents = 0,
      windowSettledUnits = 0,
    ): number | null => {
      if (windowSettledUnits > 0 && windowSettledCents > 0) {
        return Math.round(windowSettledCents / windowSettledUnits)
      }
      if (snapPriceCents != null && snapPriceCents > 0) return snapPriceCents
      const hist = histPriceAcc.get(sku)
      if (hist && hist.units > 0 && hist.cents > 0) return Math.round(hist.cents / hist.units)
      const mature = histMaturePriceAcc.get(sku)
      if (mature && mature.units > 0 && mature.cents > 0) {
        return Math.round(mature.cents / mature.units)
      }
      return null
    }

    // Group facts by SKU and separate active window/14d/snapshot SKUs from pure 6-month historical SKUs
    const factsBySku = new Map<string, WorkbenchDailyFactRow[]>()
    const detailSkus = new Set<string>()
    for (const f of factsResult.facts) {
      if (!f.sku) continue
      detailSkus.add(f.sku)
      const list = factsBySku.get(f.sku)
      if (list) list.push(f)
      else factsBySku.set(f.sku, [f])
    }
    for (const snap of snapshots.values()) {
      if (snap.sku) detailSkus.add(snap.sku)
    }
    const monthlyOnlySkus: string[] = []
    const seenMonthlyOnly = new Set<string>()
    for (const mf of monthlyFactsRaw.results) {
      if (!mf.sku || detailSkus.has(mf.sku) || seenMonthlyOnly.has(mf.sku)) continue
      seenMonthlyOnly.add(mf.sku)
      monthlyOnlySkus.push(mf.sku)
    }

    const { details: catalogInfo, entities: skuEntities } = await resolveWorkbenchProductCatalog(
      env.DB,
      scope.identity.seller,
      {
        detailSkus: [...detailSkus],
        entityOnlySkus: monthlyOnlySkus,
        sharedContext: sharedCatalogContext,
      },
    )

    // Monthly review aggregation (4 peer teams: A / B / C / Jimei)
    for (const mf of monthlyFactsRaw.results) {
      const entity = skuEntities.get(mf.sku)
      if (!entity || !isWorkbenchEntity(entity)) continue
      if (!matchesEntityFilter(entity, entityFilter)) continue
      const point = monthlyMap.get(mf.month) ?? {
        month: mf.month,
        aUnits: 0,
        aSalesCents: 0n,
        bUnits: 0,
        bSalesCents: 0n,
        cUnits: 0,
        cSalesCents: 0n,
        jimeiUnits: 0,
        jimeiSalesCents: 0n,
        totalUnits: 0,
        totalSalesCents: 0n,
      }
      const snap = snapshots.get(mf.sku.toUpperCase())
      const activeMonthUnits = Math.max(0, mf.units - (mf.cancelled_units ?? 0))
      const fallbackUnitCents = resolveFallbackUnitCents(mf.sku, snap?.price_cents)
      // Estimate unpriced (PENDING) units in the month using catalog/historical unit price.
      const estPricedUnits =
        mf.settled_cents_sum <= mf.known_cents_sum
          ? mf.known_cents_units
          : fallbackUnitCents && fallbackUnitCents > 0
            ? Math.min(
                activeMonthUnits,
                Math.max(mf.known_cents_units, Math.round(mf.settled_cents_sum / fallbackUnitCents)),
              )
            : activeMonthUnits
      const unpricedMonthUnits = Math.max(0, activeMonthUnits - estPricedUnits)
      const monthEffectiveCents =
        mf.settled_cents_sum +
        (unpricedMonthUnits > 0 && fallbackUnitCents ? unpricedMonthUnits * fallbackUnitCents : 0)
      const cents = BigInt(Math.trunc(monthEffectiveCents))
      if (entity === 'a') {
        point.aUnits += mf.units
        point.aSalesCents += cents
      } else if (entity === 'b') {
        point.bUnits += mf.units
        point.bSalesCents += cents
      } else if (entity === 'c') {
        point.cUnits += mf.units
        point.cSalesCents += cents
      } else {
        point.jimeiUnits += mf.units
        point.jimeiSalesCents += cents
      }
      point.totalUnits += mf.units
      point.totalSalesCents += cents
      monthlyMap.set(mf.month, point)
    }

    // Include all A/B/C/Jimei SKUs that either sold in window/14d OR have catalog snapshot
    const relevantSkus = new Set<string>()
    for (const [sku, info] of catalogInfo.entries()) {
      if (!isWorkbenchEntity(info.entity)) continue
      if (!matchesEntityFilter(info.entity, entityFilter)) continue
      if (factsBySku.has(sku) || snapshots.has(sku.toUpperCase())) {
        relevantSkus.add(sku)
      }
    }

    let fallbackTitles = factsResult.fallbackTitles
    if (!fallbackTitles) {
      const namelessSkus: string[] = []
      for (const sku of relevantSkus) {
        if (!catalogInfo.get(sku)?.name && factsBySku.has(sku)) namelessSkus.push(sku)
      }
      fallbackTitles =
        namelessSkus.length && allReadDates.length
          ? await readFallbackSkuTitles(
              env.DB,
              scope.identity,
              namelessSkus,
              allReadDates[0],
              allReadDates[allReadDates.length - 1],
            )
          : new Map()
    }

    for (const sku of relevantSkus) {
      const info: ResolvedProductInfo = catalogInfo.get(sku)!
      const entity = info.entity as WorkbenchEntityKey
      const upperSku = sku.toUpperCase()
      const snap: CatalogSnapshotRow | undefined = snapshots.get(upperSku)
      const skuFacts = factsBySku.get(sku) ?? []

      let units = 0
      let cancelledUnits = 0
      let factSettledCents = 0
      let factKnownUnits = 0
      let units14d = 0
      let units7d = 0
      let fulfillmentFeeCentsSum = 0
      let feeSource: WorkbenchSkuRow['fulfillmentFeeSource'] = 'default'
      const latestTitle = fallbackTitles.get(sku) ?? ''
      let latestAsin: string | null = snap?.asin ?? null
      const dayUnitsMap = new Map<string, number>()

      // Lookup cost for target month (or per-day month)
      const upperCode = info.code ? info.code.toUpperCase() : ''
      const costLookup = (month: string) =>
        monthlyCosts.get(`${month}::${upperSku}`) ??
        (upperCode ? monthlyCosts.get(`${month}::CODE::${upperCode}`) : undefined)

      const primaryCost = costLookup(targetCostMonth)
      const purchaseUnitCnyMicros = primaryCost
        ? costMicrosToCny(primaryCost.purchase_price_micros, primaryCost.currency, usdToCnyMicros)
        : null
      const freightUnitCnyMicros = primaryCost
        ? costMicrosToCny(primaryCost.unit_freight_micros, primaryCost.currency, usdToCnyMicros)
        : null
      const purchaseUnitCny = microsToNumber(purchaseUnitCnyMicros)
      const freightUnitCny = microsToNumber(freightUnitCnyMicros)
      const primaryCostComplete = purchaseUnitCnyMicros !== null && freightUnitCnyMicros !== null

      let totalPurchaseCnyMicros = 0n
      let totalFreightCnyMicros = 0n
      let allSoldDaysHaveCost = true
      const windowFacts: WorkbenchDailyFactRow[] = []

      for (const f of skuFacts) {
        if (!latestAsin && f.asin) latestAsin = f.asin
        if (trailing14Set.has(f.sale_date)) units14d += f.units
        if (trailing7Set.has(f.sale_date)) {
          units7d += f.units
          dayUnitsMap.set(f.sale_date, (dayUnitsMap.get(f.sale_date) ?? 0) + f.units)
        }
        if (!windowDateSet.has(f.sale_date)) continue

        windowFacts.push(f)
        units += f.units
        cancelledUnits += f.cancelled_units
        const dayActiveUnits = Math.max(0, f.units - f.cancelled_units)
        const daySettledCents = Math.max(
          f.known_cents_sum,
          Math.max(0, f.item_cents + f.shipping_cents - f.discount_cents),
        )
        factSettledCents += daySettledCents
        const dayFactPricedUnits =
          daySettledCents === f.known_cents_sum
            ? Math.min(dayActiveUnits, f.known_cents_units)
            : dayActiveUnits
        factKnownUnits += dayFactPricedUnits
      }

      const activeUnits = Math.max(0, units - cancelledUnits)
      const exactSettled = settledBySku.get(sku)
      const rawSettledCents = exactSettled
        ? Math.max(exactSettled.settled_cents, factSettledCents)
        : factSettledCents
      const rawSettledUnits = exactSettled
        ? Math.min(activeUnits, Math.max(exactSettled.settled_units, 0))
        : Math.min(activeUnits, factKnownUnits)
      const fallbackUnitCents = resolveFallbackUnitCents(
        sku,
        snap?.price_cents,
        rawSettledCents,
        rawSettledUnits,
      )
      const windowUnpricedUnits = Math.max(0, activeUnits - rawSettledUnits)
      const estimatedWindowCents =
        windowUnpricedUnits > 0 && fallbackUnitCents != null
          ? windowUnpricedUnits * fallbackUnitCents
          : 0
      const settledCents = rawSettledCents + estimatedWindowCents
      const settledUnits = rawSettledUnits + (estimatedWindowCents > 0 ? windowUnpricedUnits : 0)

      // Distribute exact settled + fallback-estimated PENDING sales across window days
      // so dailyTrend strictly sums to SKU / entity / total sales.
      const dayEntries = windowFacts.map((f) => {
        const dayActiveUnits = Math.max(0, f.units - f.cancelled_units)
        const daySettledCents = Math.max(
          f.known_cents_sum,
          Math.max(0, f.item_cents + f.shipping_cents - f.discount_cents),
        )
        const dayBasePricedUnits =
          windowFacts.length === 1
            ? rawSettledUnits
            : daySettledCents <= f.known_cents_sum
              ? Math.min(dayActiveUnits, f.known_cents_units)
              : fallbackUnitCents != null && fallbackUnitCents > 0
                ? Math.min(
                    dayActiveUnits,
                    Math.max(f.known_cents_units, Math.round(daySettledCents / fallbackUnitCents)),
                  )
                : dayActiveUnits
        return {
          f,
          dayActiveUnits,
          daySettledCents,
          dayUnpricedUnits: Math.max(0, dayActiveUnits - dayBasePricedUnits),
        }
      })

      if (dayEntries.length > 1) {
        let unpricedSum = 0
        for (const entry of dayEntries) unpricedSum += entry.dayUnpricedUnits
        let unpricedDiff = windowUnpricedUnits - unpricedSum
        if (unpricedDiff > 0) {
          const newestFirst = [...dayEntries].sort((a, b) => b.f.sale_date.localeCompare(a.f.sale_date))
          for (const entry of newestFirst) {
            if (unpricedDiff <= 0) break
            const room = Math.max(0, entry.dayActiveUnits - entry.dayUnpricedUnits)
            const add = Math.min(room, unpricedDiff)
            entry.dayUnpricedUnits += add
            unpricedDiff -= add
          }
        } else if (unpricedDiff < 0) {
          const oldestFirst = [...dayEntries].sort((a, b) => a.f.sale_date.localeCompare(b.f.sale_date))
          for (const entry of oldestFirst) {
            if (unpricedDiff >= 0) break
            const sub = Math.min(entry.dayUnpricedUnits, -unpricedDiff)
            entry.dayUnpricedUnits -= sub
            unpricedDiff += sub
          }
        }
      }
      const settledDeltaCents = Math.max(0, rawSettledCents - factSettledCents)
      if (settledDeltaCents > 0 && dayEntries.length > 0) {
        let newest = dayEntries[0]
        for (let i = 1; i < dayEntries.length; i++) {
          if (dayEntries[i].f.sale_date > newest.f.sale_date) newest = dayEntries[i]
        }
        newest.daySettledCents += settledDeltaCents
      }

      for (const entry of dayEntries) {
        const { f } = entry
        const dayEstimatedCents =
          entry.dayUnpricedUnits > 0 && fallbackUnitCents != null
            ? entry.dayUnpricedUnits * fallbackUnitCents
            : 0
        const dayEffectiveCents = entry.daySettledCents + dayEstimatedCents
        const dayEffectivePricedUnits =
          Math.max(0, entry.dayActiveUnits - entry.dayUnpricedUnits) +
          (dayEstimatedCents > 0 ? entry.dayUnpricedUnits : 0)

        const feeRes = resolveFastFulfillmentFee(scope.shop, upperSku, f.sale_date)
        feeSource = feeRes.source
        const dayFeeCents = feeRes.cents * f.units
        fulfillmentFeeCentsSum += dayFeeCents

        const dayMonth = f.sale_date.slice(0, 7)
        const dayCost = costLookup(dayMonth)
        const dayPurchaseCnyMicros = dayCost
          ? costMicrosToCny(dayCost.purchase_price_micros, dayCost.currency, usdToCnyMicros)
          : null
        const dayFreightCnyMicros = dayCost
          ? costMicrosToCny(dayCost.unit_freight_micros, dayCost.currency, usdToCnyMicros)
          : null
        let dayProfitCnyMicros = 0n
        if (dayPurchaseCnyMicros !== null && dayFreightCnyMicros !== null) {
          totalPurchaseCnyMicros += multiplyMicrosByInt(dayPurchaseCnyMicros, f.units) ?? 0n
          totalFreightCnyMicros += multiplyMicrosByInt(dayFreightCnyMicros, f.units) ?? 0n
          const dayProfit = computeOrderProfitMicros({
            revenueUsdCents: dayEffectiveCents > 0 ? dayEffectiveCents : null,
            settledUnits: dayEffectivePricedUnits,
            totalUnits: f.units,
            referralFeeRateMicros,
            totalFulfillmentFeeUsdCents: dayFeeCents,
            usdToCnyMicros,
            purchaseUnitMicros: dayCost!.purchase_price_micros,
            freightUnitMicros: dayCost!.unit_freight_micros,
            costCurrency: dayCost!.currency,
          })
          if (dayProfit.grossProfitCnyMicros !== null) {
            dayProfitCnyMicros = dayProfit.grossProfitCnyMicros
          }
        } else if (f.units > 0) {
          allSoldDaysHaveCost = false
        }

        const trendPoint = dailyMap.get(f.sale_date)
        if (trendPoint) {
          const daySalesCentsBig = BigInt(Math.trunc(dayEffectiveCents))
          const dayIsJit = skuIsJit(sku) || /j1t/i.test(sku)
          if (entity === 'a') {
            trendPoint.aUnits += f.units
            trendPoint.aSalesCents += daySalesCentsBig
            trendPoint.aProfitMicros += dayProfitCnyMicros
          } else if (entity === 'b') {
            trendPoint.bUnits += f.units
            trendPoint.bSalesCents += daySalesCentsBig
            trendPoint.bProfitMicros += dayProfitCnyMicros
          } else if (entity === 'c') {
            trendPoint.cUnits += f.units
            trendPoint.cSalesCents += daySalesCentsBig
            trendPoint.cProfitMicros += dayProfitCnyMicros
          } else {
            trendPoint.jimeiUnits += f.units
            trendPoint.jimeiSalesCents += daySalesCentsBig
            trendPoint.jimeiProfitMicros += dayProfitCnyMicros
          }
          if (dayIsJit) {
            trendPoint.jitUnits += f.units
            trendPoint.jitSalesCents += daySalesCentsBig
            trendPoint.jitProfitMicros += dayProfitCnyMicros
          } else {
            trendPoint.fbaUnits += f.units
            trendPoint.fbaSalesCents += daySalesCentsBig
            trendPoint.fbaProfitMicros += dayProfitCnyMicros
          }
          if (scope.shop === 'U2') {
            trendPoint.u2Units += f.units
            trendPoint.u2SalesCents += daySalesCentsBig
            trendPoint.u2ProfitMicros += dayProfitCnyMicros
          } else {
            trendPoint.u4Units += f.units
            trendPoint.u4SalesCents += daySalesCentsBig
            trendPoint.u4ProfitMicros += dayProfitCnyMicros
          }
          trendPoint.totalUnits += f.units
          trendPoint.totalSalesCents += daySalesCentsBig
          trendPoint.totalProfitMicros += dayProfitCnyMicros
        }
      }

      const settledCentsBig = BigInt(Math.trunc(settledCents))
      const salesUsdMicros = settledCentsBig * CENTS_TO_MICROS

      const salesUsd = centsToNumber(settledCentsBig) ?? 0
      const avgPriceUsd =
        settledUnits > 0
          ? (microsToCentsNumber(roundDivHalfUp(salesUsdMicros, BigInt(settledUnits))) ?? null)
          : snap?.price_cents != null
            ? centsToNumber(snap.price_cents)
            : null

      const referralFeeUsdMicros = applyRateMicros(salesUsdMicros, referralFeeRateMicros)
      const rawFulfillmentMicros = BigInt(Math.trunc(fulfillmentFeeCentsSum)) * CENTS_TO_MICROS
      const fulfillmentFeeUsdMicros =
        units > 0 && settledUnits > 0 && settledUnits < units
          ? roundDivHalfUp(rawFulfillmentMicros * BigInt(settledUnits), BigInt(units))
          : rawFulfillmentMicros
      const referralFeeUsd = microsToCentsNumber(referralFeeUsdMicros) ?? 0
      const fulfillmentFeeUsd = microsToCentsNumber(fulfillmentFeeUsdMicros) ?? 0

      const pricedPurchaseCnyMicros =
        units > 0 && settledUnits > 0
          ? settledUnits < units
            ? roundDivHalfUp(totalPurchaseCnyMicros * BigInt(settledUnits), BigInt(units))
            : totalPurchaseCnyMicros
          : 0n
      const pricedFreightCnyMicros =
        units > 0 && settledUnits > 0
          ? settledUnits < units
            ? roundDivHalfUp(totalFreightCnyMicros * BigInt(settledUnits), BigInt(units))
            : totalFreightCnyMicros
          : 0n

      const snapRollup = costBasis === 'snapshot' ? snapshotRollup.bySku.get(sku) : undefined
      const effectiveCostMissing = snapRollup
        ? snapRollup.hasAnyMissing
        : units > 0
          ? !allSoldDaysHaveCost
          : !primaryCostComplete
      const effectivePurchaseCostMicros = snapRollup
        ? snapRollup.purchaseCostCnyMicros
        : pricedPurchaseCnyMicros
      const effectiveFreightCostMicros = snapRollup
        ? snapRollup.freightCostCnyMicros
        : pricedFreightCnyMicros
      const effectiveFulfillmentFeeUsd = snapRollup
        ? (centsToNumber(snapRollup.fulfillmentFeeUsdCents) ?? fulfillmentFeeUsd)
        : fulfillmentFeeUsd
      const effectivePurchaseUnitCny =
        snapRollup?.latestPurchaseUnitCnyMicros != null
          ? microsToNumber(snapRollup.latestPurchaseUnitCnyMicros)
          : purchaseUnitCny
      const effectiveFreightUnitCny =
        snapRollup?.latestFreightUnitCnyMicros != null
          ? microsToNumber(snapRollup.latestFreightUnitCnyMicros)
          : freightUnitCny

      let grossProfitCnyMicros: bigint | null = null
      if (snapRollup) {
        grossProfitCnyMicros =
          !snapRollup.hasAnyMissing && snapRollup.hasProfit ? snapRollup.grossProfitCnyMicros : null
      } else if (settledUnits > 0 && !effectiveCostMissing && settledCents > 0) {
        const netUsdMicros = salesUsdMicros - referralFeeUsdMicros - fulfillmentFeeUsdMicros
        const netCnyMicros = convertCurrencyMicros(netUsdMicros, usdToCnyFx)!
        grossProfitCnyMicros = netCnyMicros - pricedPurchaseCnyMicros - pricedFreightCnyMicros
      }
      const costMissing = effectiveCostMissing
      const grossProfitCny = microsToCentsNumber(grossProfitCnyMicros)
      const unitProfitCny =
        grossProfitCnyMicros !== null && settledUnits > 0
          ? microsToCentsNumber(roundDivHalfUp(grossProfitCnyMicros, BigInt(settledUnits)))
          : null
      const effectiveFxForMargin = snapRollup?.latestFxRateMicros
        ? { ...usdToCnyFx, rateMicros: BigInt(snapRollup.latestFxRateMicros) }
        : usdToCnyFx
      const salesCnyMicros = convertCurrencyMicros(salesUsdMicros, effectiveFxForMargin) ?? 0n
      const grossMarginRate =
        grossProfitCnyMicros !== null && salesCnyMicros > 0n
          ? ratioPercent(grossProfitCnyMicros, salesCnyMicros, 2)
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

      const unitVolMicros =
        snap?.unit_volume_cuft != null
          ? (parseRateToMicros(snap.unit_volume_cuft, { allowZero: true }) ?? null)
          : null
      const monthlyStorageUsd =
        unitVolMicros !== null && sellableQty !== null
          ? microsToCentsNumber(
              applyRateMicros(unitVolMicros * BigInt(Math.trunc(sellableQty)), storageFeeMicrosPerCuft),
            )
          : null

      const spark7 = trailing7Dates.map((d) => dayUnitsMap.get(d) ?? 0)
      const displayName = info.name || latestTitle || info.code || sku
      const displayOperator =
        entity === 'jimei' ? info.operator || '集美' : info.operator || '待分配运营'

      // Update entity summary using exact BigInt accumulators
      const es = entitySummaries[entity]
      const ea = entityAcc[entity]
      es.units += units
      es.cancelledUnits += cancelledUnits
      ea.salesCents += settledCentsBig
      if (settledUnits > 0) {
        ea.pricedSalesCents += settledCentsBig
        ea.pricedUnits += settledUnits
      }
      if (isJitChannel) es.jitUnits += units
      if (units > 0) es.activeSkuCount++
      if (sellableQty !== null) {
        es.sellableQty += sellableQty
        if (units === 0 && sellableQty > 0) es.zeroSaleInStockCount++
        if (purchaseUnitCnyMicros !== null) {
          const unitInvMicros = purchaseUnitCnyMicros + (freightUnitCnyMicros ?? 0n)
          ea.inventoryValueMicros += multiplyMicrosByInt(unitInvMicros, sellableQty) ?? 0n
        }
      }
      if (inboundQty !== null) es.inboundQty += inboundQty
      if (reservedQty !== null) es.reservedQty += reservedQty
      if (units > 0) {
        if (grossProfitCnyMicros !== null) {
          ea.grossProfitMicros += grossProfitCnyMicros
          ea.coveredSalesCents += settledCentsBig
        } else if (costMissing) {
          es.missingCostSkuCount++
          es.missingCostUnits += units
        }
      }

      if (units > 0 || cancelledUnits > 0 || snap !== undefined) {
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
          fulfillmentFeeUsd: effectiveFulfillmentFeeUsd,
          fulfillmentFeeSource: feeSource,
          purchaseUnitCny: effectivePurchaseUnitCny,
          freightUnitCny: effectiveFreightUnitCny,
          purchaseCostCny:
            settledUnits > 0 && !costMissing ? microsToCentsNumber(effectivePurchaseCostMicros) : null,
          firstLegFreightCny:
            settledUnits > 0 && !costMissing ? microsToCentsNumber(effectiveFreightCostMicros) : null,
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
        skuPrecisionMap.set(skuRow, {
          settledCents: settledCentsBig,
          settledUnits,
          grossProfitMicros: grossProfitCnyMicros,
        })
      }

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

  // Finalize entity rates from exact BigInt accumulators
  for (const entityKey of WORKBENCH_ENTITIES) {
    const es = entitySummaries[entityKey]
    const ea = entityAcc[entityKey]
    const entitySalesUsdMicros = ea.salesCents * CENTS_TO_MICROS
    const entityCoveredCnyMicros =
      convertCurrencyMicros(ea.coveredSalesCents * CENTS_TO_MICROS, usdToCnyFx) ?? 0n
    es.salesUsd = centsToNumber(ea.salesCents) ?? 0
    es.salesCny = microsToCentsNumber(convertCurrencyMicros(entitySalesUsdMicros, usdToCnyFx)) ?? 0
    es.avgPriceUsd =
      ea.pricedUnits > 0
        ? (microsToCentsNumber(
            roundDivHalfUp(ea.pricedSalesCents * CENTS_TO_MICROS, BigInt(ea.pricedUnits)),
          ) ?? null)
        : null
    es.grossProfitCny = microsToCentsNumber(ea.grossProfitMicros) ?? 0
    es.costCoveredSalesUsd = centsToNumber(ea.coveredSalesCents) ?? 0
    es.inventoryValueCny = microsToCentsNumber(ea.inventoryValueMicros) ?? 0
    es.jitShare = es.units > 0 ? (ratioPercent(es.jitUnits, es.units, 2) ?? 0) : 0
    es.grossMarginRate =
      entityCoveredCnyMicros > 0n ? ratioPercent(ea.grossProfitMicros, entityCoveredCnyMicros, 2) : null
  }

  // Operator breakdown using exact BigInt accumulators
  const operatorMap = new Map<
    string,
    {
      operator: string
      entity: WorkbenchEntityKey
      units: number
      salesCents: bigint
      grossProfitMicros: bigint
      coveredSalesCents: bigint
      missingCostSkuCount: number
      jitUnits: number
      skuCount: number
    }
  >()
  for (const row of skuRows) {
    if (row.units === 0 && (row.sellableQty ?? 0) === 0) continue
    const prec = skuPrecisionMap.get(row)!
    const key = `${row.entity}::${row.operator}`
    const op = operatorMap.get(key) ?? {
      operator: row.operator,
      entity: row.entity,
      units: 0,
      salesCents: 0n,
      grossProfitMicros: 0n,
      coveredSalesCents: 0n,
      missingCostSkuCount: 0,
      jitUnits: 0,
      skuCount: 0,
    }
    op.skuCount++
    op.units += row.units
    op.salesCents += prec.settledCents
    if (row.channel === 'JIT') op.jitUnits += row.units
    if (prec.grossProfitMicros !== null) {
      op.grossProfitMicros += prec.grossProfitMicros
      op.coveredSalesCents += prec.settledCents
    } else if (row.units > 0 && row.costMissing) {
      op.missingCostSkuCount++
    }
    operatorMap.set(key, op)
  }
  const operators: WorkbenchOperatorRow[] = [...operatorMap.values()]
    .map((op) => {
      const coveredCnyMicros =
        convertCurrencyMicros(op.coveredSalesCents * CENTS_TO_MICROS, usdToCnyFx) ?? 0n
      return {
        operator: op.operator,
        entity: op.entity,
        units: op.units,
        salesUsd: centsToNumber(op.salesCents) ?? 0,
        grossProfitCny: microsToCentsNumber(op.grossProfitMicros) ?? 0,
        grossMarginRate:
          coveredCnyMicros > 0n ? ratioPercent(op.grossProfitMicros, coveredCnyMicros, 2) : null,
        missingCostSkuCount: op.missingCostSkuCount,
        jitUnits: op.jitUnits,
        skuCount: op.skuCount,
      }
    })
    .sort((a, b) => b.salesUsd - a.salesUsd || b.units - a.units)

  // Product-code grouping ("品名业绩") using exact BigInt accumulators
  const groupMap = new Map<
    string,
    {
      code: string
      name: string
      entity: WorkbenchEntityKey
      operatorSet: Set<string>
      factory: string | null
      craft: string | null
      skuCount: number
      units: number
      salesCents: bigint
      grossProfitMicros: bigint
      coveredSalesCents: bigint
      pricedSalesCents: bigint
      pricedUnits: number
      missingCostSkuCount: number
      jitUnits: number
      sellableQty: number
      inboundQty: number
      rateSum: number
    }
  >()
  for (const row of skuRows) {
    const prec = skuPrecisionMap.get(row)!
    const key = `${row.entity}::${row.code}`
    const g = groupMap.get(key) ?? {
      code: row.code,
      name: row.name,
      entity: row.entity,
      operatorSet: new Set<string>(),
      factory: row.factory,
      craft: row.craft,
      skuCount: 0,
      units: 0,
      salesCents: 0n,
      grossProfitMicros: 0n,
      coveredSalesCents: 0n,
      pricedSalesCents: 0n,
      pricedUnits: 0,
      missingCostSkuCount: 0,
      jitUnits: 0,
      sellableQty: 0,
      inboundQty: 0,
      rateSum: 0,
    }
    g.skuCount++
    g.operatorSet.add(row.operator)
    g.units += row.units
    g.salesCents += prec.settledCents
    if (prec.settledUnits > 0) {
      g.pricedSalesCents += prec.settledCents
      g.pricedUnits += prec.settledUnits
    }
    if (row.channel === 'JIT') g.jitUnits += row.units
    if (row.sellableQty !== null) g.sellableQty += row.sellableQty
    if (row.inboundQty !== null) g.inboundQty += row.inboundQty
    g.rateSum += row.dailyRate14d
    if (prec.grossProfitMicros !== null) {
      g.grossProfitMicros += prec.grossProfitMicros
      g.coveredSalesCents += prec.settledCents
    } else if (row.units > 0 && row.costMissing) {
      g.missingCostSkuCount++
    }
    groupMap.set(key, g)
  }
  const productGroups: WorkbenchProductGroupRow[] = [...groupMap.values()]
    .map((g) => {
      const coveredCnyMicros =
        convertCurrencyMicros(g.coveredSalesCents * CENTS_TO_MICROS, usdToCnyFx) ?? 0n
      return {
        code: g.code,
        name: g.name,
        entity: g.entity,
        operators: [...g.operatorSet],
        factory: g.factory,
        craft: g.craft,
        skuCount: g.skuCount,
        units: g.units,
        salesUsd: centsToNumber(g.salesCents) ?? 0,
        avgPriceUsd:
          g.pricedUnits > 0
            ? (microsToCentsNumber(
                roundDivHalfUp(g.pricedSalesCents * CENTS_TO_MICROS, BigInt(g.pricedUnits)),
              ) ?? null)
            : null,
        grossProfitCny: microsToCentsNumber(g.grossProfitMicros) ?? 0,
        grossMarginRate:
          coveredCnyMicros > 0n ? ratioPercent(g.grossProfitMicros, coveredCnyMicros, 2) : null,
        missingCostSkuCount: g.missingCostSkuCount,
        jitUnits: g.jitUnits,
        sellableQty: g.sellableQty,
        inboundQty: g.inboundQty,
        daysOfSupply: g.rateSum > 0 && g.sellableQty > 0 ? round2(g.sellableQty / g.rateSum) : null,
      }
    })
    .sort((a, b) => b.salesUsd - a.salesUsd || b.units - a.units || b.sellableQty - a.sellableQty)

  // Totals across selected entities using exact BigInt accumulators
  let totalUnits = 0
  let totalCancelledUnits = 0
  let totalSalesCents = 0n
  let totalPricedUnits = 0
  let totalPricedSalesCents = 0n
  let totalGrossProfitMicros = 0n
  let totalCoveredSalesCents = 0n
  let totalInventoryValueMicros = 0n
  let totalMissingCostSkuCount = 0
  let totalMissingCostUnits = 0
  let totalJitUnits = 0
  let totalSellableQty = 0
  let totalInboundQty = 0
  let totalReservedQty = 0
  let totalActiveSkuCount = 0
  let totalZeroSaleInStockCount = 0
  for (const entityKey of WORKBENCH_ENTITIES) {
    const es = entitySummaries[entityKey]
    const ea = entityAcc[entityKey]
    totalUnits += es.units
    totalCancelledUnits += es.cancelledUnits
    totalSalesCents += ea.salesCents
    totalPricedUnits += ea.pricedUnits
    totalPricedSalesCents += ea.pricedSalesCents
    totalGrossProfitMicros += ea.grossProfitMicros
    totalCoveredSalesCents += ea.coveredSalesCents
    totalInventoryValueMicros += ea.inventoryValueMicros
    totalMissingCostSkuCount += es.missingCostSkuCount
    totalMissingCostUnits += es.missingCostUnits
    totalJitUnits += es.jitUnits
    totalSellableQty += es.sellableQty
    totalInboundQty += es.inboundQty
    totalReservedQty += es.reservedQty
    totalActiveSkuCount += es.activeSkuCount
    totalZeroSaleInStockCount += es.zeroSaleInStockCount
  }
  const missingCostSalesCents = skuRows.reduce((sum, r) => {
    if (r.units > 0 && r.costMissing) {
      return sum + (skuPrecisionMap.get(r)?.settledCents ?? 0n)
    }
    return sum
  }, 0n)
  const totalSalesUsd = centsToNumber(totalSalesCents) ?? 0
  const totalSalesCny =
    microsToCentsNumber(convertCurrencyMicros(totalSalesCents * CENTS_TO_MICROS, usdToCnyFx)) ?? 0
  const totalGrossProfitCny = microsToCentsNumber(totalGrossProfitMicros) ?? 0
  const totalCoveredSalesUsd = centsToNumber(totalCoveredSalesCents) ?? 0
  const totalCoveredCnyMicros =
    convertCurrencyMicros(totalCoveredSalesCents * CENTS_TO_MICROS, usdToCnyFx) ?? 0n
  const missingCostSalesUsd = centsToNumber(missingCostSalesCents) ?? 0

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

  const dailyTrend: WorkbenchDailyPoint[] = [...dailyMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((pt) => ({
      date: pt.date,
      aUnits: pt.aUnits,
      aSalesUsd: centsToNumber(pt.aSalesCents) ?? 0,
      aProfitCny: microsToCentsNumber(pt.aProfitMicros) ?? 0,
      bUnits: pt.bUnits,
      bSalesUsd: centsToNumber(pt.bSalesCents) ?? 0,
      bProfitCny: microsToCentsNumber(pt.bProfitMicros) ?? 0,
      cUnits: pt.cUnits,
      cSalesUsd: centsToNumber(pt.cSalesCents) ?? 0,
      cProfitCny: microsToCentsNumber(pt.cProfitMicros) ?? 0,
      jimeiUnits: pt.jimeiUnits,
      jimeiSalesUsd: centsToNumber(pt.jimeiSalesCents) ?? 0,
      jimeiProfitCny: microsToCentsNumber(pt.jimeiProfitMicros) ?? 0,
      fbaUnits: pt.fbaUnits,
      fbaSalesUsd: centsToNumber(pt.fbaSalesCents) ?? 0,
      fbaProfitCny: microsToCentsNumber(pt.fbaProfitMicros) ?? 0,
      jitUnits: pt.jitUnits,
      jitSalesUsd: centsToNumber(pt.jitSalesCents) ?? 0,
      jitProfitCny: microsToCentsNumber(pt.jitProfitMicros) ?? 0,
      u2Units: pt.u2Units,
      u2SalesUsd: centsToNumber(pt.u2SalesCents) ?? 0,
      u2ProfitCny: microsToCentsNumber(pt.u2ProfitMicros) ?? 0,
      u4Units: pt.u4Units,
      u4SalesUsd: centsToNumber(pt.u4SalesCents) ?? 0,
      u4ProfitCny: microsToCentsNumber(pt.u4ProfitMicros) ?? 0,
      totalUnits: pt.totalUnits,
      totalSalesUsd: centsToNumber(pt.totalSalesCents) ?? 0,
      totalProfitCny: microsToCentsNumber(pt.totalProfitMicros) ?? 0,
    }))

  const monthlyReview: WorkbenchMonthlyPoint[] = [...monthlyMap.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      aUnits: m.aUnits,
      aSalesUsd: centsToNumber(m.aSalesCents) ?? 0,
      bUnits: m.bUnits,
      bSalesUsd: centsToNumber(m.bSalesCents) ?? 0,
      cUnits: m.cUnits,
      cSalesUsd: centsToNumber(m.cSalesCents) ?? 0,
      jimeiUnits: m.jimeiUnits,
      jimeiSalesUsd: centsToNumber(m.jimeiSalesCents) ?? 0,
      totalUnits: m.totalUnits,
      totalSalesUsd: centsToNumber(m.totalSalesCents) ?? 0,
    }))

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
    costBasis,
    ...(costBasis === 'snapshot'
      ? {
          costSnapshotSummary: {
            totalLines: snapshotCoverageAcc.totalLines,
            completeLines: snapshotCoverageAcc.completeLines,
            partialLines: snapshotCoverageAcc.partialLines,
            missingLines: snapshotCoverageAcc.missingLines,
            frozenGrossProfitCny: snapshotCoverageAcc.hasProfit
              ? microsToCentsNumber(snapshotCoverageAcc.profitMicros)
              : null,
            frozenTotalCostCny: snapshotCoverageAcc.hasCost
              ? microsToCentsNumber(snapshotCoverageAcc.costMicros)
              : null,
          },
        }
      : {}),
    settings,
    weeklyFees,
    shops: shopInfos,
    totals: {
      units: totalUnits,
      cancelledUnits: totalCancelledUnits,
      salesUsd: totalSalesUsd,
      salesCny: totalSalesCny,
      avgPriceUsd:
        totalPricedUnits > 0
          ? (microsToCentsNumber(
              roundDivHalfUp(totalPricedSalesCents * CENTS_TO_MICROS, BigInt(totalPricedUnits)),
            ) ?? null)
          : null,
      grossProfitCny: totalGrossProfitCny,
      grossMarginRate:
        totalCoveredCnyMicros > 0n
          ? ratioPercent(totalGrossProfitMicros, totalCoveredCnyMicros, 2)
          : null,
      costCoveredSalesUsd: totalCoveredSalesUsd,
      missingCostSkuCount: totalMissingCostSkuCount,
      missingCostUnits: totalMissingCostUnits,
      missingCostSalesUsd,
      jitUnits: totalJitUnits,
      jitShare: totalUnits > 0 ? (ratioPercent(totalJitUnits, totalUnits, 2) ?? 0) : 0,
      sellableQty: totalSellableQty,
      inboundQty: totalInboundQty,
      reservedQty: totalReservedQty,
      inventoryValueCny: microsToCentsNumber(totalInventoryValueMicros) ?? 0,
      activeSkuCount: totalActiveSkuCount,
      zeroSaleInStockCount: totalZeroSaleInStockCount,
      alertCounts,
    },
    entities: entitySummaries,
    dailyTrend,
    operators,
    productGroups,
    skuRows,
    jitMonitor,
    inventoryAlerts,
    newProducts,
    monthlyReview,
  }
}
