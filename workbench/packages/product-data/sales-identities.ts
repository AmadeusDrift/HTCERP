import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { marketplace } from '../weekly-feedback/model'
import { resolveInheritedU2Seller } from '../weekly-feedback/owner-rules'

const SKU_LINK_BATCH_SIZE = 500
const SKU_LINK_MAX_CONCURRENCY = 4
const SKU_LINK_FULL_SCAN_LIMIT = 20000

type CachedSellerLinks = {
  prefixes: ProductLink[]
  fullExact: Map<string, ProductLink> | null
}
export type SalesSellerLinksCache = Map<string, Promise<CachedSellerLinks>>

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
  sellerLinksCache?: SalesSellerLinksCache,
) {
  if (!skus.length) return new Map<string, SalesProductIdentity>()
  const keys = [...new Set(skus.map(normalize))]

  const queryExactBatch = async (
    targetSeller: string,
    batch: readonly string[],
  ): Promise<ProductLink[]> => {
    const { results } = await db
      .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
        FROM product_sales_sku_links l
        JOIN product_sales_products p
          ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
        WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='sku'
          AND l.pattern IN (SELECT value FROM json_each(?3))`)
      .bind(targetSeller, marketplace, JSON.stringify(batch))
      .all<ProductLink>()
    return results
  }

  const queryExactBatches = async (
    targetSeller: string,
    lookupKeys: readonly string[],
  ): Promise<Map<string, ProductLink>> => {
    if (!lookupKeys.length) return new Map()
    if (lookupKeys.length <= SKU_LINK_BATCH_SIZE) {
      const rows = await queryExactBatch(targetSeller, lookupKeys)
      return new Map(rows.map((link) => [link.pattern, link]))
    }
    const batches: string[][] = []
    for (let offset = 0; offset < lookupKeys.length; offset += SKU_LINK_BATCH_SIZE) {
      batches.push(lookupKeys.slice(offset, offset + SKU_LINK_BATCH_SIZE))
    }
    const pages = await runWithConcurrency(batches, SKU_LINK_MAX_CONCURRENCY, (batch) =>
      queryExactBatch(targetSeller, batch),
    )
    const map = new Map<string, ProductLink>()
    for (const page of pages) {
      for (const link of page) map.set(link.pattern, link)
    }
    return map
  }

  const queryPrefixes = async (targetSeller: string) => {
    const { results } = await db
      .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
        FROM product_sales_sku_links l JOIN product_sales_products p
          ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
        WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='prefix'
        ORDER BY length(l.pattern) DESC,l.pattern`)
      .bind(targetSeller, marketplace)
      .all<ProductLink>()
    return results
  }

  const loadLinks = async (targetSeller: string, lookupKeys: readonly string[]) => {
    const cachedPromise = sellerLinksCache?.get(targetSeller)
    if (cachedPromise) {
      const cached = await cachedPromise
      if (cached.fullExact) {
        return { prefixes: cached.prefixes, exact: cached.fullExact }
      }
      return { prefixes: cached.prefixes, exact: await queryExactBatches(targetSeller, lookupKeys) }
    }

    if (lookupKeys.length <= SKU_LINK_BATCH_SIZE) {
      const [prefixes, exact] = await Promise.all([
        queryPrefixes(targetSeller),
        queryExactBatches(targetSeller, lookupKeys),
      ])
      return { prefixes, exact }
    }

    // Fast path: when a seller has <= 20,000 exact SKU links, one indexed scan avoids
    // multi-batch round-trips and can be reused across inherited U4 -> U2 lookups.
    const loadFull = (async (): Promise<CachedSellerLinks> => {
      const [prefixes, probePage] = await Promise.all([
        queryPrefixes(targetSeller),
        db
          .prepare(`SELECT l.match_kind AS kind,l.pattern,p.code,p.name
            FROM product_sales_sku_links l JOIN product_sales_products p
              ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
            WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='sku'
            LIMIT ?3`)
          .bind(targetSeller, marketplace, SKU_LINK_FULL_SCAN_LIMIT + 1)
          .all<ProductLink>(),
      ])
      return {
        prefixes,
        fullExact:
          probePage.results.length <= SKU_LINK_FULL_SCAN_LIMIT
            ? new Map(probePage.results.map((link) => [link.pattern, link]))
            : null,
      }
    })()
    sellerLinksCache?.set(targetSeller, loadFull)
    const loaded = await loadFull
    if (loaded.fullExact) {
      return { prefixes: loaded.prefixes, exact: loaded.fullExact }
    }
    return { prefixes: loaded.prefixes, exact: await queryExactBatches(targetSeller, lookupKeys) }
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
    : { prefixes: [] as ProductLink[], exact: new Map<string, ProductLink>() }

  const exact = ownLinks.exact
  const matchPrefix = buildProductCodeMatcher(ownLinks.prefixes, (link) => link.pattern)
  const inheritedExact = inheritedLinks.exact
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

const batchIdentityItemSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[A-Z0-9][A-Z0-9._-]*$/i)
      .transform(normalize),
    name: z.string().trim().min(1).max(100),
    skus: z.array(skuSchema).max(2000).default([]),
    prefixes: z
      .array(skuSchema.pipe(z.string().regex(/^[A-Z0-9][A-Z0-9._-]*$/)))
      .max(1000)
      .default([]),
  })
  .strict()

