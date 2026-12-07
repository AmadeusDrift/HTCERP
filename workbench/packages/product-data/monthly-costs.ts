import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { MAX_MONTHLY_COST_UNITS, microsToNumber, parseToMicros } from '../contracts/money'
import { matchAttribute } from '../order-sorting/rules'
import { productAttributeRows, readProductRecords } from './records'
import { readSalesProductIdentities } from './sales-identities'

type CostScope = { sellerAccountId: string; marketplaceId: string }
type TaxBasis = 'inclusive' | 'exclusive' | 'unknown'

export type MonthlyCost = {
  sku: string
  productCode: string | null
  purchasePrice: number | null
  unitFreight: number | null
  currency: string | null
  revision: number | null
  updatedAt: string | null
  tax: TaxBasis | null
  source: string | null
}

type StoredCost = Omit<MonthlyCost, 'purchasePrice' | 'unitFreight'> & {
  purchasePriceMicros: number | null
  unitFreightMicros: number | null
}

const scopeFilter = 'seller=? AND marketplace=? AND store=? AND month=?'
const columns = `sku, product_code AS productCode, purchase_price_micros AS purchasePriceMicros,
  unit_freight_micros AS unitFreightMicros, currency, revision, updated_at AS updatedAt, tax_basis AS tax, source`
const newest = `c.revision=(SELECT MAX(latest.revision) FROM product_monthly_cost_revisions latest
  WHERE latest.seller=c.seller AND latest.marketplace=c.marketplace AND latest.store=c.store
  AND latest.month=c.month AND latest.sku=c.sku)`

const key = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u)
    .toUpperCase()
const sku = key(256)
const productCode = key(120)
const location = {
  store: key(80),
  month: z
    .string()
    .trim()
    .regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
}
const amount = z.union([z.number(), z.string(), z.null()]).transform((value, ctx) => {
  if (value === null) return null
  if (typeof value === 'string' && !value.trim()) return null
  const parsed = parseToMicros(value, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
  if (parsed === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Invalid fixed-point monetary amount' })
    return z.NEVER
  }
  return parsed
})
const lookup = z.strictObject({ ...location, skus: z.array(sku).max(500) })
const byProducts = z.strictObject({ ...location, productCodes: z.array(productCode).max(100) })
const currency = z
  .string()
  .trim()
  .regex(/^[a-z]{3}$/i)
  .toUpperCase()
const revision = z.number().int().positive().nullable()
const edit = z.strictObject({
  ...location,
  sku,
  productCode: productCode.optional(),
  purchasePrice: amount,
  unitFreight: amount,
  currency,
  revision,
  tax: z.enum(['inclusive', 'exclusive', 'unknown']).nullish(),
  source: z.string().trim().max(240).nullish(),
})

const importEnvelope = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[^\p{Cc}]+$/u),
  rows: z.array(z.unknown()).min(1).max(5000),
})
const importedFields = {
  ...location,
  row: z.number().int().positive().max(1_048_576),
  sku,
  productCode: z.preprocess(
    (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
    productCode.optional(),
  ),
  purchasePrice: amount,
  unitFreight: amount,
  currency: z
    .string()
    .trim()
    .regex(/^(?:[a-z]{3})?$/i)
    .toUpperCase()
    .optional(),
}
const importPreviewRow = z.strictObject(importedFields)
const importWriteRow = z.strictObject({
  ...importedFields,
  revision,
  expectedProductCode: productCode.optional(),
})
type ImportRow = z.output<typeof importPreviewRow>
type ImportPreview = {
  row: number
  store: string
  month: string
  sku: string
  productCode: string | null
  purchasePrice: number | null
  unitFreight: number | null
  currency: string | null
  revision: number | null
  status: 'create' | 'update' | 'unchanged' | 'error'
  message?: string
  previous?: Pick<MonthlyCost, 'purchasePrice' | 'unitFreight' | 'currency'>
}
type ImportPlan = {
  view: ImportPreview
  tax: TaxBasis | null
  purchasePriceMicros: number | null
  unitFreightMicros: number | null
}
type ImportKey = Pick<ImportRow, 'store' | 'month' | 'sku'>

const asUnits = (value: number | null) => microsToNumber(value)

function parseImport(input: unknown) {
  const envelope = importEnvelope.safeParse(input)
  if (!envelope.success)
    throw new PublicError('INVALID_INPUT', '请选择有效的导入文件，每次处理 1 至 5000 条成本。', 400)
  return envelope.data
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success)
    throw new PublicError(
      'INVALID_INPUT',
      '请检查店铺、月份、SKU、币种和金额。金额最多保留六位小数。',
      400,
    )
  return result.data
}

