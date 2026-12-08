import { expect, type Page, test } from '@playwright/test'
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
        seller: 'U2 主店',
        status: 'complete',
        coverageFrom: '2026-11-27T08:00:00.000Z',
        through: '2026-12-04T09:30:00.000Z',
        catalogUpdatedAt: '2026-12-04T08:00:00.000Z',
      },
      {
        shop: 'U4',
        configured: true,
        seller: 'U4-WIN10',
        status: 'complete',
        coverageFrom: '2026-11-27T08:00:00.000Z',
        through: '2026-12-04T06:00:00.000Z',
        catalogUpdatedAt: '2026-12-04T06:10:00.000Z',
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

function emptyTkLedger() {
  const zeroSummary = {
    orders: 0,
    totalUnits: 0,
    tinQty: 0,
    tinAvgProfit: null,
    tinProfit: 0,
    brassQty: 0,
    brassAvgProfit: null,
    brassProfit: 0,
    clockQty: 0,
    clockAvgProfit: null,
    clockProfit: 0,
    dayProfit: 0,
    cumProfit: 0,
  }
  const zeroShop = {
    orders: 0,
    totalUnits: 0,
    tinQty: 0,
    tinAvgProfit: null,
    tinProfit: 0,
    secQty: 0,
    secAvgProfit: null,
    secProfit: 0,
    dayProfit: 0,
    cumProfit: 0,
  }
  const shopSheet = (
    id: 'xizu' | 'zhiwe' | 'hufa',
    shop: 'Xizu Home' | 'Zhiwe HOME' | 'Hufa Home',
    shortLabel: string,
    secondary: 'brass' | 'clock',
    secondaryLabel: string,
  ) => ({
    meta: { id, shop, sheetName: shortLabel, shortLabel, title: shortLabel, secondary, secondaryLabel },
    rows: [],
    windowTotals: zeroShop,
    allTotals: zeroShop,
    latestUnitProfits: { tin: null, sec: null },
  })
  return {
    startDay: '2026-11-21',
    endDay: '2026-12-04',
    windowDays: 14,
    windowStart: '2026-11-21',
    windowEnd: '2026-12-04',
    latestDataDay: null,
    collector: {
      pairedAt: null,
      syncedAt: null,
      lastAttemptAt: null,
      lastState: null,
      lastErrorCode: null,
      lastErrorDetail: null,
      extensionVersion: null,
    },
    unmatchedItems: [],
    summary: {
      meta: { id: 'summary', sheetName: '三店汇总', shortLabel: '三店合并汇总', title: '三店合并汇总' },
      rows: [],
      windowTotals: zeroSummary,
      allTotals: zeroSummary,
    },
    shops: {
      xizu: shopSheet('xizu', 'Xizu Home', '一店 · Xizu', 'brass', '黄铜'),
      zhiwe: shopSheet('zhiwe', 'Zhiwe HOME', '二店 · Zhiwe', 'clock', '挂钟'),
      hufa: shopSheet('hufa', 'Hufa Home', '四店 · Hufa', 'clock', '挂钟'),
    },
    push: {
      settings: {
        autoPush: false,
        windowDays: 14,
        lastPushedDay: null,
        lastPushedAt: null,
        lastDeliveryId: null,
      },
      group: null,
      availableGroups: [],
      recentDeliveries: [],
    },
  }
}

async function stubDownloadCenter(page: Page, role: 'admin' | 'operator' | 'viewer' = 'admin') {
  const calls: string[] = []
  await page.clock.setFixedTime(new Date('2026-12-04T10:00:00Z'))
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    calls.push(path + url.search)
    if (path === '/api/rpc/session') {
      return route.fulfill({
        json: {
          json: {
            id: 'user-1',
            username: role === 'admin' ? '管理员' : role === 'operator' ? '运营甲' : '只读成员',
            email: role + '@example.test',
            role,
            position: null,
            local: false,
          },
        },
      })
    }
    if (path === '/api/performance/workbench') {
      return route.fulfill({ json: emptyWorkbench() })
    }
    if (path === '/api/operations-exports/status') {
      return route.fulfill({
        json: {
          shop: 'U2 主店',
          through: '2026-12-04T09:30:00.000Z',
          snapshot: '2026-12-04T08:00:00.000Z',
          size: 3_145_728,
          inventoryReportCreatedAt: '2026-12-04T07:55:00.000Z',
          inventoryCachedAt: '2026-12-04T08:02:00.000Z',
          inventoryRefreshState: 'complete',
          inventoryStockThrough: '2026-12-04T09:00:00.000Z',
          first: '2026-11-28',
          last: '2026-12-04',
          today: '2026-12-04',
          yesterday: '2026-12-03',
        },
      })
    }
    if (path === '/api/operations-exports/u4/status') {
      return route.fulfill({
        json: {
          shop: 'U4',
          day: url.searchParams.get('day') ?? '2026-12-03',
          yesterday: '2026-12-03',
          device: {
            ...(role === 'admin' && { id: 'u4-dev-1' }),
            name: 'U4-WIN10',
            online: true,
            protocolVersion: 4,
          },
          inventory: {
            createdAt: '2026-12-04T06:00:00.000Z',
            cachedAt: '2026-12-04T06:10:00.000Z',
          },
          inventoryWaiting: false,
          orders: { ready: true, waiting: false },
        },
      })
    }
    if (path === '/api/operations-exports/captain/stores') {
      return route.fulfill({
        json: {
          yesterday: '2026-12-03',
          stores: [{ id: 101, title: '一号船长店', overlap: 1 }],
        },
      })
    }
    if (path === '/api/operations-exports/captain/101/status') {
      return route.fulfill({
        json: {
          orders: { pages: 2, complete: true },
          inventory: { pages: 0, complete: false, mode: 'amazon-cache' },
        },
      })
    }
    if (path === '/api/tk-sales/ledger') {
      return route.fulfill({ json: emptyTkLedger() })
    }
    if (path === '/api/inventory-sync') {
      return route.fulfill({
        json: {
          executor: { deviceId: null, version: 1 },
          activeTrialId: null,
          activeTrialOwner: null,
          settings: { enabled: false, intervalMinutes: 60, activatedAt: null },
          latest: null,
          current: null,
          devices: [],
        },
      })
    }
    if (path === '/api/order-sorting/state') {
      return route.fulfill({
        json: {
          config: null,
          runs: [],
        },
      })
    }
    if (path === '/api/store-sales') {
      return route.fulfill({
        json: { source: 'pending', yesterday: '2026-12-03', days: [], listingsStatus: 'pending' },
      })
    }
    return route.fulfill({ json: {} })
  })
  return { calls }
}

