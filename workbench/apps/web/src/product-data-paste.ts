import { MAX_MONTHLY_COST_UNITS, microsToNumber, parseToMicros } from '../../../packages/contracts/money'
import type { AttributeRow, Cell } from '../../../packages/order-sorting/rules'
import { productFactory, productFactoryColumn } from '../../../packages/product-data/factory'
import {
  measurementMm,
  productAttributeColumns,
  productWeightColumn,
  splitLegacyProductMeasurements,
  weightGrams,
} from '../../../packages/product-data/measurements'

export type PasteColumnField =
  | 'groupKey'
  | 'owner'
  | 'code'
  | 'sampleSku'
  | 'name'
  | 'spec'
  | 'material'
  | 'labelPrice'
  | 'packaging'
  | 'accessories'
  | 'notes'
  | 'thickness'
  | 'length'
  | 'width'
  | 'height'
  | 'factory'
  | 'weight'

type FieldSpec = {
  field: PasteColumnField
  index: number
  label: string
  aliases: readonly string[]
}

const FIELD_SPECS: readonly FieldSpec[] = [
  {
    field: 'code',
    index: 2,
    label: '产品代码',
    aliases: ['产品代码', '产品类别', '产品编码', 'code', 'product_code'],
  },
  { field: 'name', index: 4, label: '名称', aliases: ['名称', '品名', '产品名称', 'name'] },
  { field: 'owner', index: 1, label: '归属运营', aliases: ['归属运营', '运营', '负责人', 'owner'] },
  {
    field: 'factory',
    index: productFactoryColumn,
    label: '生产工厂',
    aliases: ['生产工厂', '工厂', 'factory'],
  },
  { field: 'material', index: 6, label: '材质', aliases: ['材质', '产品材质', 'material'] },
  {
    field: 'weight',
    index: productWeightColumn,
    label: '重量（g）',
    aliases: ['重量', '重量（g）', '重量(g)', '克重', 'weight', 'weight_g'],
  },
  { field: 'length', index: 14, label: '长（mm）', aliases: ['长', '长（mm）', '长(mm)', 'length'] },
  { field: 'width', index: 15, label: '宽（mm）', aliases: ['宽', '宽（mm）', '宽(mm)', 'width'] },
  { field: 'height', index: 16, label: '高（mm）', aliases: ['高', '高（mm）', '高(mm)', 'height'] },
  {
    field: 'thickness',
    index: 13,
    label: '厚度（mm）',
    aliases: ['厚度', '厚', '厚度（mm）', '厚度(mm)', 'thickness'],
  },
  {
    field: 'labelPrice',
    index: 7,
    label: '含贴标单价',
    aliases: ['含贴标单价', '单价', '贴标单价', 'price'],
  },
  { field: 'groupKey', index: 0, label: '分组键', aliases: ['分组键', '分组', 'group'] },
  {
    field: 'sampleSku',
    index: 3,
    label: 'SKU 示例',
    aliases: ['sku示例', 'sku 示例', '示例sku', 'sku', 'sample_sku'],
  },
  { field: 'spec', index: 5, label: '规格描述', aliases: ['规格描述', '规格', 'spec'] },
  { field: 'packaging', index: 8, label: '包装方式', aliases: ['包装方式', '包装', 'packaging'] },
  { field: 'accessories', index: 9, label: '配件', aliases: ['配件', 'accessories'] },
  { field: 'notes', index: 10, label: '备注', aliases: ['备注', 'notes', 'remark'] },
]

const FIELD_BY_ID = new Map(FIELD_SPECS.map((spec) => [spec.field, spec]))

export const DEFAULT_PASTE_COLUMNS: readonly PasteColumnField[] = [
  'code',
  'name',
  'owner',
  'factory',
  'material',
  'weight',
  'length',
  'width',
  'height',
  'notes',
]

export const PASTE_TEMPLATE_SAMPLE = [
  '产品代码\t名称\t归属运营\t生产工厂\t材质\t重量（g）\t长（mm）\t宽（mm）\t高（mm）\t备注',
  'HUC.TX-BLACK\t纯棉黑T恤\t家宇\t石狮工厂\t纯棉\t220\t300\t220\t20\t常青款',
].join('\n')

export type PasteFieldChange = {
  field: PasteColumnField
  label: string
  before: string
  after: string
}

export type PastePlanItem = {
  lineNumber: number
  code: string
  status: 'update' | 'create' | 'unchanged' | 'error'
  rowIndex: number | null
  nextRow: AttributeRow | null
  changes: PasteFieldChange[]
  message?: string
}

export type PastePlanResult = {
  columns: PasteColumnField[]
  hasHeader: boolean
  items: PastePlanItem[]
  counts: { update: number; create: number; unchanged: number; error: number }
}

function matchHeaderCell(raw: string): PasteColumnField | null {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '')
  if (!normalized) return null
  for (const spec of FIELD_SPECS) {
    if (spec.aliases.some((alias) => alias.toLowerCase().replace(/\s+/g, '') === normalized)) {
      return spec.field
    }
  }
  return null
}

