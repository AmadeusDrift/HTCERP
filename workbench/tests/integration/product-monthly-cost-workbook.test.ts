import { Workbook } from 'exceljs'
import { expect, it } from 'vitest'
import {
  createMonthlyCostTemplate,
  parseMonthlyCostWorkbook,
} from '../../packages/product-data/monthly-cost-workbook'

const headings = ['店铺', '月份', 'SKU', '产品代码', '采购单价', '单件运费', '币种']
const bytes = async (book: Workbook) => new Uint8Array(await book.xlsx.writeBuffer())

it('downloads a blank template with the selected store and month', async () => {
  const template = await createMonthlyCostTemplate('U2', '2026-12')
  const book = new Workbook()
  await book.xlsx.load(template as never)

  expect(headings.map((_, index) => book.worksheets[0]?.getRow(1).getCell(index + 1).value)).toEqual(
    headings,
  )
  expect(book.worksheets[0]?.getCell('A2').value).toBe('U2')
  expect(book.worksheets[0]?.getCell('B2').value).toBe('2026-12')
  expect(book.worksheets[0]?.getCell('C2').numFmt).toBe('@')
  expect(book.worksheets.map((sheet) => sheet.name)).toEqual(['月度成本', '填写说明'])
  expect(await parseMonthlyCostWorkbook(template)).toEqual({ rows: [], issues: [] })
})

it('reads different months and preserves text and formatted SKUs, null amounts and zero', async () => {
  const book = new Workbook()
  const sheet = book.addWorksheet('月度成本')
  sheet.addRow(headings)
  sheet.addRow([' U2 ', '2026-12', ' 000018 ', '', 0, '', 'cny'])
  const second = sheet.addRow(['U4', new Date('2027-01-15T00:00:00Z'), 27, 'p27', '', '0.32'])
  second.getCell(3).numFmt = '00000'
  sheet.addRow(['U2', '2027年2月', 'vendor-SKU', undefined, 3.123456])
  sheet.getCell('A49999').font = { bold: true }

  expect(await parseMonthlyCostWorkbook(await bytes(book))).toEqual({
    issues: [],
    rows: [
      {
        row: 2,
        store: 'U2',
        month: '2026-12',
        sku: '000018',
        purchasePrice: 0,
        unitFreight: null,
        currency: 'CNY',
      },
      {
        row: 3,
        store: 'U4',
        month: '2027-01',
        sku: '00027',
        productCode: 'p27',
        purchasePrice: null,
        unitFreight: 0.32,
      },
      {
        row: 4,
        store: 'U2',
        month: '2027-02',
        sku: 'vendor-SKU',
        purchasePrice: 3.123456,
        unitFreight: null,
      },
    ],
  })
})

it('reports row numbers for incomplete IDs, ambiguous months and invalid amounts', async () => {
  const book = new Workbook()
  const sheet = book.addWorksheet('月度成本')
  sheet.addRow(headings)
  sheet.addRow(['U2', '2026-12'])
  sheet.addRow(['U2', '2026-12', null, undefined, 5])
  sheet.addRow(['U2', '12月', 'ABC', undefined, 5])
  sheet.addRow(['U2', '2026-12', 'GOOD', undefined, -1, 0])
  sheet.addRow(['U2', '2026-12', 'ABC', undefined, { formula: '1+2' }])
  sheet.addRow(['U2', '2026-12', 1234567890123456, undefined, 5])
  sheet.addRow(['U2', '2026/12/15', 'OK', undefined, undefined, 0])

  const result = await parseMonthlyCostWorkbook(await bytes(book))
  expect(result.rows).toEqual([
    { row: 8, store: 'U2', month: '2026-12', sku: 'OK', purchasePrice: null, unitFreight: 0 },
  ])
  expect(result.issues).toEqual([
    { row: 3, message: expect.stringContaining('SKU') },
    { row: 4, message: expect.stringContaining('月份') },
    { row: 5, message: expect.stringContaining('采购单价') },
    { row: 6, message: expect.stringContaining('采购单价') },
    { row: 7, message: expect.stringContaining('SKU') },
  ])
})

it('uses exact cached formula amounts and flags missing or overprecise results', async () => {
  const book = new Workbook()
  const sheet = book.addWorksheet('月度成本')
  sheet.addRow(headings)
  sheet.addRow([
    'U2',
    '2026-12',
    'EXACT',
    undefined,
    { formula: '1-1', result: 0 },
    { formula: '1/4', result: 0.25 },
  ])
  sheet.addRow(['U2', '2026-12', 'MISSING', undefined, { formula: '1-1' }])
  sheet.addRow(['U2', '2026-12', 'OVERPRECISE', undefined, { formula: '1/3', result: 1 / 3 }])
  sheet.addRow(['U2', '2026-12', 'TEXT-RESULT', undefined, { formula: 'TEXT(1,"0")', result: '1' }])

  const result = await parseMonthlyCostWorkbook(await bytes(book))
  expect(result.rows).toEqual([
    { row: 2, store: 'U2', month: '2026-12', sku: 'EXACT', purchasePrice: 0, unitFreight: 0.25 },
  ])
  expect(result.issues).toEqual(
    [3, 4, 5].map((row) => ({ row, message: expect.stringContaining('采购单价') })),
  )
})

it('accepts reordered headers and reports missing and duplicate import columns', async () => {
  const book = new Workbook()
  const sheet = book.addWorksheet('自定义名称')
  sheet.addRow(['SKU', '采购单价', '单件运费', '月份', '店铺'])
  sheet.addRow(['SKU-2', 11, null, '202601', 'U2'])
  expect(await parseMonthlyCostWorkbook(await bytes(book))).toMatchObject({
    issues: [],
    rows: [{ row: 2, month: '2026-01', sku: 'SKU-2', purchasePrice: 11 }],
  })
  sheet.getCell('B1').value = 'SKU'
  const result = await parseMonthlyCostWorkbook(await bytes(book))
  expect(result.rows).toEqual([])
  expect(result.issues).toEqual(
    expect.arrayContaining([
      { row: 1, message: expect.stringContaining('重复') },
      { row: 1, message: expect.stringContaining('采购单价') },
    ]),
  )
})
