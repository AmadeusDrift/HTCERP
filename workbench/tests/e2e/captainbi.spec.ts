import { expect, type Page, test } from '@playwright/test'
import type { CaptainReport, CaptainStatus, CaptainStore } from '../../apps/web/src/models'
import type { PerformanceWorkbenchResponse } from '../../packages/store-sales/performance-workbench'
import { chooseOption } from './choose-option'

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
    generatedAt: checkedAt,
    yesterday: day,
    range: { preset: '7d', from: '2026-10-25', to: day, days: 7 },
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
      updatedAt: checkedAt,
    },
    weeklyFees: [],
    shops: [
      {
        shop: 'U2',
        configured: false,
        seller: null,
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

const api = '/api/connections/captainbi'
const checkedAt = '2026-11-02T07:30:00.000Z'
const day = '2026-10-31' // Los Angeles is still on November 1 at the fixed UTC time.
const first: CaptainStore = {
  id: 11,
  title: '一号店',
  seller: 'A-STUB-1',
  country: 'US',
  currency: 'USD',
  active: true,
  overlap: true,
  automatic: false,
}
const stores = [
  first,
  { ...first, id: 22, title: '二号店', seller: 'A-STUB-2', overlap: false },
  { ...first, id: 33, title: '已停用店铺', active: false },
  { ...first, id: 44, title: '加拿大店铺', country: 'CA', currency: 'CAD' },
]

async function fixture(page: Page, baseURL: string, configured = false, role = 'admin') {
  const status: CaptainStatus = {
    configured,
    credentialEditing: true,
    lastAuthAt: null,
    lastDiscoveredAt: configured ? checkedAt : null,
    usedToday: 0,
    dailyLimit: 100,
    stores: configured ? structuredClone(stores) : [],
  }
  const calls: { path: string; body?: unknown }[] = []
  const reports = new Map<string, CaptainReport>()
  const state = { rejectNextPage: false, busy: false }
  await page.clock.setFixedTime(new Date(checkedAt))
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== new URL(baseURL).origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const path = url.pathname
    const post = req.method() === 'POST'
    if (path === '/api/rpc/session')
      return route.fulfill({
        json: { json: { id: 'fixture', username: '测试', role, local: false } },
      })
    if (path === '/api/connections')
      return route.fulfill({
        json: {
          credentialEditing: true,
          productData: { configured: false },
          geekbi: { configured: false },
          amazon: { configured: false, status: 'unconfigured' },
          haul: { configured: false },
          openrouter: { configured: false },
        },
      })
    if (path === '/api/strategy')
      return route.fulfill({
        json: {
          version: 1,
          settings: { scheduleEnabled: false, scheduleTime: '09:30' },
          usage: {},
        },
      })
    if (path === '/api/performance/workbench') return route.fulfill({ json: emptyWorkbench() })
    if (path === '/api/store-sales') {
      calls.push({ path })
      return route.fulfill({
        json: { source: 'pending', yesterday: day, days: [], listingsStatus: 'pending' },
      })
    }
    if (!path.startsWith(api)) return route.fulfill({ json: {} })
    const body = post ? req.postDataJSON() : undefined
    calls.push({ path: path + url.search, ...(post && { body }) })
    if (role !== 'admin') return route.fulfill({ status: 403, json: { message: '仅管理员可使用' } })
    if (path === api) return route.fulfill({ json: status })
    if (path === api + '/network')
      return route.fulfill({ json: { reachable: true, httpStatus: 400, checkedAt } })
    if (path === api + '/credentials') {
      status.configured = true
      return route.fulfill({ json: { ok: true } })
    }
    if (path === api + '/test') {
      status.lastAuthAt = checkedAt
      return route.fulfill({ json: { authenticated: true, checkedAt } })
    }
    if (path === api + '/discover') {
      status.stores = structuredClone(stores)
      status.lastDiscoveredAt = checkedAt
      return route.fulfill({ json: { stores: status.stores.length, checkedAt } })
    }
    if (path === api + '/stores/11/automatic') {
      status.stores[0].automatic = body.enabled
      return route.fulfill({ json: { ok: true } })
    }
    const store = status.stores.find((s) => path.startsWith(api + '/stores/' + s.id + '/'))
    if (!store?.active || store.country !== 'US' || store.currency !== 'USD') return route.abort()
    const selectedDay = post ? body.date : url.searchParams.get('date')
    const key = store.id + '/' + selectedDay
    const cached = reports.get(key) ?? {
      date: selectedDay,
      report: null,
      comparison: null,
      progress: null,
    }
    if (path.endsWith('/report') && !post) return route.fulfill({ json: cached })
    if (!path.endsWith('/sync') || !post) return route.abort()
    if (state.busy)
      return route.fulfill({ json: { complete: false, page: 0, rows: 0, checkedAt, busy: true } })
    if (state.rejectNextPage) {
      state.rejectNextPage = false
      return route.fulfill({ status: 429, json: { message: '船长请求过于频繁，请稍后重试。' } })
    }
    const pageNumber = cached.progress?.nextPage ?? 1
    const complete = pageNumber === 2
    reports.set(key, {
      date: selectedDay,
      progress: complete ? null : { nextPage: 2 },
      report: complete
        ? { orders: 2, lines: 3, units: 4, itemCents: null, missingAmounts: 1, asOf: checkedAt }
        : null,
      comparison:
        complete && store.overlap
          ? {
              amazonLines: 2,
              matchedLines: 1,
              amazonOnlyLines: 1,
              captainOnlyLines: 2,
              differentLines: 1,
              missingAmountLines: 1,
              matchedOrders: 1,
              matchedAmazonUnits: 1,
              matchedCaptainUnits: 2,
              skuDifferenceLines: 0,
              quantityDifferenceLines: 1,
              amountDifferenceLines: 0,
              amazonComplete: false,
              samples: [{ orderId: 'A-123', itemId: '456', reason: '仅船长 BI（未分类）' }],
            }
          : null,
    })
    return route.fulfill({ json: { complete, page: pageNumber, rows: pageNumber, checkedAt } })
  })
  return { writes: () => calls.filter((call) => call.body !== undefined), calls, state, status, reports }
}

