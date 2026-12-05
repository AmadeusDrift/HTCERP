import { AmazonUS } from '../amazon/adapter'
import { amazonRetrySeconds } from '../amazon/request-pacing'
import { type ConnectionBindings, providerCredentials } from '../connections/credentials'
import { PublicError } from '../contracts/errors'
import { type CachedFile, type FileEnvironment, fileKey, PrivateFileCache } from './cache'

export type ImageScope = { sellerAccountId: string; marketplaceId: string }
export type ProductImage = {
  bytes: Uint8Array
  extension: 'jpeg' | 'png'
  width: number
  height: number
  asin: string
  url: string
}
export type ImageEnvironment = ConnectionBindings & FileEnvironment
type Source = Pick<AmazonUS, 'productMainImage'> & Partial<Pick<AmazonUS, 'productMainImages'>>
export type OriginalImageLink = { asin: string; url: string }
const invalid = () =>
  new PublicError('PRODUCT_IMAGE_UNAVAILABLE', '主图缺失或图片文件无法读取，请重试取图。', 502)
export const productImageMaxBytes = 8 * 1024 * 1024

export function productImageUrl(raw: string) {
  const url = new URL(raw)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(media-amazon\.com|ssl-images-amazon\.com|images-amazon\.com|images\.amazon\.com)$/i.test(
      url.hostname,
    )
  )
    throw invalid()
  return url
}

export function imageDimensions(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0,
    height = 0,
    extension: 'jpeg' | 'png' = 'jpeg'
  if (bytes.length >= 24 && bytes.slice(0, 8).join() === '137,80,78,71,13,10,26,10') {
    extension = 'png'
    width = view.getUint32(16)
    height = view.getUint32(20)
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    let i = 2
    while (i + 4 <= bytes.length) {
      if (bytes[i] !== 255) throw invalid()
      while (bytes[i] === 255) i++
      const marker = bytes[i++]
      if (marker === 0xda || marker === 0xd9) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      const length = view.getUint16(i)
      if (length < 2 || i + length > bytes.length) throw invalid()
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)
      ) {
        if (length < 8) throw invalid()
        height = view.getUint16(i + 3)
        width = view.getUint16(i + 5)
        break
      }
      i += length
    }
  }
  if (!width || !height || width * height > 40_000_000) throw invalid()
  return { extension, width, height }
}
export class ProductImages {
  private sourcePromise?: Promise<Source>

  constructor(
    private readonly env: ImageEnvironment,
    private source?: Source,
    private readonly send: typeof fetch = (input, init) => fetch(input, init),
    private readonly pacingWaitMs?: number,
  ) {}
  private async imageSource() {
    if (this.source) return this.source
    if (!this.sourcePromise) {
      this.sourcePromise = providerCredentials(this.env, 'amazon').then(
        ({ credentials }) =>
          new AmazonUS(credentials, this.send, this.env.DB, undefined, this.pacingWaitMs),
      )
    }
    this.source = await this.sourcePromise
    return this.source
  }

  async lookupOriginals(scope: ImageScope, skus: readonly string[]) {
    if (scope.marketplaceId !== 'ATVPDKIKX0DER') throw invalid()
    const source = await this.imageSource()
    return (
      (await source.productMainImages?.(scope.sellerAccountId, skus)) ??
      new Map<string, OriginalImageLink>()
    )
  }

  async get(scope: ImageScope, sku: string, resolved?: OriginalImageLink): Promise<ProductImage> {
    if (scope.marketplaceId !== 'ATVPDKIKX0DER' || !sku || sku.length > 512) throw invalid()
    const key = await fileKey('original', [scope.sellerAccountId, scope.marketplaceId, sku])
    const file = await new PrivateFileCache(this.env).getOrCreate(key, async () => {
      const result =
        resolved ?? (await (await this.imageSource()).productMainImage(scope.sellerAccountId, sku))
      return this.fetchImage(result, sku)
    })
    return this.product(file)
  }

  async getByAsin(
    scope: ImageScope,
    asin: string,
    source: Pick<AmazonUS, 'mainImageByAsin'>,
  ): Promise<ProductImage> {
    if (scope.marketplaceId !== 'ATVPDKIKX0DER' || !/^[A-Z0-9]{10}$/.test(asin)) throw invalid()
    const cache = new PrivateFileCache(this.env)
    const key = await fileKey('original-asin', [scope.sellerAccountId, scope.marketplaceId, asin])
    const exact = await cache.read(key)
    if (exact) return this.product(exact)

    const candidates =
      await this.env.DB.prepare(`SELECT cache_key, json_extract(metadata_json,'$.sku') AS sku
      FROM product_image_cache
      WHERE cache_key>='product-images/v1/original/' AND cache_key<'product-images/v1/original0'
      AND object_key IS NOT NULL AND json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json END,'$.asin')=?
      ORDER BY updated_at DESC,cache_key`)
        .bind(asin)
        .all<{ cache_key: string; sku: string | null }>()
    for (const row of candidates.results) {
      if (
        !row.sku ||
        row.cache_key !==
          (await fileKey('original', [scope.sellerAccountId, scope.marketplaceId, row.sku]))
      )
        continue
      const hit = await cache.read(row.cache_key)
      if (hit?.metadata.asin === asin) return this.product(hit)
    }
    const file = await cache.getOrCreate(key, async () => {
      const url = await source.mainImageByAsin(asin, true)
      if (!url) throw new PublicError('PRODUCT_IMAGE_MISSING', '亚马逊暂未提供该 ASIN 的主图。', 404)
      return this.fetchImage({ asin, url })
    })
    return this.product(file)
  }

  private async fetchImage(result: { asin: string; url: string }, sku?: string) {
    const url = productImageUrl(result.url)
    const temporary = (retryAfter?: number) =>
      new PublicError(
        'PRODUCT_IMAGE_CDN_TEMPORARY',
        'Amazon 主图暂时下载失败。',
        503,
        'amazon',
        true,
        retryAfter,
      )
    const response = await this.send(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {
      throw temporary()
    })
    if (response.status === 429 || response.status >= 500)
      throw temporary(amazonRetrySeconds(response.headers, 1))
    if (
      !response.ok ||
      !response.body ||
      Number(response.headers.get('content-length')) > productImageMaxBytes
    )
      throw invalid()
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > productImageMaxBytes) throw invalid()
        chunks.push(part.value)
      }
    } catch (e) {
      await reader.cancel().catch(() => undefined)
      if (e instanceof PublicError) throw e
      throw temporary()
    } finally {
      reader.releaseLock()
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    const dimensions = imageDimensions(bytes)
    return {
      bytes,
      metadata: {
        ...dimensions,
        ...result,
        ...(sku ? { sku } : {}),
        type: `image/${dimensions.extension}`,
      },
    }
  }

  private product(file: CachedFile): ProductImage {
    const { asin, url } = file.metadata
    if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin) || typeof url !== 'string')
      throw invalid()
    return {
      bytes: file.bytes,
      ...imageDimensions(file.bytes),
      asin,
      url,
    }
  }
}
