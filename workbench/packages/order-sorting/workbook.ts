import type { CellValue, Cell as ExcelCell, Workbook, Worksheet } from 'exceljs'
import {
  measurementMm,
  productMeasurements,
  productWeightColumn,
  productWeightHeader,
  setProductAttribute,
  splitLegacyProductMeasurements,
  weightGrams,
} from '../product-data/measurements'
import {
  crystalPrintHeader,
  heatPrintAreaHeader,
  parseCrystalPrintSize,
  parseHeatPrintArea,
} from './crystal-print'
import type { AttributeRow, Cell, OrderInput, OrderRow, SortGroup, SortPlan } from './rules'

// Keep spreadsheet/ZIP implementations out of the server's pure-rule dependency graph.
async function load(bytes: Uint8Array): Promise<Workbook> {
  const ExcelJS = await import('exceljs')
  const book = new (ExcelJS.default ?? ExcelJS).Workbook()
  await book.xlsx.load(bytes as never)
  return book
}

function primitive(value: CellValue | undefined): Cell {
  if (value == null) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date)
    return value
      .toISOString()
      .replace('T', ' ')
      .replace(/\.000Z$/, '')
  if ('richText' in value) return value.richText.map((part) => part.text).join('')
  if ('text' in value) return value.text
  if ('error' in value) return value.error
  if ('result' in value) return primitive(value.result)
  return null
}

function value(cell: ExcelCell, formulas = false): Cell {
  if (cell.type === 6) return formulas ? `=${cell.formula}` : primitive(cell.result)
  return primitive(cell.value)
}

function write(cell: ExcelCell, next: Cell): void {
  // Retain the original formula object (including its cached result) if unchanged.
  if (value(cell, true) === next) return
  cell.value = typeof next === 'string' && next.startsWith('=') ? { formula: next.slice(1) } : next
}

export async function parseOrder(bytes: Uint8Array): Promise<OrderInput> {
  const book = await load(bytes)
  const sheet = book.getWorksheet('Order List')
  if (!sheet) throw new Error('缺少 Order List 工作表')
  const date = String(value(sheet.getCell('A4')) ?? '').match(/\d{4}-\d{2}-\d{2}/)?.[0]
  const parsed = date ? new Date(`${date}T00:00:00Z`) : null
  if (
    !date ||
    !parsed ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  )
    throw new Error('Order List A4 日期无效')
  const header = ['Product title', 'SKU', 'FNSKU', 'Transfer Id', 'Units']
  if (header.some((label, index) => value(sheet.getCell(6, index + 1)) !== label))
    throw new Error('Order List 表头与模板不符')
  const rows: OrderRow[] = []
  for (let r = 7; r <= sheet.rowCount; r += 1) {
    const source = sheet.getRow(r)
    let nonempty = false
    source.eachCell((cell) => {
      if (value(cell) !== null) nonempty = true
    })
    if (!nonempty) continue
    const [title, sku, fnsku, transfer, units] = Array.from({ length: 5 }, (_, c) =>
      value(source.getCell(c + 1)),
    )
    if (
      typeof sku !== 'string' ||
      !sku ||
      typeof fnsku !== 'string' ||
      !fnsku ||
      typeof transfer !== 'string' ||
      !transfer ||
      typeof units !== 'number' ||
      !Number.isFinite(units)
    )
      throw new Error(`订单记录不完整：第 ${r} 行`)
    rows.push([title, sku, fnsku, transfer, units])
  }
  return { date, rows }
}

const measurementHeaders = productMeasurements.map(({ index, label }) => ({
  index,
  header: label + '（mm）',
}))
const optionalAttributeHeaders = [
  { index: 11, header: crystalPrintHeader },
  { index: 12, header: heatPrintAreaHeader },
  ...measurementHeaders,
  { index: productWeightColumn, header: productWeightHeader },
]

export async function parseAttributes(
  bytes: Uint8Array,
): Promise<{ rows: AttributeRow[]; columns: number[] }> {
  return attributeWorkbookRows(await load(bytes))
}

