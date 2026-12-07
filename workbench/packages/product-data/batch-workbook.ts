import type { Cell as ExcelCell, Worksheet } from 'exceljs'
import { MAX_MONTHLY_COST_UNITS, microsToNumber, parseToMicros } from '../contracts/money'
import { type AttributeRow, type Cell, productCode } from '../order-sorting/rules'
import { productFactory, productFactoryColumn } from './factory'
import {
  measurementMm,
  productAttributeColumns,
  productWeightColumn,
  splitLegacyProductMeasurements,
  weightGrams,
} from './measurements'
import type { PendingSalesProduct } from './sales-gaps'
import type { ProductSkuIdentity } from './sales-identities'

export const PRODUCT_BATCH_IMPORT_LIMIT = 2000

export type ProductBatchField =
  | 'code'
  | 'name'
  | 'owner'
  | 'factory'
  | 'material'
  | 'weight'
  | 'length'
  | 'width'
  | 'height'
  | 'thickness'
  | 'labelPrice'
  | 'spec'
  | 'packaging'
  | 'accessories'
  | 'groupKey'
  | 'sampleSku'
  | 'notes'
  | 'linkedSkus'
  | 'linkedPrefixes'
  | 'missingHint'

type FieldSpec = {
  field: ProductBatchField
  rowIndex: number | null
  label: string
  width: number
  numFmt: string
  aliases: readonly string[]
}

const FIELD_SPECS: readonly FieldSpec[] = [
  {
    field: 'code',
    rowIndex: 2,
    label: '产品代码',
    width: 24,
    numFmt: '@',
    aliases: ['产品代码', '产品类别', '产品编码', 'code', 'product_code', 'productcode'],
  },
  {
    field: 'name',
    rowIndex: 4,
    label: '名称',
    width: 22,
    numFmt: '@',
    aliases: ['名称', '品名', '产品名称', '统一产品名称', 'name'],
  },
  {
    field: 'owner',
    rowIndex: 1,
    label: '归属运营',
    width: 14,
    numFmt: '@',
    aliases: ['归属运营', '运营', '负责人', 'owner'],
  },
  {
    field: 'factory',
    rowIndex: productFactoryColumn,
    label: '生产工厂',
    width: 14,
    numFmt: '@',
    aliases: ['生产工厂', '工厂', 'factory'],
  },
  {
    field: 'material',
    rowIndex: 6,
    label: '材质',
    width: 14,
    numFmt: '@',
    aliases: ['材质', '产品材质', 'material'],
  },
  {
    field: 'weight',
    rowIndex: productWeightColumn,
    label: '重量（g）',
    width: 12,
    numFmt: '0.##',
    aliases: ['重量', '重量（g）', '重量(g)', '克重', 'weight', 'weight_g'],
  },
  {
    field: 'length',
    rowIndex: 14,
    label: '长（mm）',
    width: 12,
    numFmt: '0.##',
    aliases: ['长', '长（mm）', '长(mm)', 'length'],
  },
  {
    field: 'width',
    rowIndex: 15,
    label: '宽（mm）',
    width: 12,
    numFmt: '0.##',
    aliases: ['宽', '宽（mm）', '宽(mm)', 'width'],
  },
  {
    field: 'height',
    rowIndex: 16,
    label: '高（mm）',
    width: 12,
    numFmt: '0.##',
    aliases: ['高', '高（mm）', '高(mm)', 'height'],
  },
  {
    field: 'thickness',
    rowIndex: 13,
    label: '厚度（mm）',
    width: 12,
    numFmt: '0.##',
    aliases: ['厚度', '厚', '厚度（mm）', '厚度(mm)', 'thickness'],
  },
  {
    field: 'labelPrice',
    rowIndex: 7,
    label: '含贴标单价',
    width: 14,
    numFmt: '0.00####',
    aliases: ['含贴标单价', '单价', '贴标单价', '价格', '含贴标价格', 'price'],
  },
  {
    field: 'spec',
    rowIndex: 5,
    label: '规格描述',
    width: 18,
    numFmt: '@',
    aliases: ['规格描述', '规格', '工艺/规格', 'spec'],
  },
  {
    field: 'packaging',
    rowIndex: 8,
    label: '包装方式',
    width: 14,
    numFmt: '@',
    aliases: ['包装方式', '包装', 'packaging'],
  },
  {
    field: 'accessories',
    rowIndex: 9,
    label: '配件',
    width: 14,
    numFmt: '@',
    aliases: ['配件', 'accessories'],
  },
  {
    field: 'groupKey',
    rowIndex: 0,
    label: '分组键',
    width: 14,
    numFmt: '@',
    aliases: ['分组键', '分组', '分类', 'group', 'group_key'],
  },
  {
    field: 'sampleSku',
    rowIndex: 3,
    label: 'SKU 示例',
    width: 26,
    numFmt: '@',
    aliases: ['sku示例', 'sku 示例', '示例sku', 'sku', 'sample_sku'],
  },
  {
    field: 'notes',
    rowIndex: 10,
    label: '备注',
    width: 24,
    numFmt: '@',
    aliases: ['备注', 'notes', 'remark'],
  },
  {
    field: 'linkedSkus',
    rowIndex: null,
    label: '关联完整SKU',
    width: 34,
    numFmt: '@',
    aliases: [
      '关联完整sku',
      '关联sku',
      '完整sku',
      '同品sku',
      '多sku',
      'linked_skus',
      'skus',
      '关联完整sku（多条用逗号/换行分隔）',
    ],
  },
  {
    field: 'linkedPrefixes',
    rowIndex: null,
    label: '关联SKU前缀',
    width: 28,
    numFmt: '@',
    aliases: [
      '关联sku前缀',
      'sku前缀',
      '同品前缀',
      '关联前缀',
      'linked_prefixes',
      'prefixes',
      '关联sku前缀（多条用逗号/换行分隔）',
    ],
  },
  {
    field: 'missingHint',
    rowIndex: null,
    label: '当前缺失项（参考，导入忽略）',
    width: 28,
    numFmt: '@',
    aliases: ['当前缺失项', '当前缺失项（参考，导入忽略）', '缺失项', '待补字段', '来源'],
  },
]