test('侧边栏以「下载专区」替换「软件发布页」，页内按报表、插件、软件三块统一收口', async ({ page }) => {
  const { calls } = await stubDownloadCenter(page, 'admin')
  await page.goto('/performance')

  await expect(page.getByRole('heading', { level: 1, name: '业绩工作台' })).toBeVisible()
  const systemNav = page.getByRole('navigation', { name: '系统与资源' })
  await expect(systemNav.getByRole('link', { name: '下载专区', exact: true })).toHaveAttribute(
    'href',
    '/download-center',
  )
  await expect(page.locator('.module-nav').getByRole('link', { name: '软件发布页' })).toHaveCount(0)

  await systemNav.getByRole('link', { name: '下载专区', exact: true }).click()
  await expect(page).toHaveURL(/\/download-center$/)
  await expect(page.getByRole('heading', { level: 1, name: '下载专区' })).toBeVisible()

  const headerCta = page.locator('.page-title a.dc-software-cta')
  await expect(headerCta).toHaveAttribute('href', '/software')
  await expect(headerCta).toContainText('软件发布页')

  // U2 和 U4 同屏直出，且未切换到船长 BI 前不请求船长接口
  await expect(page.getByRole('heading', { name: 'U2 · 亚马逊直连' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'U4 · 异地采集' })).toBeVisible()
  await expect(page.getByText('U2 主店')).toBeVisible()
  await expect(page.getByText('U4-WIN10 · 在线')).toBeVisible()
  expect(calls.some((c) => c.startsWith('/api/operations-exports/captain'))).toBe(false)

  // 三个插件与采集工具均集中在插件板块，TK 采集插件对齐 v0.3.2
  await expect(page.getByRole('link', { name: '下载插件 v0.8.2' })).toHaveAttribute(
    'href',
    '/downloads/SellerFlex-Batch-Inventory-v0.8.2.zip',
  )
  await expect(page.getByText('v0.3.2', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '下载 TK 采集插件' })).toHaveAttribute(
    'href',
    '/downloads/TK-Order-Collector-v0.3.2.zip',
  )
  await expect(page.getByRole('link', { name: '下载 U4 采集端 0.4.3' })).toHaveAttribute(
    'href',
    '/downloads/HTCERP-U4-AmazonCollector-v0.4.3.zip',
  )

  // 桌面软件板块同时展示四款软件与软件发布页入口
  await expect(page.getByText('套图工作台')).toBeVisible()
  await expect(page.getByText('云图工作台')).toBeVisible()
  await expect(page.getByText('面单改名台')).toBeVisible()
  await expect(page.getByText('上架工作台')).toBeVisible()
  await expect(page.getByRole('link', { name: '前往软件发布页' })).toHaveAttribute('href', '/software')

  // 切换至船长 BI 报表来源，再一键返回亚马逊缓存
  await page.getByRole('button', { name: '船长 BI', exact: true }).click()
  await expect(page.getByRole('heading', { name: '船长 BI 报表导出' })).toBeVisible()
  await expect(page.getByRole('button', { name: '查看亚马逊缓存' })).toBeVisible()
  await page.getByRole('button', { name: '查看亚马逊缓存' }).click()
  await expect(page.getByRole('heading', { name: 'U2 · 亚马逊直连' })).toBeVisible()

  // 分类标签筛选并同步 URL
  await page.getByRole('tab', { name: /插件与采集工具/ }).click()
  await expect(page).toHaveURL(/tab=plugins/)
  await expect(page.getByRole('heading', { name: '运营报表' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '插件与采集工具' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '桌面软件' })).toHaveCount(0)

  await page.getByRole('tab', { name: /桌面软件/ }).click()
  await expect(page).toHaveURL(/tab=software/)
  await expect(page.getByRole('heading', { name: '桌面软件' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '插件与采集工具' })).toHaveCount(0)

  // 业务子页不再分散放插件 zip 下载按钮，改为统一指向下载专区
  await page.goto('/tk-sales')
  await expect(page.getByRole('heading', { level: 1, name: 'TK 销量汇总' })).toBeVisible()
  await expect(page.locator('a[href^="/downloads/"]')).toHaveCount(0)
  await expect(
    page.locator('#main-content').getByRole('link', { name: '下载专区', exact: true }),
  ).toHaveAttribute('href', '/download-center?tab=plugins')

  await page.goto('/order-sorting')
  await expect(page.locator('a[href="/downloads/SellerFlex-Batch-Inventory-v0.8.2.zip"]')).toHaveCount(0)

  await page.goto('/settings?tab=inventory')
  await expect(page.locator('a[href="/downloads/SellerFlex-Batch-Inventory-v0.8.2.zip"]')).toHaveCount(0)
  await expect(
    page.locator('#main-content').getByRole('link', { name: '下载专区', exact: true }),
  ).toHaveAttribute('href', '/download-center?tab=plugins')
})

