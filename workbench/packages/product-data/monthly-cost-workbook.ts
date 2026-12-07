import type { Cell, Worksheet } from 'exceljs'
import { MAX_MONTHLY_COST_UNITS, microsToNumber, parseToMicros } from '../contracts/money'

export type MonthlyCostSheetRow = {
  row: number
  store: string
  month: string
  sku: string
  productCode?: string
  purchasePrice: number | null
  unitFreight: number | null
  currency?: string
}

type SheetIssue = { row: number; message: string }
const sheetName = '月度成本'
const rowLimit = 5000
const headings = {
  store: '店铺',
  month: '月份',
  sku: 'SKU',
  productCode: '产品代码',
  purchasePrice: '采购单价',
  unitFreight: '单件运费',
  currency: '币种',
} as const
const requiredHeaders = [
  headings.store,
  headings.month,
  headings.sku,
  headings.purchasePrice,
  headings.unitFreight,
]
const headerNames = new Set<string>(Object.values(headings))

async function newBook() {
  const ExcelJS = await import('exceljs')
  return new (ExcelJS.default ?? ExcelJS).Workbook()
}

export async function createMonthlyCostTemplate(store: string, month: string): Promise<Uint8Array> {
  const book = await newBook()
  const sheet = book.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = [
    { width: 14, style: { numFmt: '@' } },
    { width: 14, style: { numFmt: '@' } },
    { width: 30, style: { numFmt: '@' } },
    { width: 24, style: { numFmt: '@' } },
    { width: 16, style: { numFmt: '0.00####' } },
    { width: 16, style: { numFmt: '0.00####' } },
    { width: 12, style: { numFmt: '@' } },
  ]
  sheet.addRow(Object.values(headings))
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF2F6' } }
  })
  sheet.addRow([store.trim() || null, month.trim() || null])
  sheet.autoFilter = 'A1:G1'

  const help = book.addWorksheet('填写说明')
  help.getColumn(1).width = 96
  help.getColumn(1).alignment = { wrapText: true, vertical: 'middle' }
  help.addRow(['月度成本导入']).font = { size: 14, bold: true }
  help.addRow(['每行填写一个店铺、一个子 SKU 和一个月份。可在同一文件内登记多个月份。'])
  help.addRow(['月份使用 YYYY-MM 格式，例如 2026-12。填写其他行时可以复制首行的店铺和月份。'])
  help.addRow([
    'SKU 以文本填写，保留前导零。产品代码可留空，由系统匹配产品资料；填入时使用已有产品代码。',
  ])
  help.addRow([
    '采购单价、单件运费至少填写一项，最多六位小数。留空保留已有金额，登记零值请填 0。使用公式时先在 Excel 计算并保存。',
  ])
  help.addRow(['币种可留空，更新时沿用原币种，新增默认 CNY。显式填写时使用 CNY、USD 等三字母币种代码。'])
  help.addRow(['导入前请核对预览。相同店铺、SKU 和月份只能保留一行。单次最多导入 5,000 行。'])
  return new Uint8Array(await book.xlsx.writeBuffer())
}

function plainText(cell: Cell | undefined) {
  const value = cell?.value
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object' && 'richText' in value)
    return value.richText
      .map((part) => part.text)
      .join('')
      .trim()
}

function blank(cell: Cell | undefined) {
  return cell?.value == null || plainText(cell) === ''
}

function readKey(cell: Cell | undefined, max: number) {
  const number = cell?.value
  let value = plainText(cell)
  if (
    value === undefined &&
    typeof number === 'number' &&
    Number.isSafeInteger(number) &&
    number >= 0 &&
    number <= 999_999_999_999_999
  ) {
    const format = cell?.numFmt
    value = String(number).padStart(format && /^0{1,256}$/.test(format) ? format.length : 0, '0')
  }
  if (value && value.length <= max && !/\p{Cc}/u.test(value)) return value
}

function readMonth(cell: Cell | undefined) {
  const value = cell?.value
  if (value instanceof Date)
    return Number.isFinite(value.getTime()) &&
      value.getUTCFullYear() >= 1000 &&
      value.getUTCFullYear() <= 9999
      ? value.toISOString().slice(0, 7)
      : undefined
  const input = typeof value === 'number' ? String(value) : (plainText(cell) ?? '')
  const match =
    /^([1-9]\d{3})年(\d{1,2})月$/.exec(input) ??
    /^([1-9]\d{3})(\d{2})$/.exec(input) ??
    /^([1-9]\d{3})[-/](\d{1,2})(?:[-/](\d{1,2}))?$/.exec(input) ??
    /^([1-9]\d{3})-(\d{2})-(\d{2})T\d{2}:\d{2}.*$/.exec(input)
  if (!match || (input.includes('T') && !Number.isFinite(Date.parse(input)))) return
  const [, year, month, day] = match
  if (Number(month) < 1 || Number(month) > 12) return
  if (
    day &&
    (Number(day) < 1 || Number(day) > new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate())
  )
    return
  return `${year}-${month.padStart(2, '0')}`
}

