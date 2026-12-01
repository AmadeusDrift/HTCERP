import type { Bindings } from '../../apps/api/src/bindings'
import { archiveReportStream, sourceConnection } from '../inventory-sync/source'
import { u2InventorySeller } from '../inventory-sync/stock-cache'

export const lowCostStore = 'Low-Cost Store'

export const inventoryColumns =
  'sku fnsku asin product-name condition your-price mfn-listing-exists mfn-fulfillable-quantity afn-listing-exists afn-warehouse-quantity afn-fulfillable-quantity afn-unsellable-quantity afn-reserved-quantity afn-total-quantity per-unit-volume afn-inbound-working-quantity afn-inbound-shipped-quantity afn-inbound-receiving-quantity afn-researching-quantity afn-reserved-future-supply afn-future-supply-buyable afn-fc-transfer-quantity afn-onhand-buyable-quantity store'.split(
    ' ',
  )

export function csvRow(fields: (string | number | null)[]) {
  return (
    fields
      .map((field) => {
        const text = String(field ?? '')
        const safe =
          typeof field === 'string' && /^[\s]*[=+@-]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)
            ? "'" + text
            : text
        return '"' + safe.replaceAll('"', '""') + '"'
      })
      .join(',') + '\r\n'
  )
}

export function inventoryCsv(body: ReadableStream<Uint8Array>, store?: typeof lowCostStore) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const encoder = new TextEncoder()
  let rest = '',
    index: number[] | undefined,
    width = 0,
    storeColumn = -1
  function convert(line: string) {
    if (!line) return ''
    const fields = line.replace(/\r$/, '').split('\t')
    if (!index) {
      index = inventoryColumns.map((name) => fields.indexOf(name))
      if (index.includes(-1) || new Set(fields).size !== fields.length)
        throw Error('库存源报告表头与模板不符')
      width = fields.length
      storeColumn = fields.indexOf('store')
      return '\ufeff' + csvRow(inventoryColumns)
    }
    if (fields.length !== width) throw Error('库存源报告行不完整')
    if (store && fields[storeColumn] !== store) return ''
    return csvRow(index.map((i) => fields[i]))
  }
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, output) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
        rest = lines.pop()!
        if (rest.length > 1048576) throw Error('库存源报告行过长')
        if (lines.length) output.enqueue(encoder.encode(lines.map(convert).join('')))
      },
      flush(output) {
        const last = convert(rest + decoder.decode())
        if (!index) throw Error('库存源报告为空')
        if (last) output.enqueue(encoder.encode(last))
      },
    }),
  )
}

export async function inventoryGenerations(env: Pick<Bindings, 'DB'>, seller: string, revision: string) {
  return (
    await env.DB.prepare(`SELECT id,inventory_source_at,started_at FROM inventory_source_runs
    WHERE seller=? AND connection_revision=? AND inventory_status='COMPLETE'
    ORDER BY started_at DESC LIMIT 10`)
      .bind(seller, revision)
      .all<{ id: string; inventory_source_at: string | null; started_at: number }>()
  ).results
}

export const inventoryFile = (id: string) => 'inventory-source/' + id + '/inventory/operations.csv'
export const rawInventoryFile = (id: string) => 'inventory-source/' + id + '/inventory/raw.tsv'
export const lowCostInventoryFile = (key: string) => key.replace(/\.csv$/, '-low-cost.csv')

export async function cacheInventoryCsv(
  bucket: R2Bucket,
  rawKey: string,
  csvKey: string,
  store?: typeof lowCostStore,
) {
  if (await bucket.head(csvKey)) return
  const raw = await bucket.get(rawKey)
  if (!raw) throw Error('库存报告归档缺失')
  await archiveReportStream(
    bucket,
    csvKey,
    inventoryCsv(raw.body, store),
    'utf-8',
    'text/csv; charset=utf-8',
  )
}

export async function prepareCachedInventory(env: Pick<Bindings, 'DB' | 'ARCHIVE' | 'CONNECTIONS_KEY'>) {
  const { identity } = await sourceConnection(env)
  const [latest] = await inventoryGenerations(env, identity.seller, identity.revision)
  if (!latest) return
  const key = inventoryFile(latest.id)
  const store = identity.seller === u2InventorySeller ? lowCostStore : undefined
  await cacheInventoryCsv(
    env.ARCHIVE,
    rawInventoryFile(latest.id),
    store ? lowCostInventoryFile(key) : key,
    store,
  )
}
