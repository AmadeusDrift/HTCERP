import { expect, test } from '@playwright/test'
import type { PerformanceWorkbenchResponse } from '../../packages/store-sales/performance-workbench'

function emptyWorkbench(): PerformanceWorkbenchResponse {
  const emptyEntity = (entity: 'a' | 'b' | 'c' | 'jimei', label: string) => ({
    entity,
    label,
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
  })
  return {
    generatedAt: '2026-12-04T10:00:00.000Z',
    yesterday: '2026-12-03',
    range: { preset: '7d', from: '2026-11-27', to: '2026-12-03', days: 7 },
    filters: { shop: 'all', entity: 'all' },
    settings: {
      id: 1,
      effectiveFrom: '2026-01-01',
      usdToCny: 7.2,
      referralFeeRate: 0.15,
      defaultFulfillmentFeeUsd: 2.5,
      storageFeeUsdPerCuft: 0.78,
      newProductDays: 30,
      newProductDailyTarget: 3,
      safetyDays: 14,
      urgentDays: 7,
      leadTimeDays: 10,
      overstockDays: 90,
      slowSaleAgeDays: 45,
      feeMonitorSeries: [],
      updatedBy: 'system',
      updatedAt: '2026-12-04T00:00:00.000Z',
    },
    weeklyFees: [],
    shops: [
      {
        shop: 'U2',
        configured: true,
        seller: 'U2 模拟',
        status: 'idle',
        coverageFrom: null,
        through: null,
        catalogUpdatedAt: null,
      },
      {
        shop: 'U4',
        configured: false,
        seller: null,
        status: 'not_configured',
        coverageFrom: null,
        through: null,
        catalogUpdatedAt: null,
      },
    ],
    totals: {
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
      missingCostSalesUsd: 0,
      jitUnits: 0,
      jitShare: 0,
      sellableQty: 0,
      inboundQty: 0,
      reservedQty: 0,
      inventoryValueCny: 0,
      activeSkuCount: 0,
      zeroSaleInStockCount: 0,
      alertCounts: { stockout: 0, urgent: 0, safety: 0, overstock: 0 },
    },
    entities: {
      a: emptyEntity('a', 'A 组'),
      b: emptyEntity('b', 'B 组'),
      c: emptyEntity('c', 'C组'),
      jimei: emptyEntity('jimei', '集美'),
    },
    dailyTrend: [],
    operators: [],
    productGroups: [],
    skuRows: [],
    jitMonitor: [],
    inventoryAlerts: [],
    newProducts: [],
    monthlyReview: [],
  }
}