const FIELD_BY_ID = new Map(FIELD_SPECS.map((spec) => [spec.field, spec]))
const TEMPLATE_SHEET_NAME = '产品资料补全'
const HELP_SHEET_NAME = '填写说明'
const SKU_PATTERN_REGEX = /^[A-Z0-9][A-Z0-9._-]*$/

const hasControlChar = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

const normalizeHeader = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[\s()（）[\]【】]+/g, '')

function matchHeader(raw: string): ProductBatchField | null {
  const key = normalizeHeader(raw)
  if (!key) return null
  for (const spec of FIELD_SPECS) {
    if (spec.aliases.some((alias) => normalizeHeader(alias) === key)) return spec.field
  }
  return null
}

function splitMultiValues(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[\r\n,，;；、]+/)) {
    const cleaned = part.trim().toUpperCase()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
  }
  return out
}

function isPresent(value: Cell | undefined): boolean {
  return value !== null && value !== undefined && String(value).trim() !== ''
}

function displayCell(value: Cell | undefined): string {
  return isPresent(value) ? String(value).trim() : '—'
}

export function describeProductMissingFields(rawRow: AttributeRow): string[] {
  const row = splitLegacyProductMeasurements(rawRow)
  const missing: string[] = []
  if (!isPresent(row[4])) missing.push('品名')
  if (!isPresent(row[1])) missing.push('归属运营')
  if (!productFactory(row[productFactoryColumn])) missing.push('生产工厂')
  if (!isPresent(row[6])) missing.push('材质')
  if (!isPresent(row[productWeightColumn])) missing.push('重量')
  if (!isPresent(row[14]) || !isPresent(row[15]) || !isPresent(row[16])) missing.push('长宽高')
  if (!isPresent(row[7])) missing.push('含贴标单价')
  return missing
}

