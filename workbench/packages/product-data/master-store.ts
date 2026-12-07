import { MAX_MONTHLY_COST_UNITS, microsToNumber, parseToMicros } from '../contracts/money'
import type { AttributeRow, Cell } from '../order-sorting/rules'
import { type ProductFactory, productFactory, productFactoryColumn } from './factory'
import {
  measurementMm,
  productAttributeColumns,
  productWeightColumn,
  splitLegacyProductMeasurements,
  weightGrams,
} from './measurements'

const FACTORY_ID_BY_NAME: Record<ProductFactory, string> = {
  高璐工厂: 'factory:gaolu',
  王总工厂: 'factory:wangzong',
  石狮工厂: 'factory:shishi',
}

const FACTORY_NAME_BY_ID: Record<string, ProductFactory> = {
  'factory:gaolu': '高璐工厂',
  'factory:wangzong': '王总工厂',
  'factory:shishi': '石狮工厂',
}

export type StructuredProductRecord = {
  skuId: string
  productId: string
  productCode: string
  sampleSku: string | null
  skuNorm: string
  legacyRowIndex: number
  groupKey: string | null
  ownerLabel: string | null
  name: string | null
  specDesc: string | null
  material: string | null
  labelPriceMicros: number | null
  labelPriceRaw: string | null
  packaging: string | null
  accessories: string | null
  notes: string | null
  crystalPrintSize: string | null
  heatPrintArea: string | null
  factoryId: string | null
  factoryName: ProductFactory | null
  weightGrams: number | null
  thicknessMm: number | null
  lengthMm: number | null
  widthMm: number | null
  heightMm: number | null
  sourceRevision: number
  updatedAt: string
}

export type ProductAliasRecord = {
  aliasCode: string
  primaryCode: string
  productId: string | null
  source: 'system' | 'manual' | 'import'
}

export type MasterSyncSummary = {
  synced: boolean
  revision: number
  productCount: number
  skuCount: number
  skippedRows: number
  checksum: string
}

export type MasterReconcileMismatch = {
  rowIndex: number
  productCode: string
  field: string
  legacyValue: unknown
  structuredValue: unknown
}

export type MasterReconcileReport = {
  ok: boolean
  configRevision: number | null
  syncedRevision: number | null
  legacyRowCount: number
  structuredProductCount: number
  structuredSkuCount: number
  skippedRows: number
  mismatches: MasterReconcileMismatch[]
}

export function factoryIdForName(name: unknown): string | null {
  const factory = productFactory(name as Cell)
  return factory ? FACTORY_ID_BY_NAME[factory] : null
}

export function factoryNameForId(id: string | null | undefined): ProductFactory | null {
  if (!id) return null
  return FACTORY_NAME_BY_ID[id] ?? null
}

export function productIdForCode(code: string): string {
  return `prod:${code.trim().toUpperCase()}`
}

function cleanText(cell: Cell | undefined): string | null {
  if (cell === null || cell === undefined) return null
  const text = String(cell).trim()
  return text ? text : null
}

function preserveStringCell(cell: Cell | undefined): string | null {
  if (cell === null || cell === undefined) return null
  const text = String(cell)
  return text.trim() ? text.trim() : null
}

