import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { marketplace } from '../weekly-feedback/model'
import { resolveInheritedU2Seller } from '../weekly-feedback/owner-rules'

const SKU_LINK_BATCH_SIZE = 500
const SKU_LINK_MAX_CONCURRENCY = 4
const SKU_LINK_FULL_SCAN_LIMIT = 2000

export type SalesProductIdentity = { code: string; name: string }
export const isErpSalesProductCode = (code: string) => code.startsWith('ERP:')
export const erpSalesProductCode = (name: string) => `ERP:${name}`
export const explicitSalesProductCode = (identity?: SalesProductIdentity) =>
  identity && !isErpSalesProductCode(identity.code) ? identity.code : undefined
export type ProductSkuIdentity = SalesProductIdentity & {
  revision: number
  skus: string[]
  prefixes: string[]
}
type ProductLink = SalesProductIdentity & { kind: 'sku' | 'prefix'; pattern: string }
const normalize = (sku: string) => sku.trim().toUpperCase()

/**
 * Indexes entries by uppercase product code so `isSkuInProductCode(uppercaseSku, code)`
 * resolves the longest matching code in O(dashes) Map lookups instead of O(M) linear scans.
 */
export function buildProductCodeMatcher<T>(
  entries: readonly T[],
  getCode: (entry: T) => string,
): (uppercaseSku: string) => T | undefined {
  const byCode = new Map<string, T>()
  for (const entry of entries) {
    const code = getCode(entry).trim().toUpperCase()
    if (!byCode.has(code)) byCode.set(code, entry)
  }
  if (byCode.size === 0) return () => undefined
  return (uppercaseSku: string) => {
    const exact = byCode.get(uppercaseSku)
    if (exact !== undefined) return exact
    let pos = uppercaseSku.lastIndexOf('-')
    while (pos >= 0) {
      const dashHit = byCode.get(uppercaseSku.slice(0, pos))
      if (dashHit !== undefined) return dashHit
      if (
        pos >= 3 &&
        uppercaseSku.charCodeAt(pos - 3) === 46 &&
        uppercaseSku.charCodeAt(pos - 2) === 74 &&
        uppercaseSku.charCodeAt(pos - 1) === 65
      ) {
        const jaHit = byCode.get(uppercaseSku.slice(0, pos - 3))
        if (jaHit !== undefined) return jaHit
      }
      pos = pos > 0 ? uppercaseSku.lastIndexOf('-', pos - 1) : -1
    }
    return undefined
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await worker(items[index])
    }
  }
  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, runWorker))
  return results
}
const hasAsciiControl = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
const skuSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !hasAsciiControl(value))
  .transform(normalize)
const identitySchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[A-Z0-9][A-Z0-9._-]*$/i)
      .transform(normalize),
    name: z.string().trim().min(1).max(100),
    revision: z.number().int().nonnegative(),
    skus: z.array(skuSchema).max(2000),
    prefixes: z.array(skuSchema.pipe(z.string().regex(/^[A-Z0-9][A-Z0-9._-]*$/))).max(1000),
  })
  .strict()

export async function listProductSkuIdentities(db: D1Database, seller: string) {
  const { results } = await db
    .prepare(`SELECT p.code,p.name,p.revision,l.match_kind AS kind,l.pattern
    FROM product_sales_products p LEFT JOIN product_sales_sku_links l
      ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
    WHERE p.seller=? AND p.marketplace=? ORDER BY p.code,l.match_kind,l.pattern`)
    .bind(seller, marketplace)
    .all<
      SalesProductIdentity & {
        revision: number
        kind: ProductLink['kind'] | null
        pattern: string | null
      }
    >()
  const entries = new Map<string, ProductSkuIdentity>()
  for (const { code, name, revision, kind, pattern } of results) {
    const entry = entries.get(code) ?? { code, name, revision, skus: [], prefixes: [] }
    if (pattern && kind) (kind === 'sku' ? entry.skus : entry.prefixes).push(pattern)
    entries.set(code, entry)
  }
  return [...entries.values()]
}

export async function saveProductSkuIdentity(db: D1Database, seller: string, input: unknown) {
  const result = identitySchema.safeParse(input)
  if (!result.success)
    throw new PublicError('INVALID_INPUT', '请填写名称、有效产品编码、完整 SKU 或 SKU 前缀。', 400)
  const { code, name, revision, skus, prefixes } = result.data
  if (
    new Set(skus).size !== skus.length ||
    new Set(prefixes).size !== prefixes.length ||
    (!revision && !skus.length && !prefixes.length)
  )
    throw new PublicError('INVALID_INPUT', '请添加至少一条 SKU 关系，并检查是否有重复项。', 400)
  const token = crypto.randomUUID()
  const write = revision
    ? db
        .prepare(`UPDATE product_sales_products SET name=?,revision=revision+1,edit_token=?
        WHERE seller=? AND marketplace=? AND code=? AND revision=? RETURNING revision`)
        .bind(name, token, seller, marketplace, code, revision)
    : db
        .prepare(`INSERT INTO product_sales_products(seller,marketplace,code,name,edit_token)
        VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING revision`)
        .bind(seller, marketplace, code, name, token)
  const guard = 'seller=? AND marketplace=? AND code=? AND edit_token=?'
  const remove = db
    .prepare(`DELETE FROM product_sales_sku_links WHERE seller=? AND marketplace=? AND product_code=?
    AND EXISTS(SELECT 1 FROM product_sales_products WHERE ${guard})`)
    .bind(seller, marketplace, code, seller, marketplace, code, token)
  const links = [...skus.map((sku) => ['sku', sku]), ...prefixes.map((prefix) => ['prefix', prefix])]
  const add = db
    .prepare(`INSERT INTO product_sales_sku_links(seller,marketplace,match_kind,pattern,product_code)
    SELECT ?,?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?)
    WHERE EXISTS(SELECT 1 FROM product_sales_products WHERE ${guard})`)
    .bind(seller, marketplace, code, JSON.stringify(links), seller, marketplace, code, token)
  try {
    const [saved] = await db.batch<{ revision: number }>([write, remove, add])
    if (saved.results.length) return { code, name, skus, prefixes, revision: saved.results[0].revision }
  } catch (error) {
    if (error instanceof Error && /unique constraint.*product_sales_sku_links/i.test(error.message)) {
      throw new PublicError('CONFLICT', '其中一条完整 SKU 或前缀已归属其他产品，请先核对现有关系。', 409)
    }
    throw error
  }
  throw new PublicError('CONFLICT', '产品编码已存在或关系已更新，请重新打开产品再保存。', 409)
}

