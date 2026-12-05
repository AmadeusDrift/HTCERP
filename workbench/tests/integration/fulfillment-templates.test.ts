import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { expect, test } from 'vitest'
import type { FulfillmentRow } from '../../packages/order-sorting/fulfillment-rules'
import {
  factoryTemplates,
  populateFactoryTemplate,
  shishiSpecification,
} from '../../packages/order-sorting/fulfillment-templates'
import type { ProductImage } from '../../packages/product-images/service'

const pixel = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==',
    'base64',
  ),
)
const picture: ProductImage = {
  extension: 'png',
  bytes: pixel,
  width: 1,
  height: 1,
  asin: 'B000000001',
  url: '',
}
const sampleDirectory = process.env.FULFILLMENT_TEST_TEMPLATES

test('prices all seven Shishi sizes by the supplier template and ignores artwork numbers and stale product prices', async () => {
  const input = await readFile(
    new URL('../../../plugins/c-group-fulfillment/assets/shishi.xlsx', import.meta.url),
  )
  const sizes = ['2030', '3030', '3045', '3040', '3090', '2020', '1624']
  const rows = sizes.map(
    (size, index): FulfillmentRow => ({
      sku: size === '1624' ? 'HUC.FRAME-JIT-2030' : 'HUC.PROOF-' + size + '-JIT-1624',
      attributes: ['测试', size === '1624' ? '160 × 240 mm' : '', null, 999],
      title: '',
      units: 1,
      transferId: String(index),
      fnsku: 'FN-' + index,
      factory: '石狮工厂',
      craft: '帆布画',
      pod: false,
      pending: [],
    }),
  )
  const all = await populateFactoryTemplate('石狮工厂', input, '2026-12-03', rows, new Map())
  const zip = await JSZip.loadAsync(all.bytes)
  const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
  const source = await JSZip.loadAsync(input)
  const original = await source.file('xl/worksheets/sheet1.xml')!.async('string')
  expect(sheet.match(/<row\b[^>]*\br="4"[^>]*>[\s\S]*?<\/row>/)?.[0]).toBe(
    original.match(/<row\b[^>]*\br="4"[^>]*>[\s\S]*?<\/row>/)?.[0],
  )
  expect(all.filename).toContain('【40.20元】共7件')
  sizes.forEach((size, i) => {
    const col = 'EFGHIJK'[i]
    expect(shishiSpecification(rows[i])).toEqual({ shishiSize: size, quantityColumn: col })
    expect(sheet).toMatch(new RegExp('<c r="' + col + (10 + i) + '"[^>]*><v>1</v>'))
  })
  expect(() => shishiSpecification({ sku: 'HUC.PROOF-JIT-1624', title: '', attributes: [] })).toThrow(
    /无法确定/,
  )
})

test('eight-thirty keeps the selected SKU as text and discards leftover template rows', async () => {
  const template = new JSZip()
  template.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><dimension ref="A1:Z100"/><sheetData>' +
      '<row r="1"><c r="C1" t="inlineStr"><is><t>SKU</t></is></c></row>' +
      '<row r="2"><c r="I2" t="inlineStr"><is><t>固定地址</t></is></c></row>' +
      '<row r="33"><c r="C33" t="inlineStr"><is><t>模板残留</t></is></c></row>' +
      '<row r="98"><c r="C98" t="inlineStr"><is><t>旧SKU</t></is></c></row></sheetData></worksheet>',
  )
  template.file('xl/workbook.xml', '<workbook/>')
  const rows: FulfillmentRow[] = [
    {
      sku: '00001-XL-R',
      fnsku: 'X005000001',
      units: 1,
      title: '',
      attributes: [],
      transferId: 'selected',
      factory: '高璐工厂',
      craft: 'UV',
      pod: true,
      pending: [],
    },
  ]
  const result = await populateFactoryTemplate(
    '8点半',
    await template.generateAsync({ type: 'uint8array' }),
    '2026-11-29',
    rows,
    new Map(),
  )
  const output = await JSZip.loadAsync(result.bytes)
  const sheet = await output.file('xl/worksheets/sheet1.xml')!.async('string')
  expect(sheet).toContain('ref="A1:Z2"')
  expect(sheet).toContain('<c r="C2" t="inlineStr"><is><t xml:space="preserve">00001-XL-R')
  expect(sheet).not.toMatch(/模板残留|旧SKU/)
  expect(sheet).toContain('固定地址')
})

test.skipIf(!sampleDirectory)(
  'edits the four staged sample workbooks without changing secondary worksheet XML',
  async () => {
    for (const factory of Object.keys(factoryTemplates) as (keyof typeof factoryTemplates)[]) {
      const bytes = new Uint8Array(
        await readFile(
          factory === '石狮工厂'
            ? new URL('../../../plugins/c-group-fulfillment/assets/shishi.xlsx', import.meta.url)
            : join(sampleDirectory!, factoryTemplates[factory]),
        ),
      )
      const before = await JSZip.loadAsync(bytes)
      const rows = Array.from(
        { length: 42 },
        (_, i): FulfillmentRow => ({
          sku: 'TEST-SKU-' + i,
          fnsku: 'X123',
          units: 2,
          title: '示范',
          transferId: 'test-' + i,
          factory: '石狮工厂',
          craft: '帆布画',
          pod: false,
          attributes: ['商品', '内绷框 16 × 24 cm', '材料', 4.5, '纸板'],
          pending: [],
        }),
      )
      const images = new Map(rows.map((row) => [row.sku, picture]))
      const output = await populateFactoryTemplate(factory, bytes, '2026-11-27', rows, images)
      const after = await JSZip.loadAsync(output.bytes)
      const main = await after.file('xl/worksheets/sheet1.xml')!.async('string')
      expect(main).toContain('TEST-SKU-41')
      expect(main).not.toContain('TEST-SKU-42')
      expect(main).not.toMatch(/<row[^>]*\/>>/)
      expect(main).not.toMatch(/<c[^>]*\/>>/)
      expect(await after.file('xl/worksheets/sheet2.xml')?.async('string')).toBe(
        await before.file('xl/worksheets/sheet2.xml')?.async('string'),
      )
      if (factory === '石狮工厂') {
        expect(main).toMatch(/<c r="C3"[^>]*><f>SUM\(E5:K5\)<\/f><v>697\.2<\/v><\/c>/)
        expect(main).toMatch(/<c r="K51"[^>]*><v>2<\/v>/)
      }
      if (factory !== '8点半') {
        expect(main.match(/<f>_xlfn.DISPIMG/g)?.length).toBeGreaterThanOrEqual(42)
        expect(
          Object.keys(after.files).filter((name) => name.startsWith('xl/media/fulfillment-')).length,
        ).toBe(42)
      }
    }
  },
)