function forClient({ purchasePriceMicros, unitFreightMicros, ...row }: StoredCost): MonthlyCost {
  return {
    ...row,
    purchasePrice: asUnits(purchasePriceMicros),
    unitFreight: asUnits(unitFreightMicros),
  }
}

export async function lookupMonthlyCosts(db: D1Database, scope: CostScope, input: unknown) {
  const data = parse(lookup, input)
  const skus = [...new Set(data.skus)]
  if (!skus.length) return { rows: [] }
  const { results } = await db
    .prepare(`SELECT ${columns} FROM product_monthly_cost_revisions c
    WHERE ${scopeFilter} AND sku IN (SELECT value FROM json_each(?)) AND ${newest}`)
    .bind(scope.sellerAccountId, scope.marketplaceId, data.store, data.month, JSON.stringify(skus))
    .all<StoredCost>()
  const rows = new Map(results.map((row) => [row.sku, forClient(row)]))
  return {
    rows: skus.map(
      (sku) =>
        rows.get(sku) ?? {
          sku,
          productCode: null,
          purchasePrice: null,
          unitFreight: null,
          currency: null,
          revision: null,
          updatedAt: null,
          tax: null,
          source: null,
        },
    ),
  }
}

export async function listMonthlyProductCosts(db: D1Database, scope: CostScope, input: unknown) {
  const data = parse(byProducts, input)
  const productCodes = [...new Set(data.productCodes)]
  if (!productCodes.length) return { rows: [] }
  const { results } = await db
    .prepare(`SELECT ${columns} FROM product_monthly_cost_revisions c
    WHERE ${scopeFilter} AND product_code IN (SELECT value FROM json_each(?)) AND ${newest}
    ORDER BY product_code,sku`)
    .bind(
      scope.sellerAccountId,
      scope.marketplaceId,
      data.store,
      data.month,
      JSON.stringify(productCodes),
    )
    .all<StoredCost>()
  return { rows: results.map(forClient) }
}

export async function saveMonthlyCost(
  db: D1Database,
  scope: CostScope,
  actorId: string,
  input: unknown,
) {
  const data = parse(edit, input)
  if (data.revision === null && data.purchasePrice === null && data.unitFreight === null)
    throw new PublicError('INVALID_INPUT', '请至少登记采购单价或单件运费其中一项。', 400)
  const scopeKey = [scope.sellerAccountId, scope.marketplaceId, data.store, data.month, data.sku]
  // Check the expected revision in the same write that appends its successor.
  const saved = await db
    .prepare(`WITH current AS MATERIALIZED (
    SELECT revision, product_code, tax_basis FROM product_monthly_cost_revisions
    WHERE ${scopeFilter} AND sku=? ORDER BY revision DESC LIMIT 1
  )
  INSERT INTO product_monthly_cost_revisions(seller, marketplace, store, month, sku, revision, product_code,
    purchase_price_micros, unit_freight_micros, currency, tax_basis, source, updated_by, updated_at)
  SELECT ?,?,?,?,?,COALESCE((SELECT revision FROM current),0)+1,COALESCE(?,(SELECT product_code FROM current)),
    ?,?,?,CASE WHEN ? THEN ? ELSE (SELECT tax_basis FROM current) END,?,?,?
  WHERE COALESCE((SELECT revision FROM current),0)=?
  RETURNING ${columns}`)
    .bind(
      ...scopeKey,
      ...scopeKey,
      data.productCode ?? null,
      data.purchasePrice,
      data.unitFreight,
      data.currency,
      Number(data.tax !== undefined),
      data.tax ?? null,
      data.source || null,
      actorId,
      new Date().toISOString(),
      data.revision ?? 0,
    )
    .first<StoredCost>()
  if (!saved) throw new PublicError('CONFLICT', '这条月度成本已更新。请重新读取后保存。', 409)
  return forClient(saved)
}

const importKey = ({ store, month, sku }: ImportKey) => JSON.stringify([store, month, sku])

function importJson(records: readonly unknown[]) {
  const bindings: string[] = []
  for (let offset = 0; offset < records.length; offset += 400)
    bindings.push(JSON.stringify(records.slice(offset, offset + 400)))
  return { bindings, query: bindings.map(() => 'SELECT value FROM json_each(?)').join(' UNION ALL ') }
}

async function currentImportCosts(db: D1Database, scope: CostScope, keys: readonly ImportKey[]) {
  const { query, bindings } = importJson(keys.map(({ store, month, sku }) => [store, month, sku]))
  const { results } = await db
    .prepare(`WITH input AS MATERIALIZED (${query})
    SELECT c.store,c.month,${columns} FROM input CROSS JOIN product_monthly_cost_revisions c
    ON c.seller=? AND c.marketplace=? AND c.store=json_extract(input.value,'$[0]')
    AND c.month=json_extract(input.value,'$[1]') AND c.sku=json_extract(input.value,'$[2]')
    WHERE ${newest}`)
    .bind(...bindings, scope.sellerAccountId, scope.marketplaceId)
    .all<StoredCost & ImportKey>()
  return new Map(results.map((row) => [importKey(row), row]))
}