export type ProductBatchTemplateMode = 'incomplete' | 'all' | 'blank'

export type ProductBatchTemplateStats = {
  incompleteRows: number
  pendingSalesRows: number
  allRows: number
}

type PendingTemplateRow = {
  code: string
  sampleSku: string
  name: string | null
  skus: string[]
  missingLabels: string[]
}

function collectPendingSalesTemplateRows(
  rows: readonly AttributeRow[],
  pendingSales: readonly PendingSalesProduct[],
): PendingTemplateRow[] {
  const existingCodes = new Set(
    rows
      .map((row) =>
        String(row[2] ?? '')
          .trim()
          .toUpperCase(),
      )
      .filter(Boolean),
  )
  const byCode = new Map<
    string,
    {
      sampleSku: string
      name: string | null
      skus: Set<string>
      missingName: boolean
      missingOwner: boolean
    }
  >()
  for (const item of pendingSales) {
    const code = (item.code || item.seriesKey || productCode(item.sku)).trim().toUpperCase()
    if (!code || existingCodes.has(code)) continue
    const entry = byCode.get(code) ?? {
      sampleSku: item.sku.trim(),
      name: item.name?.trim() || null,
      skus: new Set<string>(),
      missingName: false,
      missingOwner: false,
    }
    entry.skus.add(item.sku.trim().toUpperCase())
    if (!entry.name && item.name?.trim()) entry.name = item.name.trim()
    if (item.missingName) entry.missingName = true
    if (item.missingOwner) entry.missingOwner = true
    byCode.set(code, entry)
  }
  return [...byCode.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, entry]) => {
      const missingLabels = ['待补销量建档']
      if (entry.missingName) missingLabels.push('品名')
      if (entry.missingOwner) missingLabels.push('归属运营')
      return {
        code,
        sampleSku: entry.sampleSku,
        name: entry.name,
        skus: [...entry.skus],
        missingLabels,
      }
    })
}

export function countProductBatchTemplateRows(
  rows: readonly AttributeRow[],
  pendingSales: readonly PendingSalesProduct[] = [],
): ProductBatchTemplateStats {
  const validRows = rows.filter((row) => isPresent(row[2]))
  const incompleteRows = validRows.filter((row) => describeProductMissingFields(row).length > 0).length
  const pendingSalesRows = collectPendingSalesTemplateRows(validRows, pendingSales).length
  return {
    incompleteRows,
    pendingSalesRows,
    allRows: validRows.length,
  }
}

async function newWorkbook() {
  const ExcelJS = await import('exceljs')
  return new (ExcelJS.default ?? ExcelJS).Workbook()
}

