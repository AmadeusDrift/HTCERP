import type { ReportPart, SourceRow } from './source'
import { skuShard } from './source-pages'

export type CatalogItem = SourceRow & {
  inventoryChunk?: number
  listingsChunk?: number
  orderPage?: number
}
export type CatalogInput =
  | { kind: ReportPart | 'orders'; key: string; index: number }
  | { kind: 'sorted'; key: string; count: number }

// SQLite BINARY compares UTF-8 bytes. Code-point order also works for non-BMP SKUs.
export function compareSku(a: string, b: string) {
  if (a === b) return 0
  for (let i = 0; i < Math.min(a.length, b.length); ) {
    const x = a.codePointAt(i)!,
      y = b.codePointAt(i)!
    if (x !== y) return x - y
    i += x > 65535 ? 2 : 1
  }
  return a.length - b.length
}

export async function readItems(bucket: R2Bucket, key: string) {
  const obj = await bucket.get(key)
  if (!obj) throw Error('SOURCE_CHUNK_MISSING')
  return obj.json<CatalogItem[]>()
}

export async function archiveOrderInputs(
  bucket: R2Bucket,
  prefix: string,
  page: number,
  skus: string[],
) {
  const shards = new Map<number, CatalogItem[]>()
  for (const sku of new Set(skus)) {
    const shard = skuShard(sku)
    if (!shards.has(shard)) shards.set(shard, [])
    shards.get(shard)!.push({ sku, orderPage: page })
  }
  const parts: { shard: number; key: string }[] = []
  for (const [shard, items] of shards)
    for (let i = 0; i < items.length; i += 500) {
      const key = prefix + '/' + page + '-' + shard + '-' + i
      await bucket.put(key, JSON.stringify(items.slice(i, i + 500)))
      parts.push({ shard, key })
    }
  return parts
}

async function* rows(bucket: R2Bucket, input: CatalogInput) {
  if (input.kind === 'sorted') {
    for (let i = 0; i < input.count; i++) yield* await readItems(bucket, input.key + '/' + i)
  } else {
    const items = await readItems(bucket, input.key)
    for (const item of items.sort((a, b) => compareSku(a.sku, b.sku))) {
      if (input.kind === 'inventory') item.inventoryChunk = input.index
      if (input.kind === 'listings') item.listingsChunk = input.index
      yield item
    }
  }
}

// External merge sort bounds memory even when a seller's SKUs all land in one shard.
// Every input report row occurs exactly once. Repeated order evidence is valid.
export async function* mergeItems(bucket: R2Bucket, inputs: CatalogInput[]) {
  const streams = inputs.map((input) => rows(bucket, input))
  const heads = await Promise.all(streams.map((stream) => stream.next()))
  while (heads.some((head) => !head.done)) {
    let sku: string | undefined
    for (const h of heads)
      if (!h.done && (sku === undefined || compareSku(h.value.sku, sku) < 0)) sku = h.value.sku
    let item: CatalogItem = { sku: sku! }
    for (let i = 0; i < heads.length; i++) {
      let h = heads[i]
      while (!h.done && h.value.sku === sku) {
        const row = h.value
        if (
          (row.inventoryChunk !== undefined && item.inventoryChunk !== undefined) ||
          (row.listingsChunk !== undefined && item.listingsChunk !== undefined)
        )
          throw Error('SOURCE_REPORT_COUNT_MISMATCH')
        const orderPage = Math.max(row.orderPage ?? -1, item.orderPage ?? -1)
        item = { ...item, ...row }
        if (orderPage >= 0) item.orderPage = orderPage
        heads[i] = h = await streams[i].next()
      }
    }
    yield item
  }
}

export async function mergeCatalogInputs(bucket: R2Bucket, inputs: CatalogInput[], prefix: string) {
  let batch: CatalogItem[] = [],
    count = 0,
    chars = 0
  const flush = async () => {
    await bucket.put(prefix + '/' + count++, JSON.stringify(batch))
    batch = []
    chars = 0
  }
  for await (const item of mergeItems(bucket, inputs)) {
    batch.push(item)
    chars += JSON.stringify(item).length
    if (batch.length >= 500 || chars >= 128 * 1024) await flush()
  }
  if (batch.length) await flush()
  return { key: prefix, count }
}