async function planImportRows(
  db: D1Database,
  scope: CostScope,
  rows: readonly ImportRow[],
): Promise<ImportPlan[]> {
  if (!rows.length) return []
  const byKey = new Map<string, ImportRow>()
  const duplicates = new Set<string>()
  for (const row of rows) {
    const key = importKey(row)
    if (byKey.has(key)) duplicates.add(key)
    else byKey.set(key, row)
  }
  const keys = [...byKey.values()]
  const skus = [...new Set(keys.map(({ sku }) => sku))]
  const [current, productRecords, identities] = await Promise.all([
    currentImportCosts(db, scope, keys),
    readProductRecords(db),
    readSalesProductIdentities(db, scope.sellerAccountId, skus),
  ])
  const attributeRows = productAttributeRows(productRecords)
  const productCodes = new Set(
    attributeRows.flatMap((row) => (row[2] ? [String(row[2]).trim().toUpperCase()] : [])),
  )
  const codesBySku = new Map<string, string>()
  for (const sku of skus) {
    const identity = identities.get(sku)?.code
    if (identity && productCodes.has(identity)) {
      codesBySku.set(sku, identity)
      continue
    }
    try {
      const code = matchAttribute(sku, attributeRows)?.[2]
      if (code) codesBySku.set(sku, String(code).trim().toUpperCase())
    } catch {
      // A conflicting SKU match must be reviewed or given a verified product code.
    }
  }
  return rows.map((row) => planImportRow(row, current, productCodes, codesBySku, duplicates))
}

function planImportRow(
  row: ImportRow,
  current: ReadonlyMap<string, StoredCost & ImportKey>,
  productCodes: ReadonlySet<string>,
  codesBySku: ReadonlyMap<string, string>,
  duplicates: ReadonlySet<string>,
): ImportPlan {
  const key = importKey(row)
  const previous = current.get(key)
  const purchasePriceMicros = row.purchasePrice ?? previous?.purchasePriceMicros ?? null
  const unitFreightMicros = row.unitFreight ?? previous?.unitFreightMicros ?? null
  const purchasePrice = asUnits(purchasePriceMicros)
  const unitFreight = asUnits(unitFreightMicros)
  const currency = row.currency || previous?.currency || 'CNY'
  const savedCode = previous?.productCode
  const matchedCode = savedCode && productCodes.has(savedCode) ? savedCode : codesBySku.get(row.sku)
  const productCode = row.productCode ?? matchedCode ?? null
  const view: ImportPreview = {
    row: row.row,
    store: row.store,
    month: row.month,
    sku: row.sku,
    purchasePrice,
    unitFreight,
    currency,
    productCode,
    revision: previous?.revision ?? null,
    status: !previous
      ? 'create'
      : previous.purchasePriceMicros === purchasePriceMicros &&
          previous.unitFreightMicros === unitFreightMicros &&
          previous.currency === currency &&
          previous.productCode === productCode
        ? 'unchanged'
        : 'update',
  }
  const tax = previous?.tax ?? null
  const error = (message: string): ImportPlan => ({
    view: { ...view, status: 'error', message },
    tax,
    purchasePriceMicros,
    unitFreightMicros,
  })
  if (previous)
    view.previous = {
      purchasePrice: asUnits(previous.purchasePriceMicros),
      unitFreight: asUnits(previous.unitFreightMicros),
      currency: previous.currency,
    }
  if (duplicates.has(key)) return error('文件内有重复的店铺、月份和 SKU。')
  if (productCode && !productCodes.has(productCode)) return error('产品代码未在产品资料中找到。')
  if (row.productCode && matchedCode && row.productCode !== matchedCode)
    return error(`填写的产品代码与 SKU 已关联的产品代码 ${matchedCode} 不一致。`)
  if (!productCode) return error('SKU 无法匹配到产品资料。请补填有效产品代码。')
  if (row.purchasePrice === null && row.unitFreight === null)
    return error('请至少填写采购单价或单件运费。')
  if (
    previous?.currency &&
    previous.currency !== currency &&
    ((row.purchasePrice === null && previous.purchasePriceMicros !== null) ||
      (row.unitFreight === null && previous.unitFreightMicros !== null))
  )
    return error('币种变化时，请同时填写需要按新币种保存的金额。')
  return { view, tax, purchasePriceMicros, unitFreightMicros }
}

