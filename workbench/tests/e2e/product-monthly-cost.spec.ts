import { expect, test } from '@playwright/test'

test('在原产品资料表按月份登记采购单价和单件成本', async ({ page }) => {
  await page.route('**/api/rpc/session', (route) =>
    route.fulfill({
      json: {
        json: {
          id: 'monthly-cost-admin',
          username: '测试管理员',
          email: 'monthly-cost@local',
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
  const records = new Map<
    string,
    {
      sku: string
      productCode: string
      purchasePrice: number | null
      unitFreight: number | null
      currency: string
      revision: number
    }
  >()
  await page.route('**/api/order-sorting/product-data/monthly-costs**', async (route) => {
    const { pathname } = new URL(route.request().url())
    const input = route.request().postDataJSON()
    const key = (sku: string) => JSON.stringify([input.store, input.month, sku])
    if (pathname.endsWith('/by-products')) {
      const rows = [...records]
        .filter(([id, record]) => {
          const [store, month] = JSON.parse(id) as string[]
          return (
            store === input.store &&
            month === input.month &&
            input.productCodes.includes(record.productCode)
          )
        })
        .map(([, record]) => record)
      return route.fulfill({ json: { rows } })
    }
    if (pathname.endsWith('/lookup')) {
      return route.fulfill({
        json: {
          rows: input.skus.map(
            (sku: string) =>
              records.get(key(sku)) ?? {
                sku,
                productCode: null,
                purchasePrice: null,
                unitFreight: null,
                currency: null,
                revision: null,
              },
          ),
        },
      })
    }
    const revision = records.get(key(input.sku))?.revision ?? null
    expect(input.revision).toBe(revision)
    const saved = { ...input, revision: (revision ?? 0) + 1 }
    records.set(key(saved.sku), saved)
    return route.fulfill({ json: saved })
  })

  await page.goto('/product-data')
  await page.getByLabel('成本月份').fill('2026-01', { timeout: 5_000 })
  await page.getByRole('button', { name: '登记月度成本 PLATE' }).click()
  await page.getByLabel('采购单价').fill('3.8')
  await page.getByLabel('单件运费').fill('0')
  await page.getByRole('button', { name: '保存月度成本' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const row = page.getByRole('row', { name: /圆形铝板/ })
  await expect(row.getByRole('cell', { name: '3.80 CNY', exact: true })).toHaveCount(2)
  await expect(row.getByRole('cell', { name: '0.00 CNY', exact: true })).toBeVisible()

  await page.getByLabel('成本月份').fill('2026-02')
  await expect(row.getByRole('cell', { name: '未登记', exact: true })).toHaveCount(3)
  await page.getByLabel('成本月份').fill('2026-01')
  await page.getByRole('button', { name: '登记月度成本 PLATE' }).click()
  await expect(page.getByLabel('采购单价')).toHaveValue('3.8')
  await expect(page.getByLabel('单件运费')).toHaveValue('0')
})
