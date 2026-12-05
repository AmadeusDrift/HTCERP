import { PublicError } from '../contracts/errors'
import type { AttributeRow, Cell } from '../order-sorting/rules'
import { setProductAttribute, splitLegacyProductMeasurements } from './measurements'

// Confirmed C-group aliases share manufacturing attributes. Codes, sample SKUs,
// prices, packaging and notes can differ on the original rows.
const aliases: Record<string, string[]> = {
  'HUC.DKH': ['HUC.DKH-JIT-2020'],
  'HUC.FXJP-HEI': ['HUCFXJP-HEI'],
  'HUC.FXJP-YIN': ['HUCFXJP-YIN'],
  'HUC.YXJP-YIN': ['HUCYXJP-YIN'],
  'HUC.SLNKFBH-1624': ['HUC.SLNKH-1624', 'UC.SLNKH-1624'],
  'HUC.WKH': ['HUCWKH'],
  'HUC.TX-BLACK': ['HUBTX-BLACK'],
  'HUC.TCGJ': ['HUCTCGJ'],
  'HUC.YXYKL': ['HUCYXYKL'],
}
const fields = [0, 1, 4, 5, 6, 11, 12, 13, 14, 15, 16]
const codeOf = (row: AttributeRow) =>
  String(row[2] ?? '')
    .trim()
    .toUpperCase()

export function syncProductAliases(rows: AttributeRow[], previous: AttributeRow[]) {
  const byCode = new Map<string, AttributeRow[]>()
  for (const row of rows) {
    const code = codeOf(row)
    const records = byCode.get(code) ?? []
    records.push(row)
    byCode.set(code, records)
  }
  const before = new Map(previous.map((row) => [codeOf(row), splitLegacyProductMeasurements(row)]))
  for (const [primary, others] of Object.entries(aliases)) {
    const family = [primary, ...others].map((code) => byCode.get(code) ?? [])
    // Exact-SKU variants within one code have their own specifications.
    if (family.some((records) => records.length > 1)) continue
    const records = family.flat()
    if (records.length < 2) continue
    for (const field of fields) {
      const changed = new Set<Cell>()
      for (const row of records) {
        const old = before.get(codeOf(row))
        const value = row[field] ?? null
        if (old ? (old[field] ?? null) !== value : value !== null) changed.add(value)
      }
      if (changed.size > 1)
        throw new PublicError(
          'INVALID_INPUT',
          `${primary} 主码和别名在同一个字段有不同修改，请核对。`,
          400,
        )
      if (changed.size === 1) {
        const [value] = changed
        for (const row of records)
          if ((row[field] ?? null) !== value) setProductAttribute(row, field, value)
      }
    }
  }
}
