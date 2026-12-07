import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { sourceConnection } from '../inventory-sync/source'
import { remotePerformanceIdentity, scheduleRemotePerformance } from '../remote-amazon/performance'
import { feeDay } from './c-shirt-fees'
import { syncLatestCatalogSnapshotFromRuns } from './catalog-snapshots'
import { dailySalesWindow } from './daily'
import { performanceReport, performanceSkus, setPerformanceOwner } from './live'
import {
  appendOrderCostAdjustment,
  backfillOrderCostSnapshotsForRange,
  listOrderCostSnapshots,
  type SnapshotCostStatus,
} from './order-cost-snapshots'
import {
  currentPerformanceSettings,
  listPerformanceSettingsHistory,
  listWeeklyFulfillmentFees,
  saveManualWeeklyFulfillmentFee,
  savePerformanceSettings,
  syncWeeklyFeesFromR2Snapshots,
} from './performance-settings'
import {
  buildPerformanceWorkbench,
  type PerformanceWorkbenchResponse,
  type WorkbenchEntityFilter,
  type WorkbenchEntityKey,
  type WorkbenchRangePreset,
  type WorkbenchShopFilter,
} from './performance-workbench'
import {
  daysBefore,
  type Listing,
  type SaleLine,
  type SalesDay,
  type StoreSales,
  saleCents,
  salesDay,
  summarize,
} from './report'
import { launchPerformanceSync } from './sync'

// Server-only fixtures. Each synthetic day represents one US Haul store.
// The first order has both JIT and standard lines. Issued units and proceeds are
// retained even if a line is later refunded or cancelled.
function simulatedDay(date: string, offset: number): SalesDay {
  const firstOperator = '模拟运营 A',
    secondOperator = '模拟运营 B'
  const hooks = {
    title: '无痕收纳挂钩',
    sku: 'DEMO-jit-01',
    operator: firstOperator,
    unitCents: 290,
    shippingCents: 150,
  }
  const organizers = {
    title: '抽屉分隔盒',
    sku: 'DEMO-02',
    operator: secondOperator,
    unitCents: 790,
    shippingCents: 0,
  }
  const orders: SaleLine[][] = [
    [
      { ...hooks, units: 7 + (offset % 4) },
      { ...organizers, units: 2 },
    ],
    [{ ...hooks, units: 3 + (offset % 2), shippingCents: 0 }],
    [{ ...organizers, units: 4 + (offset % 3), shippingCents: 100 }],
    [
      {
        title: '硅胶杯垫',
        sku: 'DEMO-JIT-03',
        operator: null,
        units: 3,
        unitCents: 399,
        shippingCents: 0,
      },
    ],
    [{ title: '待核对商品', sku: null, operator: null, units: 2, unitCents: 190, shippingCents: 0 }],
    [
      {
        title: '折叠收纳袋',
        sku: 'DEMO-04',
        operator: firstOperator,
        units: 1,
        unitCents: null,
        shippingCents: null,
      },
    ],
  ]
  const lines = orders.flat()
  const listings: Listing[] = [
    { sku: 'DEMO-01-P', relation: 'parent', operator: firstOperator },
    { sku: 'DEMO-jit-01', relation: 'child', operator: firstOperator },
    { sku: 'DEMO-02', relation: 'standalone', operator: secondOperator },
    { sku: 'DEMO-04', relation: 'unknown', operator: firstOperator },
  ]
  const operators = [...new Set([...lines, ...listings].map((row) => row.operator))].map((name) => ({
    name,
    summary: summarize(
      lines.filter((row) => row.operator === name),
      listings.filter((row) => row.operator === name),
    ),
  }))
  const products = new Map<string, SalesDay['products'][number]>()
  for (const line of lines) {
    if (!line.sku) continue
    const row = products.get(line.sku) ?? {
      sku: line.sku,
      title: line.title,
      operator: line.operator,
      units: 0,
      cents: 0,
    }
    row.units += line.units
    const cents = saleCents(line)
    row.cents = cents === null || row.cents === null ? null : row.cents + cents
    products.set(line.sku, row)
  }
  return { date, team: summarize(lines, listings), operators, products: [...products.values()] }
}

export const storeSalesRoutes = new Hono<AppEnv>()
storeSalesRoutes.get('/store-sales', async (c) => {
  const yesterday = daysBefore(salesDay(new Date()), 1)
  const report: StoreSales = { source: 'pending', yesterday, days: [] }
  if (c.req.query('view') === 'preview') {
    if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可查看模拟样张。', 403)
    report.source = 'simulation'
    report.days = Array.from({ length: 7 }, (_, offset) =>
      simulatedDay(daysBefore(yesterday, offset), offset),
    )
  } else return c.json(await performanceReport(c.env, c.var.actor))
  return c.json(report)
})

storeSalesRoutes.post('/store-sales/sync', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可启动同步。', 403)
  const run = await launchPerformanceSync(c.env)
  if (!run)
    throw new PublicError('NOT_CONFIGURED', '请先完成当前店铺的 Amazon 连接，或稍后再同步。', 409)
  return c.json({ id: run.id, status: run.status }, 202)
})
storeSalesRoutes.get('/store-sales/skus', async (c) => {
  const query = z
    .string()
    .max(128)
    .safeParse(c.req.query('q') ?? '')
  if (!query.success) throw new PublicError('INVALID_INPUT', 'SKU 搜索内容过长。', 400)
  return c.json(await performanceSkus(c.env, c.var.actor, query.data.trim()))
})
storeSalesRoutes.post('/store-sales/owner', async (c) => {
  const parsed = z
    .object({ sku: z.string().min(1).max(256), accountId: z.string().min(1).max(128).nullable() })
    .strict()
    .safeParse(await c.req.json())
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请选择 SKU 和负责运营。', 400)
  await setPerformanceOwner(c.env, c.var.actor, parsed.data.sku, parsed.data.accountId)
  return c.json({ ok: true })
})

