import { expect, test } from '@playwright/test'
import type { ProductSkuIdentity } from '../../packages/product-data/sales-identities'

test('从产品资料管理新增、搜索和修改同品 SKU', async ({ page }, testInfo) => {
  const rows: ProductSkuIdentity[] = []
  await page.route('**/api/order-sorting/product-data/sku-identities', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: rows })
    const input = route.request().postDataJSON() as ProductSkuIdentity
    const saved = { ...input, revision: input.revision + 1 }
    rows[0] = saved
    await route.fulfill({ json: saved })
  })
  await page.goto('/product-data')
  await page.getByRole('link', { name: '同品 SKU' }).click()
  await page.getByRole('button', { name: '新增同品关系' }).click()
  await page.getByLabel('产品编码').fill('COASTER')
  await page.getByLabel('统一产品名称').fill('圆形杯垫')
  await page.getByLabel('完整 SKU（每行一条）').fill('ABC-101\nDIFF-202')
  await page.getByLabel('SKU 前缀（每行一条）').fill('ROUND')
  await page.getByRole('button', { name: '保存关系' }).click()
  await expect(page.getByText('圆形杯垫 的 SKU 关系已保存。')).toBeVisible()
  await page.getByRole('searchbox', { name: '搜索产品、编码或 SKU' }).fill('DIFF-202')
  await page.getByRole('button', { name: '编辑 圆形杯垫' }).click()
  await expect(page.getByLabel('完整 SKU（每行一条）')).toHaveValue('ABC-101\nDIFF-202')
  await page.getByLabel('完整 SKU（每行一条）').fill('DIFF-202')
  await page.getByRole('button', { name: '保存关系' }).click()
  await expect(
    page.getByRole('table', { name: '同品 SKU 关系' }).getByRole('cell', { name: '1 条' }),
  ).toHaveCount(2)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '编辑 圆形杯垫' }).click()
  await expect(page.getByLabel('完整 SKU（每行一条）')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('product-sku-identities-mobile.png') })
})
