import { expect, test } from '@playwright/test'
import ExcelJS from 'exceljs'

type CostRow = {
  row: number
  store: string
  month: string
  sku: string
  productCode?: string
  purchasePrice: number | null
  unitFreight: number | null
  currency?: string
  revision?: number | null
  expectedProductCode?: string
}

test('从原产品资料表下载模板、预览并导入同一 SKU 的不同月份', async ({ page }) => {
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'cost-import-admin',
          username: '测试管理员',
          email: 'cost-import@local',
          role: 'admin',
          position: null,
        },
      },
    }),
  )
  await page.route('**/api/order-sorting/state', (route) =>
    route.fulfill({
      json: {
        config: { revision: 1, rows: [['HUC', null, 'PLATE', 'PLATE-001', '圆形铝板']] },
        runs: [],
      },
    }),
  )
  const saved: CostRow[] = []
  await page.route('**/api/order-sorting/product-data/monthly-costs/by-products', (route) => {
    const { store, month } = route.request().postDataJSON()
    return route.fulfill({
      json: { rows: saved.filter((row) => row.store === store && row.month === month) },
    })
  })
  await page.route('**/api/order-sorting/product-data/monthly-costs/import-preview', (route) => {
    const { rows } = route.request().postDataJSON() as { rows: CostRow[] }
    expect(rows.map((row) => [row.sku, row.month, row.unitFreight])).toEqual(
      [
        ['PLATE-001', '2026-01', 0],
        ['PLATE-001', '2026-02', 0.2],
      ].slice(0, rows.length),
    )
    return route.fulfill({
      json: {
        rows: rows.map((row) => ({
          ...row,
          productCode: 'PLATE',
          currency: 'CNY',
          revision: null,
          status: 'create',
        })),
      },
    })
  })
  await page.route('**/api/order-sorting/product-data/monthly-costs/import', (route) => {
    const { rows } = route.request().postDataJSON() as { rows: CostRow[] }
    expect(rows.map((row) => row.revision)).toEqual([null, null])
    expect(rows.map((row) => row.expectedProductCode)).toEqual(['PLATE', 'PLATE'])
    saved.push(...rows.map((row) => ({ ...row, productCode: 'PLATE', currency: 'CNY', revision: 1 })))
    return route.fulfill({ json: { inserted: saved.length, updated: 0, unchanged: 0 } })
  })

  await page.goto('/product-data')
  await page.getByLabel('成本月份').fill('2026-01')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '下载成本模板' }).click({ timeout: 5_000 }),
  ])
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/)
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(await download.path())
  const sheet = book.worksheets[0]
  expect(['A1', 'B1', 'C1', 'E1', 'F1'].map((cell) => sheet.getCell(cell).value)).toEqual([
    '店铺',
    '月份',
    'SKU',
    '采购单价',
    '单件运费',
  ])
  sheet.getRow(2).values = ['U2', '2026-01', 'PLATE-001', '', 3.8, 0, 'CNY']
  sheet.getRow(3).values = ['U2', '2月', 'PLATE-001', '', 4, 0.2, 'CNY']

  await page.getByRole('button', { name: '批量导入成本' }).click()
  const dialog = page.getByRole('dialog', { name: '批量导入月度成本' })
  const upload = async () =>
    dialog.getByLabel('成本工作簿').setInputFiles({
      name: '月度成本.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(await book.xlsx.writeBuffer()),
    })
  await upload()
  await dialog.getByRole('button', { name: '预览导入' }).click()
  await expect(dialog.getByText('请按 YYYY-MM 填写月份', { exact: false })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '确认导入' })).toBeDisabled()
  sheet.getCell('B3').value = '2026-02'
  await upload()
  await dialog.getByRole('button', { name: '预览导入' }).click()
  await expect(dialog.getByRole('cell', { name: '2026-02', exact: true })).toBeVisible()
  expect(saved).toHaveLength(0)
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByText('成本导入完成，新增 2 条、更新 0 条、无变化 0 条。')).toBeVisible()
  const row = page.getByRole('row', { name: /圆形铝板/ })
  await expect(row.getByRole('cell', { name: '0.00 CNY', exact: true })).toBeVisible()
  await page.getByLabel('成本月份').fill('2026-02')
  await expect(row.getByRole('cell', { name: '4.20 CNY', exact: true })).toBeVisible()
})
