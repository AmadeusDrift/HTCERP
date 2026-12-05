import { pdfHash } from '../product-labels/cache'
import { type FileEnvironment, fileKey } from './cache'
import {
  type ImageScope,
  imageDimensions,
  type OriginalImageLink,
  type ProductImage,
  type ProductImages,
} from './service'

type CacheRow = {
  cache_key: string
  object_key: string
  content_sha256: string | null
  metadata_json: string | null
}

const metadataBatchSize = 500
const parallelReads = 5
const maxOriginalBytes = 8 * 1024 * 1024

async function cachedImage(
  env: FileEnvironment,
  row: CacheRow,
  sku: string,
): Promise<ProductImage | null> {
  if (!row.object_key.startsWith(row.cache_key + '/') || !row.content_sha256 || !row.metadata_json)
    return null
  let metadata: { asin?: unknown; url?: unknown; sku?: unknown }
  try {
    metadata = JSON.parse(row.metadata_json)
    if (!metadata || typeof metadata !== 'object') return null
  } catch {
    return null
  }
  const { asin, sku: savedSku, url } = metadata
  if (
    savedSku !== sku ||
    typeof asin !== 'string' ||
    !/^[A-Z0-9]{10}$/.test(asin) ||
    typeof url !== 'string'
  )
    return null
  const object = await env.ARCHIVE.get(row.object_key)
  if (!object || object.size > maxOriginalBytes) return null
  const bytes = new Uint8Array(await object.arrayBuffer())
  if (bytes.byteLength > maxOriginalBytes || (await pdfHash(bytes)) !== row.content_sha256) return null
  try {
    return { bytes, ...imageDimensions(bytes), asin, url }
  } catch {
    return null
  }
}

export async function readOriginalProductImages(
  env: FileEnvironment,
  fallback: Pick<ProductImages, 'get'>,
  scope: ImageScope,
  skus: readonly string[],
  onImage: (sku: string, image: ProductImage) => void,
  lookupBatch?: (scope: ImageScope, skus: string[]) => Promise<Map<string, OriginalImageLink>>,
): Promise<void> {
  const unique = [...new Set(skus)]
  const searchable =
    scope.marketplaceId === 'ATVPDKIKX0DER' ? unique.filter((sku) => sku && sku.length <= 512) : []
  const keys = new Map<string, string>()
  const rows = new Map<string, CacheRow>()
  for (let start = 0; start < searchable.length; start += metadataBatchSize) {
    const part = await Promise.all(
      searchable
        .slice(start, start + metadataBatchSize)
        .map(
          async (sku) =>
            [sku, await fileKey('original', [scope.sellerAccountId, scope.marketplaceId, sku])] as const,
        ),
    )
    for (const [sku, key] of part) keys.set(sku, key)
    const result = await env.DB.prepare(
      `SELECT cache_key,object_key,content_sha256,metadata_json FROM product_image_cache
       WHERE cache_key IN (SELECT value FROM json_each(?)) AND object_key IS NOT NULL`,
    )
      .bind(JSON.stringify(part.map(([, key]) => key)))
      .all<CacheRow>()
    for (const row of result.results) rows.set(row.cache_key, row)
  }

  let cursor = 0
  let failure: { cause: unknown } | undefined
  const uncached = new Set<string>()
  const readNext = async () => {
    while (!failure && cursor < unique.length) {
      const sku = unique[cursor++]
      try {
        const key = keys.get(sku)
        const row = key ? rows.get(key) : undefined
        // Allow the normal reader to retry a transient R2 error without clearing a valid row.
        const hit = row ? await cachedImage(env, row, sku).catch(() => undefined) : undefined
        if (failure) return
        if (row && hit === null) {
          await env.DB.prepare(
            `UPDATE product_image_cache SET object_key=NULL,content_sha256=NULL,metadata_json=NULL
             WHERE cache_key=? AND object_key=? AND content_sha256 IS ? AND metadata_json IS ?`,
          )
            .bind(row.cache_key, row.object_key, row.content_sha256, row.metadata_json)
            .run()
        }
        if (failure) return
        if (!hit && lookupBatch) {
          uncached.add(sku)
          continue
        }
        const image = hit ?? (await fallback.get(scope, sku))
        if (!failure) onImage(sku, image)
      } catch (cause) {
        failure ??= { cause }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallelReads, unique.length) }, readNext))
  if (failure) throw failure.cause
  if (!lookupBatch || !uncached.size) return

  const missing = unique.filter((sku) => uncached.has(sku))
  let downloadFailure: { cause: unknown } | undefined
  for (let start = 0; start < missing.length; start += 20) {
    const batch = missing.slice(start, start + 20)
    const links = await lookupBatch(scope, batch)
    let index = 0
    const output: { failure?: { cause: unknown } } = {}
    const downloadNext = async () => {
      while (!output.failure && index < batch.length) {
        const sku = batch[index++]
        let image: ProductImage
        try {
          image = await fallback.get(scope, sku, links.get(sku))
        } catch (cause) {
          downloadFailure ??= { cause }
          continue
        }
        if (output.failure) return
        try {
          onImage(sku, image)
        } catch (cause) {
          output.failure ??= { cause }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(parallelReads, batch.length) }, downloadNext))
    if (output.failure) throw output.failure.cause
  }
  if (downloadFailure) throw downloadFailure.cause
}