export async function createProductBatchTemplate(options: {
  mode: ProductBatchTemplateMode
  rows: readonly AttributeRow[]
  identities?: readonly ProductSkuIdentity[]
  pendingSales?: readonly PendingSalesProduct[]
}): Promise<Uint8Array> {
  const { mode, rows, identities = [], pendingSales = [] } = options
  const book = await newWorkbook()
  const sheet = book.addWorksheet(TEMPLATE_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1 }],
  })
  sheet.columns = FIELD_SPECS.map((spec) => ({
    width: spec.width,
    style: { numFmt: spec.numFmt },
  }))

  const headerRow = sheet.addRow(FIELD_SPECS.map((spec) => spec.label))
  headerRow.eachCell((cell) => {
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF2F6' } }
    cell.alignment = { vertical: 'middle', wrapText: true }
  })
  headerRow.height = 24

  const identityByCode = new Map(
    identities.map((item) => [item.code.trim().toUpperCase(), item] as const),
  )

  const addDataRow = (values: (string | number | null)[], highlightMissingIndices: number[]) => {
    const added = sheet.addRow(values)
    added.alignment = { vertical: 'middle', wrapText: true }
    for (const colOneBased of highlightMissingIndices) {
      const cell = added.getCell(colOneBased)
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E1' } }
    }
    const hintCell = added.getCell(FIELD_SPECS.length)
    hintCell.font = { color: { argb: 'FF64748B' } }
  }

  if (mode === 'blank') {
    addDataRow(
      [
        'HUC.SLNKFBH-1624',
        '三联内框帆布画1624',
        '家宇',
        '石狮工厂',
        '帆布',
        450,
        240,
        160,
        36,
        12,
        18.5,
        '每幅正面',
        '纸盒',
        '无痕钉',
        'HUC-SS',
        'HUC.SLNKFBH-1624-JIT-00055-B',
        '示例行，导入前请删除或替换为真实产品',
        'HUC.SLNKFBH-1624-JIT-00055-B, HUC.SLNKH-1624-JIT-00421-A',
        'HUC.SLNKFBH-1624, HUC.SLNKH-1624',
        '示例行',
      ],
      [],
    )
  } else {
    const validRows = rows
      .filter((row) => isPresent(row[2]))
      .map((row) => splitLegacyProductMeasurements(row))
    const selectedRows =
      mode === 'incomplete'
        ? validRows.filter((row) => describeProductMissingFields(row).length > 0)
        : validRows

    for (const row of selectedRows) {
      const code = String(row[2] ?? '').trim()
      const upperCode = code.toUpperCase()
      const identity = identityByCode.get(upperCode)
      const missing = describeProductMissingFields(row)
      const values: (string | number | null)[] = FIELD_SPECS.map((spec) => {
        if (spec.field === 'linkedSkus') return identity?.skus.join(', ') || null
        if (spec.field === 'linkedPrefixes') return identity?.prefixes.join(', ') || null
        if (spec.field === 'missingHint')
          return missing.length ? `缺：${missing.join('、')}` : '资料完整'
        if (spec.rowIndex === null) return null
        const raw = row[spec.rowIndex]
        if (raw === null || raw === undefined || raw === '') return null
        return typeof raw === 'number' ? raw : String(raw).trim()
      })
      const highlightCols: number[] = []
      if (!isPresent(row[4])) highlightCols.push(2)
      if (!isPresent(row[1])) highlightCols.push(3)
      if (!productFactory(row[productFactoryColumn])) highlightCols.push(4)
      if (!isPresent(row[6])) highlightCols.push(5)
      if (!isPresent(row[productWeightColumn])) highlightCols.push(6)
      if (!isPresent(row[14])) highlightCols.push(7)
      if (!isPresent(row[15])) highlightCols.push(8)
      if (!isPresent(row[16])) highlightCols.push(9)
      if (!isPresent(row[7])) highlightCols.push(11)
      addDataRow(values, highlightCols)
    }

    const pendingRows = collectPendingSalesTemplateRows(validRows, pendingSales)
    for (const item of pendingRows) {
      const identity = identityByCode.get(item.code)
      const skus = [...new Set([...(identity?.skus ?? []), ...item.skus])]
      const values: (string | number | null)[] = [
        item.code,
        item.name,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        item.sampleSku,
        null,
        skus.join(', ') || null,
        identity?.prefixes.join(', ') || null,
        item.missingLabels.join(' · '),
      ]
      addDataRow(values, item.name ? [3, 4, 5, 6, 7, 8, 9, 11] : [2, 3, 4, 5, 6, 7, 8, 9, 11])
    }
  }

  sheet.autoFilter = `A1:T1`

  const help = book.addWorksheet(HELP_SHEET_NAME)
  help.getColumn(1).width = 100
  help.getColumn(1).alignment = { wrapText: true, vertical: 'middle' }
  help.addRow(['产品资料与多 SKU 批量导入说明']).font = { size: 14, bold: true }
  help.addRow(['1. 仅「产品代码」为必填列；其他列留空会保留系统原有资料，不会清空已有内容。'])
  help.addRow([
    '2. 浅黄色单元格表示该商品当前缺失的核心字段，补填完成后直接保存并上传本文件（支持 .xlsx 和 .csv）。',
  ])
  help.addRow([
    '3. 生产工厂仅支持：高璐工厂、王总工厂、石狮工厂。重量单位为 g，长/宽/高/厚度单位为 mm，含贴标单价最多 6 位小数。',
  ])
  help.addRow([
    '4. 同一产品需要关联多个 SKU 或多个 SKU 前缀时，在「关联完整SKU」和「关联SKU前缀」列用逗号、顿号、分号或换行分隔多条。',
  ])
  help.addRow([
    '5. 关联 SKU/前缀采用安全增量合并：系统会保留该产品已有的关联关系，并把本次新填的 SKU/前缀追加进去，不会误删旧关联。',
  ])
  help.addRow([
    '6. 最后一列「当前缺失项（参考，导入忽略）」仅用于线下核对，导入时系统会自动忽略，无需删除。单次最多导入 2,000 行。',
  ])

  return new Uint8Array(await book.xlsx.writeBuffer())
}