function splitLinesAndCells(rawText: string): string[][] {
  return rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim().length > 0)
    .map((line) => (line.includes('\t') ? line.split('\t') : line.split(',')).map((c) => c.trim()))
}

function displayCell(value: Cell | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  return String(value)
}

export function buildProductPastePlan(
  rawText: string,
  existingRows: readonly AttributeRow[],
): PastePlanResult {
  const grid = splitLinesAndCells(rawText)
  if (!grid.length) {
    return {
      columns: [...DEFAULT_PASTE_COLUMNS],
      hasHeader: false,
      items: [],
      counts: { update: 0, create: 0, unchanged: 0, error: 0 },
    }
  }

  const headerMatches = grid[0].map(matchHeaderCell)
  const recognizedCount = headerMatches.filter((m): m is PasteColumnField => m !== null).length
  const hasHeader = recognizedCount >= 2 || (recognizedCount === 1 && headerMatches[0] === 'code')

  const columns: PasteColumnField[] = hasHeader
    ? headerMatches.map((m, idx) => m ?? DEFAULT_PASTE_COLUMNS[idx] ?? 'notes')
    : grid[0].map((_, idx) => DEFAULT_PASTE_COLUMNS[idx] ?? 'notes')

  const dataRows = hasHeader ? grid.slice(1) : grid
  const codeColIdx = columns.indexOf('code')

  // Build existing lookup by normalized product code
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

  const seenCodes = new Set<string>()
  const items: PastePlanItem[] = []
  const counts = { update: 0, create: 0, unchanged: 0, error: 0 }

  dataRows.forEach((cells, offset) => {
    const lineNumber = hasHeader ? offset + 2 : offset + 1
    const rawCode = codeColIdx >= 0 ? (cells[codeColIdx] ?? '').trim().toUpperCase() : ''

    const fail = (message: string): PastePlanItem => {
      counts.error++
      return {
        lineNumber,
        code: rawCode || '—',
        status: 'error',
        rowIndex: null,
        nextRow: null,
        changes: [],
        message,
      }
    }

    if (codeColIdx < 0) {
      items.push(fail('未识别到「产品代码」列，请在表头包含「产品代码」。'))
      return
    }
    if (!rawCode) {
      items.push(fail('缺少产品代码。'))
      return
    }
    if (seenCodes.has(rawCode)) {
      items.push(fail(`粘贴内容中产品代码 ${rawCode} 重复，请保留一行。`))
      return
    }
    seenCodes.add(rawCode)

    const matchedList = existingByCode.get(rawCode) ?? []
    if (matchedList.length > 1) {
      items.push(
        fail(`产品代码 ${rawCode} 在清单中存在 ${matchedList.length} 条多变体行，请打开详情单独编辑。`),
      )
      return
    }

    const existing = matchedList[0] ?? null
    const baseRow: AttributeRow = existing
      ? Array.from({ length: productAttributeColumns }, (_, idx) => existing.row[idx] ?? null)
      : Array.from({ length: productAttributeColumns }, () => null)
    baseRow[2] = rawCode

    const changes: PasteFieldChange[] = []
    const errors: string[] = []

    columns.forEach((field, colPos) => {
      if (field === 'code') return
      const rawVal = cells[colPos]
      if (rawVal === undefined || rawVal === '') return // Blank cell preserves existing value

      const spec = FIELD_BY_ID.get(field)
      if (!spec) return
      const prevVal = baseRow[spec.index]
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
        baseRow[spec.index] = nextVal
        changes.push({
          field,
          label: spec.label,
          before: displayCell(prevVal),
          after: displayCell(nextVal),
        })
      }
    })

    if (errors.length) {
      items.push(fail(errors.join('；')))
      return
    }

    if (!existing) {
      counts.create++
      items.push({
        lineNumber,
        code: rawCode,
        status: 'create',
        rowIndex: null,
        nextRow: baseRow,
        changes,
      })
      return
    }

    if (changes.length === 0) {
      counts.unchanged++
      items.push({
        lineNumber,
        code: rawCode,
        status: 'unchanged',
        rowIndex: existing.index,
        nextRow: baseRow,
        changes: [],
      })
      return
    }

    counts.update++
    items.push({
      lineNumber,
      code: rawCode,
      status: 'update',
      rowIndex: existing.index,
      nextRow: baseRow,
      changes,
    })
  })

  return { columns, hasHeader, items, counts }
}

export function serializeProductRowsToTsv(rows: readonly AttributeRow[]): string {
  const header = DEFAULT_PASTE_COLUMNS.map((f) => FIELD_BY_ID.get(f)!.label).join('\t')
  const body = rows.map((raw) => {
    const detail = splitLegacyProductMeasurements(raw)
    return DEFAULT_PASTE_COLUMNS.map((f) => {
      const idx = FIELD_BY_ID.get(f)!.index
      const val = detail[idx]
      return val == null ? '' : String(val).replace(/[\t\r\n]+/g, ' ')
    }).join('\t')
  })
  return [header, ...body].join('\n')
}