test('keeps U2 cached downloads apart from U4 pairing, queues and CSVs', async ({ page }) => {
  let paired = false
  let queued = false
  const requests: unknown[] = []
  await page.clock.setFixedTime(new Date('2026-12-04T10:00:00Z'))
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/rpc/session')
      return route.fulfill({
        json: { json: { id: 'fixture', username: 'admin', role: 'admin', local: false } },
      })
    if (path === '/api/performance/workbench') return route.fulfill({ json: emptyWorkbench() })
    if (path === '/api/store-sales')
      return route.fulfill({
        json: { source: 'pending', yesterday: '2026-12-03', days: [], listingsStatus: 'pending' },
      })
    if (path === '/api/operations-exports/u4/performance')
      return route.fulfill({
        json: { source: 'pending', yesterday: '2026-12-03', days: [], listingsStatus: 'pending' },
      })
    if (path === '/api/operations-exports/status')
      return route.fulfill({
        json: {
          shop: 'U2 模拟',
          snapshot: null,
          first: '',
          last: '',
          today: '2026-12-04',
          yesterday: '2026-12-03',
        },
      })
    if (path === '/api/operations-exports/u4/status')
      return route.fulfill({
        json: {
          shop: 'U4',
          day: '2026-12-03',
          yesterday: '2026-12-03',
          device: paired
            ? { id: 'remote-id', name: 'U4-WIN10', online: false, protocolVersion: 4 }
            : null,
          inventory: null,
          inventoryWaiting: queued,
          orders: { ready: paired, waiting: false },
        },
      })
    if (path === '/api/connections/remote-amazon/pair') {
      requests.push(request.postDataJSON())
      return route.fulfill({
        json: { shop: 'U4', code: '1'.repeat(64), expiresAt: Date.parse('2026-12-04T10:10:00Z') },
      })
    }
    if (path === '/api/connections/remote-amazon/jobs') {
      requests.push(request.postDataJSON())
      queued = true
      return route.fulfill({ json: { id: 'fixture-job', status: 'pending' } })
    }
    if (path === '/api/operations-exports/u4/orders.csv')
      return route.fulfill({
        body: '"SKU"\n"U4-TEST"\n',
        headers: {
          'content-type': 'text/csv',
          'content-disposition': 'attachment; filename="U4-haul-orders.csv"',
        },
      })
    return route.fulfill({ json: {} })
  })
  await page.goto('/performance')
  await expect(page.getByRole('heading', { level: 1, name: '业绩工作台' })).toBeVisible()
  await expect(page.getByRole('button', { name: '下载订单 CSV' })).toHaveCount(0)

  await page.goto('/performance?view=legacy')
  await expect(page.getByText('U2 · 美国站 Haul')).toBeVisible()
  await expect(page.getByRole('button', { name: '下载订单 CSV' })).toHaveCount(0)
  await page.getByRole('button', { name: 'U4', exact: true }).click()
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('view') === 'legacy' && url.searchParams.get('shop') === 'U4',
  )
  await expect(page.getByText('U4 · 美国站 Haul')).toBeVisible()
  await page.getByRole('button', { name: 'U2', exact: true }).click()
  await expect(page.getByText('U2 · 美国站 Haul')).toBeVisible()

  await page.getByRole('link', { name: '前往下载专区' }).click()
  await expect(page).toHaveURL(/\/download-center$/)
  await expect(page.getByText('U2 模拟')).toBeVisible()
  await expect(page.getByText('等待配对')).toBeVisible()
  await expect(page.getByRole('button', { name: '下载 U4 库存 CSV' })).toBeDisabled()
  await page.getByRole('button', { name: '生成 U4 配对码' }).click()
  await expect(page.getByLabel('U4 配对码 · 10 分钟有效')).toHaveValue('1'.repeat(64))
  expect(requests).toEqual([{ shop: 'U4' }])
  paired = true
  await page.reload()
  await expect(page.getByText('U4-WIN10 · 离线')).toBeVisible()
  await expect(page.getByRole('link', { name: '下载 U4 采集端 0.4.3' })).toHaveAttribute(
    'href',
    '/downloads/HTCERP-U4-AmazonCollector-v0.4.3.zip',
  )
  await page.getByRole('button', { name: '采集 U4 库存' }).click()
  await expect(page.getByText('库存采集已排队')).toBeVisible()
  expect(requests.at(-1)).toEqual({ deviceId: 'remote-id', kind: 'inventory' })
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '下载 U4 订单 CSV' }).click(),
  ])
  expect(file.suggestedFilename()).toBe('U4-haul-orders.csv')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: '采集 U4 订单' })).toBeVisible()
  await expect(page.getByText('U2 模拟')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('selects each title audit store and sends the manual job to the chosen store', async ({ page }) => {
  let started = ''
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/rpc/session')
      return route.fulfill({
        json: { json: { id: 'fixture', username: 'admin', role: 'admin', local: false } },
      })
    if (url.pathname === '/api/title-audit/results') {
      const shop = url.searchParams.get('shop') === 'U4' ? 'U4' : 'U2'
      return route.fulfill({
        json: {
          store: { seller: shop + '-SELLER', enabled: 1 },
          last: null,
          complete: { id: shop, finished: '2026-12-04T10:00:00Z', status: 'done' },
          counts: [{ verdict: '重点提醒', n: 1 }],
          total: 1,
          version: 'test',
          rows: [
            {
              sku: shop + '-SKU',
              asin: null,
              title: 'fixture',
              verdict: '重点提醒',
              disposition: '仍可购买',
              evidence: 'fixture',
              hits: [],
            },
          ],
        },
      })
    }
    if (url.pathname === '/api/title-audit/run') {
      started = url.searchParams.get('shop') ?? 'U2'
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: {} })
  })
  await page.goto('/title-audit')
  await expect(page.getByText('U2-SKU')).toBeVisible()
  await page.getByLabel('店铺', { exact: true }).selectOption('U4')
  await expect(page.getByText('U4-SKU')).toBeVisible()
  await expect(page.getByText('U2-SKU')).toHaveCount(0)
  await page.getByRole('button', { name: '立即巡检' }).click()
  await expect.poll(() => started).toBe('U4')
  await page.getByLabel('店铺', { exact: true }).selectOption('U2')
  await expect(page.getByText('U2-SKU')).toBeVisible()
  await expect(page.getByRole('button', { name: '导出带图 Excel' })).toBeVisible()
})

test('requests only the selected shop’s weekly feedback and queues U4 by explicit scope', async ({
  page,
}) => {
  let started = ''
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/rpc/session')
      return route.fulfill({
        json: { json: { id: 'fixture', username: 'admin', role: 'admin', local: false } },
      })
    if (url.pathname === '/api/weekly-feedback') {
      const shop = url.searchParams.get('shop') === 'U4' ? 'U4' : 'U2'
      const run = {
        id: shop,
        seller: shop + '-SELLER',
        status: 'done',
        week: '2026-11-30',
        started: '2026-12-02T01:00:00Z',
      }
      return route.fulfill({
        json: {
          store: { seller: run.seller },
          enabled: true,
          notifyEnabled: shop === 'U2',
          run,
          runs: [run],
          members: [],
          deliveries: [],
          exclusions: [],
          stats: null,
          total: 0,
          rows: [],
          page: 0,
        },
      })
    }
    if (url.pathname === '/api/weekly-feedback/run') {
      started = url.searchParams.get('shop') ?? 'U2'
      return route.fulfill({ json: { id: started } })
    }
    return route.fulfill({ json: {} })
  })
  await page.goto('/feedback')
  await expect(page.getByText('店铺：U2-SELLER · 美国站')).toBeVisible()
  await page.getByLabel('差评店铺').selectOption('U4')
  await expect(page.getByText('店铺：U4-SELLER · 美国站')).toBeVisible()
  await expect(page.getByText('店铺：U2-SELLER · 美国站')).toHaveCount(0)
  await page.getByRole('button', { name: '生成本周汇总' }).click()
  await expect.poll(() => started).toBe('U4')
})
