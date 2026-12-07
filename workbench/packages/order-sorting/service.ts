import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { inventoryDeviceScope } from '../inventory-sync/connection'
import { syncProductAliases } from '../product-data/aliases'
import { productFactory, productFactoryColumn } from '../product-data/factory'
import { hasProductMasterTables, prepareMasterSyncStatements } from '../product-data/master-store'
import {
  measurementMm,
  productAttributeColumns,
  productMeasurements,
  productWeightColumn,
  setProductAttribute,
  splitLegacyProductMeasurements,
  weightGrams,
} from '../product-data/measurements'
import { productAttributeRows, readProductRecords } from '../product-data/records'
import { isCGroupProduct } from '../product-data/sku'
import {
  matchSkuTeam,
  prepareSalesSkuTeamChange,
  salesSkuTeamPrefixes,
} from '../product-data/team-prefixes'
import { parseCrystalPrintSize, parseHeatPrintArea } from './crystal-print'
import { type FulfillmentRule, prepareFulfillmentRuleWrite } from './fulfillment-rules'
import { type AttributeRow, type OrderInput, type SortPlan, sortOrders } from './rules'
import { serverAttributeRows, serverTemplateContent } from './template-server'

const invalid = (message: string) => new PublicError('INVALID_INPUT', message, 400)
const conflict = (message: string) => new PublicError('CONFLICT', message, 409)
const scalar = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()])
const attributeRowSchema = z.array(scalar).min(11).max(productAttributeColumns)
const attributeRows = z.array(attributeRowSchema).max(10000)
const orderSchema = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((s) => {
        const d = new Date(s + 'T00:00:00Z')
        return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s
      }),
    rows: z
      .array(
        z.tuple([
          scalar,
          z.string().min(1).max(512),
          z.string().min(1).max(512),
          z.string().min(1).max(1000),
          z.number(),
        ]),
      )
      .min(1)
      .max(10000),
  })
  .strict()
const revision = z.number().int().nonnegative()
const sourceFile = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\\/]+\.xlsx$/i)
      .refine((name) => !Array.from(name).some((char) => char.charCodeAt(0) < 32)),
    base64: z
      .string()
      .min(8)
      .max(8_000_000)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  })
  .strict()
const configSchema = z
  .object({
    revision,
    rows: attributeRows,
    attributeFile: sourceFile.optional(),
    attributeColumns: z.array(z.number().int().min(11).max(productWeightColumn)).max(8).optional(),
    templateFile: sourceFile.optional(),
    fulfillmentRule: z.unknown().optional(),
    salesPrefix: z.unknown().optional(),
  })
  .strict()
const itemSaveSchema = z
  .object({
    revision,
    index: z.number().int().nonnegative().nullable(),
    row: attributeRowSchema.nullable(),
    fulfillmentRule: z.unknown().optional(),
    salesPrefix: z.unknown().optional(),
  })
  .strict()
const batchItemsSaveSchema = z
  .object({
    revision,
    items: z
      .array(
        z
          .object({
            index: z.number().int().nonnegative().nullable(),
            row: attributeRowSchema,
          })
          .strict(),
      )
      .min(1)
      .max(2000),
  })
  .strict()
const previewSchema = z.object({ revision, order: orderSchema }).strict()
const runSchema = previewSchema.extend({ id: z.uuid(), filename: z.string().min(1).max(250) }).strict()
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input)
  if (!r.success) throw invalid('文件内容或参数无效，请检查日期、列数、数量和文件大小。')
  return r.data
}
async function hash(value: string | Uint8Array) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
}
type Env = { DB: D1Database; ARCHIVE: R2Bucket }
export type SortConfig = {
  revision: number
  rows: AttributeRow[]
  attributeKey: string
  templateKey: string
  updatedAt: number
}
export type RunResult = {
  id: string
  createdAt: number
  filename: string
  revision: number
  attributeKey: string
  templateKey: string
  plan: SortPlan
}
export type RunSummary = {
  id: string
  createdAt: number
  filename: string
  date: string
  groups: number
  rows: number
  units: number
}
export type SortingState = { config: SortConfig | null; runs: RunSummary[] }
export type RunPage = { runs: RunSummary[]; next: { time: number; id: string } | null }