function readExcelCellText(cell: ExcelCell | undefined): string {
  if (!cell || cell.value == null) return ''
  const value = cell.value
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0 && cell.numFmt && /^0{1,64}$/.test(cell.numFmt)) {
      return String(value).padStart(cell.numFmt.length, '0')
    }
    return String(value)
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : ''
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((part) => part.text)
        .join('')
        .trim()
    }
    if ('formula' in value || 'sharedFormula' in value) {
      const result = cell.result
      if (result == null) return ''
      if (typeof result === 'object' && 'error' in result) return ''
      return String(result).trim()
    }
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
  }
  return ''
}

export function parseCsvToGrid(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell.trim())
      cell = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i++
      row.push(cell.trim())
      if (row.some((value) => value !== '')) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell.trim())
  if (row.some((value) => value !== '')) rows.push(row)
  return rows
}

function readWorksheetGrid(sheet: Worksheet): string[][] {
  const grid: string[][] = []
  const maxCols = Math.max(sheet.columnCount, sheet.actualColumnCount, FIELD_SPECS.length)
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = []
    let hasValue = false
    for (let col = 1; col <= maxCols; col++) {
      const text = readExcelCellText(row.getCell(col))
      if (text) hasValue = true
      cells.push(text)
    }
    if (hasValue) grid.push(cells)
  })
  return grid
}

export async function parseProductBatchFile(
  fileName: string,
  bytes: Uint8Array,
): Promise<{ grid: string[][]; format: 'xlsx' | 'csv' }> {
  if (/\.csv$/i.test(fileName)) {
    const text = new TextDecoder('utf-8').decode(bytes)
    return { grid: parseCsvToGrid(text), format: 'csv' }
  }
  if (!/\.xlsx$/i.test(fileName)) {
    throw new Error('仅支持上传 .xlsx 或 .csv 格式的文件。')
  }
  const book = await newWorkbook()
  await book.xlsx.load(bytes.slice().buffer as ArrayBuffer)
  const sheet =
    book.getWorksheet(TEMPLATE_SHEET_NAME) ??
    book.worksheets.find((ws) => ws.name !== HELP_SHEET_NAME) ??
    book.worksheets[0]
  if (!sheet) throw new Error('工作簿中没有可读取的工作表。')
  return { grid: readWorksheetGrid(sheet), format: 'xlsx' }
}

export type BatchFieldChange = {
  field: ProductBatchField
  label: string
  before: string
  after: string
}

export type BatchSkuIdentityUpdate = {
  code: string
  name: string
  addedSkus: string[]
  addedPrefixes: string[]
  mergedSkus: string[]
  mergedPrefixes: string[]
}