const batchIdentitySchema = z
  .object({
    items: z.array(batchIdentityItemSchema).min(1).max(500),
  })
  .strict()

export async function batchSaveProductSkuIdentities(
  db: D1Database,
  seller: string,
  input: unknown,
): Promise<{
  createdCount: number
  updatedCount: number
  unchangedCount: number
  items: ProductSkuIdentity[]
}> {
  const parsed = batchIdentitySchema.safeParse(input)
  if (!parsed.success) {
    throw new PublicError(
      'INVALID_INPUT',
      '批量同品 SKU 数据格式无效，请检查产品编码、名称和 SKU 列表。',
      400,
    )
  }

  const seenCodes = new Set<string>()
  for (const item of parsed.data.items) {
    if (seenCodes.has(item.code)) {
      throw new PublicError('INVALID_INPUT', `批量提交中产品编码 ${item.code} 重复，请合并为一行。`, 400)
    }
    seenCodes.add(item.code)
  }

  const currentList = await listProductSkuIdentities(db, seller)
  const currentByCode = new Map(currentList.map((entry) => [entry.code.toUpperCase(), entry] as const))
  const existingSkuOwner = new Map<string, string>()
  const existingPrefixOwner = new Map<string, string>()
  for (const entry of currentList) {
    const owner = entry.code.toUpperCase()
    for (const sku of entry.skus) existingSkuOwner.set(sku.toUpperCase(), owner)
    for (const prefix of entry.prefixes) existingPrefixOwner.set(prefix.toUpperCase(), owner)
  }

  const batchSkuOwner = new Map<string, string>()
  const batchPrefixOwner = new Map<string, string>()
  const planned: {
    code: string
    name: string
    skus: string[]
    prefixes: string[]
    existing: ProductSkuIdentity | undefined
  }[] = []
  let createdCount = 0
  let updatedCount = 0
  let unchangedCount = 0

  for (const item of parsed.data.items) {
    const existing = currentByCode.get(item.code)
    const uniqueInputSkus = [...new Set(item.skus)]
    const uniqueInputPrefixes = [...new Set(item.prefixes)]
    if (!existing && !uniqueInputSkus.length && !uniqueInputPrefixes.length) {
      throw new PublicError(
        'INVALID_INPUT',
        `产品 ${item.code} 需要至少一条完整 SKU 或 SKU 前缀才能建立同品关系。`,
        400,
      )
    }
    for (const sku of uniqueInputSkus) {
      const owner = existingSkuOwner.get(sku)
      if (owner && owner !== item.code) {
        throw new PublicError(
          'CONFLICT',
          `SKU「${sku}」已归属产品 ${owner}，无法同时归属 ${item.code}。`,
          409,
        )
      }
      const batchOwner = batchSkuOwner.get(sku)
      if (batchOwner && batchOwner !== item.code) {
        throw new PublicError(
          'CONFLICT',
          `SKU「${sku}」在本次导入中同时出现在 ${batchOwner} 和 ${item.code}。`,
          409,
        )
      }
      batchSkuOwner.set(sku, item.code)
    }
    for (const prefix of uniqueInputPrefixes) {
      const owner = existingPrefixOwner.get(prefix)
      if (owner && owner !== item.code) {
        throw new PublicError(
          'CONFLICT',
          `前缀「${prefix}」已归属产品 ${owner}，无法同时归属 ${item.code}。`,
          409,
        )
      }
      const batchOwner = batchPrefixOwner.get(prefix)
      if (batchOwner && batchOwner !== item.code) {
        throw new PublicError(
          'CONFLICT',
          `前缀「${prefix}」在本次导入中同时出现在 ${batchOwner} 和 ${item.code}。`,
          409,
        )
      }
      batchPrefixOwner.set(prefix, item.code)
    }

    const mergedSkus = [...new Set([...(existing?.skus ?? []), ...uniqueInputSkus])].sort()
    const mergedPrefixes = [...new Set([...(existing?.prefixes ?? []), ...uniqueInputPrefixes])].sort()
    if (mergedSkus.length > 2000 || mergedPrefixes.length > 1000) {
      throw new PublicError('INVALID_INPUT', `产品 ${item.code} 关联的 SKU 或前缀数量超过上限。`, 400)
    }

    const sameSkus =
      existing &&
      mergedSkus.length === existing.skus.length &&
      mergedSkus.every((value, idx) => value === [...existing.skus].sort()[idx])
    const samePrefixes =
      existing &&
      mergedPrefixes.length === existing.prefixes.length &&
      mergedPrefixes.every((value, idx) => value === [...existing.prefixes].sort()[idx])
    if (existing && existing.name === item.name && sameSkus && samePrefixes) {
      unchangedCount++
      continue
    }
    if (existing) updatedCount++
    else createdCount++
    planned.push({
      code: item.code,
      name: item.name,
      skus: mergedSkus,
      prefixes: mergedPrefixes,
      existing,
    })
  }

  const guard = 'seller=? AND marketplace=? AND code=? AND edit_token=?'
  const statements: D1PreparedStatement[] = []
  const writeResultIndices: number[] = []
  for (const item of planned) {
    const token = crypto.randomUUID()
    writeResultIndices.push(statements.length)
    if (item.existing) {
      statements.push(
        db
          .prepare(
            `UPDATE product_sales_products SET name=?,revision=revision+1,edit_token=?
            WHERE seller=? AND marketplace=? AND code=? AND revision=? RETURNING revision`,
          )
          .bind(item.name, token, seller, marketplace, item.code, item.existing.revision),
      )
    } else {
      statements.push(
        db
          .prepare(
            `INSERT INTO product_sales_products(seller,marketplace,code,name,edit_token)
            VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING revision`,
          )
          .bind(seller, marketplace, item.code, item.name, token),
      )
    }
    statements.push(
      db
        .prepare(
          `DELETE FROM product_sales_sku_links WHERE seller=? AND marketplace=? AND product_code=?
          AND EXISTS(SELECT 1 FROM product_sales_products WHERE ${guard})`,
        )
        .bind(seller, marketplace, item.code, seller, marketplace, item.code, token),
    )
    const links = [
      ...item.skus.map((sku) => ['sku', sku]),
      ...item.prefixes.map((prefix) => ['prefix', prefix]),
    ]
    if (links.length) {
      statements.push(
        db
          .prepare(
            `INSERT INTO product_sales_sku_links(seller,marketplace,match_kind,pattern,product_code)
            SELECT ?,?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?)
            WHERE EXISTS(SELECT 1 FROM product_sales_products WHERE ${guard})`,
          )
          .bind(
            seller,
            marketplace,
            item.code,
            JSON.stringify(links),
            seller,
            marketplace,
            item.code,
            token,
          ),
      )
    }
  }

  if (statements.length) {
    try {
      const results = await db.batch<{ revision: number }>(statements)
      for (const idx of writeResultIndices) {
        if (!results[idx]?.results.length) {
          throw new PublicError('CONFLICT', '同品 SKU 关系已被其他人更新，请刷新后重试。', 409)
        }
      }
    } catch (error) {
      if (error instanceof PublicError) throw error
      if (error instanceof Error && /unique constraint.*product_sales_sku_links/i.test(error.message)) {
        throw new PublicError('CONFLICT', '其中一条完整 SKU 或前缀已归属其他产品，请刷新后核对。', 409)
      }
      if (error instanceof Error && /unique constraint.*product_sales_products/i.test(error.message)) {
        throw new PublicError('CONFLICT', '同品 SKU 关系已被其他人更新，请刷新后重试。', 409)
      }
      throw error
    }
  }

  return {
    createdCount,
    updatedCount,
    unchangedCount,
    items: await listProductSkuIdentities(db, seller),
  }
}
