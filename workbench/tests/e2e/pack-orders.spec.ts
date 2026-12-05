import { expect, test } from '@playwright/test'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { sortOrders } from '../../packages/order-sorting/rules'

const dispatchRow = (transferId: string, sku: string, craft = 'UV', state = 'pending') => ({
  transferId,
  sku,
  craft,
  state,
  title: '测试商品',
  fnsku: 'X005000001',
  factory: '高璐工厂',
  units: 2,
  pod: false,
  pending: [],
})

test('Pack 订单默认找回最近导入日，手选日期在重载和返回后保持', async ({ page }) => {
  const id = '00000000-0000-4000-8000-000000000001'
  const next = '2026-11-30',
    older = '2026-11-27'
  await page.clock.setFixedTime(new Date('2026-11-28T05:00:00Z'))
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'fixture',
          username: 'operator',
          email: 'operator@example.test',
          role: 'operator',
          local: true,
        },
      },
    }),
  )
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({ json: { config: null, runs: [] } }),
  )
  await page.route('**/api/order-sorting/pack/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/recent-dates'))
      return route.fulfill({
        json: [
          { date: next, batchCount: 2 },
          { date: older, batchCount: 1 },
        ],
      })
    if (path.endsWith('/' + id + '/order-date')) return route.fulfill({ json: { date: next } })
    if (path.endsWith('/batches')) return route.fulfill({ json: { batches: [], next: null } })
    if (path.endsWith('/history')) return route.fulfill({ json: [] })
    const day = path.split('/').at(-2)
    const lines = day === next ? [dispatchRow('T1', 'FIRST-SKU'), dispatchRow('T2', 'SECOND-SKU')] : []
    return route.fulfill({ json: { date: day, lines } })
  })
  await page.goto('/order-sorting')
  const date = page.getByLabel('Flex 要求发货日', { exact: true })
  await expect(date).toHaveValue(next)
  await expect(page.getByText('FIRST-SKU', { exact: true })).toBeVisible()
  await expect(page.getByText('SECOND-SKU', { exact: true })).toBeVisible()
  await page.getByLabel('最近 Flex 日期').selectOption(older)
  await expect(date).toHaveValue(older)
  await page.reload()
  await expect(date).toHaveValue(older)
  await page.goBack()
  await expect(date).toHaveValue(next)
  await date.fill('2026-11-26')
  await expect(page.getByText('这个 Flex 日期没有 C 组订单。')).toBeVisible()
  await page.goto('/order-sorting')
  await expect(date).toHaveValue('2026-11-26')
  await page.goto('/order-sorting?packBatch=' + id)
  await expect(date).toHaveValue(next)
  await expect(page).toHaveURL(/packDate=2026-11-30/)
})

test('Pack 批次链接登录后恢复订单日期', async ({ page }) => {
  const id = '00000000-0000-4000-8000-000000000001'
  const target = '/order-sorting?packBatch=' + id
  let signedIn = false
  const actor = {
    id: 'fixture',
    username: 'operator',
    email: 'operator@example.test',
    role: 'operator',
    local: true,
  }
  await page.route('**/api/rpc/session', (route) =>
    signedIn
      ? route.fulfill({ json: { json: actor } })
      : route.fulfill({ status: 401, json: { message: '请登录工作台。' } }),
  )
  await page.route('**/api/auth/login', (route) => {
    signedIn = true
    return route.fulfill({ json: actor })
  })
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({ json: { config: null, runs: [] } }),
  )
  await page.route('**/api/order-sorting/pack/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/' + id + '/order-date')) return route.fulfill({ json: { date: '2026-11-30' } })
    if (path.endsWith('/recent-dates')) return route.fulfill({ json: [] })
    if (path.endsWith('/history')) return route.fulfill({ json: [] })
    if (path.endsWith('/dispatch')) return route.fulfill({ json: { date: '2026-11-30', lines: [] } })
    return route.fulfill({ json: { batches: [], next: null } })
  })
  await page.goto(target)
  await expect(page).toHaveURL(
    (url) => url.pathname === '/login' && url.searchParams.get('next') === target,
  )
  await page.getByLabel('账号', { exact: true }).fill('operator')
  await page.getByLabel('密码', { exact: true }).fill('browser-fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(
    (url) => url.pathname === '/order-sorting' && url.searchParams.get('packDate') === '2026-11-30',
  )
  await expect(page.getByLabel('Flex 要求发货日', { exact: true })).toHaveValue('2026-11-30')
})

