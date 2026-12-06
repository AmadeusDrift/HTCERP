import { expect, test } from '@playwright/test'
import ExcelJS from 'exceljs'

test('独立产品资料页维护母版和规则，旧分拣记录可以重新下载', async ({ page }, testInfo) => {
  await page.route('**/api/order-sorting/product-data/team-owners', (route) =>
    route.fulfill({ json: { a: [], b: [], c: ['运营甲'] } }),
  )
  const code = 'HUC.QA' + crypto.randomUUID().slice(0, 8).toUpperCase()
  const group = 'HUAB-GL-' + code.slice(-8)
  const legacySource = `legacy-${code}.xlsx`
  const legacyDownload = `下载 ${group}-261116.xlsx`
  const attr = new ExcelJS.Workbook(),
    sheet = attr.addWorksheet('产品属性清单')
  sheet.addRow([
    '分组键',
    '运营',
    '产品类别',
    'SKU示例',
    '名称',
    '规格描述',
    '产品材质/厚度',
    '单价',
    '包装方式',
    '配件',
    '备注',
  ])
  sheet.addRow([
    group,
    'AB',
    'HUAB-MKB',
    'HUAB-MKB-JIT-001',
    '陶瓷杯',
    '350ml',
    '陶瓷 3mm',
    3,
    '纸盒',
    '无',
    '测试',
  ])
  sheet.addRow(['HUC-GL', 'C', code, code + '-JIT-001', '测试挂件', '', '', 2, 'OPP', '', ''])
  const template = new ExcelJS.Workbook(),
    detail = template.addWorksheet('订单明细'),
    raw = template.addWorksheet('亚马逊订单')
  detail.getCell('A1').value = '模板'
  detail.getCell('A3').value = '序号'
  detail.getCell('N3').value = '订单日期'
  detail.getCell('A4').value = 1
  raw.addRow(['Product title', 'SKU', 'FNSKU', 'Transfer Id', 'Units'])
  raw.addRow(['template', 'SKU', 'FN', 'T', 1])
  await page.goto('/order-sorting')
  await expect(page.getByRole('heading', { name: '订单分拣', exact: true })).toBeVisible()
  const businessNav = page.getByRole('navigation', { name: '业务与工具' })
  await businessNav.getByRole('link', { name: '产品资料管理', exact: true }).click()
  await expect(page).toHaveURL(/\/product-data$/)
  await expect(page.getByRole('heading', { name: '产品资料管理', exact: true })).toBeVisible()
  const productViews = page.getByRole('navigation', { name: '产品资料管理视图' })
  const mug = page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'HUAB-MKB', exact: true }) })
  await productViews.getByRole('link', { name: '导入清单与模板' }).click()
  await page.getByLabel('导入产品属性清单').setInputFiles({
    name: 'attributes.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await attr.xlsx.writeBuffer()),
  })
  await page.getByLabel('导入分拣模板').setInputFiles({
    name: 'template.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await template.xlsx.writeBuffer()),
  })
  await page.getByRole('button', { name: '保存导入文件', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('清单和模板已保存')
  await expect(page.getByLabel('导入产品属性清单')).toHaveValue('')
  await expect(page.getByLabel('导入分拣模板')).toHaveValue('')
  const unrelated = new ExcelJS.Workbook()
  const totals = unrelated.addWorksheet('汇总')
  totals.addRow(['工厂', '数量'])
  totals.addRow(['高璐', 8])
  await page.getByLabel('导入产品属性清单').setInputFiles({
    name: '汇总.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await unrelated.xlsx.writeBuffer()),
  })
  await page.getByRole('button', { name: '保存导入文件', exact: true }).click()
  await expect(page.getByText('属性清单 C1 应为产品类别或产品代码，请选择产品属性清单。')).toBeVisible()
  await productViews.getByRole('link', { name: '产品资料', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('product-list.png') })
  await expect(page.getByRole('columnheader', { name: '生产工厂', exact: true })).toBeVisible({
    timeout: 3000,
  })
  const listedProduct = page
    .getByRole('table', { name: '产品资料表' })
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: code, exact: true }) })
  await expect(listedProduct.locator('td.product-column-rule-craft')).toHaveText('—')
  await page.getByRole('button', { name: '更多筛选' }).click()
  await page.getByLabel('材质筛选', { exact: true }).selectOption('陶瓷', { timeout: 2500 })
  await expect(mug).toBeVisible()
  await expect(page.getByRole('cell', { name: code, exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '清除产品筛选' }).click()
  await expect(mug.locator('td.product-column-rule-factory')).toHaveText('未设置')
  await mug
    .locator('td.product-column-actions')
    .getByRole('button', { name: '设置工厂 HUAB-MKB', exact: true })
    .click()
  const productEditor = page.getByRole('dialog', { name: '编辑产品资料' })
  await expect(productEditor.getByRole('combobox', { name: '生产工厂', exact: true })).toBeFocused()
  await productEditor.getByRole('combobox', { name: '生产工厂', exact: true }).selectOption('王总工厂')
  await expect(productEditor.getByRole('combobox', { name: '工艺', exact: true })).toHaveCount(0)
  await expect(productEditor.getByLabel('材质', { exact: true })).toHaveValue('陶瓷')
  await expect(productEditor.getByLabel('厚度（mm）')).toHaveValue('3')
  await expect(productEditor.getByLabel('包装方式')).toHaveValue('纸盒')
  await productEditor.getByLabel('名称', { exact: true }).fill('已维护陶瓷杯')
  await productEditor.getByLabel('厚度（mm）').fill('3.5')
  await productEditor.getByLabel('长（mm）', { exact: true }).fill('90')
  await productEditor.getByLabel('宽（mm）', { exact: true }).fill('80')
  await productEditor.getByLabel('高（mm）', { exact: true }).fill('100')
  await productEditor.getByRole('button', { name: '保存产品资料', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('产品资料已保存')
  await productViews.getByRole('link', { name: '导入清单与模板' }).click()
  await page.getByLabel('导入分拣模板').setInputFiles({
    name: 'new-template.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await template.xlsx.writeBuffer()),
  })
  await page.getByRole('button', { name: '保存导入文件', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('清单和模板已保存')
  await productViews.getByRole('link', { name: '产品资料', exact: true }).click()
  await page.getByRole('combobox', { name: '生产工厂筛选' }).selectOption('王总工厂')
  await expect(mug.getByRole('cell', { name: '王总工厂', exact: true })).toBeVisible()
  await expect(mug.getByRole('button', { name: '设置工厂 HUAB-MKB', exact: true })).toHaveCount(0)
  await expect(listedProduct).toHaveCount(0)
  await page.getByRole('button', { name: '清除产品筛选' }).click()
  await listedProduct.getByRole('button', { name: '设置工厂 ' + code, exact: true }).click()
  await productEditor.getByRole('combobox', { name: '生产工厂', exact: true }).selectOption('高璐工厂')
  await productEditor.getByRole('button', { name: '保存产品资料', exact: true }).click()
  await expect(listedProduct.getByRole('cell', { name: '高璐工厂', exact: true })).toBeVisible()
  await expect(listedProduct.locator('td.product-column-rule-craft')).toHaveText('—')
  await expect(mug.getByRole('cell', { name: '已维护陶瓷杯', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '规格尺寸', exact: true }).click()
  await expect(mug.getByRole('cell', { name: '3.5', exact: true })).toBeVisible()
  await expect(mug.getByRole('cell', { name: '90', exact: true })).toBeVisible()
  await productViews.getByRole('link', { name: 'C 组分拣规则', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索分拣规则' }).fill(code.slice(-8))
  const uncoveredProduct = page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: code, exact: true }) })
  await expect(uncoveredProduct.getByText('待补规则', { exact: true })).toBeVisible({ timeout: 3000 })
  await expect(uncoveredProduct.getByRole('cell', { name: '高璐工厂', exact: true })).toBeVisible()
  await uncoveredProduct.getByRole('button', { name: '完整资料', exact: true }).click()
  const unifiedEditor = page.getByRole('dialog', { name: '编辑产品资料', exact: true })
  await expect(unifiedEditor.getByLabel('产品代码', { exact: true })).toHaveValue(code)
  await page.screenshot({ path: testInfo.outputPath('rule-editor.png') })
  await unifiedEditor.getByLabel('名称', { exact: true }).fill('带分拣规则的新挂件')
  await page.getByLabel('试匹配 SKU').fill(code + '-JIT-001')
  await expect(page.getByText('这条规则会命中该 SKU。')).toBeVisible()
  await expect(page.getByRole('combobox', { name: '生产工厂', exact: true })).toHaveValue('高璐工厂')
  await page.getByRole('combobox', { name: '工艺', exact: true }).selectOption('烫画')
  await expect(page.getByRole('group', { name: '烫画印花区域' })).toBeVisible()
  await expect(page.getByRole('group', { name: '水晶标印花尺寸' })).toHaveCount(0)
  await page.getByRole('combobox', { name: '工艺', exact: true }).selectOption('UV')
  await expect(page.getByRole('group', { name: '烫画印花区域' })).toHaveCount(0)
  await expect(page.getByLabel('同时加入八点半')).toBeChecked()
  await expect(page.getByLabel('同时加入八点半')).toBeDisabled()
  await page.getByLabel('每售一件采购件数').fill('2')
  await unifiedEditor.getByRole('button', { name: '保存产品资料', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('产品资料已保存')
  await productViews.getByRole('link', { name: 'C 组分拣规则', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索分拣规则' }).fill(code.slice(-8))
  await page.getByLabel('工艺筛选', { exact: true }).selectOption('水晶标')
  await expect(page.getByRole('cell', { name: code, exact: true })).toHaveCount(0)
  await page.getByLabel('工艺筛选', { exact: true }).selectOption('UV')
  await expect(
    uncoveredProduct.getByRole('cell', { name: '带分拣规则的新挂件', exact: true }),
  ).toBeVisible()
  await expect(uncoveredProduct.getByRole('cell', { name: '高璐工厂', exact: true })).toBeVisible()
  await productViews.getByRole('link', { name: '产品资料', exact: true }).click()
  await page.getByRole('button', { name: '全部字段', exact: true }).click()
  await expect(listedProduct.getByRole('cell', { name: '高璐工厂', exact: true })).toBeVisible()
  await expect(listedProduct.locator('td.product-column-rule-craft')).toContainText('UV')
  await expect(listedProduct.locator('td.product-column-rule-craft')).toContainText('八点半')
  await expect(listedProduct.locator('td.product-column-rule-quantity')).toHaveText('2')
  await page.getByRole('button', { name: '编辑资料 ' + code, exact: true }).click()
  await expect(unifiedEditor.getByRole('combobox', { name: '工艺', exact: true })).toHaveValue('UV')
  await unifiedEditor.getByRole('button', { name: '取消', exact: true }).click()
  const state = await (await page.request.get('/api/order-sorting/state')).json()
  expect(state.config.rows.find((row: unknown[]) => row[2] === 'HUAB-MKB').slice(13, 18)).toEqual([
    3.5,
    90,
    80,
    100,
    '王总工厂',
  ])
  expect(state.config.rows.find((row: unknown[]) => row[2] === 'HUAB-MKB')[8]).toBe('纸盒')
  const newCode = 'HUC.NEWSALE' + code.slice(-8)
  const sku = newCode + '-JIT-001'
  expect(await (await page.request.get('/api/order-sorting/product-data/pending-sales')).json()).toEqual(
    [],
  )
  let resolved = false
  await page.route('**/api/order-sorting/product-data/pending-sales', (route) =>
    route.fulfill({
      json: resolved
        ? []
        : [
            {
              sku,
              code: newCode,
              seriesKey: newCode,
              team: 'c',
              units: 6,
              name: null,
              seenAt: '2026-12-03T08:00:00Z',
              missingName: true,
              missingOwner: true,
            },
          ],
    }),
  )
  await page.route('**/api/order-sorting/product-data/item', async (route) => {
    const response = await route.fetch()
    const body = route.request().postDataJSON()
    const row = body.row as unknown[] | null
    resolved = Boolean(
      response.ok() && row && row[1] === '运营甲' && row[2] === newCode && row[4] === '新品挂件',
    )
    await route.fulfill({ response })
  })
  await page.getByRole('button', { name: /待补销量资料/ }).click()
  await expect(
    page.getByRole('region', { name: '按系列聚合的待补销量资料' }).getByText(newCode, { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: '按 SKU 平铺' }).click()
  await expect(
    page.getByRole('table', { name: '待补销量资料' }).getByText(sku, { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('缺运营', { exact: true }).last()).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('pending-sales.png') })
  await page.getByRole('button', { name: '补资料', exact: true }).click()
  const pendingEditor = page.getByRole('dialog', { name: '补充销量产品资料' })
  await expect(pendingEditor.getByLabel('SKU 示例')).toHaveValue(sku)
  await pendingEditor.getByLabel('名称', { exact: true }).fill('新品挂件')
  await pendingEditor.getByRole('combobox', { name: '归属运营', exact: true }).selectOption('运营甲')
  await pendingEditor.getByRole('button', { name: '保存产品资料', exact: true }).click()
  await expect(page.getByText('暂无待补销量资料')).toBeVisible()
  await page.getByRole('button', { name: /^全部产品/ }).click()
  await page.getByRole('searchbox', { name: '搜索产品', exact: true }).clear()
  await expect(page.getByRole('cell', { name: '新品挂件', exact: true })).toBeVisible()
  const legacy = await page.request.post('/api/order-sorting/run', {
    headers: { origin: new URL(page.url()).origin, 'sec-fetch-site': 'same-origin' },
    data: {
      id: crypto.randomUUID(),
      revision: state.config.revision + 1,
      filename: legacySource,
      order: {
        date: '2026-11-16',
        rows: [
          ['Mug', 'HUAB-MKB-JIT-001', 'FN1', 'T1', 2],
          ['Mug', 'HUAB-MKB-JIT-001', 'FN1', 'T2', 3],
        ],
      },
    },
  })
  expect(legacy.ok(), await legacy.text()).toBeTruthy()
  await businessNav.getByRole('link', { name: '订单分拣', exact: true }).click()
  await expect(page.getByRole('heading', { name: '产品资料', exact: true })).toHaveCount(0)
  await page.reload()
  const legacyRow = page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: legacySource, exact: true }) })
  await page.getByRole('button', { name: '旧版分拣记录', exact: true }).click()
  await legacyRow.getByRole('button', { name: '查看分拣结果', exact: true }).click()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: legacyDownload, exact: true }).click()
  const downloaded = await downloadPromise
  const exported = new ExcelJS.Workbook()
  await exported.xlsx.readFile((await downloaded.path())!)
  expect(exported.worksheets[0].getCell('H4').value).toBe(5)
  expect(exported.worksheets[0].getCell('B4').value).toBe('已维护陶瓷杯')
  expect(exported.worksheets[0].getCell('C4').value).toBe('350ml；9×8×10 cm')
  expect(exported.worksheets[0].getCell('D4').value).toBe('陶瓷 / 3.5 mm')
  expect(exported.worksheets[1].rowCount).toBe(3)
  await page.reload()
  await page.getByRole('button', { name: '旧版分拣记录', exact: true }).click()
  await legacyRow.getByRole('button', { name: '查看分拣结果', exact: true }).click()
  await expect(page.getByRole('button', { name: legacyDownload, exact: true })).toBeVisible()
  await page.screenshot({ path: '.local/order-sorting/page-verified.png', fullPage: true })

  await page.route('**/api/order-sorting/product-data/team-prefixes', (route) =>
    route.fulfill({ json: [{ prefix: 'HUAB-MKB', team: 'a' }] }),
  )
  await businessNav.getByRole('link', { name: '产品资料管理', exact: true }).click()
  await productViews.getByRole('link', { name: '销量归属', exact: true }).click()
  const salesRow = page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'HUAB-MKB', exact: true }) })
  await expect(salesRow.getByRole('cell', { name: 'A组', exact: true })).toBeVisible()
  await expect(salesRow.getByRole('cell', { name: '已维护陶瓷杯', exact: true })).toBeVisible()
  await productViews.getByRole('link', { name: '产品资料', exact: true }).click()
  await expect(mug.getByRole('cell', { name: '已维护陶瓷杯', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('product-data.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.sidebar')).toBeHidden()
  await expect(productViews.getByRole('link', { name: 'C 组分拣规则', exact: true })).toBeInViewport()
  const dimensions = await page.locator('.product-table').evaluate((element) => ({
    table: element.scrollWidth,
    viewport: element.clientWidth,
    page: document.documentElement.scrollWidth,
  }))
  expect(dimensions.table).toBeGreaterThan(dimensions.viewport)
  expect(dimensions.page).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('product-data-mobile.png') })
})
