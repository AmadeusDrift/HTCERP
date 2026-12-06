import { writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

test('renders native ERP TK ledger without inline image clutter, edits unit profit, and serves real PNGs & XLSX', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.goto('/tk-sales')

  await expect(page.getByRole('heading', { name: 'TK 销量汇总' })).toBeVisible()
  await expect(page.getByText('累计 578 单 / 578 件')).toBeVisible()
  await expect(page.getByRole('tab', { name: '三店合并汇总' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('cell', { name: '2026-12-02', exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: '历史累计合计', exact: true })).toBeVisible()

  // No inline PNG preview clutter and no duplicate plugin download button on /tk-sales
  await expect(page.locator('.tk-preview-card')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /下载 TK 采集插件/ })).toHaveCount(0)
  await expect(page.locator('#main-content').getByRole('link', { name: '下载专区' })).toHaveAttribute(
    'href',
    '/download-center?tab=plugins',
  )

  // Switch tabs and edit a shop profit/remark
  await page.getByRole('tab', { name: '一店 · Xizu' }).click()
  await expect(page.getByRole('columnheader', { name: '黄铜' })).toBeVisible()
  await page.getByRole('tab', { name: '二店 · Zhiwe' }).click()
  await expect(page.getByRole('columnheader', { name: '挂钟' })).toBeVisible()
  await page.getByRole('tab', { name: '四店 · Hufa' }).click()

  const dec2Row = page.locator('tbody tr', { hasText: '2026-12-02' })
  await dec2Row.getByRole('button', { name: '利润/备注' }).click()
  await expect(page.getByText('编辑利润与备注 · 四店 · Hufa · 2026-12-02')).toBeVisible()
  await page.getByLabel('铁皮画单件利润（元，留空则按 0 计算）').fill('5.5')
  await page.getByRole('textbox', { name: '备注' }).fill('测试调价备注')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dec2Row.getByText('测试调价备注')).toBeVisible()
  await expect(dec2Row.getByText('11.00').first()).toBeVisible()

  // Reset test edit
  await dec2Row.getByRole('button', { name: '利润/备注' }).click()
  await page.getByLabel('铁皮画单件利润（元，留空则按 0 计算）').fill('')
  await page.getByRole('textbox', { name: '备注' }).fill('')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dec2Row.getByText('测试调价备注')).toBeHidden()

  // Switch back to summary for visual screenshot
  await page.getByRole('tab', { name: '三店合并汇总' }).click()
  const outDir = process.env.TK_VISUAL_OUT
  if (outDir) {
    await page.screenshot({ path: `${outDir}/tk-sales-page.png`, fullPage: true })
  }

  // Verify all 4 PNG endpoints still render cleanly inside real workerd for WeCom push
  for (const [idx, sheet] of (['summary', 'xizu', 'zhiwe', 'hufa'] as const).entries()) {
    const res = await request.get(`/api/tk-sales/images/${sheet}?days=14`)
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toBe('image/png')
    const bytes = new Uint8Array(await res.body())
    expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(bytes.byteLength).toBeGreaterThan(20_000)
    expect(bytes.byteLength).toBeLessThan(2 * 1024 * 1024)
    if (outDir) writeFileSync(`${outDir}/worker-${idx + 1}-${sheet}.png`, bytes)
  }

  // Verify Excel export endpoint
  const xlsxRes = await request.get('/api/tk-sales/export-xlsx')
  expect(xlsxRes.status()).toBe(200)
  const xlsxBytes = new Uint8Array(await xlsxRes.body())
  expect(xlsxBytes[0]).toBe(0x50)
  expect(xlsxBytes[1]).toBe(0x4b)
})