test('ERP highlights import, submits only selected orders, and downloads a completed background export', async ({
  page,
}) => {
  const date = '2026-11-28'
  await page.clock.setFixedTime(new Date('2026-11-29T03:00:00Z'))
  let done = false
  let imported = false
  let submitted: { ids: string[] } | null = null
  const artifact = {
    id: 'export-1',
    date,
    preparedDate: '2026-11-29',
    count: 1,
    createdAt: '2026-11-29T03:00:00.000Z',
    filename: '2026-11-28-2026-11-29补发.zip',
    note: null,
  }
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'fixture',
          username: 'operator',
          email: 'operator@example.test',
          role: 'operator',
          local: true,
        },
      },
    }),
  )
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({ json: { config: null, runs: [] } }),
  )
  await page.route('**/api/order-sorting/pack/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/recent-dates')) return route.fulfill({ json: [{ date, batchCount: 2 }] })
    if (path.endsWith('/manual-import')) {
      imported = true
      return route.fulfill({ json: { date, newRows: 2, skippedRows: 1 } })
    }
    if (path.endsWith('/history'))
      return route.fulfill({
        json: submitted ? [{ ...artifact, state: done ? 'ready' : 'cooldown' }] : [],
      })
    if (path.endsWith('/dispatch')) {
      if (route.request().method() === 'POST') {
        submitted = route.request().postDataJSON()
        return route.fulfill({ status: 202, json: { ...artifact, state: 'queued' } })
      }
      return route.fulfill({
        json: {
          date,
          lines: imported
            ? [
                dispatchRow(
                  'T1',
                  'FIRST-SKU',
                  'UV',
                  done ? 'shipped' : submitted ? 'reserved' : 'pending',
                ),
                dispatchRow('T2', 'SECOND-SKU', '水晶标'),
              ]
            : [],
        },
      })
    }
    if (path.endsWith('/dispatch-files/export-1'))
      return route.fulfill({
        body: 'zip fixture',
        contentType: 'application/zip',
        headers: {
          'content-disposition': `attachment; filename="fixture.zip"; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
        },
      })
    return route.fulfill({ status: 404 })
  })
  await page.goto('/order-sorting?packDate=' + date)
  await page.getByLabel('选择 Seller Flex 订单 Excel', { exact: true }).setInputFiles({
    name: 'transshipment-order-list-2026-11-28.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('fixture'),
  })
  await expect(page.getByRole('button', { name: '导入去重并分解' })).toHaveClass(/primary/)
  await page.getByRole('button', { name: '导入去重并分解' }).click()
  await expect(page.getByText('已合并 2 条新明细，跳过 1 条重复。')).toBeVisible()
  await expect(page.getByText('FIRST-SKU', { exact: true })).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索订单' }).fill(' t2 ', { timeout: 2500 })
  await expect(page.getByText('SECOND-SKU', { exact: true })).toBeVisible()
  await expect(page.getByText('FIRST-SKU', { exact: true })).toHaveCount(0)
  await page.getByRole('searchbox', { name: '搜索订单' }).clear()
  const second = page.getByRole('checkbox', { name: '选择订单 T2 SECOND-SKU' })
  await second.check()
  await page.getByRole('button', { name: '反选筛选结果' }).click()
  await expect(second).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: '选择订单 T1 FIRST-SKU' })).toBeChecked()
  await page.getByRole('button', { name: '反选筛选结果' }).click()
  await page.getByRole('combobox', { name: '工艺', exact: true }).selectOption('UV')
  await page.getByRole('button', { name: '反选筛选结果' }).click()
  await expect(page.getByRole('checkbox', { name: '选择订单 T1 FIRST-SKU' })).toBeChecked()
  await page.getByRole('button', { name: '反选筛选结果' }).click()
  await expect(page.getByRole('checkbox', { name: '选择订单 T1 FIRST-SKU' })).not.toBeChecked()
  await page.getByRole('button', { name: '全选筛选结果' }).click()
  await expect(page.getByRole('button', { name: '全选筛选结果' })).toBeDisabled()
  await page.getByRole('combobox', { name: '工艺', exact: true }).selectOption('')
  await expect(second).toBeChecked()
  await second.uncheck()
  await page.getByRole('button', { name: '下载本日汇总' }).click()
  await expect(page.getByRole('progressbar', { name: '工作包生成进度' })).toBeVisible()
  expect(submitted).toEqual({ ids: ['T1'] })
  await expect(page.getByRole('combobox', { name: '工艺', exact: true })).toBeEnabled()
  const download = page.waitForEvent('download')
  done = true
  const link = page.getByRole('link', { name: '下载 ZIP' })
  await expect(link).toBeVisible()
  await expect(page.getByText('工作包已生成', { exact: true })).toBeVisible()
  expect((await download).suggestedFilename()).toBe(artifact.filename)
  await page.getByRole('combobox', { name: '工艺', exact: true }).selectOption('')
  await expect(page.getByText('SECOND-SKU', { exact: true })).toBeVisible()
  await page.screenshot({
    path: '.local/order-sorting/fulfillment-dispatch-verified.png',
    fullPage: true,
  })
})

test('按 Excel 日期显示并直接导出混有周末时间的订单', async ({ page }) => {
  const date = '2026-11-30'
  const saturday = '2026-11-28'
  const sunday = '2026-11-29'
  const hints = new Map([
    ['SAT', saturday],
    ['SUN', sunday],
  ])
  let submission: unknown
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'weekend-fixture',
          username: 'operator',
          email: 'operator@example.test',
          role: 'operator',
          local: true,
        },
      },
    }),
  )
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({ json: { config: null, runs: [] } }),
  )
  await page.route('**/api/order-sorting/pack/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/recent-dates')) return route.fulfill({ json: [{ date, batchCount: 1 }] })
    if (path.endsWith('/history')) return route.fulfill({ json: [] })
    if (path.endsWith('/dispatch') && route.request().method() === 'POST') {
      submission = route.request().postDataJSON()
      return route.fulfill({ status: 202, json: { id: 'weekend-export' } })
    }
    if (path.endsWith('/dispatch'))
      return route.fulfill({
        json: {
          date,
          lines: [...hints].map(([id, hint]) => ({
            ...dispatchRow(id, id + '-SKU'),
            needsFactoryDate: true,
            suggestedFactoryOrderDate: hint,
          })),
        },
      })
    return route.fulfill({ status: 404 })
  })
  await page.goto('/order-sorting?packDate=' + date + '&factoryDay=review')
  await expect(page.getByLabel('Flex 要求发货日')).toHaveValue(date)
  await expect(page.getByLabel('工厂下单分组')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '下载本日汇总' })).toBeDisabled()
  await expect(page.getByText('勾选待发订单后下载', { exact: true })).toBeVisible()
  await expect(page.getByText('SAT-SKU', { exact: true })).toBeVisible()
  await expect(page.getByText('SUN-SKU', { exact: true })).toBeVisible()
  const table = await page.getByRole('table').boundingBox()
  expect(table?.y).toBeLessThan(390)
  await page.getByRole('button', { name: '全选筛选结果' }).click()
  await page.getByRole('button', { name: '下载本日汇总' }).click()
  expect(submission).toEqual({ ids: ['SAT', 'SUN'] })
})

test('从 Pack 按日期进入产品资料补规则，保存后可返回该日订单', async ({ page }) => {
  const date = '2026-11-30'
  let stored: { code: string; factory: string; craft: string; pod: boolean } | null = null
  let returnedToFreshOrders = false
  let config = { revision: 1, rows: [] as unknown[][], templateKey: 'fixture', attributeKey: 'fixture' }
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'fixture',
          username: 'admin',
          email: 'admin@example.test',
          role: 'admin',
          local: true,
        },
      },
    }),
  )
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({ json: { config, runs: [] } }),
  )
  await page.route('**/api/order-sorting/config', (route) => {
    const input = route.request().postDataJSON()
    config = { ...config, revision: config.revision + 1, rows: input.rows }
    stored = input.fulfillmentRule
    return route.fulfill({ json: { config, runs: [] } })
  })
  await page.route('**/api/order-sorting/pack/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/recent-dates')) return route.fulfill({ json: [{ date, batchCount: 2 }] })
    if (path.endsWith('/batches')) return route.fulfill({ json: { batches: [], next: null } })
    if (path.endsWith('/history')) return route.fulfill({ json: [] })
    if (path.endsWith('/dispatch')) {
      returnedToFreshOrders = !!stored
      return route.fulfill({ json: { date, lines: [] } })
    }
    return route.fulfill({ json: { date, batches: [] } })
  })
  await page.route('**/api/order-sorting/fulfillment-rules/pending/' + date, (route) =>
    route.fulfill({
      json: stored
        ? []
        : [
            {
              code: 'HUC.FXJP-JIT-GD',
              name: '方形军牌',
              skus: ['HUC.FXJP-JIT-GD-02188'],
              units: 2,
              suggestion: { factory: '高璐工厂', craft: '水晶标', pod: false },
              relatedCodes: ['HUC.FXJP-HEI', 'HUC.FXJP-YIN'],
            },
          ],
    }),
  )
  await page.route('**/api/order-sorting/fulfillment-rules', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: stored ? [stored] : [] })
    stored = route.request().postDataJSON()
    return route.fulfill({ json: stored })
  })
  await page.goto('/order-sorting?packDate=' + date)
  await page.getByRole('link', { name: '查看分拣规则', exact: true }).click()
  await expect(page).toHaveURL('/product-data?view=rules&packDate=' + date + '&rulesScope=orders')
  await expect(page.getByText('HUC.FXJP-JIT-GD-02188', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '维护产品资料', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新增产品' })).toBeVisible()
  await expect(page.getByLabel('产品代码', { exact: true })).toHaveValue('HUC.FXJP-JIT-GD')
  await expect(page.getByRole('combobox', { name: '生产工厂', exact: true })).toHaveValue('高璐工厂')
  await expect(page.getByRole('combobox', { name: '工艺', exact: true })).toHaveValue('水晶标')
  await expect(page.getByRole('group', { name: '烫画印花区域' })).toHaveCount(0)
  await page.getByRole('combobox', { name: '尺寸类型', exact: true }).selectOption('box')
  await page.getByRole('spinbutton', { name: '印花宽（mm）' }).fill('32')
  await page.getByRole('spinbutton', { name: '印花高（mm）' }).fill('41')
  expect(stored).toBeNull()
  await page.getByRole('button', { name: '保存产品资料', exact: true }).click()
  await expect(page.getByText('属性清单已保存。', { exact: true })).toBeVisible()
  expect(config.rows.find((row) => row[2] === 'HUC.FXJP-JIT-GD')?.[11]).toBe('32×41 mm')
  await page.goBack()
  await expect(page.getByText('该日期的 C 组产品已有分拣规则。', { exact: true })).toBeVisible()
  expect(stored).toMatchObject({ code: 'HUC.FXJP-JIT-GD', factory: '高璐工厂', craft: '水晶标' })
  await page.getByRole('link', { name: '返回订单分拣', exact: true }).click()
  await expect(page).toHaveURL('/order-sorting?packDate=' + date)
  await expect(page.getByLabel('Flex 要求发货日')).toHaveValue(date)
  await expect.poll(() => returnedToFreshOrders).toBe(true)
})

test('Pack 批次显示去重与冲突，标签收齐后下载完整分拣包', async ({ page }) => {
  const id = '00000000-0000-4000-8000-000000000001'
  const plan = sortOrders({ date: '2026-11-17', rows: [['Mug', 'HUAB-X-JIT-1', 'FN1', 'T1', 2]] }, [])
  const batch = {
    id,
    createdAt: 1794900000000,
    filename: 'order.xlsx',
    date: plan.date,
    state: 'LABELS_PENDING',
    labelSource: 'AMAZON_API',
    labelGroups: [{ group: 'HUAB', ready: false }],
    pickingGroups: [{ group: 'HUAB', ready: false }],
    totalRows: 3,
    newRows: 1,
    skippedRows: 1,
    conflicts: [
      { rowIndex: 2, sku: 'HUC-Y-JIT-2', fnsku: 'FN2', transferId: 'T2', previousUnits: 2, units: 3 },
    ],
    plan,
    templateKey: 'template',
    sourceHash: 'a'.repeat(64),
    labels: [
      {
        rowIndex: 0,
        sku: 'HUAB-X-JIT-1',
        fnsku: 'FN1',
        transferId: 'T1',
        units: 2,
        group: 'HUAB',
        filename: 'label.pdf',
        received: false,
      },
    ],
  }
  const book = new ExcelJS.Workbook()
  book.addWorksheet('订单明细').getCell('A3').value = '序号'
  book.addWorksheet('亚马逊订单').addRow(['Product title', 'SKU', 'FNSKU', 'Transfer Id', 'Units'])
  const template = Buffer.from(await book.xlsx.writeBuffer()),
    pdf = await PDFDocument.create()
  pdf.addPage([226.77, 226.77])
  pdf.addPage([226.77, 226.77])
  const label = Buffer.from(await pdf.save())
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'fixture',
          username: 'operator',
          email: 'operator@example.test',
          role: 'operator',
          local: true,
        },
      },
    }),
  )
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({ json: { config: null, runs: [] } }),
  )
  await page.route('**/api/order-sorting/pack/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/batches')) return route.fulfill({ json: { batches: [batch], next: null } })
    if (path.endsWith('/history')) return route.fulfill({ json: [] })
    if (path.endsWith('/dispatch')) return route.fulfill({ json: { date: batch.date, lines: [] } })
    if (path.includes('/days/')) return route.fulfill({ json: { date: batch.date, batches: [] } })
    if (path.endsWith('/source')) return route.fulfill({ body: template })
    if (path.includes('/group-picking/')) return route.fulfill({ body: template })
    if (path.includes('/group-labels/'))
      return route.fulfill({ body: label, contentType: 'application/pdf' })
    return route.fulfill({ json: batch })
  })
  await page.route('**/api/order-sorting/assets/template', (route) => route.fulfill({ body: template }))
  await page.goto('/order-sorting?packBatch=' + id)
  await page.getByText('查看旧版 Pack 批次', { exact: true }).click()
  await page.getByRole('button', { name: '查看批次', exact: true }).click()
  await expect(page.getByRole('heading', { name: '2026-11-17 订单' })).toBeVisible()
  await expect(page.getByText('HUC-Y-JIT-2', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '生成／重试备货单和标签' })).toBeVisible()
  await expect(page.getByRole('radio', { name: /本次全部/ })).toBeDisabled()
  batch.state = 'READY'
  batch.labels[0].received = true
  batch.labelGroups[0].ready = true
  batch.pickingGroups[0].ready = true
  await page.getByRole('button', { name: '刷新本批次', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载新增订单工厂包 · 2 件', exact: true }).click()
  const file = await download
  const { readFile } = await import('node:fs/promises')
  const zip = await JSZip.loadAsync(await readFile((await file.path())!))
  expect(zip.file('分拣表/HUAB-261117.xlsx')).not.toBeNull()
  expect(zip.file('带图备货单/HUAB-261117-带图备货单.xlsx')).not.toBeNull()
  const merged = await PDFDocument.load(await zip.file('SKU标签/HUAB-261117.pdf')!.async('uint8array'))
  expect(merged.getPageCount()).toBe(2)
  expect(merged.getPage(0).getSize()).toEqual({ width: 226.77, height: 226.77 })
  await page.screenshot({ path: '.local/order-sorting/pack-page-verified.png', fullPage: true })
})