export class OrderSorting {
  constructor(private env: Env) {}
  private async config(): Promise<SortConfig | null> {
    const r = await readProductRecords(this.env.DB)
    return r
      ? {
          revision: r.revision,
          rows: productAttributeRows(r),
          attributeKey: r.attribute_key,
          templateKey: r.template_key,
          updatedAt: r.updated_at,
        }
      : null
  }
  async state(): Promise<SortingState> {
    const config = await this.config()
    const runs = await this.env.DB.prepare(
      'SELECT id,created_at AS createdAt,filename,order_date AS date,groups_count AS groups,rows_count AS rows,units FROM order_sorting_runs ORDER BY created_at DESC,id DESC LIMIT 30',
    ).all<RunSummary>()
    return { config, runs: runs.results }
  }
  async history(input: unknown): Promise<RunPage> {
    const cursor = parse(
      z.object({ time: z.number().int().nonnegative(), id: z.uuid() }).strict().nullable(),
      input,
    )
    const where = cursor ? 'WHERE created_at < ? OR (created_at = ? AND id < ?)' : ''
    const statement = this.env.DB.prepare(
      `SELECT id,created_at AS createdAt,filename,order_date AS date,groups_count AS groups,rows_count AS rows,units FROM order_sorting_runs ${where} ORDER BY created_at DESC,id DESC LIMIT 31`,
    )
    const rows = await (cursor
      ? statement.bind(cursor.time, cursor.time, cursor.id)
      : statement
    ).all<RunSummary>()
    const runs = rows.results.slice(0, 30),
      last = runs.at(-1)
    return {
      runs,
      next: rows.results.length > 30 && last ? { time: last.createdAt, id: last.id } : null,
    }
  }
  private async current(expected: number) {
    const config = await this.config()
    if (!config) throw conflict('请先由管理员导入产品属性清单和分拣模板。')
    if (config.revision !== expected) throw conflict('属性清单版本已变化，请刷新后重新预览。')
    return config
  }
  private rowsJson(rows: AttributeRow[]) {
    const s = JSON.stringify(rows)
    if (new TextEncoder().encode(s).length > 900_000)
      throw invalid('属性清单内容超过900 KB，请减少无关空行或过长文本。')
    return s
  }
  private async upload(file: z.infer<typeof sourceFile>, kind: 'attributes' | 'template', now: number) {
    let bytes: Uint8Array
    try {
      bytes = Uint8Array.from(atob(file.base64), (s) => s.charCodeAt(0))
    } catch {
      throw invalid('Excel 文件编码无效。')
    }
    if (bytes.length < 8 || bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4)
      throw invalid('请上传有效的 .xlsx 工作簿。')
    const id = crypto.randomUUID(),
      sha = await hash(bytes)
    let contentHash = sha
    if (kind === 'template') {
      try {
        contentHash = await hash(await serverTemplateContent(bytes))
      } catch {
        throw invalid('分拣模板无法读取，请上传包含两张工作表的有效 .xlsx 文件。')
      }
    }
    await this.env.ARCHIVE.put('order-sorting/assets/' + id, bytes, {
      httpMetadata: { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    })
    return {
      id,
      statement: this.env.DB.prepare('INSERT INTO order_sorting_assets VALUES(?,?,?,?,?,?)').bind(
        id,
        file.name,
        kind,
        sha,
        contentHash,
        now,
      ),
    }
  }
  private versionStatements(
    config: SortConfig,
    expected: number,
    actor: string,
    now: number,
    rule?: FulfillmentRule,
    sales?: ReturnType<typeof prepareSalesSkuTeamChange>,
    syncMaster = false,
  ) {
    const rows = this.rowsJson(config.rows)
    const ruleGuard = rule
      ? ` AND CASE WHEN ? IS NULL
      THEN NOT EXISTS(SELECT 1 FROM order_fulfillment_rules WHERE code=?)
      ELSE EXISTS(SELECT 1 FROM order_fulfillment_rules WHERE code=? AND json_array(factory,craft,pod,excluded,pieces_per_sale)=?)
    END`
      : ''
    const ruleArgs = rule ? [rule.version ?? null, rule.code, rule.code, rule.version ?? null] : []
    const masterSyncStatements = syncMaster
      ? prepareMasterSyncStatements(
          this.env.DB,
          config.rows,
          config.revision,
          new Date(now).toISOString(),
        ).statements
      : []
    return [
      this.env.DB.prepare(`INSERT INTO order_sorting_versions(revision,rows_json,attribute_key,template_key,actor,created_at,guard)
        VALUES(?,?,?,?,?,?,CASE WHEN COALESCE((SELECT revision FROM order_sorting_config WHERE singleton=1),0)=?${ruleGuard}${sales ? ` AND ${sales.guard}` : ''} THEN 1 ELSE 0 END)`).bind(
        config.revision,
        rows,
        config.attributeKey,
        config.templateKey,
        actor,
        now,
        expected,
        ...ruleArgs,
        ...(sales?.args ?? []),
      ),
      this.env.DB.prepare(
        `INSERT INTO order_sorting_config VALUES(1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,rows_json=excluded.rows_json,attribute_key=excluded.attribute_key,template_key=excluded.template_key,updated_at=excluded.updated_at WHERE order_sorting_config.revision=?`,
      ).bind(config.revision, rows, config.attributeKey, config.templateKey, now, expected),
      ...masterSyncStatements,
    ]
  }
  async configure(role: string, input: unknown, actor: string): Promise<SortingState> {
    if (role !== 'admin' && role !== 'operator')
      throw new PublicError('FORBIDDEN', '仅运营和管理员可维护产品资料和模板。', 403)
    const data = parse(configSchema, input),
      old = await this.config()
    if ((old?.revision ?? 0) !== data.revision) throw conflict('属性清单版本已变化，请刷新后重试。')
    if (!old && (!data.attributeFile || !data.templateFile))
      throw invalid('首次使用请同时导入属性清单和分拣模板。')
    if (data.attributeFile) {
      try {
        const parsed = await serverAttributeRows(
          Uint8Array.from(atob(data.attributeFile.base64), (char) => char.charCodeAt(0)),
        )
        data.rows = parse(attributeRows, parsed.rows)
        data.attributeColumns = parsed.columns
      } catch (error) {
        throw invalid(error instanceof Error ? error.message : '属性清单无法读取。')
      }
      if (old?.rows.some((row) => row[2]) && !data.rows.some((row) => row[2]))
        throw invalid('导入的属性清单没有产品代码，现有清单已保留。')
    }
    const productCode = (row: AttributeRow) =>
      String(row[2] ?? '')
        .trim()
        .toUpperCase()
    const productIdentity = (row: AttributeRow) =>
      JSON.stringify([
        productCode(row),
        String(row[3] ?? '')
          .trim()
          .toUpperCase(),
      ])
    const existingMeasurements = new Map(
      old?.rows.filter((row) => row[2]).map((row) => [productIdentity(row), row]),
    )
    const uniqueByCode = new Map<string, AttributeRow | null>()
    for (const row of old?.rows ?? []) {
      const code = productCode(row)
      uniqueByCode.set(code, uniqueByCode.has(code) ? null : row)
    }
    const fileColumns =
      data.attributeFile && data.attributeColumns ? new Set(data.attributeColumns) : null
    const rows = data.rows.map((source) => {
      const supplied = (index: number) => (fileColumns ? fileColumns.has(index) : index < source.length)
      const row = splitLegacyProductMeasurements(source, supplied)
      const code = productCode(source)
      if (!code && row.some((cell) => cell != null && cell !== ''))
        throw invalid('产品资料缺少产品代码。')
      const existing = existingMeasurements.get(productIdentity(source)) ?? uniqueByCode.get(code)
      const size = existing?.[11]
      const area = existing?.[12]
      if (!supplied(11) && size != null) setProductAttribute(row, 11, size)
      if (!supplied(12) && area != null) setProductAttribute(row, 12, area)
      const factory = supplied(productFactoryColumn)
        ? row[productFactoryColumn]
        : existing?.[productFactoryColumn]
      if (factory != null && factory !== '' && !productFactory(factory))
        throw invalid('请选择有效的生产工厂。')
      if (factory != null)
        setProductAttribute(row, productFactoryColumn, productFactory(factory) ?? null)
      if (row[11] != null && row[11] !== '' && !parseCrystalPrintSize(row[11]))
        throw invalid('水晶标印花尺寸格式不正确。')
      if (row[12] != null && row[12] !== '' && !parseHeatPrintArea(row[12]))
        throw invalid('烫画印花区域请输入宽 × 高，单位 mm。')
      for (const { index, label } of productMeasurements) {
        const next = row[index] ?? (supplied(index) ? null : existing?.[index])
        if (next == null && !supplied(index)) continue
        const value = measurementMm(next)
        if (value === undefined)
          throw invalid(`${code ? code + ' 的' : ''}${label}需为大于 0 的数值，单位 mm。`)
        setProductAttribute(row, index, value)
      }
      const rawWeight =
        row[productWeightColumn] ??
        (supplied(productWeightColumn) ? null : existing?.[productWeightColumn])
      if (rawWeight != null || supplied(productWeightColumn)) {
        const weight = weightGrams(rawWeight)
        if (weight === undefined)
          throw invalid(`${code ? code + ' 的' : ''}重量需为大于 0 的数值，单位 g。`)
        setProductAttribute(row, productWeightColumn, weight)
      }
      return row
    })
    syncProductAliases(rows, old?.rows ?? [])
    this.rowsJson(rows)
    const fulfillment =
      data.fulfillmentRule === undefined
        ? null
        : prepareFulfillmentRuleWrite(this.env.DB, data.fulfillmentRule)
    const scope = data.salesPrefix === undefined ? null : await inventoryDeviceScope(this.env.DB)
    const sales = scope
      ? prepareSalesSkuTeamChange(this.env.DB, scope.sellerAccountId, data.salesPrefix)
      : undefined
    if (fulfillment) {
      const seller =
        scope?.sellerAccountId ??
        (await inventoryDeviceScope(this.env.DB).catch(() => null))?.sellerAccountId
      const existingPrefixes = seller
        ? await salesSkuTeamPrefixes(this.env.DB, seller).catch(() => [])
        : []
      const effectivePrefixes = sales
        ? [
            ...existingPrefixes.filter((entry) => entry.prefix !== sales.prefix),
            { prefix: sales.prefix, team: sales.team },
          ].sort((a, b) => b.prefix.length - a.prefix.length || a.prefix.localeCompare(b.prefix))
        : existingPrefixes
      const effectiveTeam = matchSkuTeam(fulfillment.rule.code, effectivePrefixes)
      const hasProduct = rows.some((row) => productCode(row) === fulfillment.rule.code)
      const allowed =
        effectiveTeam !== 'jimei' &&
        (rows.some(
          (row) =>
            productCode(row) === fulfillment.rule.code &&
            (fulfillment.rule.version ||
              isCGroupProduct(
                fulfillment.rule.code,
                String(row[0] ?? '')
                  .trim()
                  .toUpperCase(),
                effectiveTeam,
              )),
        ) ||
          effectiveTeam === 'c')
      if (!hasProduct || !allowed) throw invalid('请先确认分拣规则对应同一份清单中的 C 组产品。')
    }
    const now = Date.now(),
      attr = data.attributeFile ? await this.upload(data.attributeFile, 'attributes', now) : null,
      template = data.templateFile ? await this.upload(data.templateFile, 'template', now) : null
    const next: SortConfig = {
      revision: data.revision + 1,
      rows,
      attributeKey: attr?.id ?? old!.attributeKey,
      templateKey: template?.id ?? old!.templateKey,
      updatedAt: now,
    }
    const syncMaster = await hasProductMasterTables(this.env.DB)
    try {
      await this.env.DB.batch([
        ...(attr ? [attr.statement] : []),
        ...(template ? [template.statement] : []),
        ...this.versionStatements(next, data.revision, actor, now, fulfillment?.rule, sales, syncMaster),
        ...(fulfillment ? [fulfillment.statement] : []),
        ...(sales ? [sales.statement] : []),
      ])
    } catch {
      throw conflict(
        sales
          ? '销量归属与现有分组冲突，或产品清单已更新。请重新打开后再保存。'
          : fulfillment
            ? '产品资料或分拣规则已更新，请重新打开最新资料后再保存。'
            : '属性清单版本已变化，未覆盖其他人的修改，请刷新后重试。',
      )
    }
    return this.state()
  }
  async saveItem(
    role: string,
    input: unknown,
    actor: string,
  ): Promise<{
    revision: number
    updatedAt: number
    index: number | null
    row: AttributeRow | null
    totalRows: number
  }> {
    if (role !== 'admin' && role !== 'operator')
      throw new PublicError('FORBIDDEN', '仅运营和管理员可维护产品资料和模板。', 403)
    const data = parse(itemSaveSchema, input)
    const old = await this.config()
    if (!old) throw conflict('请先由管理员导入产品属性清单和分拣模板。')
    if (old.revision !== data.revision) throw conflict('属性清单版本已变化，请刷新后重试。')
    if (data.index !== null && data.index >= old.rows.length) {
      throw conflict('目标产品行已变化，请刷新后重试。')
    }
    const productCodeOf = (row: AttributeRow) =>
      String(row[2] ?? '')
        .trim()
        .toUpperCase()
    const normalizeRow = (source: AttributeRow, existing?: AttributeRow): AttributeRow => {
      const supplied = (index: number) => index < source.length
      const row = splitLegacyProductMeasurements(source, supplied)
      const code = productCodeOf(source)
      if (!code && row.some((cell) => cell != null && cell !== ''))
        throw invalid('产品资料缺少产品代码。')
      if (!supplied(11) && existing?.[11] != null) setProductAttribute(row, 11, existing[11])
      if (!supplied(12) && existing?.[12] != null) setProductAttribute(row, 12, existing[12])
      const factory = supplied(productFactoryColumn)
        ? row[productFactoryColumn]
        : existing?.[productFactoryColumn]
      if (factory != null && factory !== '' && !productFactory(factory))
        throw invalid('请选择有效的生产工厂。')
      if (factory != null)
        setProductAttribute(row, productFactoryColumn, productFactory(factory) ?? null)
      if (row[11] != null && row[11] !== '' && !parseCrystalPrintSize(row[11]))
        throw invalid('水晶标印花尺寸格式不正确。')
      if (row[12] != null && row[12] !== '' && !parseHeatPrintArea(row[12]))
        throw invalid('烫画印花区域请输入宽 × 高，单位 mm。')
      for (const { index, label } of productMeasurements) {
        const next = row[index] ?? (supplied(index) ? null : existing?.[index])
        if (next == null && !supplied(index)) continue
        const value = measurementMm(next)
        if (value === undefined)
          throw invalid(`${code ? code + ' 的' : ''}${label}需为大于 0 的数值，单位 mm。`)
        setProductAttribute(row, index, value)
      }
      const rawWeight =
        row[productWeightColumn] ??
        (supplied(productWeightColumn) ? null : existing?.[productWeightColumn])
      if (rawWeight != null || supplied(productWeightColumn)) {
        const weight = weightGrams(rawWeight)
        if (weight === undefined)
          throw invalid(`${code ? code + ' 的' : ''}重量需为大于 0 的数值，单位 g。`)
        setProductAttribute(row, productWeightColumn, weight)
      }
      return row
    }
    const rows = old.rows.map((r) => [...r])
    let savedRow: AttributeRow | null = null
    let savedIndex: number | null = data.index
    if (data.row === null) {
      if (data.index === null) throw invalid('删除产品时必须指定行号。')
      rows.splice(data.index, 1)
    } else if (data.index === null) {
      savedRow = normalizeRow(data.row)
      savedIndex = rows.length
      rows.push(savedRow)
    } else {
      savedRow = normalizeRow(data.row, rows[data.index])
      rows[data.index] = savedRow
    }
    syncProductAliases(rows, old.rows)
    this.rowsJson(rows)
    const fulfillment =
      data.fulfillmentRule === undefined
        ? null
        : prepareFulfillmentRuleWrite(this.env.DB, data.fulfillmentRule)
    const scope = data.salesPrefix === undefined ? null : await inventoryDeviceScope(this.env.DB)
    const sales = scope
      ? prepareSalesSkuTeamChange(this.env.DB, scope.sellerAccountId, data.salesPrefix)
      : undefined
    if (fulfillment) {
      const seller =
        scope?.sellerAccountId ??
        (await inventoryDeviceScope(this.env.DB).catch(() => null))?.sellerAccountId
      const existingPrefixes = seller
        ? await salesSkuTeamPrefixes(this.env.DB, seller).catch(() => [])
        : []
      const effectivePrefixes = sales
        ? [
            ...existingPrefixes.filter((entry) => entry.prefix !== sales.prefix),
            { prefix: sales.prefix, team: sales.team },
          ].sort((a, b) => b.prefix.length - a.prefix.length || a.prefix.localeCompare(b.prefix))
        : existingPrefixes
      const effectiveTeam = matchSkuTeam(fulfillment.rule.code, effectivePrefixes)
      const hasProduct = rows.some((row) => productCodeOf(row) === fulfillment.rule.code)
      const allowed =
        effectiveTeam !== 'jimei' &&
        (rows.some(
          (row) =>
            productCodeOf(row) === fulfillment.rule.code &&
            (fulfillment.rule.version ||
              isCGroupProduct(
                fulfillment.rule.code,
                String(row[0] ?? '')
                  .trim()
                  .toUpperCase(),
                effectiveTeam,
              )),
        ) ||
          effectiveTeam === 'c')
      if (!hasProduct || !allowed) throw invalid('请先确认分拣规则对应同一份清单中的 C 组产品。')
    }
    const now = Date.now()
    const next: SortConfig = {
      revision: data.revision + 1,
      rows,
      attributeKey: old.attributeKey,
      templateKey: old.templateKey,
      updatedAt: now,
    }
    const syncMaster = await hasProductMasterTables(this.env.DB)
    try {
      await this.env.DB.batch([
        ...this.versionStatements(next, data.revision, actor, now, fulfillment?.rule, sales, syncMaster),
        ...(fulfillment ? [fulfillment.statement] : []),
        ...(sales ? [sales.statement] : []),
      ])
    } catch {
      throw conflict(
        sales
          ? '销量归属与现有分组冲突，或产品清单已更新。请重新打开后再保存。'
          : fulfillment
            ? '产品资料或分拣规则已更新，请重新打开最新资料后再保存。'
            : '属性清单版本已变化，未覆盖其他人的修改，请刷新后重试。',
      )
    }
    return {
      revision: next.revision,
      updatedAt: now,
      index: savedIndex,
      row: savedRow,
      totalRows: rows.length,
    }
  }
  async batchSaveItems(
    role: string,
    input: unknown,
    actor: string,
  ): Promise<{
    revision: number
    updatedAt: number
    updatedCount: number
    insertedCount: number
    totalRows: number
    rows: AttributeRow[]
  }> {
    if (role !== 'admin' && role !== 'operator')
      throw new PublicError('FORBIDDEN', '仅运营和管理员可批量维护产品资料。', 403)
    const data = parse(batchItemsSaveSchema, input)
    const old = await this.config()
    if (!old) throw conflict('请先由管理员导入产品属性清单和分拣模板。')
    if (old.revision !== data.revision) throw conflict('属性清单版本已变化，请刷新后重试。')

    const seenIndices = new Set<number>()
    for (const item of data.items) {
      if (item.index !== null) {
        if (item.index >= old.rows.length) throw conflict('目标产品行已变化，请刷新后重试。')
        if (seenIndices.has(item.index)) throw invalid('同一批提交不能重复修改同一行产品。')
        seenIndices.add(item.index)
      }
    }

    const productCodeOf = (row: AttributeRow) =>
      String(row[2] ?? '')
        .trim()
        .toUpperCase()
    const normalizeRow = (source: AttributeRow, existing?: AttributeRow): AttributeRow => {
      const supplied = (index: number) => index < source.length
      const row = splitLegacyProductMeasurements(source, supplied)
      const code = productCodeOf(source)
      if (!code) throw invalid('产品资料缺少产品代码。')
      if (!supplied(11) && existing?.[11] != null) setProductAttribute(row, 11, existing[11])
      if (!supplied(12) && existing?.[12] != null) setProductAttribute(row, 12, existing[12])
      const factory = supplied(productFactoryColumn)
        ? row[productFactoryColumn]
        : existing?.[productFactoryColumn]
      if (factory != null && factory !== '' && !productFactory(factory))
        throw invalid('请选择有效的生产工厂。')
      if (factory != null)
        setProductAttribute(row, productFactoryColumn, productFactory(factory) ?? null)
      if (row[11] != null && row[11] !== '' && !parseCrystalPrintSize(row[11]))
        throw invalid('水晶标印花尺寸格式不正确。')
      if (row[12] != null && row[12] !== '' && !parseHeatPrintArea(row[12]))
        throw invalid('烫画印花区域请输入宽 × 高，单位 mm。')
      for (const { index, label } of productMeasurements) {
        const next = row[index] ?? (supplied(index) ? null : existing?.[index])
        if (next == null && !supplied(index)) continue
        const value = measurementMm(next)
        if (value === undefined) throw invalid(`${code} 的${label}需为大于 0 的数值，单位 mm。`)
        setProductAttribute(row, index, value)
      }
      const rawWeight =
        row[productWeightColumn] ??
        (supplied(productWeightColumn) ? null : existing?.[productWeightColumn])
      if (rawWeight != null || supplied(productWeightColumn)) {
        const weight = weightGrams(rawWeight)
        if (weight === undefined) throw invalid(`${code} 的重量需为大于 0 的数值，单位 g。`)
        setProductAttribute(row, productWeightColumn, weight)
      }
      return row
    }

    const rows = old.rows.map((r) => [...r])
    let updatedCount = 0
    let insertedCount = 0
    for (const item of data.items) {
      if (item.index === null) {
        rows.push(normalizeRow(item.row))
        insertedCount++
      } else {
        rows[item.index] = normalizeRow(item.row, rows[item.index])
        updatedCount++
      }
    }
    syncProductAliases(rows, old.rows)
    this.rowsJson(rows)

    const now = Date.now()
    const next: SortConfig = {
      revision: data.revision + 1,
      rows,
      attributeKey: old.attributeKey,
      templateKey: old.templateKey,
      updatedAt: now,
    }
    const syncMaster = await hasProductMasterTables(this.env.DB)
    try {
      await this.env.DB.batch(
        this.versionStatements(next, data.revision, actor, now, undefined, undefined, syncMaster),
      )
    } catch {
      throw conflict('属性清单版本已变化，未覆盖其他人的修改，请刷新后重试。')
    }
    return {
      revision: next.revision,
      updatedAt: now,
      updatedCount,
      insertedCount,
      totalRows: rows.length,
      rows,
    }
  }
  async preview(input: unknown): Promise<SortPlan> {
    const data = parse(previewSchema, input),
      config = await this.current(data.revision)
    try {
      return sortOrders(data.order as OrderInput, config.rows)
    } catch (e) {
      throw invalid(e instanceof Error ? e.message : '分拣数据无效。')
    }
  }
  async getRun(id: string): Promise<RunResult> {
    const r = await this.env.DB.prepare('SELECT result_key FROM order_sorting_runs WHERE id=?')
      .bind(id)
      .first<{ result_key: string }>()
    if (!r) throw new PublicError('NOT_FOUND', '没有找到这次分拣记录。', 404)
    const object = await this.env.ARCHIVE.get(r.result_key)
    if (!object) throw new PublicError('INTERNAL', '分拣结果暂时无法读取，请重试。', 503)
    return object.json<RunResult>()
  }
  async run(input: unknown, actor: string): Promise<RunResult> {
    const data = parse(runSchema, input),
      requestHash = await hash(JSON.stringify(data))
    const existing = await this.env.DB.prepare('SELECT request_hash FROM order_sorting_runs WHERE id=?')
      .bind(data.id)
      .first<{ request_hash: string }>()
    if (existing) {
      if (existing.request_hash !== requestHash) throw conflict('同一请求编号不能对应不同订单。')
      return this.getRun(data.id)
    }
    const config = await this.current(data.revision)
    let plan: SortPlan
    try {
      plan = sortOrders(data.order as OrderInput, config.rows)
    } catch (e) {
      throw invalid(e instanceof Error ? e.message : '订单数据无效。')
    }
    this.rowsJson(plan.attributes)
    const template = await this.env.DB.prepare(
      'SELECT content_hash FROM order_sorting_assets WHERE id=?',
    )
      .bind(config.templateKey)
      .first<{ content_hash: string }>()
    if (!template) throw new PublicError('INTERNAL', '分拣模板暂时无法读取，请重试。', 503)
    const fingerprints = await Promise.all(
      plan.groups.map(async (group) => ({
        name: group.filename,
        key: group.filename.toLowerCase(),
        hash: await hash(
          JSON.stringify({
            template: template.content_hash,
            date: plan.date,
            name: group.name,
            raw: group.raw,
            detail: group.detail,
          }),
        ),
      })),
    )
    for (const file of fingerprints) {
      const old = await this.env.DB.prepare(
        'SELECT fingerprint FROM order_sorting_outputs WHERE filename_key=?',
      )
        .bind(file.key)
        .first<{ fingerprint: string }>()
      if (old && old.fingerprint !== file.hash)
        throw conflict('同名订单内容不同：' + file.name + '。未生成本批文件或修改属性清单。')
    }
    const now = Date.now(),
      result: RunResult = {
        id: data.id,
        createdAt: now,
        filename: data.filename,
        revision: config.revision,
        attributeKey: config.attributeKey,
        templateKey: config.templateKey,
        plan,
      }
    const resultKey = 'order-sorting/results/' + crypto.randomUUID() + '.json'
    await this.env.ARCHIVE.put(resultKey, JSON.stringify(result), {
      httpMetadata: { contentType: 'application/json' },
    })
    const syncMaster = await hasProductMasterTables(this.env.DB)
    try {
      await this.env.DB.batch([
        ...this.versionStatements(
          { ...config, revision: config.revision + 1, rows: plan.attributes },
          config.revision,
          actor,
          now,
          undefined,
          undefined,
          syncMaster,
        ),
        this.env.DB.prepare('INSERT INTO order_sorting_runs VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(
          data.id,
          requestHash,
          resultKey,
          data.filename,
          plan.date,
          plan.groups.length,
          plan.totalRows,
          plan.totalUnits,
          config.revision,
          actor,
          now,
        ),
        ...fingerprints.map((file) =>
          this.env.DB.prepare(
            `INSERT INTO order_sorting_outputs VALUES(?,?,?,?) ON CONFLICT(filename_key) DO UPDATE SET fingerprint=CASE WHEN order_sorting_outputs.fingerprint=excluded.fingerprint THEN order_sorting_outputs.fingerprint ELSE NULL END`,
          ).bind(file.key, file.hash, file.name, data.id),
        ),
      ])
    } catch {
      const saved = await this.env.DB.prepare('SELECT request_hash FROM order_sorting_runs WHERE id=?')
        .bind(data.id)
        .first<{ request_hash: string }>()
      if (saved?.request_hash === requestHash) return this.getRun(data.id)
      if (saved) throw conflict('同一请求编号不能对应不同订单。')
      throw conflict('清单版本或同名订单已变化，本次未覆盖，请刷新后重新预览。')
    }
    return result
  }
  async asset(id: string) {
    const record = await this.env.DB.prepare('SELECT name FROM order_sorting_assets WHERE id=?')
      .bind(id)
      .first<{ name: string }>()
    if (!record) throw new PublicError('NOT_FOUND', '找不到这个工作簿。', 404)
    const object = await this.env.ARCHIVE.get('order-sorting/assets/' + id)
    if (!object) throw new PublicError('NOT_FOUND', '工作簿暂时无法读取。', 404)
    return { name: record.name, object }
  }
}