export function attributeWorkbookRows(book: Workbook): { rows: AttributeRow[]; columns: number[] } {
  const sheet = book.worksheets[0]
  const codeHeader = String((sheet && value(sheet.getCell('C1'))) || '')
    .split(/[（(]/)[0]
    .trim()
  if (
    !sheet ||
    !['产品类别', '产品代码', '商品代码', '产品编码', '代码', 'SKU 前缀', 'SKU前缀'].includes(codeHeader)
  )
    throw new Error('属性清单 C1 应为产品类别或产品代码，请选择产品属性清单。')
  const rows: AttributeRow[] = []
  const columns = optionalAttributeHeaders
    .filter(({ index, header }) => value(sheet.getCell(1, index + 1)) === header)
    .map(({ index }) => index)
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = Array.from({ length: 11 }, (_, c) => value(sheet.getCell(r, c + 1), true))
    for (const index of columns) {
      const cell = sheet.getCell(r, index + 1)
      const raw = value(cell)
      const present = raw != null && raw !== ''
      if (index === 11 && present && !parseCrystalPrintSize(raw))
        throw new Error(`属性清单 ${cell.address} 水晶标尺寸格式不正确`)
      if (index === 12 && present && !parseHeatPrintArea(raw))
        throw new Error(`属性清单 ${cell.address} 烫画印花区域格式不正确`)
      const next =
        index === productWeightColumn
          ? weightGrams(raw)
          : index >= 13
            ? measurementMm(raw)
            : present
              ? raw
              : null
      if (next === undefined)
        throw new Error(
          index === productWeightColumn
            ? `属性清单 ${cell.address} 请输入大于 0 的重量，单位 g`
            : `属性清单 ${cell.address} 请输入大于 0 的尺寸，单位 mm`,
        )
      setProductAttribute(row, index, next)
    }
    if (row.some((cell) => cell != null && cell !== '') && !String(row[2] ?? '').trim())
      throw new Error(`属性清单第 ${r} 行缺少产品代码。`)
    rows.push(row)
  }
  return { rows, columns }
}

function templateSheets(book: Workbook): [Worksheet, Worksheet] {
  if (book.worksheets.length !== 2) throw new Error('分拣模板必须包含订单明细与原始订单两张工作表')
  return [book.worksheets[0], book.worksheets[1]]
}

export async function validateTemplate(bytes: Uint8Array): Promise<void> {
  templateSheets(await load(bytes))
}

export async function templateContent(bytes: Uint8Array): Promise<string> {
  return templateWorkbookContent(await load(bytes))
}

export function templateWorkbookContent(book: Workbook): string {
  const sheets = templateSheets(book)
  const overwritten = new Set(['A1', 'B2', 'E2', 'H2'])
  return JSON.stringify(
    sheets.map((sheet, index) => {
      const cells: [number, number, Cell][] = []
      for (let r = 1; r <= (index === 0 ? 3 : 1); r += 1) {
        sheet.getRow(r).eachCell((cell, column) => {
          // ExcelJS resolves merged aliases to their master's value; exported
          // worksheet values contain data only at the master coordinate.
          if (cell.isMerged && cell.master.address !== cell.address) return
          if (index === 0 && overwritten.has(cell.address)) return
          const retained = value(cell, true)
          if (retained !== null) cells.push([r, column, retained])
        })
      }
      return { name: sheet.name, cells }
    }),
  )
}

function clearTail(sheet: Worksheet, start: number): void {
  // ExcelJS 4.4 spliceRows(start, remaining) leaves tail rows untouched. Reset
  // their public row models instead; empty row models are omitted on save.
  for (let index = start; index <= sheet.rowCount; index += 1) {
    const row = sheet.findRow(index)
    if (!row) continue
    row.model = { number: index, cells: [], style: {}, hidden: false, outlineLevel: 0 }
  }
}

export async function exportGroup(
  bytes: Uint8Array,
  group: SortGroup,
  date: string,
): Promise<Uint8Array> {
  const book = await load(bytes)
  return exportGroupWorkbook(book, group, date)
}

/** Share layout rules while allowing Workers to use ExcelJS's native document entry. */
export async function exportGroupWorkbook(
  book: Workbook,
  group: SortGroup,
  date: string,
): Promise<Uint8Array> {
  const [detail, raw] = templateSheets(book)
  const styles = Array.from({ length: Math.max(14, detail.columnCount) }, (_, c) =>
    structuredClone(detail.getCell(4, c + 1).style),
  )
  const rawStyles = Array.from({ length: Math.max(5, raw.columnCount) }, (_, c) =>
    structuredClone(raw.getCell(2, c + 1).style),
  )
  clearTail(detail, 4)
  clearTail(raw, 2)
  write(detail.getCell('A1'), `${group.name} 订单`)
  write(detail.getCell('B2'), `${group.name}-${date.slice(2).replaceAll('-', '')}`)
  for (const [index, values] of group.detail.entries()) {
    const row = detail.getRow(index + 4)
    values.forEach((next, c) => {
      write(row.getCell(c + 1), c === 4 ? null : next)
    })
    styles.forEach((style, c) => {
      row.getCell(c + 1).style = structuredClone(style)
    })
  }
  for (const [index, values] of group.raw.entries()) {
    const row = raw.getRow(index + 2)
    values.forEach((next, c) => {
      write(row.getCell(c + 1), next)
    })
    rawStyles.forEach((style, c) => {
      row.getCell(c + 1).style = structuredClone(style)
    })
  }
  write(detail.getCell('E2'), `=SUM(H4:H${Math.max(3, group.detail.length + 3)})`)
  write(detail.getCell('H2'), `=SUM(J4:J${Math.max(3, group.detail.length + 3)})`)
  return new Uint8Array(await book.xlsx.writeBuffer())
}