function simulatedPerformanceWorkbench(
  shop: WorkbenchShopFilter,
  entity: WorkbenchEntityFilter,
  range: WorkbenchRangePreset,
  yesterday: string,
): PerformanceWorkbenchResponse {
  const days = range === 'yesterday' ? 1 : range === '14d' ? 14 : range === '30d' ? 30 : 7
  const from = daysBefore(yesterday, days - 1)
  const settings = {
    id: 1,
    effectiveFrom: '2026-01-01',
    usdToCny: 6.7,
    referralFeeRate: 0.15,
    defaultFulfillmentFeeUsd: 0.5,
    storageFeeUsdPerCuft: 0.4,
    newProductDays: 15,
    newProductDailyTarget: 0.2,
    safetyDays: 14,
    urgentDays: 7,
    leadTimeDays: 7,
    overstockDays: 60,
    slowSaleAgeDays: 30,
    feeMonitorSeries: [
      { code: 'shirt', label: 'T恤', prefixes: ['HUC.TX-BLACK-', 'HUBTX-BLACK-'], enabled: true },
      {
        code: 'frame',
        label: '三联帆布内框画 1624',
        prefixes: ['HUC.SLNKH-1624-', 'HUC.SLNKFBH-1624-'],
        enabled: true,
      },
    ],
    updatedBy: 'system',
    updatedAt: new Date().toISOString(),
  }
  const baseSkus: PerformanceWorkbenchResponse['skuRows'] = [
    {
      shop: 'U2',
      sku: 'HUA.ST01-WHT-001',
      asin: 'B0DEMO0005',
      code: 'HUA.ST01',
      name: 'A组极简桌面收纳盒',
      entity: 'a',
      operator: '林晨',
      factory: '义乌精选厂',
      craft: '注塑',
      material: 'PP环保材质',
      weightGrams: 310,
      channel: 'FBA',
      units: 32,
      cancelledUnits: 1,
      salesUsd: 319.68,
      avgPriceUsd: 9.99,
      referralFeeUsd: 47.95,
      fulfillmentFeeUsd: 16,
      fulfillmentFeeSource: 'default',
      purchaseUnitCny: 14,
      freightUnitCny: 4.5,
      purchaseCostCny: 448,
      firstLegFreightCny: 144,
      grossProfitCny: 1121.38,
      unitProfitCny: 35.04,
      grossMarginRate: 52.36,
      costMissing: false,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 96,
      reservedQty: 8,
      inboundQty: 40,
      dailyRate14d: 4.2,
      daysOfSupply: 22.9,
      stockAlert: 'healthy',
      firstListedAt: daysBefore(yesterday, 38) + 'T12:00:00.000Z',
      ageDays: 38,
      monthlyStorageUsd: 1.68,
      spark7: [4, 5, 4, 6, 4, 5, 4],
    },
    {
      shop: 'U4',
      sku: 'HUA.KN08-JIT-002',
      asin: 'B0DEMO0006',
      code: 'HUA.KN08',
      name: 'A组厨房硅胶沥水垫',
      entity: 'a',
      operator: '林晨',
      factory: '义乌精选厂',
      craft: '模压',
      material: '食品级硅胶',
      weightGrams: 195,
      channel: 'JIT',
      units: 12,
      cancelledUnits: 0,
      salesUsd: 83.88,
      avgPriceUsd: 6.99,
      referralFeeUsd: 12.58,
      fulfillmentFeeUsd: 6,
      fulfillmentFeeSource: 'default',
      purchaseUnitCny: null,
      freightUnitCny: null,
      purchaseCostCny: null,
      firstLegFreightCny: null,
      grossProfitCny: null,
      unitProfitCny: null,
      grossMarginRate: null,
      costMissing: true,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 24,
      reservedQty: 0,
      inboundQty: 0,
      dailyRate14d: 1.5,
      daysOfSupply: 16,
      stockAlert: 'healthy',
      firstListedAt: daysBefore(yesterday, 12) + 'T12:00:00.000Z',
      ageDays: 12,
      monthlyStorageUsd: 0.45,
      spark7: [2, 1, 2, 2, 1, 2, 2],
    },
    {
      shop: 'U2',
      sku: 'HUB.LG12-NVY-001',
      asin: 'B0DEMO0007',
      code: 'HUB.LG12',
      name: 'B组轻量旅行洗漱包',
      entity: 'b',
      operator: '周明',
      factory: '保定箱包厂',
      craft: '车缝',
      material: '防泼水尼龙',
      weightGrams: 260,
      channel: 'FBA',
      units: 28,
      cancelledUnits: 0,
      salesUsd: 335.72,
      avgPriceUsd: 11.99,
      referralFeeUsd: 50.36,
      fulfillmentFeeUsd: 14,
      fulfillmentFeeSource: 'default',
      purchaseUnitCny: 19,
      freightUnitCny: 5.5,
      purchaseCostCny: 532,
      firstLegFreightCny: 154,
      grossProfitCny: 1132.13,
      unitProfitCny: 40.43,
      grossMarginRate: 50.33,
      costMissing: false,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 58,
      reservedQty: 5,
      inboundQty: 30,
      dailyRate14d: 3.6,
      daysOfSupply: 16.1,
      stockAlert: 'healthy',
      firstListedAt: daysBefore(yesterday, 29) + 'T12:00:00.000Z',
      ageDays: 29,
      monthlyStorageUsd: 1.24,
      spark7: [3, 4, 5, 4, 4, 4, 4],
    },
    {
      shop: 'U4',
      sku: 'HUB.CP05-GRY-003',
      asin: 'B0DEMO0008',
      code: 'HUB.CP05',
      name: 'B组便携保温杯套',
      entity: 'b',
      operator: '思涵',
      factory: '保定箱包厂',
      craft: '热压',
      material: '潜水料',
      weightGrams: 140,
      channel: 'FBA',
      units: 16,
      cancelledUnits: 1,
      salesUsd: 135.84,
      avgPriceUsd: 8.49,
      referralFeeUsd: 20.38,
      fulfillmentFeeUsd: 8,
      fulfillmentFeeSource: 'default',
      purchaseUnitCny: 11.5,
      freightUnitCny: 3.2,
      purchaseCostCny: 184,
      firstLegFreightCny: 51.2,
      grossProfitCny: 484.81,
      unitProfitCny: 30.3,
      grossMarginRate: 53.27,
      costMissing: false,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 19,
      reservedQty: 2,
      inboundQty: 0,
      dailyRate14d: 2.0,
      daysOfSupply: 9.5,
      stockAlert: 'safety',
      firstListedAt: daysBefore(yesterday, 14) + 'T12:00:00.000Z',
      ageDays: 14,
      monthlyStorageUsd: 0.52,
      spark7: [2, 2, 3, 2, 2, 3, 2],
    },
    {
      shop: 'U2',
      sku: 'HUC.TX-BLACK-L-001',
      asin: 'B0DEMO0001',
      code: 'HUC.TX-BLACK',
      name: 'C组纯棉黑色T恤',
      entity: 'c',
      operator: '家宇',
      factory: '石狮工厂',
      craft: '烫画',
      material: '纯棉',
      weightGrams: 220,
      channel: 'FBA',
      units: 38,
      cancelledUnits: 1,
      salesUsd: 341.62,
      avgPriceUsd: 8.99,
      referralFeeUsd: 51.24,
      fulfillmentFeeUsd: 43.32,
      fulfillmentFeeSource: 'weekly-auto',
      purchaseUnitCny: 16.5,
      freightUnitCny: 4.2,
      purchaseCostCny: 627,
      firstLegFreightCny: 159.6,
      grossProfitCny: 868.73,
      unitProfitCny: 22.86,
      grossMarginRate: 37.95,
      costMissing: false,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 42,
      reservedQty: 6,
      inboundQty: 50,
      dailyRate14d: 5.1,
      daysOfSupply: 8.2,
      stockAlert: 'safety',
      firstListedAt: daysBefore(yesterday, 45) + 'T12:00:00.000Z',
      ageDays: 45,
      monthlyStorageUsd: 1.42,
      spark7: [4, 6, 5, 7, 5, 6, 5],
    },
    {
      shop: 'U2',
      sku: 'HUC.SLNKH-1624-A02',
      asin: 'B0DEMO0002',
      code: 'HUC.SLNKH-1624',
      name: '三联帆布内框画 1624',
      entity: 'c',
      operator: '凯歌',
      factory: '高璐工厂',
      craft: '帆布画',
      material: '帆布+松木框',
      weightGrams: 680,
      channel: 'FBA',
      units: 19,
      cancelledUnits: 0,
      salesUsd: 284.81,
      avgPriceUsd: 14.99,
      referralFeeUsd: 42.72,
      fulfillmentFeeUsd: 35.15,
      fulfillmentFeeSource: 'weekly-auto',
      purchaseUnitCny: 28,
      freightUnitCny: 11.5,
      purchaseCostCny: 532,
      firstLegFreightCny: 218.5,
      grossProfitCny: 635.99,
      unitProfitCny: 33.47,
      grossMarginRate: 33.33,
      costMissing: false,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 12,
      reservedQty: 2,
      inboundQty: 0,
      dailyRate14d: 2.6,
      daysOfSupply: 4.6,
      stockAlert: 'urgent',
      firstListedAt: daysBefore(yesterday, 11) + 'T12:00:00.000Z',
      ageDays: 11,
      monthlyStorageUsd: 2.15,
      spark7: [2, 3, 2, 4, 3, 2, 3],
    },
    {
      shop: 'U4',
      sku: 'HUC.MUG-JIT-009',
      asin: 'B0DEMO0003',
      code: 'HUC.MUG',
      name: 'C组陶瓷马克杯',
      entity: 'c',
      operator: '家宇',
      factory: '王总工厂',
      craft: 'UV',
      material: '陶瓷',
      weightGrams: 340,
      channel: 'JIT',
      units: 14,
      cancelledUnits: 0,
      salesUsd: 111.86,
      avgPriceUsd: 7.99,
      referralFeeUsd: 16.78,
      fulfillmentFeeUsd: 7,
      fulfillmentFeeSource: 'default',
      purchaseUnitCny: null,
      freightUnitCny: null,
      purchaseCostCny: null,
      firstLegFreightCny: null,
      grossProfitCny: null,
      unitProfitCny: null,
      grossMarginRate: null,
      costMissing: true,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 0,
      reservedQty: 0,
      inboundQty: 0,
      dailyRate14d: 1.8,
      daysOfSupply: 0,
      stockAlert: 'stockout',
      firstListedAt: daysBefore(yesterday, 9) + 'T12:00:00.000Z',
      ageDays: 9,
      monthlyStorageUsd: 0,
      spark7: [1, 2, 3, 2, 2, 1, 3],
    },
    {
      shop: 'U2',
      sku: 'HUJM.PD020-BLACK-J1T-001',
      asin: 'B0DEMO0004',
      code: 'HUJM.PD020',
      name: '集美折叠收纳包',
      entity: 'jimei',
      operator: '集美',
      factory: null,
      craft: null,
      material: '牛津布',
      weightGrams: 185,
      channel: 'JIT',
      units: 26,
      cancelledUnits: 0,
      salesUsd: 207.74,
      avgPriceUsd: 7.99,
      referralFeeUsd: 31.16,
      fulfillmentFeeUsd: 13,
      fulfillmentFeeSource: 'default',
      purchaseUnitCny: 12,
      freightUnitCny: 3.5,
      purchaseCostCny: 312,
      firstLegFreightCny: 91,
      grossProfitCny: 693.0,
      unitProfitCny: 26.65,
      grossMarginRate: 49.79,
      costMissing: false,
      costMonth: yesterday.slice(0, 7),
      sellableQty: 185,
      reservedQty: 4,
      inboundQty: 0,
      dailyRate14d: 2.1,
      daysOfSupply: 88.1,
      stockAlert: 'overstock',
      firstListedAt: daysBefore(yesterday, 62) + 'T12:00:00.000Z',
      ageDays: 62,
      monthlyStorageUsd: 3.1,
      spark7: [3, 4, 4, 3, 5, 3, 4],
    },
  ]
  const includeEntity = (target: WorkbenchEntityKey) =>
    entity === 'all' || (entity === 'c_jimei' ? target === 'c' || target === 'jimei' : target === entity)
  const entityLabels: Record<WorkbenchEntityKey, string> = {
    a: 'A 组',
    b: 'B 组',
    c: 'C 组',
    jimei: '集美',
  }
  const allSkus = baseSkus.filter((r) => (shop === 'all' || r.shop === shop) && includeEntity(r.entity))
  const summarizeEntity = (target: WorkbenchEntityKey) => {
    const list = allSkus.filter((r) => r.entity === target)
    const units = list.reduce((s, r) => s + r.units, 0)
    const salesUsd = Number(list.reduce((s, r) => s + r.salesUsd, 0).toFixed(2))
    const grossProfitCny = Number(list.reduce((s, r) => s + (r.grossProfitCny ?? 0), 0).toFixed(2))
    const covered = Number(
      list
        .filter((r) => r.grossProfitCny !== null)
        .reduce((s, r) => s + r.salesUsd, 0)
        .toFixed(2),
    )
    const jitUnits = list.filter((r) => r.channel === 'JIT').reduce((s, r) => s + r.units, 0)
    return {
      entity: target,
      label: entityLabels[target],
      units,
      cancelledUnits: list.reduce((s, r) => s + r.cancelledUnits, 0),
      salesUsd,
      salesCny: Number((salesUsd * 6.7).toFixed(2)),
      avgPriceUsd: units ? Number((salesUsd / units).toFixed(2)) : null,
      grossProfitCny,
      grossMarginRate: covered ? Number(((grossProfitCny / (covered * 6.7)) * 100).toFixed(2)) : null,
      costCoveredSalesUsd: covered,
      missingCostSkuCount: list.filter((r) => r.costMissing).length,
      missingCostUnits: list.filter((r) => r.costMissing).reduce((s, r) => s + r.units, 0),
      jitUnits,
      jitShare: units ? Number(((jitUnits / units) * 100).toFixed(2)) : 0,
      sellableQty: list.reduce((s, r) => s + (r.sellableQty ?? 0), 0),
      inboundQty: list.reduce((s, r) => s + (r.inboundQty ?? 0), 0),
      reservedQty: list.reduce((s, r) => s + (r.reservedQty ?? 0), 0),
      inventoryValueCny: Number(
        list
          .reduce(
            (s, r) => s + (r.sellableQty ?? 0) * ((r.purchaseUnitCny ?? 0) + (r.freightUnitCny ?? 0)),
            0,
          )
          .toFixed(2),
      ),
      activeSkuCount: list.filter((r) => r.units > 0).length,
      zeroSaleInStockCount: 0,
    }
  }
  const aSummary = summarizeEntity('a')
  const bSummary = summarizeEntity('b')
  const cSummary = summarizeEntity('c')
  const jimeiSummary = summarizeEntity('jimei')
  const allSummaries = [aSummary, bSummary, cSummary, jimeiSummary]
  const totalUnits = allSummaries.reduce((s, e) => s + e.units, 0)
  const totalCancelledUnits = allSummaries.reduce((s, e) => s + e.cancelledUnits, 0)
  const totalSalesUsd = Number(allSummaries.reduce((s, e) => s + e.salesUsd, 0).toFixed(2))
  const totalProfitCny = Number(allSummaries.reduce((s, e) => s + e.grossProfitCny, 0).toFixed(2))
  const totalCovered = Number(allSummaries.reduce((s, e) => s + e.costCoveredSalesUsd, 0).toFixed(2))
  const totalJitUnits = allSummaries.reduce((s, e) => s + e.jitUnits, 0)
  const operatorBuckets = new Map<
    string,
    {
      operator: string
      entity: WorkbenchEntityKey
      units: number
      salesUsd: number
      grossProfitCny: number
      coveredSalesUsd: number
      missingCostSkuCount: number
      jitUnits: number
      skuCount: number
    }
  >()
  for (const r of allSkus) {
    const key = `${r.entity}::${r.operator}`
    const op = operatorBuckets.get(key) ?? {
      operator: r.operator,
      entity: r.entity,
      units: 0,
      salesUsd: 0,
      grossProfitCny: 0,
      coveredSalesUsd: 0,
      missingCostSkuCount: 0,
      jitUnits: 0,
      skuCount: 0,
    }
    op.skuCount++
    op.units += r.units
    op.salesUsd = Number((op.salesUsd + r.salesUsd).toFixed(2))
    if (r.channel === 'JIT') op.jitUnits += r.units
    if (r.grossProfitCny !== null) {
      op.grossProfitCny = Number((op.grossProfitCny + r.grossProfitCny).toFixed(2))
      op.coveredSalesUsd = Number((op.coveredSalesUsd + r.salesUsd).toFixed(2))
    } else if (r.costMissing) {
      op.missingCostSkuCount++
    }
    operatorBuckets.set(key, op)
  }
  const simOperators = [...operatorBuckets.values()]
    .map((op) => ({
      operator: op.operator,
      entity: op.entity,
      units: op.units,
      salesUsd: op.salesUsd,
      grossProfitCny: op.grossProfitCny,
      grossMarginRate: op.coveredSalesUsd
        ? Number(((op.grossProfitCny / (op.coveredSalesUsd * 6.7)) * 100).toFixed(2))
        : null,
      missingCostSkuCount: op.missingCostSkuCount,
      jitUnits: op.jitUnits,
      skuCount: op.skuCount,
    }))
    .sort((a, b) => b.salesUsd - a.salesUsd || b.units - a.units)
  const buildSimMonthly = (
    month: string,
    raw: Record<WorkbenchEntityKey, { units: number; salesUsd: number }>,
  ) => {
    const aUnits = includeEntity('a') ? raw.a.units : 0
    const aSalesUsd = includeEntity('a') ? raw.a.salesUsd : 0
    const bUnits = includeEntity('b') ? raw.b.units : 0
    const bSalesUsd = includeEntity('b') ? raw.b.salesUsd : 0
    const cUnits = includeEntity('c') ? raw.c.units : 0
    const cSalesUsd = includeEntity('c') ? raw.c.salesUsd : 0
    const jimeiUnits = includeEntity('jimei') ? raw.jimei.units : 0
    const jimeiSalesUsd = includeEntity('jimei') ? raw.jimei.salesUsd : 0
    return {
      month,
      aUnits,
      aSalesUsd,
      bUnits,
      bSalesUsd,
      cUnits,
      cSalesUsd,
      jimeiUnits,
      jimeiSalesUsd,
      totalUnits: aUnits + bUnits + cUnits + jimeiUnits,
      totalSalesUsd: Number((aSalesUsd + bSalesUsd + cSalesUsd + jimeiSalesUsd).toFixed(2)),
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    yesterday,
    range: { preset: range, from, to: yesterday, days },
    filters: { shop, entity },
    settings,
    weeklyFees: [
      {
        shop: 'U2',
        seriesCode: 'shirt',
        seriesLabel: 'T恤',
        effectiveWeek: daysBefore(yesterday, 4),
        weekStart: daysBefore(yesterday, 4),
        weekEnd: daysBefore(yesterday, -2),
        avgFeeCents: 114,
        sampleCount: 48,
        source: 'auto',
        updatedBy: 'system',
        updatedAt: new Date().toISOString(),
      },
      {
        shop: 'U2',
        seriesCode: 'frame',
        seriesLabel: '三联帆布内框画 1624',
        effectiveWeek: daysBefore(yesterday, 4),
        weekStart: daysBefore(yesterday, 4),
        weekEnd: daysBefore(yesterday, -2),
        avgFeeCents: 185,
        sampleCount: 16,
        source: 'auto',
        updatedBy: 'system',
        updatedAt: new Date().toISOString(),
      },
    ],
    shops: [
      {
        shop: 'U2',
        configured: true,
        seller: 'DEMO-U2',
        status: 'complete',
        coverageFrom: daysBefore(yesterday, 30) + 'T00:00:00.000Z',
        through: yesterday + 'T23:59:59.000Z',
        catalogUpdatedAt: new Date().toISOString(),
      },
      {
        shop: 'U4',
        configured: true,
        seller: 'DEMO-U4',
        status: 'complete',
        coverageFrom: daysBefore(yesterday, 30) + 'T00:00:00.000Z',
        through: yesterday + 'T23:59:59.000Z',
        catalogUpdatedAt: new Date().toISOString(),
      },
    ],
    totals: {
      units: totalUnits,
      cancelledUnits: totalCancelledUnits,
      salesUsd: totalSalesUsd,
      salesCny: Number((totalSalesUsd * 6.7).toFixed(2)),
      avgPriceUsd: totalUnits ? Number((totalSalesUsd / totalUnits).toFixed(2)) : null,
      grossProfitCny: totalProfitCny,
      grossMarginRate: totalCovered
        ? Number(((totalProfitCny / (totalCovered * 6.7)) * 100).toFixed(2))
        : null,
      costCoveredSalesUsd: totalCovered,
      missingCostSkuCount: allSummaries.reduce((s, e) => s + e.missingCostSkuCount, 0),
      missingCostUnits: allSummaries.reduce((s, e) => s + e.missingCostUnits, 0),
      missingCostSalesUsd: Number(
        allSkus
          .filter((r) => r.costMissing)
          .reduce((s, r) => s + r.salesUsd, 0)
          .toFixed(2),
      ),
      jitUnits: totalJitUnits,
      jitShare: totalUnits ? Number(((totalJitUnits / totalUnits) * 100).toFixed(2)) : 0,
      sellableQty: allSummaries.reduce((s, e) => s + e.sellableQty, 0),
      inboundQty: allSummaries.reduce((s, e) => s + e.inboundQty, 0),
      reservedQty: allSummaries.reduce((s, e) => s + e.reservedQty, 0),
      inventoryValueCny: Number(allSummaries.reduce((s, e) => s + e.inventoryValueCny, 0).toFixed(2)),
      activeSkuCount: allSummaries.reduce((s, e) => s + e.activeSkuCount, 0),
      zeroSaleInStockCount: 0,
      alertCounts: {
        stockout: allSkus.filter((r) => r.stockAlert === 'stockout').length,
        urgent: allSkus.filter((r) => r.stockAlert === 'urgent').length,
        safety: allSkus.filter((r) => r.stockAlert === 'safety').length,
        overstock: allSkus.filter((r) => r.stockAlert === 'overstock').length,
      },
    },
    entities: { a: aSummary, b: bSummary, c: cSummary, jimei: jimeiSummary },
    dailyTrend: Array.from({ length: Math.min(days, 14) }, (_, idx) => {
      const d = daysBefore(yesterday, Math.min(days, 14) - 1 - idx)
      const aUnits = includeEntity('a') ? 6 + ((idx * 2 + 2) % 5) : 0
      const bUnits = includeEntity('b') ? 5 + ((idx * 3 + 2) % 6) : 0
      const cUnits = includeEntity('c') ? 8 + ((idx * 3 + 1) % 7) : 0
      const jUnits = includeEntity('jimei') ? 3 + ((idx * 2 + 1) % 4) : 0
      const aUsd = Number((aUnits * (9.4 + (idx % 3) * 0.35)).toFixed(2))
      const bUsd = Number((bUnits * (10.8 + (idx % 2) * 0.5)).toFixed(2))
      const cUsd = Number((cUnits * (10.1 + (idx % 3) * 0.45)).toFixed(2))
      const jUsd = Number((jUnits * (7.99 + (idx % 2) * 0.4)).toFixed(2))
      const aProfit = Number((aUsd * 2.45).toFixed(2))
      const bProfit = Number((bUsd * 2.6).toFixed(2))
      const cProfit = Number((cUsd * 2.15).toFixed(2))
      const jProfit = Number((jUsd * 2.85).toFixed(2))
      const totalUnitsDay = aUnits + bUnits + cUnits + jUnits
      const totalUsdDay = Number((aUsd + bUsd + cUsd + jUsd).toFixed(2))
      const totalProfitDay = Number((aProfit + bProfit + cProfit + jProfit).toFixed(2))
      const jitUnitsDay = jUnits + Math.round(cUnits * 0.22) + Math.round(aUnits * 0.25)
      const fbaUnitsDay = Math.max(0, totalUnitsDay - jitUnitsDay)
      const jitUsdDay = Number((jUsd + cUsd * 0.2 + aUsd * 0.2).toFixed(2))
      const fbaUsdDay = Number(Math.max(0, totalUsdDay - jitUsdDay).toFixed(2))
      const jitProfitDay = Number((jProfit + cProfit * 0.16 + aProfit * 0.14).toFixed(2))
      const fbaProfitDay = Number(Math.max(0, totalProfitDay - jitProfitDay).toFixed(2))
      const u2UnitsDay =
        shop === 'U4' ? 0 : shop === 'U2' ? totalUnitsDay : Math.round(totalUnitsDay * 0.72)
      const u4UnitsDay = shop === 'U2' ? 0 : Math.max(0, totalUnitsDay - u2UnitsDay)
      const u2UsdDay =
        shop === 'U4' ? 0 : shop === 'U2' ? totalUsdDay : Number((totalUsdDay * 0.75).toFixed(2))
      const u4UsdDay = shop === 'U2' ? 0 : Number(Math.max(0, totalUsdDay - u2UsdDay).toFixed(2))
      const u2ProfitDay =
        shop === 'U4' ? 0 : shop === 'U2' ? totalProfitDay : Number((totalProfitDay * 0.78).toFixed(2))
      const u4ProfitDay =
        shop === 'U2' ? 0 : Number(Math.max(0, totalProfitDay - u2ProfitDay).toFixed(2))
      return {
        date: d,
        aUnits,
        aSalesUsd: aUsd,
        aProfitCny: aProfit,
        bUnits,
        bSalesUsd: bUsd,
        bProfitCny: bProfit,
        cUnits,
        cSalesUsd: cUsd,
        cProfitCny: cProfit,
        jimeiUnits: jUnits,
        jimeiSalesUsd: jUsd,
        jimeiProfitCny: jProfit,
        fbaUnits: fbaUnitsDay,
        fbaSalesUsd: fbaUsdDay,
        fbaProfitCny: fbaProfitDay,
        jitUnits: jitUnitsDay,
        jitSalesUsd: jitUsdDay,
        jitProfitCny: jitProfitDay,
        u2Units: u2UnitsDay,
        u2SalesUsd: u2UsdDay,
        u2ProfitCny: u2ProfitDay,
        u4Units: u4UnitsDay,
        u4SalesUsd: u4UsdDay,
        u4ProfitCny: u4ProfitDay,
        totalUnits: totalUnitsDay,
        totalSalesUsd: totalUsdDay,
        totalProfitCny: totalProfitDay,
      }
    }),
    operators: simOperators,
    productGroups: allSkus.map((r) => ({
      code: r.code,
      name: r.name,
      entity: r.entity,
      operators: [r.operator],
      factory: r.factory,
      craft: r.craft,
      skuCount: 1,
      units: r.units,
      salesUsd: r.salesUsd,
      avgPriceUsd: r.avgPriceUsd,
      grossProfitCny: r.grossProfitCny ?? 0,
      grossMarginRate: r.grossMarginRate,
      missingCostSkuCount: r.costMissing ? 1 : 0,
      jitUnits: r.channel === 'JIT' ? r.units : 0,
      sellableQty: r.sellableQty ?? 0,
      inboundQty: r.inboundQty ?? 0,
      daysOfSupply: r.daysOfSupply,
    })),
    skuRows: allSkus,
    jitMonitor: allSkus
      .filter((r) => r.channel === 'JIT')
      .map((r) => ({
        shop: r.shop,
        sku: r.sku,
        code: r.code,
        name: r.name,
        entity: r.entity,
        operator: r.operator,
        units7d: r.units,
        units14d: Math.round(r.units * 1.8),
        unitsWindow: r.units,
        salesUsd: r.salesUsd,
        sellableQty: r.sellableQty,
        recommendation: r.sellableQty === 0 ? 'zero_stock_alert' : 'transfer_to_fba',
      })),
    inventoryAlerts: allSkus.filter((r) => r.stockAlert !== 'healthy' && r.stockAlert !== 'unknown'),
    newProducts: allSkus
      .filter((r) => r.ageDays !== null && r.ageDays <= 30)
      .map((r) => ({
        shop: r.shop,
        sku: r.sku,
        code: r.code,
        name: r.name,
        entity: r.entity,
        operator: r.operator,
        firstListedAt: r.firstListedAt!,
        ageDays: r.ageDays!,
        units: r.units,
        salesUsd: r.salesUsd,
        dailyAvg: Number((r.units / Math.max(1, r.ageDays!)).toFixed(2)),
        targetMet: r.units / Math.max(1, r.ageDays!) >= 0.2,
        sellableQty: r.sellableQty,
      })),
    monthlyReview: [
      buildSimMonthly('2026-10', {
        a: { units: 168, salesUsd: 1620 },
        b: { units: 142, salesUsd: 1560 },
        c: { units: 215, salesUsd: 2380 },
        jimei: { units: 92, salesUsd: 735 },
      }),
      buildSimMonthly('2026-11', {
        a: { units: 194, salesUsd: 1890 },
        b: { units: 176, salesUsd: 1940 },
        c: { units: 284, salesUsd: 3190 },
        jimei: { units: 118, salesUsd: 942 },
      }),
      {
        month: '2026-12',
        aUnits: aSummary.units,
        aSalesUsd: aSummary.salesUsd,
        bUnits: bSummary.units,
        bSalesUsd: bSummary.salesUsd,
        cUnits: cSummary.units,
        cSalesUsd: cSummary.salesUsd,
        jimeiUnits: jimeiSummary.units,
        jimeiSalesUsd: jimeiSummary.salesUsd,
        totalUnits,
        totalSalesUsd,
      },
    ],
  }
}

storeSalesRoutes.get('/performance/workbench', async (c) => {
  const shop = z.enum(['all', 'U2', 'U4']).catch('all').parse(c.req.query('shop'))
  const entity = z
    .enum(['all', 'c_jimei', 'a', 'b', 'c', 'jimei'])
    .catch('all')
    .parse(c.req.query('entity'))
  const range = z
    .enum(['yesterday', '7d', '14d', '30d', 'custom'])
    .catch('7d')
    .parse(c.req.query('range'))
  const costBasis = z.enum(['live', 'snapshot']).catch('live').parse(c.req.query('costBasis'))
  const from = c.req.query('from') || undefined
  const to = c.req.query('to') || undefined
  if (c.req.query('view') === 'preview') {
    if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可查看模拟样张。', 403)
    const yesterday = daysBefore(salesDay(new Date()), 1)
    return c.json(simulatedPerformanceWorkbench(shop, entity, range, yesterday))
  }
  return c.json(await buildPerformanceWorkbench(c.env, { shop, entity, range, from, to, costBasis }))
})

storeSalesRoutes.get('/performance/cost-snapshots', async (c) => {
  const shop = z.enum(['U2', 'U4']).optional().catch(undefined).parse(c.req.query('shop'))
  const costStatus = z
    .enum(['complete', 'partial', 'missing'])
    .optional()
    .catch(undefined)
    .parse(c.req.query('costStatus')) as SnapshotCostStatus | undefined
  const fromDate = c.req.query('from') || undefined
  const toDate = c.req.query('to') || undefined
  const sku = c.req.query('sku') || undefined
  const orderId = c.req.query('orderId') || undefined
  const includeHistory = c.req.query('includeHistory') === '1'
  return c.json(
    await listOrderCostSnapshots(c.env.DB, {
      shop,
      fromDate,
      toDate,
      sku,
      orderId,
      costStatus,
      includeHistory,
    }),
  )
})

storeSalesRoutes.post('/performance/cost-snapshots/capture', async (c) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可补捕获历史订单成本快照。', 403)
  const parsed = z
    .strictObject({
      shop: z.enum(['U2', 'U4']),
      fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new PublicError('INVALID_INPUT', '请选择有效的店铺和日期区间（YYYY-MM-DD）。', 400)
  }
  const { shop, fromDate, toDate } = parsed.data
  const identity =
    shop === 'U2'
      ? (await sourceConnection(c.env).catch(() => null))?.identity
      : await remotePerformanceIdentity(c.env.DB).catch(() => null)
  if (!identity) {
    throw new PublicError('NOT_CONFIGURED', `店铺 ${shop} 尚未配置业绩连接。`, 409)
  }
  const result = await backfillOrderCostSnapshotsForRange(c.env.DB, {
    seller: identity.seller,
    connectionRevision: identity.revision,
    shop,
    fromIso: dailySalesWindow(fromDate).start,
    toIso: dailySalesWindow(toDate).end,
    capturedBy: c.var.actor.email,
  })
  return c.json(result)
})

storeSalesRoutes.post('/performance/cost-snapshots/adjust', async (c) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可登记订单成本调整快照。', 403)
  const saved = await appendOrderCostAdjustment(
    c.env.DB,
    await c.req.json().catch(() => null),
    c.var.actor.email,
  )
  return c.json(saved)
})

