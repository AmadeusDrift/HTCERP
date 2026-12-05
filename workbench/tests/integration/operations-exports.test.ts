import { expect, it } from 'vitest'
import {
  csvRow,
  inventoryColumns,
  inventoryCsv,
  lowCostStore,
} from '../../packages/store-sales/cached-files'
import { exportDateRange } from '../../packages/store-sales/export-date-range'

it('limits downloads to covered Pacific business days', () => {
  const at = new Date('2026-11-23T06:00:00Z')
  expect(exportDateRange('2026-11-22T08:00:00.000Z', '2026-11-20T12:00:00.000Z', at)).toEqual({
    first: '2026-11-21',
    last: '2026-11-21',
    today: '2026-11-22',
    yesterday: '2026-11-21',
  })
  expect(exportDateRange(null, null, at).last).toBe('')
})
function chunks(text: string) {
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 11) c.enqueue(bytes.slice(i, i + 11))
      c.close()
    },
  })
}
it('preserves both store values and the sample column order across UTF-8 chunk boundaries', async () => {
  const cols = [...inventoryColumns].reverse()
  const line = (store: string) =>
    cols
      .map((k) =>
        k === 'store' ? store : k === 'product-name' ? '样品,"红"' : k === 'sku' ? 'SKU-001' : '',
      )
      .join('\t')
  const output = await new Response(
    inventoryCsv(chunks([cols.join('\t'), line('Low-Cost Store'), line('')].join('\r\n'))),
  ).text()
  expect(output.split('\r\n')[0]).toBe(csvRow(inventoryColumns).trimEnd())
  expect(output.match(/"样品,""红"""/g)).toHaveLength(2)
  expect(output).toContain('"Low-Cost Store"\r\n')
  expect(output.endsWith(',""\r\n')).toBe(true)
  const lowCost = await new Response(
    inventoryCsv(
      chunks([cols.join('\t'), line(''), line('MAIN'), line(lowCostStore)].join('\r\n')),
      lowCostStore,
    ),
  ).text()
  expect(lowCost.split('\r\n').filter(Boolean)).toEqual([
    csvRow(inventoryColumns).trimEnd(),
    csvRow(
      inventoryColumns.map((k) =>
        k === 'store' ? lowCostStore : k === 'sku' ? 'SKU-001' : k === 'product-name' ? '样品,"红"' : '',
      ),
    ).trimEnd(),
  ])
})
it('rejects incomplete archives and keeps unknown amounts empty', async () => {
  await expect(new Response(inventoryCsv(chunks('sku\tstore\n'))).text()).rejects.toThrow()
  await expect(
    new Response(inventoryCsv(chunks(inventoryColumns.join('\t') + '\nshort'))).text(),
  ).rejects.toThrow()
  expect(csvRow([null, -2, '=SUM(1,1)'])).toBe('"","-2","\'=SUM(1,1)"\r\n')
})