export async function exportAttributes(
  bytes: Uint8Array,
  rows: AttributeRow[],
  separateMeasurements = false,
): Promise<Uint8Array> {
  const book = await load(bytes)
  const sheet = book.worksheets[0]
  if (!sheet) throw new Error('属性清单缺少工作表')
  const split =
    separateMeasurements ||
    measurementHeaders.some(
      ({ index, header }) =>
        rows.some((row) => row[index] != null) || value(sheet.getCell(1, index + 1)) === header,
    )
  const outputRows = split ? rows.map((row) => splitLegacyProductMeasurements(row)) : rows
  const columns = optionalAttributeHeaders.filter(
    ({ index, header }) =>
      (split && index >= 13 && index <= 16) ||
      value(sheet.getCell(1, index + 1)) === header ||
      outputRows.some((row) => row[index] != null),
  )
  for (const { index, header } of columns) {
    const cell = sheet.getCell(1, index + 1)
    const existing = value(cell)
    if (existing !== null && existing !== header)
      throw new Error(`属性清单 ${cell.address} 已被其他字段占用`)
    if (
      existing === null &&
      Array.from({ length: sheet.rowCount - 1 }, (_, i) => value(sheet.getCell(i + 2, index + 1))).some(
        (item) => item !== null,
      )
    )
      throw new Error(`属性清单 ${cell.address} 所在列已有其他数据`)
    write(cell, header)
  }
  if (
    split &&
    /^(?:产品)?材质\s*[/／]\s*厚度(?:\s*[(（][A-Z]+列[)）])?$/.test(
      String(value(sheet.getCell('G1')) ?? ''),
    )
  ) {
    write(sheet.getCell('G1'), '材质')
  }
  let last = sheet.rowCount
  while (
    last > 1 &&
    Array.from({ length: sheet.columnCount }, (_, c) => value(sheet.getCell(last, c + 1), true)).every(
      (next) => next === null,
    )
  )
    last -= 1
  const styles = Array.from({ length: Math.max(11, sheet.columnCount) }, (_, c) =>
    structuredClone(sheet.getCell(last, c + 1).style),
  )
  clearTail(sheet, outputRows.length + 2)
  outputRows.forEach((values, index) => {
    const row = sheet.getRow(index + 2)
    for (let c = 0; c < 11; c += 1) write(row.getCell(c + 1), values[c] ?? null)
    for (const { index: column } of columns) write(row.getCell(column + 1), values[column] ?? null)
    if (index + 2 > last && values.some((next) => next !== null))
      styles.forEach((style, c) => {
        row.getCell(c + 1).style = structuredClone(style)
      })
  })
  const updatedLast = outputRows.findLastIndex((row) => row.some((next) => next !== null)) + 2
  const filterTo = (address: string) => {
    if (split) address = address.replace(/(^|:)(\$?)([A-P])(\$?\d+)$/, '$1$2Q$4')
    return updatedLast > last ? address.replace(/\d+$/, String(updatedLast)) : address
  }
  if (sheet.autoFilter && (split || updatedLast > last)) {
    if (typeof sheet.autoFilter === 'string') sheet.autoFilter = filterTo(sheet.autoFilter)
    else {
      const filter = sheet.autoFilter
      if (typeof filter.to === 'string') filter.to = filterTo(filter.to)
      else {
        if (split) filter.to.column = Math.max(filter.to.column, 17)
        if (updatedLast > last) filter.to.row = updatedLast
      }
    }
  }
  return new Uint8Array(await book.xlsx.writeBuffer())
}

export async function exportZip(bytes: Uint8Array, plan: SortPlan): Promise<Uint8Array> {
  const JSZip = (await import('jszip')).default
  const zip = new JSZip()
  for (const group of plan.groups) zip.file(group.filename, await exportGroup(bytes, group, plan.date))
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
