import { type AttributeRow, matchAttribute } from '../order-sorting/rules'
import { readSalesProductIdentities } from './sales-identities'
import { individualSalesOperator } from './team-prefixes'

type StoredProductRecords = {
  revision: number
  rows_json: string
  attribute_key: string
  template_key: string
  updated_at: number
}

// Keep readers on the same revision of the ERP product records.
export async function readProductRecords(db: D1Database) {
  return db
    .prepare(`
    SELECT revision, rows_json, attribute_key, template_key, updated_at
    FROM order_sorting_config WHERE singleton=1
  `)
    .first<StoredProductRecords>()
}

export function productAttributeRows(records: StoredProductRecords | null): AttributeRow[] {
  return records ? (JSON.parse(records.rows_json) as AttributeRow[]) : []
}

export async function readProductSalesAttributes(db: D1Database, skus: Iterable<string>) {
  const rows = productAttributeRows(await readProductRecords(db))
  const records = new Map<string, { code: string; name: string; operator: string }>()
  for (const sku of new Set(skus)) {
    try {
      const row = matchAttribute(sku, rows)
      if (!row) continue
      const code = String(row[2]).trim()
      const name = typeof row[4] === 'string' ? row[4].trim() : ''
      const owner = typeof row[1] === 'string' ? row[1].trim() : ''
      const operator = individualSalesOperator(owner) ?? ''
      records.set(sku, { code, name, operator })
    } catch {
      // A conflicted product record has no reliable name for a sales snapshot.
    }
  }
  return records
}

export async function readProductNames(db: D1Database, seller: string, skus: readonly string[]) {
  const records = await readProductSalesAttributes(db, skus)
  const identities = await readSalesProductIdentities(db, seller, skus, records)
  return new Map([...identities].map(([sku, { name }]) => [sku, name]))
}