export type ProductBatchImportItem = {
  lineNumber: number
  code: string
  status: 'update' | 'create' | 'unchanged' | 'error'
  rowIndex: number | null
  nextRow: AttributeRow | null
  attributeChanged: boolean
  changes: BatchFieldChange[]
  skuIdentityUpdate: BatchSkuIdentityUpdate | null
  message?: string
}

export type ProductBatchImportPlan = {
  columns: (ProductBatchField | null)[]
  items: ProductBatchImportItem[]
  counts: {
    update: number
    create: number
    skuLinkUpdates: number
    unchanged: number
    error: number
  }
}

export function buildProductBatchImportPlan(
  grid: readonly (readonly string[])[],
  existingRows: readonly AttributeRow[],
  existingIdentities: readonly ProductSkuIdentity[] = [],
): ProductBatchImportPlan {
  if (!grid.length) {
    return {
      columns: [],
      items: [],
      counts: { update: 0, create: 0, skuLinkUpdates: 0, unchanged: 0, error: 0 },
    }
  }

  const columns = grid[0].map(matchHeader)
  const codeColIdx = columns.indexOf('code')
  const dataRows = grid.slice(1)

  const existingByCode = new Map<string, { index: number; row: AttributeRow }[]>()
  existingRows.forEach((rawRow, index) => {
    const detail = splitLegacyProductMeasurements(rawRow)
    const code = String(detail[2] ?? '')
      .trim()
      .toUpperCase()
    if (!code) return
    const list = existingByCode.get(code) ?? []
    list.push({ index, row: detail })
    existingByCode.set(code, list)
  })

  const identityByCode = new Map<string, ProductSkuIdentity>()
  const existingSkuOwner = new Map<string, string>()
  const existingPrefixOwner = new Map<string, string>()
  for (const identity of existingIdentities) {
    const upperCode = identity.code.trim().toUpperCase()
    identityByCode.set(upperCode, identity)
    for (const sku of identity.skus) existingSkuOwner.set(sku.trim().toUpperCase(), upperCode)
    for (const prefix of identity.prefixes)
      existingPrefixOwner.set(prefix.trim().toUpperCase(), upperCode)
  }

  const seenCodes = new Set<string>()
  const batchSkuOwner = new Map<string, string>()
  const batchPrefixOwner = new Map<string, string>()
  const items: ProductBatchImportItem[] = []
  const counts = { update: 0, create: 0, skuLinkUpdates: 0, unchanged: 0, error: 0 }

  if (codeColIdx < 0) {
    counts.error = 1
    return {
      columns,
      items: [
        {
          lineNumber: 1,
          code: '—',
          status: 'error',
          rowIndex: null,
          nextRow: null,
          attributeChanged: false,
          changes: [],
          skuIdentityUpdate: null,
          message: '表头未识别到「产品代码」列，请使用导出的模板或在首行包含「产品代码」。',
        },
      ],
      counts,
    }
  }

  if (dataRows.length > PRODUCT_BATCH_IMPORT_LIMIT) {
    counts.error = 1
    return {
      columns,
      items: [
        {
          lineNumber: 1,
          code: '—',
          status: 'error',
          rowIndex: null,
          nextRow: null,
          attributeChanged: false,
          changes: [],
          skuIdentityUpdate: null,
          message: `单次最多导入 ${PRODUCT_BATCH_IMPORT_LIMIT} 行，当前文件共 ${dataRows.length} 行，请拆分后导入。`,
        },
      ],
      counts,
    }
  }

  dataRows.forEach((cells, offset) => {
    const lineNumber = offset + 2
    const rawCode = (cells[codeColIdx] ?? '').trim().toUpperCase()

    const fail = (message: string): ProductBatchImportItem => {
      counts.error++
      return {
        lineNumber,
        code: rawCode || '—',
        status: 'error',
        rowIndex: null,
        nextRow: null,
        attributeChanged: false,
        changes: [],
        skuIdentityUpdate: null,
        message,
      }
    }

    if (!rawCode) {
      items.push(fail('缺少产品代码。'))
      return
    }
    if (seenCodes.has(rawCode)) {
      items.push(fail(`文件中产品代码 ${rawCode} 重复，请保留一行。`))
      return
    }
    seenCodes.add(rawCode)

    const matchedList = existingByCode.get(rawCode) ?? []
    if (matchedList.length > 1) {
      items.push(
        fail(`产品代码 ${rawCode} 在产品表中有 ${matchedList.length} 条多变体行，请在详情页单独编辑。`),
      )
      return
    }

    const existing = matchedList[0] ?? null
    const baseRow: AttributeRow = existing
      ? Array.from({ length: productAttributeColumns }, (_, idx) => existing.row[idx] ?? null)
      : Array.from({ length: productAttributeColumns }, () => null)
    baseRow[2] = rawCode

    const changes: BatchFieldChange[] = []
    const errors: string[] = []
    let rawLinkedSkus = ''
    let rawLinkedPrefixes = ''

    columns.forEach((field, colPos) => {
      if (!field || field === 'code' || field === 'missingHint') return
      const rawVal = (cells[colPos] ?? '').trim()
      if (!rawVal) return

      if (field === 'linkedSkus') {
        rawLinkedSkus = rawLinkedSkus ? `${rawLinkedSkus}\n${rawVal}` : rawVal
        return
      }
      if (field === 'linkedPrefixes') {
        rawLinkedPrefixes = rawLinkedPrefixes ? `${rawLinkedPrefixes}\n${rawVal}` : rawVal
        return
      }

      const spec = FIELD_BY_ID.get(field)
      if (!spec || spec.rowIndex === null) return
      const prevVal = baseRow[spec.rowIndex]
      let nextVal: Cell = rawVal

      if (field === 'factory') {
        const parsedFactory = productFactory(rawVal)
        if (!parsedFactory) {
          errors.push(`未知工厂「${rawVal}」（仅支持高璐工厂/王总工厂/石狮工厂）`)
          return
        }
        nextVal = parsedFactory
      } else if (field === 'weight') {
        const parsedWeight = weightGrams(rawVal)
        if (parsedWeight === undefined) {
          errors.push(`重量「${rawVal}」须为大于 0 的数值（单位 g）`)
          return
        }
        nextVal = parsedWeight
      } else if (
        field === 'thickness' ||
        field === 'length' ||
        field === 'width' ||
        field === 'height'
      ) {
        const parsedMm = measurementMm(rawVal)
        if (parsedMm === undefined) {
          errors.push(`${spec.label}「${rawVal}」须为大于 0 的数值（单位 mm）`)
          return
        }
        nextVal = parsedMm
      } else if (field === 'labelPrice') {
        const micros = parseToMicros(rawVal, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
        if (micros === undefined) {
          errors.push(`含贴标单价「${rawVal}」须为非负数字（最多 6 位小数）`)
          return
        }
        nextVal = microsToNumber(micros)
      }

      if ((prevVal ?? null) !== (nextVal ?? null)) {
        baseRow[spec.rowIndex] = nextVal
        changes.push({
          field,
          label: spec.label,
          before: displayCell(prevVal),
          after: displayCell(nextVal),
        })
      }
    })

    let skuIdentityUpdate: BatchSkuIdentityUpdate | null = null
    const inputSkus = rawLinkedSkus ? splitMultiValues(rawLinkedSkus) : []
    const inputPrefixes = rawLinkedPrefixes ? splitMultiValues(rawLinkedPrefixes) : []

    if (inputSkus.length || inputPrefixes.length) {
      if (!SKU_PATTERN_REGEX.test(rawCode) || rawCode.length > 80) {
        errors.push(`产品代码「${rawCode}」不符合同品 SKU 编码规则（仅支持字母、数字及 . _ -）`)
      }
      for (const sku of inputSkus) {
        if (sku.length > 512 || hasControlChar(sku)) {
          errors.push(`关联完整 SKU「${sku}」格式无效`)
          continue
        }
        const conflictExisting = existingSkuOwner.get(sku)
        if (conflictExisting && conflictExisting !== rawCode) {
          errors.push(`SKU「${sku}」已归属产品 ${conflictExisting}`)
          continue
        }
        const conflictBatch = batchSkuOwner.get(sku)
        if (conflictBatch && conflictBatch !== rawCode) {
          errors.push(`SKU「${sku}」在本次文件中同时出现在产品 ${conflictBatch}`)
        }
      }
      for (const prefix of inputPrefixes) {
        if (!SKU_PATTERN_REGEX.test(prefix) || prefix.length > 512) {
          errors.push(`关联 SKU 前缀「${prefix}」格式无效（仅支持字母、数字及 . _ -）`)
          continue
        }
        const conflictExisting = existingPrefixOwner.get(prefix)
        if (conflictExisting && conflictExisting !== rawCode) {
          errors.push(`前缀「${prefix}」已归属产品 ${conflictExisting}`)
          continue
        }
        const conflictBatch = batchPrefixOwner.get(prefix)
        if (conflictBatch && conflictBatch !== rawCode) {
          errors.push(`前缀「${prefix}」在本次文件中同时出现在产品 ${conflictBatch}`)
        }
      }

      const existingIdentity = identityByCode.get(rawCode)
      const resolvedName =
        (typeof baseRow[4] === 'string' && baseRow[4].trim()) || existingIdentity?.name.trim() || ''
      if (!resolvedName) {
        errors.push('填写了多 SKU 关联，请同时填写「名称」列。')
      }

      if (!errors.length) {
        const existingSkuSet = new Set((existingIdentity?.skus ?? []).map((s) => s.toUpperCase()))
        const existingPrefixSet = new Set((existingIdentity?.prefixes ?? []).map((p) => p.toUpperCase()))
        const addedSkus = inputSkus.filter((s) => !existingSkuSet.has(s))
        const addedPrefixes = inputPrefixes.filter((p) => !existingPrefixSet.has(p))
        const mergedSkus = [...new Set([...existingSkuSet, ...inputSkus])]
        const mergedPrefixes = [...new Set([...existingPrefixSet, ...inputPrefixes])]
        const nameChanged = Boolean(existingIdentity && existingIdentity.name !== resolvedName)
        if (!existingIdentity || addedSkus.length || addedPrefixes.length || nameChanged) {
          skuIdentityUpdate = {
            code: rawCode,
            name: resolvedName,
            addedSkus,
            addedPrefixes,
            mergedSkus,
            mergedPrefixes,
          }
          for (const sku of inputSkus) batchSkuOwner.set(sku, rawCode)
          for (const prefix of inputPrefixes) batchPrefixOwner.set(prefix, rawCode)
        }
      }
    }

    if (errors.length) {
      items.push(fail(errors.join('；')))
      return
    }

    if (skuIdentityUpdate) counts.skuLinkUpdates++

    if (!existing) {
      counts.create++
      items.push({
        lineNumber,
        code: rawCode,
        status: 'create',
        rowIndex: null,
        nextRow: baseRow,
        attributeChanged: true,
        changes,
        skuIdentityUpdate,
      })
      return
    }

    const attributeChanged = changes.length > 0
    if (!attributeChanged && !skuIdentityUpdate) {
      counts.unchanged++
      items.push({
        lineNumber,
        code: rawCode,
        status: 'unchanged',
        rowIndex: existing.index,
        nextRow: baseRow,
        attributeChanged: false,
        changes: [],
        skuIdentityUpdate: null,
      })
      return
    }

    counts.update++
    items.push({
      lineNumber,
      code: rawCode,
      status: 'update',
      rowIndex: existing.index,
      nextRow: attributeChanged ? baseRow : null,
      attributeChanged,
      changes,
      skuIdentityUpdate,
    })
  })

  return { columns, items, counts }
}
