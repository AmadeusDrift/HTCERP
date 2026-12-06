import type { AttributeRow, Cell } from '../order-sorting/rules'

export const productMeasurements = [
  { index: 13, label: '厚度' },
  { index: 14, label: '长' },
  { index: 15, label: '宽' },
  { index: 16, label: '高' },
] as const
export const productWeightColumn = 18
export const productWeightHeader = '重量（g）'
export const productAttributeColumns = productWeightColumn + 1

const unit = /(?:mm|cm|毫米|厘米)$/i
const numberWithUnit = /^(\d+(?:\.\d+)?|\.\d+)\s*(mm|cm|毫米|厘米)?$/i
const weightWithUnit = /^(\d+(?:\.\d+)?|\.\d+)\s*(g|kg|克|千克|公斤)?$/i

export function weightGrams(value: Cell | undefined): number | null | undefined {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) return null
  const match = weightWithUnit.exec(text)
  if (!match) return undefined
  const grams = Number(match[1]) * (/^(?:kg|千克|公斤)$/i.test(match[2] ?? 'g') ? 1000 : 1)
  return grams > 0 && Number.isFinite(grams) ? Number(grams.toPrecision(12)) : undefined
}

export function measurementMm(value: Cell | undefined, defaultUnit = 'mm'): number | null | undefined {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) return null
  const match = numberWithUnit.exec(text)
  if (!match) return undefined
  const mm = Number(match[1]) * (/^(?:cm|厘米)$/i.test(match[2] ?? defaultUnit) ? 10 : 1)
  return mm > 0 && Number.isFinite(mm) ? Number(mm.toPrecision(12)) : undefined
}

export function setProductAttribute(row: AttributeRow, index: number, value: Cell) {
  while (row.length <= index) row.push(null)
  row[index] = value
}

export function splitLegacyProductMeasurements(
  source: AttributeRow,
  supplied: (index: number) => boolean = (index) => index < source.length,
): AttributeRow {
  const row = [...source]
  const material = typeof row[6] === 'string' ? row[6].trim() : ''
  if (!supplied(13) && material) {
    // Only split quantities with an explicit unit and a clear boundary.
    const suffix =
      /^(?:(.+?)[\s/／]+)?((?:0|[1-9]\d*)(?:\.\d+)?\s*(?:mm|cm|毫米|厘米))(?:\s*厚(?:度)?)?$/i.exec(
        material,
      )
    if (suffix) {
      const value = measurementMm(suffix[2])
      if (value != null) {
        row[6] = suffix[1] ?? null
        setProductAttribute(row, 13, value)
      }
    }
  }
  if (![14, 15, 16].some(supplied) && typeof row[5] === 'string') {
    const parts = row[5].trim().split(/\s*[×x*＊]\s*/i)
    const sharedUnit = unit.exec(parts.at(-1) ?? '')?.[0]
    if (sharedUnit && (parts.length === 2 || parts.length === 3)) {
      const sizes = parts.map((part) => measurementMm(part, sharedUnit))
      if (sizes.every((size): size is number => size != null)) {
        row[5] = null
        sizes.forEach((size, index) => {
          setProductAttribute(row, 14 + index, size)
        })
      }
    }
  }
  return row
}

export function productOrderAttributes(row: AttributeRow | null): Cell[] {
  const fields = Array.from({ length: 7 }, (_, index) => row?.[index + 4] ?? null)
  if (!row) return fields
  const dimensions = productMeasurements.slice(1).map(({ index, label }) => ({
    label,
    value: row[index],
  }))
  const populated = dimensions.filter(({ value }) => typeof value === 'number')
  if (populated.length) {
    const contiguous =
      populated.length >= 2 && populated.every((value, index) => value === dimensions[index])
    const sizes = contiguous
      ? populated.map(({ value }) => Number(value) / 10).join('×') + ' cm'
      : populated.map(({ label, value }) => `${label} ${value} mm`).join('，')
    fields[1] = [fields[1], sizes].filter((value) => value != null && value !== '').join('；')
  }
  if (typeof row[13] === 'number') {
    fields[2] = [fields[2], `${row[13]} mm`].filter((value) => value != null && value !== '').join(' / ')
  }
  return fields
}