storeSalesRoutes.get('/performance/settings', async (c) => {
  const [current, history] = await Promise.all([
    currentPerformanceSettings(c.env.DB),
    listPerformanceSettingsHistory(c.env.DB),
  ])
  return c.json({ current, history })
})

storeSalesRoutes.post('/performance/settings', async (c) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可修改业绩核算参数。', 403)
  const saved = await savePerformanceSettings(
    c.env.DB,
    await c.req.json().catch(() => null),
    c.var.actor.email,
  )
  return c.json(saved)
})

storeSalesRoutes.get('/performance/weekly-fees', async (c) => {
  const shop = z.enum(['U2', 'U4']).optional().catch(undefined).parse(c.req.query('shop'))
  return c.json(await listWeeklyFulfillmentFees(c.env.DB, shop))
})

storeSalesRoutes.post('/performance/weekly-fees', async (c) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可维护周尾程配送费。', 403)
  const body = await c.req.json().catch(() => null)
  if (
    body &&
    typeof body === 'object' &&
    'action' in body &&
    (body as { action?: string }).action === 'sync'
  ) {
    const today = feeDay(Date.now())
    const [u2, u4] = await Promise.all([
      syncWeeklyFeesFromR2Snapshots(c.env.DB, c.env.ARCHIVE, 'U2', today),
      syncWeeklyFeesFromR2Snapshots(c.env.DB, c.env.ARCHIVE, 'U4', today),
    ])
    return c.json({ synced: [...u2, ...u4], items: await listWeeklyFulfillmentFees(c.env.DB) })
  }
  const saved = await saveManualWeeklyFulfillmentFee(c.env.DB, body, c.var.actor.email)
  return c.json(saved)
})

