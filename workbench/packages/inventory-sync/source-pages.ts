import {
  type MergedSourceRow,
  parseReport,
  type ReportPart,
  type SourceRow,
  type SourceStore,
  sourceReportCoverage,
} from './source'

// Inventory and listings can have completely different sort orders. The same SKU always
// goes to the same shard. Archive pages retain their own independently addressable index.
const shardCount = 64
const pageRows = 500
const maxBufferedChars = 4 * 1024 * 1024
const maxJoinedChars = 2 * 1024 * 1024
const maxJoinedPages = 48

export function skuShard(sku: string) {
  let hash = 2166136261
  for (let i = 0; i < sku.length; i++) hash = Math.imul(hash ^ sku.charCodeAt(i), 16777619)
  return (hash >>> 0) % shardCount
}

type Shard = { pages: number[]; chars: number }
export async function archiveSourcePages(
  bucket: R2Bucket,
  key: string,
  kind: ReportPart,
  reportId: string,
  documentId: string,
  join: boolean,
) {
  const object = await bucket.get(key + '/raw.tsv')
  if (!object) throw new Error('SOURCE_ARCHIVE_MISSING')
  const coverage = sourceReportCoverage()
  coverage.sourceCharset = object.customMetadata?.sourceCharset
  const buffers = Array.from({ length: join ? shardCount : 1 }, () => ({
    lines: [] as string[],
    chars: 0,
  }))
  const shards: Shard[] = buffers.map(() => ({ pages: [], chars: 0 }))
  let chunks = 0,
    rows = 0,
    buffered = 0
  const save = async (index: number) => {
    const buffer = buffers[index]
    const json = '[' + buffer.lines.join(',') + ']'
    await bucket.put(`${key}/chunk-${chunks}.json`, json)
    shards[index].pages.push(chunks++)
    shards[index].chars += json.length
    buffered -= buffer.chars
    buffer.lines = []
    buffer.chars = 0
  }
  for await (const row of parseReport(object.body, kind, coverage)) {
    if (++rows > 800_000) throw new Error('SOURCE_REPORT_SIZE_LIMIT')
    const index = join ? skuShard(row.sku) : 0
    const buffer = buffers[index],
      line = JSON.stringify(row)
    buffer.lines.push(line)
    buffer.chars += line.length + 1
    buffered += line.length + 1
    if (buffer.lines.length === pageRows || (join && buffer.chars >= 128 * 1024)) await save(index)
    if (join && buffered > maxBufferedChars) {
      let largest = 0
      for (let i = 1; i < buffers.length; i++) if (buffers[i].chars > buffers[largest].chars) largest = i
      await save(largest)
    }
  }
  for (let i = 0; i < buffers.length; i++) if (buffers[i].lines.length) await save(i)
  const manifest = { chunks, rows, reportId, documentId, coverage, ...(join ? { shards } : {}) }
  await bucket.put(key + '/manifest.json', JSON.stringify(manifest))
  return manifest
}

export type ArchivedSourcePart = {
  kind: ReportPart
  key: string
  sourceAt: string | null
  manifest: Awaited<ReturnType<typeof archiveSourcePages>>
}
type SourcePage = { kind: ReportPart; key: string; index: number }

async function readPage(bucket: R2Bucket, page: SourcePage) {
  const object = await bucket.get(`${page.key}/chunk-${page.index}.json`)
  if (!object) throw new Error('SOURCE_CHUNK_MISSING')
  return object.json<SourceRow[]>()
}

export function sourceShardPlans(parts: ArchivedSourcePart[]) {
  return Array.from({ length: shardCount }, (_, index) => {
    const pages: SourcePage[] = []
    let chars = 0
    for (const { kind, key, manifest } of parts) {
      const shard = manifest.shards?.[index]
      if (!shard) throw new Error('SOURCE_CHUNK_MISSING')
      chars += shard.chars
      for (const number of shard.pages) pages.push({ kind, key, index: number })
    }
    // Highly skewed input still fits the previous streaming path and its per-report count checks.
    return { index, pages, join: chars <= maxJoinedChars && pages.length <= maxJoinedPages }
  })
}

export async function stageSourcePage(
  bucket: R2Bucket,
  store: SourceStore,
  id: string,
  page: SourcePage,
) {
  await store.stage(id, page.kind, await readPage(bucket, page), page.index)
}

export async function stageSourceShard(
  bucket: R2Bucket,
  store: SourceStore,
  id: string,
  pages: SourcePage[],
) {
  const bySku = new Map<string, MergedSourceRow>()
  for (const page of pages) {
    const col = page.kind === 'inventory' ? 'inventoryChunk' : 'listingsChunk'
    for (const row of await readPage(bucket, page)) {
      const existing = bySku.get(row.sku)
      if (existing?.[col] !== undefined) throw new Error('SOURCE_REPORT_COUNT_MISMATCH')
      bySku.set(row.sku, { ...existing, ...row, [col]: page.index })
    }
  }
  let batch: MergedSourceRow[] = []
  for (const row of bySku.values()) {
    batch.push(row)
    if (batch.length === pageRows) {
      await store.stageMerged(id, batch)
      batch = []
    }
  }
  if (batch.length) await store.stageMerged(id, batch)
}