function readAmount(cell: Cell | undefined) {
  if (blank(cell)) return null
  const text = plainText(cell)
  const raw = cell?.value
  // ExcelJS can omit a cached zero from the value object, but keeps it on the cell.
  const numeric =
    raw && typeof raw === 'object' && ('formula' in raw || 'sharedFormula' in raw) ? cell?.result : raw
  const input =
    typeof numeric === 'number'
      ? numeric
      : text && /^(?:\d+|\d*\.\d{1,6})$/.test(text)
        ? text
        : undefined
  if (input === undefined) return undefined
  const micros = parseToMicros(input, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
  return micros === undefined ? undefined : microsToNumber(micros)
}

function identifyColumns(sheet: Worksheet) {
  const columns = new Map<string, number>()
  const issues: SheetIssue[] = []
  sheet.getRow(1).eachCell((cell, column) => {
    const header = plainText(cell)
    if (!header || !headerNames.has(header)) return
    if (columns.has(header)) issues.push({ row: 1, message: `表头「${header}」重复。` })
    else columns.set(header, column)
  })
  const missing = requiredHeaders.filter((header) => !columns.has(header))
  if (missing.length)
    issues.push({ row: 1, message: `缺少表头「${missing.join('、')}」。请使用月度成本模板。` })
  return { columns, issues }
}

export async function parseMonthlyCostWorkbook(
  bytes: Uint8Array,
): Promise<{ rows: MonthlyCostSheetRow[]; issues: SheetIssue[] }> {
  const book = await newBook()
  try {
    await book.xlsx.load(bytes as never)
  } catch {
    return { rows: [], issues: [{ row: 1, message: '无法读取工作簿。请选择有效的 .xlsx 文件。' }] }
  }
  const sheet = book.getWorksheet(sheetName) ?? book.worksheets[0]
  if (!sheet) return { rows: [], issues: [{ row: 1, message: '工作簿没有可读取的工作表。' }] }
  const { columns, issues } = identifyColumns(sheet)
  if (issues.length) return { rows: [], issues }
  const rows: MonthlyCostSheetRow[] = []
  let count = 0
  let excessRow = 0
  sheet.eachRow((source, row) => {
    if (row === 1 || excessRow) return
    const cellFor = (header: string) => {
      const index = columns.get(header)
      return index === undefined ? undefined : source.getCell(index)
    }
    const skuCell = cellFor(headings.sku)
    const codeCell = cellFor(headings.productCode)
    const currencyCell = cellFor(headings.currency)
    const purchaseCell = cellFor(headings.purchasePrice)
    const freightCell = cellFor(headings.unitFreight)
    if ([skuCell, codeCell, currencyCell, purchaseCell, freightCell].every(blank)) return
    if (++count > rowLimit) {
      excessRow = row
      return
    }
    const store = readKey(cellFor(headings.store), 80)
    const month = readMonth(cellFor(headings.month))
    const sku = readKey(skuCell, 256)
    const productCode = readKey(codeCell, 120)
    const purchasePrice = readAmount(purchaseCell)
    const unitFreight = readAmount(freightCell)
    const currency = plainText(currencyCell)?.toUpperCase()
    const errors: string[] = []
    if (!store) errors.push('请填写有效的店铺')
    if (!month) errors.push('请按 YYYY-MM 填写月份')
    if (!sku) errors.push('请填写有效的子 SKU（长数字或含前导零请用文本）')
    if (!blank(codeCell) && !productCode) errors.push('产品代码格式无效')
    if (purchasePrice === undefined) errors.push('采购单价须为非负数字，最多六位小数')
    if (unitFreight === undefined) errors.push('单件运费须为非负数字，最多六位小数')
    if (purchasePrice === null && unitFreight === null) errors.push('至少填写采购单价或单件运费其中一项')
    if (!blank(currencyCell) && !/^[A-Z]{3}$/.test(currency ?? ''))
      errors.push('币种须为三个字母，例如 CNY')
    if (errors.length) {
      issues.push({ row, message: `${errors.join('，')}。` })
      return
    }
    if (store && month && sku && purchasePrice !== undefined && unitFreight !== undefined) {
      rows.push({
        row,
        store,
        month,
        sku,
        purchasePrice,
        unitFreight,
        ...(productCode && { productCode }),
        ...(currency && { currency }),
      })
    }
  })
  if (excessRow)
    return { rows: [], issues: [{ row: excessRow, message: '单次最多导入 5,000 行，请拆分文件。' }] }
  return { rows, issues }
}