test('配置凭据、网络、认证、发现店铺分别由管理员触发', async ({ page, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const app = await fixture(page, baseURL!)
  await page.goto('/settings?tab=connections')
  await page.getByRole('link', { name: '管理船长 BI 连接' }).click()
  await expect(page).toHaveURL(/tab=captainbi/)
  await expect(page.getByRole('button', { name: '验证凭据' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '读取授权店铺' })).toHaveCount(0)
  expect(app.writes()).toEqual([])
  await page.getByRole('button', { name: '检测网络' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'HTTP 400' })).toBeVisible()
  await page.getByRole('button', { name: '配置连接' }).click()
  const dialog = page.getByRole('dialog')
  const id = dialog.getByLabel(/CAPTAINBI_APP_ID/)
  const secret = dialog.getByLabel(/CAPTAINBI_APP_SECRET/)
  await expect(secret).toHaveAttribute('type', 'password')
  await id.fill('app-fixture')
  await secret.fill('secret-fixture')
  const oldInput = await secret.elementHandle()
  await dialog.getByRole('button', { name: '保存凭据' }).click()
  await expect(page.getByText('凭据已保存')).toBeVisible()
  await expect(page.getByText('尚未读取店铺列表')).toBeVisible()
  expect(await oldInput!.evaluate((input) => (input as HTMLInputElement).value)).toBe('')
  await page.getByRole('button', { name: '更新凭据' }).click()
  await expect(secret).toHaveValue('')
  await expect(id).toHaveValue('')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '验证凭据' }).click()
  await expect(page.getByText(/凭据验证成功/)).toBeVisible()
  expect(app.writes()).toEqual([
    { path: api + '/network', body: {} },
    {
      path: api + '/credentials',
      body: { credentials: { CAPTAINBI_APP_ID: 'app-fixture', CAPTAINBI_APP_SECRET: 'secret-fixture' } },
    },
    { path: api + '/test', body: {} },
  ])
  await page.getByRole('button', { name: '读取授权店铺' }).click()
  await expect(page.getByText('已读取 4 家店铺。')).toBeVisible()
  await page.getByRole('switch', { name: '一号店 · #11 自动同步' }).click()
  await expect(page.getByRole('switch', { name: '一号店 · #11 自动同步' })).toBeChecked()
  await expect(page.getByRole('switch')).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath('settings-mobile.png'), fullPage: true })
  const row = page.getByRole('row').filter({ hasText: '一号店' })
  await row.getByRole('link', { name: '查看业绩' }).click()
  await expect(page.getByRole('combobox', { name: '船长 BI 店铺' })).toContainText('一号店')
  await expect(page.getByText('该经营日暂无业绩快照')).toBeVisible()
  expect(app.writes().slice(3)).toEqual([
    { path: api + '/discover', body: {} },
    { path: api + '/stores/11/automatic', body: { enabled: true } },
  ])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('整店报表逐页手动同步、断点重试并与 Haul 核对，切换店日仅读缓存', async ({
  page,
  baseURL,
}, testInfo) => {
  const app = await fixture(page, baseURL!, true)
  await page.goto('/performance?view=legacy')
  const source = page.getByRole('combobox', { name: '业绩数据来源' })
  await expect(source).toContainText('Amazon SP-API')
  await expect(page.getByRole('heading', { name: '团队备货占比' })).toBeVisible()
  expect(app.calls.filter((call) => call.path.startsWith(api))).toEqual([])
  await chooseOption(source, '船长 BI · 全店订单')
  await expect(page.getByRole('heading', { name: '团队备货占比' })).toHaveCount(0)
  const date = page.getByRole('combobox', { name: '船长 BI 经营日' })
  await expect(date).toContainText(day)
  await date.click()
  await expect(page.getByRole('option')).toHaveCount(7)
  await expect(page.getByRole('option', { name: '2026-11-01' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect(app.writes()).toEqual([])
  app.state.busy = true
  await page.getByRole('button', { name: '同步第 1 页', exact: true }).click()
  await expect(page.getByText(/正在由另一项任务同步/)).toBeVisible()
  await expect(page.getByText(/第 0 页已读/)).toHaveCount(0)
  app.state.busy = false
  await page.getByRole('button', { name: '同步第 1 页', exact: true }).click()
  await expect(page.getByText(/第 1 页已读，本页命中该经营日 1 行/)).toBeVisible()
  const next = page.getByRole('button', { name: '继续同步第 2 页' })
  app.state.rejectNextPage = true
  await next.click()
  await expect(page.getByRole('alert')).toContainText('请求过于频繁')
  await next.click()
  await expect(page.getByText('1 行金额待补 · USD')).toBeVisible()
  await expect(page.locator('.metric').filter({ hasText: '商品金额合计' })).toContainText('—')
  await expect(page.getByText('Haul 同步未完整')).toBeVisible()
  await expect(page.getByText(/SKU 差异 0 行，件数差异 1 行/)).toBeVisible()
  await page.getByText('查看核对样本（1）').click()
  await expect(page.getByRole('row').filter({ hasText: 'A-123' })).toContainText('未分类')
  await page.screenshot({ path: testInfo.outputPath('performance-desktop.png'), fullPage: true })
  const store = page.getByRole('combobox', { name: '船长 BI 店铺' })
  await store.click()
  await expect(page.getByRole('option')).toHaveCount(2)
  app.reports.set('22/' + day, {
    date: day,
    progress: null,
    comparison: null,
    report: { orders: 0, lines: 0, units: 0, itemCents: 0, missingAmounts: 0, asOf: checkedAt },
  })
  await page.getByRole('option', { name: '二号店 · #22' }).click()
  await expect(page.getByText('$0.00')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Haul 订单行核对' })).toHaveCount(0)
  await expect(page.getByText(/第 2 页已读/)).toHaveCount(0)
  await chooseOption(date, '2026-10-30')
  await expect(page.getByText('该经营日暂无业绩快照')).toBeVisible()
  await expect(page).toHaveURL(/store=22&date=2026-10-30/)
  await page.reload()
  await expect(store).toContainText('二号店')
  await expect(date).toContainText('2026-10-30')
  await page.goto('/performance?source=captainbi&store=33')
  await expect(page.getByText(/链接中的店铺当前不可用/)).toBeVisible()
  expect(app.calls.some((call) => call.path.includes('/stores/33'))).toBe(false)
  app.status.usedToday = app.status.dailyLimit
  await page.goto('/performance?source=captainbi&store=11&date=' + day)
  await expect(page.getByRole('button', { name: '重新同步第 1 页' })).toBeDisabled()
  await expect(page.getByText(/今日 ERP 请求预算已用完/)).toBeVisible()
  expect(app.writes()).toEqual(
    Array.from({ length: 4 }, () => ({ path: api + '/stores/11/sync', body: { date: day } })),
  )
  expect(app.calls.filter((call) => call.path === '/api/store-sales')).toHaveLength(1)
})

test('普通成员访问船长深链接时继续使用原有设置和直连业绩', async ({ page, baseURL }) => {
  const app = await fixture(page, baseURL!, true, 'operator')
  await page.goto('/settings?tab=captainbi')
  await expect(page.getByRole('heading', { name: '团队调度与预算' })).toBeVisible()
  await expect(page.getByRole('button', { name: '船长 BI' })).toHaveCount(0)
  await page.goto('/performance?source=captainbi&store=11')
  await expect(page.getByRole('heading', { level: 1, name: '业绩工作台' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '业绩数据来源' })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: '船长 BI 店铺' })).toHaveCount(0)
  await page.goto('/performance?view=legacy&source=captainbi&store=11')
  await expect(page.getByRole('heading', { name: '我的业绩' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '业绩数据来源' })).toHaveCount(0)
  expect(app.calls.filter((call) => call.path.startsWith(api))).toEqual([])
})