storeSalesRoutes.post('/performance/sync', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可启动同步。', 403)
  const u2Run = await launchPerformanceSync(c.env).catch(() => null)
  const u4Job = await scheduleRemotePerformance(c.env.DB).catch(() => null)
  const u2Scope = await sourceConnection(c.env).catch(() => null)
  const u4Scope = await remotePerformanceIdentity(c.env.DB).catch(() => null)
  const u4Cat = u4Scope
    ? await syncLatestCatalogSnapshotFromRuns(c.env.DB, c.env.ARCHIVE, 'U4', u4Scope.seller).catch(
        () => null,
      )
    : null
  // U2 catalog TSVs are 100-300+ MB; run in background when executionCtx is available so
  // POST /performance/sync responds immediately without risking request timeouts.
  let u2Cat: Awaited<ReturnType<typeof syncLatestCatalogSnapshotFromRuns>> | null = null
  if (u2Scope) {
    const task = syncLatestCatalogSnapshotFromRuns(
      c.env.DB,
      c.env.ARCHIVE,
      'U2',
      u2Scope.identity.seller,
    ).catch(() => null)
    try {
      c.executionCtx.waitUntil(task)
    } catch {
      u2Cat = await task
    }
  }
  return c.json(
    {
      u2: u2Run ? { id: u2Run.id, status: u2Run.status } : null,
      u4: u4Job ? { id: u4Job.id, status: u4Job.status } : null,
      catalog: { u2: u2Cat, u4: u4Cat },
    },
    202,
  )
})