export async function readSalesProductIdentities(
  db: D1Database,
  seller: string,
  skus: readonly string[],
  attributes: ReadonlyMap<string, SalesProductIdentity> = new Map(),
) {
  if (!skus.length) return new Map<string, SalesProductIdentity>()
  const keys = [...new Set(skus.map(normalize))]

  const loadExactLinks = async (
    targetSeller: string,
    lookupKeys: readonly string[],
  ): Promise<ProductLink[]> => {
    if (!lookupKeys.length) return []
    if (lookupKeys.length <= SKU_LINK_BATCH_SIZE) {
      const { results } = await db
        .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
          FROM product_sales_sku_links l
          JOIN json_each(?3) k ON k.value=l.pattern
          JOIN product_sales_products p
            ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
          WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='sku'`)
        .bind(targetSeller, marketplace, JSON.stringify(lookupKeys))
        .all<ProductLink>()
      return results
    }
    // Fast path: when a seller has <= 2,000 exact SKU links, one indexed scan avoids large json_each payloads and multi-batch round-trips.
    const { results: probe } = await db
      .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
        FROM product_sales_sku_links l JOIN product_sales_products p
          ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
        WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='sku'
        LIMIT ?3`)
      .bind(targetSeller, marketplace, SKU_LINK_FULL_SCAN_LIMIT + 1)
      .all<ProductLink>()
    if (probe.length <= SKU_LINK_FULL_SCAN_LIMIT) return probe

    const batches: string[][] = []
    for (let offset = 0; offset < lookupKeys.length; offset += SKU_LINK_BATCH_SIZE) {
      batches.push(lookupKeys.slice(offset, offset + SKU_LINK_BATCH_SIZE))
    }
    const pages = await runWithConcurrency(batches, SKU_LINK_MAX_CONCURRENCY, async (batch) => {
      const { results } = await db
        .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
          FROM product_sales_sku_links l
          JOIN json_each(?3) k ON k.value=l.pattern
          JOIN product_sales_products p
            ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
          WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='sku'`)
        .bind(targetSeller, marketplace, JSON.stringify(batch))
        .all<ProductLink>()
      return results
    })
    return pages.flat()
  }

  const loadLinks = async (targetSeller: string, lookupKeys: readonly string[]) => {
    const [prefixPage, exactRows] = await Promise.all([
      db
        .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
          FROM product_sales_sku_links l JOIN product_sales_products p
            ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
          WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='prefix'
          ORDER BY length(l.pattern) DESC,l.pattern`)
        .bind(targetSeller, marketplace)
        .all<ProductLink>(),
      loadExactLinks(targetSeller, lookupKeys),
    ])
    return { prefixes: prefixPage.results, exactRows }
  }

  const [ownLinks, u2Seller] = await Promise.all([
    loadLinks(seller, keys),
    resolveInheritedU2Seller(db, seller),
  ])
  const inheritedKeys = u2Seller
    ? [
        ...new Set(
          keys.flatMap((key) =>
            key.startsWith('H4') && key.length > 2 ? [key, 'HU' + key.slice(2)] : [key],
          ),
        ),
      ]
    : []
  const inheritedLinks = u2Seller
    ? await loadLinks(u2Seller, inheritedKeys)
    : { prefixes: [] as ProductLink[], exactRows: [] as ProductLink[] }

  const exact = new Map(ownLinks.exactRows.map((link) => [link.pattern, link]))
  const matchPrefix = buildProductCodeMatcher(ownLinks.prefixes, (link) => link.pattern)
  const inheritedExact = new Map(inheritedLinks.exactRows.map((link) => [link.pattern, link]))
  const matchInheritedPrefix = buildProductCodeMatcher(inheritedLinks.prefixes, (link) => link.pattern)
  const matched = new Map<string, SalesProductIdentity>()
  for (const sku of skus) {
    const key = normalize(sku)
    const huKey = key.startsWith('H4') && key.length > 2 ? 'HU' + key.slice(2) : null
    let product =
      exact.get(key) ??
      matchPrefix(key) ??
      inheritedExact.get(key) ??
      (huKey ? inheritedExact.get(huKey) : undefined)
    if (!product) {
      const directPrefix = matchInheritedPrefix(key)
      const huPrefix = huKey !== null ? matchInheritedPrefix(huKey) : undefined
      product =
        directPrefix && huPrefix
          ? huPrefix.pattern.length > directPrefix.pattern.length ||
            (huPrefix.pattern.length === directPrefix.pattern.length &&
              huPrefix.pattern < directPrefix.pattern)
            ? huPrefix
            : directPrefix
          : (directPrefix ?? huPrefix)
    }
    if (product) {
      matched.set(sku, { code: product.code, name: product.name })
    } else {
      const attribute = attributes.get(sku)
      if (attribute?.name)
        matched.set(sku, { code: erpSalesProductCode(attribute.name), name: attribute.name })
    }
  }
  return matched
}