test('运营与只读角色的下载专区权限边界正确，只读角色不触发受限接口', async ({ page }) => {
  await stubDownloadCenter(page, 'operator')
  await page.goto('/download-center')
  await expect(page.getByRole('heading', { name: 'U2 · 亚马逊直连' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'U4 · 异地采集' })).toBeVisible()
  await expect(page.getByRole('link', { name: '下载插件 v0.8.2' })).toBeVisible()
  await expect(page.getByRole('link', { name: '下载 TK 采集插件' })).toBeVisible()
  await expect(page.getByRole('link', { name: '下载 U4 采集端 0.4.3' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '采集 U4 订单' })).toHaveCount(0)

  await page.unroute('**/api/**')
  const viewer = await stubDownloadCenter(page, 'viewer')
  await page.goto('/download-center')
  await expect(page.getByText('运营报表仅运营和管理员可导出')).toBeVisible()
  await expect(page.locator('.page-title a.dc-software-cta')).toHaveAttribute('href', '/software')
  await expect(page.getByRole('link', { name: '下载插件 v0.8.2' })).toBeVisible()
  await expect(page.getByRole('link', { name: '下载 U4 采集端 0.4.3' })).toHaveCount(0)
  expect(viewer.calls.some((c) => c.startsWith('/api/operations-exports'))).toBe(false)
})