function parseLabelPrice(cell: Cell | undefined): {
  micros: number | null
  raw: string | null
} {
  if (cell === null || cell === undefined) return { micros: null, raw: null }
  if (typeof cell === 'number') {
    const micros = parseToMicros(cell, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
    return micros != null ? { micros, raw: null } : { micros: null, raw: String(cell) }
  }
  if (typeof cell === 'string') {
    const trimmed = cell.trim()
    if (!trimmed) return { micros: null, raw: null }
    if (!trimmed.startsWith('=')) {
      const micros = parseToMicros(trimmed, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
      if (micros != null) return { micros, raw: null }
    }
    return { micros: null, raw: trimmed }
  }
  return { micros: null, raw: String(cell) }
}

function parsePositiveNumber(
  value: Cell | undefined,
  parser: (v: Cell | undefined) => number | null | undefined,
): number | null {
  const parsed = parser(value)
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

type ParsedMasterPayload = {
  masters: Array<{
    productId: string
    productCode: string
    name: string | null
    groupKey: string | null
    ownerLabel: string | null
    material: string | null
    specDesc: string | null
    packaging: string | null
    accessories: string | null
    notes: string | null
    factoryId: string | null
  }>
  skus: Array<{
    skuId: string
    productId: string
    productCode: string
    sampleSku: string | null
    skuNorm: string
    legacyRowIndex: number
    groupKey: string | null
    ownerLabel: string | null
    name: string | null
    specDesc: string | null
    material: string | null
    labelPriceMicros: number | null
    labelPriceRaw: string | null
    packaging: string | null
    accessories: string | null
    notes: string | null
    crystalPrintSize: string | null
    heatPrintArea: string | null
    factoryId: string | null
  }>
  measurements: Array<{
    skuId: string
    productId: string
    weightGrams: number | null
    thicknessMm: number | null
    lengthMm: number | null
    widthMm: number | null
    heightMm: number | null
  }>
  skippedRows: number
  checksum: string
}

export function parseAttributeRowsToMasterData(rows: readonly AttributeRow[]): ParsedMasterPayload {
  const masterMap = new Map<string, ParsedMasterPayload['masters'][number]>()
  const skus: ParsedMasterPayload['skus'] = []
  const measurements: ParsedMasterPayload['measurements'] = []
  const skuKeyCounts = new Map<string, number>()
  let skippedRows = 0

  rows.forEach((rawRow, legacyRowIndex) => {
    const row = splitLegacyProductMeasurements(rawRow)
    const rawCode = cleanText(row[2])
    if (!rawCode) {
      skippedRows++
      return
    }
    const productCode = rawCode.toUpperCase()
    const productId = productIdForCode(productCode)
    const sampleSku = cleanText(row[3])
    const skuNorm = sampleSku ? sampleSku.toUpperCase() : ''

    const baseSkuKey = `${productCode}::${skuNorm}`
    const occurrence = skuKeyCounts.get(baseSkuKey) ?? 0
    skuKeyCounts.set(baseSkuKey, occurrence + 1)
    const skuId = occurrence === 0 ? `sku:${baseSkuKey}` : `sku:${baseSkuKey}#${occurrence}`

    const groupKey = cleanText(row[0])
    const ownerLabel = cleanText(row[1])
    const name = preserveStringCell(row[4])
    const specDesc = preserveStringCell(row[5])
    const material = preserveStringCell(row[6])
    const labelPrice = parseLabelPrice(row[7])
    const packaging = preserveStringCell(row[8])
    const accessories = preserveStringCell(row[9])
    const notes = preserveStringCell(row[10])
    const crystalPrintSize = preserveStringCell(row[11])
    const heatPrintArea = preserveStringCell(row[12])
    const factoryId = factoryIdForName(row[productFactoryColumn])

    const existingMaster = masterMap.get(productId)
    if (!existingMaster) {
      masterMap.set(productId, {
        productId,
        productCode,
        name,
        groupKey,
        ownerLabel,
        material,
        specDesc,
        packaging,
        accessories,
        notes,
        factoryId,
      })
    } else {
      if (!existingMaster.name && name) existingMaster.name = name
      if (!existingMaster.groupKey && groupKey) existingMaster.groupKey = groupKey
      if (!existingMaster.ownerLabel && ownerLabel) existingMaster.ownerLabel = ownerLabel
      if (!existingMaster.material && material) existingMaster.material = material
      if (!existingMaster.specDesc && specDesc) existingMaster.specDesc = specDesc
      if (!existingMaster.packaging && packaging) existingMaster.packaging = packaging
      if (!existingMaster.accessories && accessories) existingMaster.accessories = accessories
      if (!existingMaster.notes && notes) existingMaster.notes = notes
      if (!existingMaster.factoryId && factoryId) existingMaster.factoryId = factoryId
    }

    skus.push({
      skuId,
      productId,
      productCode,
      sampleSku,
      skuNorm,
      legacyRowIndex,
      groupKey,
      ownerLabel,
      name,
      specDesc,
      material,
      labelPriceMicros: labelPrice.micros,
      labelPriceRaw: labelPrice.raw,
      packaging,
      accessories,
      notes,
      crystalPrintSize,
      heatPrintArea,
      factoryId,
    })

    const weight = parsePositiveNumber(row[productWeightColumn], weightGrams)
    const thickness = parsePositiveNumber(row[13], measurementMm)
    const length = parsePositiveNumber(row[14], measurementMm)
    const width = parsePositiveNumber(row[15], measurementMm)
    const height = parsePositiveNumber(row[16], measurementMm)

    if (weight !== null || thickness !== null || length !== null || width !== null || height !== null) {
      measurements.push({
        skuId,
        productId,
        weightGrams: weight,
        thicknessMm: thickness,
        lengthMm: length,
        widthMm: width,
        heightMm: height,
      })
    }
  })

  const masters = [...masterMap.values()]
  const checksum = fnv1aHex(JSON.stringify({ skus, measurements }))
  return { masters, skus, measurements, skippedRows, checksum }
}

export function structuredSkuToAttributeRow(record: StructuredProductRecord): AttributeRow {
  const row: AttributeRow = Array.from({ length: productAttributeColumns }, () => null)
  row[0] = record.groupKey
  row[1] = record.ownerLabel
  row[2] = record.productCode
  row[3] = record.sampleSku
  row[4] = record.name
  row[5] = record.specDesc
  row[6] = record.material
  row[7] =
    record.labelPriceMicros !== null ? microsToNumber(record.labelPriceMicros) : record.labelPriceRaw
  row[8] = record.packaging
  row[9] = record.accessories
  row[10] = record.notes
  row[11] = record.crystalPrintSize
  row[12] = record.heatPrintArea
  row[13] = record.thicknessMm
  row[14] = record.lengthMm
  row[15] = record.widthMm
  row[16] = record.heightMm
  row[productFactoryColumn] = record.factoryName
  row[productWeightColumn] = record.weightGrams

  let end = row.length - 1
  while (end >= 11 && row[end] === null) end--
  return row.slice(0, end + 1)
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

/**
 * Prepare atomic D1 batch statements to synchronize structured master tables
 * (`product_masters`, `product_skus`, `product_measurements`, `product_aliases`,
 * `product_master_sync_state`) alongside an `order_sorting_config` write.
 */
export function prepareMasterSyncStatements(
  db: D1Database,
  rows: readonly AttributeRow[],
  revision: number,
  nowIso = new Date().toISOString(),
): { statements: D1PreparedStatement[]; summary: MasterSyncSummary } {
  const parsed = parseAttributeRowsToMasterData(rows)
  const statements: D1PreparedStatement[] = [
    db.prepare('DELETE FROM product_measurements'),
    db.prepare('DELETE FROM product_skus'),
    db.prepare('DELETE FROM product_masters'),
  ]

  for (const chunk of chunkArray(parsed.masters, 300)) {
    const payload = chunk.map((m) => [
      m.productId,
      m.productCode,
      m.name,
      m.groupKey,
      m.ownerLabel,
      m.material,
      m.specDesc,
      m.packaging,
      m.accessories,
      m.notes,
      m.factoryId,
    ])
    statements.push(
      db
        .prepare(
          `INSERT INTO product_masters(
            product_id, product_code, name, group_key, owner_label, material,
            spec_desc, packaging, accessories, notes, factory_id,
            status, source_revision, created_at, updated_at
          )
          SELECT
            json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'),
            json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'),
            json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]'),
            json_extract(value,'$[9]'), json_extract(value,'$[10]'),
            'active', ?, ?, ?
          FROM json_each(?)`,
        )
        .bind(revision, nowIso, nowIso, JSON.stringify(payload)),
    )
  }

  for (const chunk of chunkArray(parsed.skus, 250)) {
    const payload = chunk.map((s) => [
      s.skuId,
      s.productId,
      s.productCode,
      s.sampleSku,
      s.skuNorm,
      s.legacyRowIndex,
      s.groupKey,
      s.ownerLabel,
      s.name,
      s.specDesc,
      s.material,
      s.labelPriceMicros,
      s.labelPriceRaw,
      s.packaging,
      s.accessories,
      s.notes,
      s.crystalPrintSize,
      s.heatPrintArea,
      s.factoryId,
    ])
    statements.push(
      db
        .prepare(
          `INSERT INTO product_skus(
            sku_id, product_id, product_code, sample_sku, sku_norm, legacy_row_index,
            group_key, owner_label, name, spec_desc, material,
            label_price_micros, label_price_raw, packaging, accessories, notes,
            crystal_print_size, heat_print_area, factory_id,
            status, source_revision, updated_at
          )
          SELECT
            json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'),
            json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'),
            json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]'),
            json_extract(value,'$[9]'), json_extract(value,'$[10]'), json_extract(value,'$[11]'),
            json_extract(value,'$[12]'), json_extract(value,'$[13]'), json_extract(value,'$[14]'),
            json_extract(value,'$[15]'), json_extract(value,'$[16]'), json_extract(value,'$[17]'),
            json_extract(value,'$[18]'),
            'active', ?, ?
          FROM json_each(?)`,
        )
        .bind(revision, nowIso, JSON.stringify(payload)),
    )
  }

  for (const chunk of chunkArray(parsed.measurements, 300)) {
    const payload = chunk.map((m) => [
      m.skuId,
      m.productId,
      m.weightGrams,
      m.thicknessMm,
      m.lengthMm,
      m.widthMm,
      m.heightMm,
    ])
    statements.push(
      db
        .prepare(
          `INSERT INTO product_measurements(
            sku_id, product_id, weight_grams, thickness_mm, length_mm, width_mm, height_mm, updated_at
          )
          SELECT
            json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'),
            json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'),
            json_extract(value,'$[6]'), ?
          FROM json_each(?)`,
        )
        .bind(nowIso, JSON.stringify(payload)),
    )
  }

  statements.push(
    db
      .prepare(
        `UPDATE product_aliases
         SET product_id = (
           SELECT m.product_id FROM product_masters m WHERE m.product_code = product_aliases.primary_code
         ),
         updated_at = ?`,
      )
      .bind(nowIso),
    db
      .prepare(
        `INSERT INTO product_master_sync_state(
          singleton, synced_revision, row_count, product_count, sku_count, skipped_rows, checksum, synced_at
        ) VALUES(1, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(singleton) DO UPDATE SET
          synced_revision = excluded.synced_revision,
          row_count = excluded.row_count,
          product_count = excluded.product_count,
          sku_count = excluded.sku_count,
          skipped_rows = excluded.skipped_rows,
          checksum = excluded.checksum,
          synced_at = excluded.synced_at`,
      )
      .bind(
        revision,
        rows.length,
        parsed.masters.length,
        parsed.skus.length,
        parsed.skippedRows,
        parsed.checksum,
        nowIso,
      ),
  )

  return {
    statements,
    summary: {
      synced: true,
      revision,
      productCount: parsed.masters.length,
      skuCount: parsed.skus.length,
      skippedRows: parsed.skippedRows,
      checksum: parsed.checksum,
    },
  }
}

type SyncStateRow = {
  synced_revision: number
  row_count: number
  product_count: number
  sku_count: number
  skipped_rows: number
  checksum: string
  synced_at: string
}

type StructuredSkuDbRow = {
  sku_id: string
  product_id: string
  product_code: string
  sample_sku: string | null
  sku_norm: string
  legacy_row_index: number
  group_key: string | null
  owner_label: string | null
  name: string | null
  spec_desc: string | null
  material: string | null
  label_price_micros: number | null
  label_price_raw: string | null
  packaging: string | null
  accessories: string | null
  notes: string | null
  crystal_print_size: string | null
  heat_print_area: string | null
  factory_id: string | null
  factory_name: ProductFactory | null
  weight_grams: number | null
  thickness_mm: number | null
  length_mm: number | null
  width_mm: number | null
  height_mm: number | null
  source_revision: number
  updated_at: string
}

function mapStructuredRow(row: StructuredSkuDbRow): StructuredProductRecord {
  return {
    skuId: row.sku_id,
    productId: row.product_id,
    productCode: row.product_code,
    sampleSku: row.sample_sku,
    skuNorm: row.sku_norm,
    legacyRowIndex: row.legacy_row_index,
    groupKey: row.group_key,
    ownerLabel: row.owner_label,
    name: row.name,
    specDesc: row.spec_desc,
    material: row.material,
    labelPriceMicros: row.label_price_micros,
    labelPriceRaw: row.label_price_raw,
    packaging: row.packaging,
    accessories: row.accessories,
    notes: row.notes,
    crystalPrintSize: row.crystal_print_size,
    heatPrintArea: row.heat_print_area,
    factoryId: row.factory_id,
    factoryName: row.factory_name ?? factoryNameForId(row.factory_id),
    weightGrams: row.weight_grams,
    thicknessMm: row.thickness_mm,
    lengthMm: row.length_mm,
    widthMm: row.width_mm,
    heightMm: row.height_mm,
    sourceRevision: row.source_revision,
    updatedAt: row.updated_at,
  }
}

function isMissingMasterTable(error: unknown): boolean {
  return (
    error instanceof Error &&
    /no such table:\s*product_(?:masters|skus|measurements|factories|aliases|master_sync_state)/i.test(
      error.message,
    )
  )
}

export async function hasProductMasterTables(db: D1Database): Promise<boolean> {
  try {
    const found = await db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='product_master_sync_state'",
      )
      .first<{ ok: number }>()
    return found?.ok === 1
  } catch {
    return false
  }
}

/**
 * Idempotently backfill structured product master tables from `order_sorting_config.rows_json`.
 * Safe for both empty databases (returns synced=false, revision=0) and upgraded databases.
 */
export async function backfillProductMasterFromLegacy(
  db: D1Database,
  options: { force?: boolean; nowIso?: string } = {},
): Promise<MasterSyncSummary> {
  const config = await db
    .prepare('SELECT revision, rows_json FROM order_sorting_config WHERE singleton=1')
    .first<{ revision: number; rows_json: string }>()
  if (!config) {
    return {
      synced: false,
      revision: 0,
      productCount: 0,
      skuCount: 0,
      skippedRows: 0,
      checksum: fnv1aHex('empty'),
    }
  }

  const syncState = await db
    .prepare('SELECT * FROM product_master_sync_state WHERE singleton=1')
    .first<SyncStateRow>()

  if (!options.force && syncState && syncState.synced_revision === config.revision) {
    return {
      synced: false,
      revision: syncState.synced_revision,
      productCount: syncState.product_count,
      skuCount: syncState.sku_count,
      skippedRows: syncState.skipped_rows,
      checksum: syncState.checksum,
    }
  }

  const rows = JSON.parse(config.rows_json) as AttributeRow[]
  const { statements, summary } = prepareMasterSyncStatements(
    db,
    rows,
    config.revision,
    options.nowIso ?? new Date().toISOString(),
  )
  await db.batch(statements)
  return summary
}

/**
 * Read structured products from `product_skus` + `product_measurements` + `product_factories`.
 * Optionally backfills from legacy `order_sorting_config` when out of sync.
 */
export async function readStructuredProducts(
  db: D1Database,
  options: {
    autoBackfill?: boolean
    search?: string
    factory?: string
    groupKey?: string
    ownerLabel?: string
    productCode?: string
  } = {},
): Promise<{
  revision: number
  items: StructuredProductRecord[]
  aliases: ProductAliasRecord[]
}> {
  if (options.autoBackfill) {
    await backfillProductMasterFromLegacy(db)
  }

  const where: string[] = []
  const bindings: unknown[] = []

  if (options.productCode) {
    where.push('s.product_code = ?')
    bindings.push(options.productCode.trim().toUpperCase())
  }
  if (options.factory) {
    const fId = factoryIdForName(options.factory)
    if (fId) {
      where.push('s.factory_id = ?')
      bindings.push(fId)
    }
  }
  if (options.groupKey) {
    where.push('s.group_key = ?')
    bindings.push(options.groupKey.trim())
  }
  if (options.ownerLabel) {
    where.push('s.owner_label = ?')
    bindings.push(options.ownerLabel.trim())
  }
  if (options.search?.trim()) {
    const pattern = `%${options.search.trim().toLowerCase()}%`
    where.push(
      "(LOWER(s.product_code) LIKE ? OR LOWER(COALESCE(s.sample_sku, '')) LIKE ? OR LOWER(COALESCE(s.name, '')) LIKE ? OR LOWER(COALESCE(s.owner_label, '')) LIKE ?)",
    )
    bindings.push(pattern, pattern, pattern, pattern)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const [syncState, rowsResult, aliasesResult] = await Promise.all([
    db.prepare('SELECT synced_revision FROM product_master_sync_state WHERE singleton=1').first<{
      synced_revision: number
    }>(),
    db
      .prepare(
        `SELECT
          s.sku_id, s.product_id, s.product_code, s.sample_sku, s.sku_norm, s.legacy_row_index,
          s.group_key, s.owner_label, s.name, s.spec_desc, s.material,
          s.label_price_micros, s.label_price_raw, s.packaging, s.accessories, s.notes,
          s.crystal_print_size, s.heat_print_area, s.factory_id, f.name AS factory_name,
          m.weight_grams, m.thickness_mm, m.length_mm, m.width_mm, m.height_mm,
          s.source_revision, s.updated_at
        FROM product_skus s
        LEFT JOIN product_measurements m ON m.sku_id = s.sku_id
        LEFT JOIN product_factories f ON f.factory_id = s.factory_id
        ${whereSql}
        ORDER BY s.legacy_row_index ASC`,
      )
      .bind(...bindings)
      .all<StructuredSkuDbRow>(),
    db
      .prepare(
        'SELECT alias_code AS aliasCode, primary_code AS primaryCode, product_id AS productId, source FROM product_aliases ORDER BY primary_code, alias_code',
      )
      .all<ProductAliasRecord>(),
  ])

  return {
    revision: syncState?.synced_revision ?? 0,
    items: rowsResult.results.map(mapStructuredRow),
    aliases: aliasesResult.results,
  }
}

/**
 * Compatibility helper for `records.ts`: if structured tables are synced at `expectedRevision`
 * with zero skipped rows, returns reconstructed `AttributeRow[]` from the structured tables.
 * Otherwise returns `null` so caller falls back seamlessly to `order_sorting_config.rows_json`.
 */
export async function readStructuredAttributeRowsAtRevision(
  db: D1Database,
  expectedRevision: number,
): Promise<AttributeRow[] | null> {
  try {
    const state = await db
      .prepare('SELECT synced_revision, skipped_rows FROM product_master_sync_state WHERE singleton=1')
      .first<{ synced_revision: number; skipped_rows: number }>()
    if (!state || state.synced_revision !== expectedRevision || state.skipped_rows > 0) {
      return null
    }
    const { items } = await readStructuredProducts(db)
    return items.map(structuredSkuToAttributeRow)
  } catch (error) {
    if (isMissingMasterTable(error)) return null
    throw error
  }
}

/**
 * Reconcile legacy `order_sorting_config.rows_json` against structured master tables,
 * reporting exact field-level differences if any exist.
 */
export async function reconcileProductMaster(db: D1Database): Promise<MasterReconcileReport> {
  const [config, syncState, structured] = await Promise.all([
    db
      .prepare('SELECT revision, rows_json FROM order_sorting_config WHERE singleton=1')
      .first<{ revision: number; rows_json: string }>(),
    db.prepare('SELECT * FROM product_master_sync_state WHERE singleton=1').first<SyncStateRow>(),
    readStructuredProducts(db),
  ])

  const legacyRows = config ? (JSON.parse(config.rows_json) as AttributeRow[]) : []
  const expected = parseAttributeRowsToMasterData(legacyRows)
  const actualByIndex = new Map(structured.items.map((item) => [item.legacyRowIndex, item]))
  const expectedMeasBySku = new Map(expected.measurements.map((m) => [m.skuId, m]))
  const mismatches: MasterReconcileMismatch[] = []

  const compare = (
    rowIndex: number,
    productCode: string,
    field: string,
    legacyValue: unknown,
    structuredValue: unknown,
  ) => {
    if ((legacyValue ?? null) !== (structuredValue ?? null)) {
      mismatches.push({ rowIndex, productCode, field, legacyValue, structuredValue })
    }
  }

  for (const exp of expected.skus) {
    const act = actualByIndex.get(exp.legacyRowIndex)
    if (!act) {
      mismatches.push({
        rowIndex: exp.legacyRowIndex,
        productCode: exp.productCode,
        field: 'row',
        legacyValue: exp.skuId,
        structuredValue: null,
      })
      continue
    }
    compare(exp.legacyRowIndex, exp.productCode, 'productCode', exp.productCode, act.productCode)
    compare(exp.legacyRowIndex, exp.productCode, 'sampleSku', exp.sampleSku, act.sampleSku)
    compare(exp.legacyRowIndex, exp.productCode, 'groupKey', exp.groupKey, act.groupKey)
    compare(exp.legacyRowIndex, exp.productCode, 'ownerLabel', exp.ownerLabel, act.ownerLabel)
    compare(exp.legacyRowIndex, exp.productCode, 'name', exp.name, act.name)
    compare(exp.legacyRowIndex, exp.productCode, 'specDesc', exp.specDesc, act.specDesc)
    compare(exp.legacyRowIndex, exp.productCode, 'material', exp.material, act.material)
    compare(
      exp.legacyRowIndex,
      exp.productCode,
      'labelPriceMicros',
      exp.labelPriceMicros,
      act.labelPriceMicros,
    )
    compare(exp.legacyRowIndex, exp.productCode, 'labelPriceRaw', exp.labelPriceRaw, act.labelPriceRaw)
    compare(exp.legacyRowIndex, exp.productCode, 'factoryId', exp.factoryId, act.factoryId)
    const expMeas = expectedMeasBySku.get(exp.skuId)
    compare(
      exp.legacyRowIndex,
      exp.productCode,
      'weightGrams',
      expMeas?.weightGrams ?? null,
      act.weightGrams,
    )
    compare(
      exp.legacyRowIndex,
      exp.productCode,
      'thicknessMm',
      expMeas?.thicknessMm ?? null,
      act.thicknessMm,
    )
    compare(exp.legacyRowIndex, exp.productCode, 'lengthMm', expMeas?.lengthMm ?? null, act.lengthMm)
    compare(exp.legacyRowIndex, exp.productCode, 'widthMm', expMeas?.widthMm ?? null, act.widthMm)
    compare(exp.legacyRowIndex, exp.productCode, 'heightMm', expMeas?.heightMm ?? null, act.heightMm)
  }

  const masterCountRow = await db
    .prepare('SELECT COUNT(*) AS total FROM product_masters')
    .first<{ total: number }>()

  const revisionMatched =
    config === null
      ? syncState === null && structured.items.length === 0
      : syncState?.synced_revision === config.revision

  return {
    ok: revisionMatched && mismatches.length === 0 && structured.items.length === expected.skus.length,
    configRevision: config?.revision ?? null,
    syncedRevision: syncState?.synced_revision ?? null,
    legacyRowCount: legacyRows.length,
    structuredProductCount: masterCountRow?.total ?? 0,
    structuredSkuCount: structured.items.length,
    skippedRows: expected.skippedRows,
    mismatches,
  }
}