function invalidImportRow(input: unknown, index: number): ImportPreview {
  const fields = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  const text = (field: string, max: number) =>
    typeof fields[field] === 'string' ? fields[field].trim().slice(0, max) : ''
  const number = (field: string) =>
    typeof fields[field] === 'number' && Number.isFinite(fields[field]) ? fields[field] : null
  return {
    row: number('row') ?? index + 2,
    store: text('store', 80),
    month: text('month', 7),
    sku: text('sku', 256),
    productCode: text('productCode', 120) || null,
    purchasePrice: number('purchasePrice'),
    unitFreight: number('unitFreight'),
    currency: text('currency', 3) || null,
    revision: null,
    status: 'error',
    message: '请检查店铺、月份、SKU、币种和金额。金额最多保留六位小数。',
  }
}

export async function previewMonthlyCostImport(db: D1Database, scope: CostScope, input: unknown) {
  const { rows } = parseImport(input)
  const parsed = rows.map((row) => importPreviewRow.safeParse(row))
  const planned = await planImportRows(
    db,
    scope,
    parsed.flatMap((row) => (row.success ? [row.data] : [])),
  )
  let validIndex = 0
  return {
    rows: parsed.map((row, index) =>
      row.success ? planned[validIndex++].view : invalidImportRow(rows[index], index),
    ),
  }
}

export async function importMonthlyCosts(
  db: D1Database,
  scope: CostScope,
  actorId: string,
  input: unknown,
) {
  const { rows, fileName } = parseImport(input)
  const submitted = rows.map((row) => parse(importWriteRow, row))
  const planned = await planImportRows(db, scope, submitted)
  const conflict = () =>
    new PublicError('CONFLICT', '成本或产品关联在预览后有更新，请重新预览并确认。', 409)
  if (
    planned.some(({ view }, index) => {
      const reviewed = submitted[index]
      return (
        view.revision !== reviewed.revision ||
        (reviewed.expectedProductCode !== undefined && view.productCode !== reviewed.expectedProductCode)
      )
    })
  )
    throw conflict()
  const invalid = planned.find(({ view }) => view.status === 'error')
  if (invalid)
    throw new PublicError('INVALID_INPUT', `第 ${invalid.view.row} 行，${invalid.view.message}`, 400)

  const { query, bindings } = importJson(
    planned.map(({ view, tax, purchasePriceMicros, unitFreightMicros }) => [
      view.store,
      view.month,
      view.sku,
      view.revision ?? 0,
      view.status,
      view.productCode,
      purchasePriceMicros,
      unitFreightMicros,
      view.currency,
      tax,
    ]),
  )
  // One statement checks every reviewed revision immediately before applying any row.
  const checked = `WITH payload AS (${query}), incoming AS MATERIALIZED (
    SELECT json_extract(value,'$[0]') store,json_extract(value,'$[1]') month,json_extract(value,'$[2]') sku,
      json_extract(value,'$[3]') revision,json_extract(value,'$[4]') status,json_extract(value,'$[5]') product_code,
      json_extract(value,'$[6]') purchase_price_micros,json_extract(value,'$[7]') unit_freight_micros,
      json_extract(value,'$[8]') currency,json_extract(value,'$[9]') tax_basis
    FROM payload
  ), checked AS MATERIALIZED (
    SELECT EXISTS(SELECT 1 FROM incoming i WHERE i.revision<>COALESCE((SELECT MAX(c.revision)
      FROM product_monthly_cost_revisions c WHERE c.seller=? AND c.marketplace=? AND c.store=i.store AND c.month=i.month AND c.sku=i.sku),0)) stale
  )`
  const inserted = planned.filter(({ view }) => view.status === 'create').length
  const updated = planned.filter(({ view }) => view.status === 'update').length
  const unchanged = planned.length - inserted - updated
  const identity = [scope.sellerAccountId, scope.marketplaceId]
  if (inserted + updated === 0) {
    const stale = await db
      .prepare(`${checked} SELECT stale FROM checked`)
      .bind(...bindings, ...identity)
      .first<number>('stale')
    if (stale) throw conflict()
  } else {
    const result = await db
      .prepare(`${checked}
      INSERT INTO product_monthly_cost_revisions(seller,marketplace,store,month,sku,revision,product_code,
        purchase_price_micros,unit_freight_micros,currency,tax_basis,source,updated_by,updated_at)
      SELECT ?,?,i.store,i.month,i.sku,i.revision+1,i.product_code,i.purchase_price_micros,i.unit_freight_micros,
        i.currency,i.tax_basis,?,?,? FROM incoming i CROSS JOIN checked v WHERE v.stale=0 AND i.status<>'unchanged'`)
      .bind(...bindings, ...identity, ...identity, fileName, actorId, new Date().toISOString())
      .run()
    if (Number(result.meta.changes) !== inserted + updated) throw conflict()
  }
  return { inserted, updated, unchanged }
}
