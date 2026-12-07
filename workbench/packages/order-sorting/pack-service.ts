import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { inventoryDeviceScope } from '../inventory-sync/connection'
import { hasProductMasterTables, prepareMasterSyncStatements } from '../product-data/master-store'
import { productAttributeRows, readProductRecords } from '../product-data/records'
import { checkPackLabelQuantity } from './pack-label-limits'
import { isPackOrderDate, packDateFromFilename, parsePackSource } from './pack-source'
import type { PackBatch, PackBatchPage, PackDevice, PackLabel, PackOrderDay } from './pack-types'
import { type OrderRow, type SortPlan, sortOrders } from './rules'

const invalid = () =>
  new PublicError('INVALID_INPUT', 'Pack 文件或参数无效，请检查文件类型、数量与大小。', 400)
const conflict = (message: string) => new PublicError('CONFLICT', message, 409)
const missing = () => new PublicError('NOT_FOUND', '没有找到这个 Pack 批次或标签。', 404)
const unavailable = () =>
  new PublicError('UNAVAILABLE', 'Pack 归档暂时不可用，请保留原文件后重试。', 503)
const filename = (extension: string) =>
  z
    .string()
    .min(1)
    .max(200)
    .refine(
      (name) =>
        !/[\\/]/.test(name) &&
        ![...name].some((c) => c.charCodeAt(0) < 32) &&
        name.toLowerCase().endsWith(extension),
    )
const base64 = z
  .string()
  .min(8)
  .max(16_000_000)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/)
const importSchema = z
  .object({ requestId: z.uuid(), filename: filename('.xlsx'), base64, warehouse: z.literal('A1C5') })
  .strict()
const manualSchema = importSchema.extend({ warehouse: z.literal('A1C5').default('A1C5') })
const labelSchema = z
  .object({ rowIndex: z.number().int().min(0).max(9999), filename: filename('.pdf'), base64 })
  .strict()
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) throw invalid()
  return result.data
}
function decode(value: string) {
  try {
    const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
    if (bytes.length > 12_000_000 || bytes.length < 8) throw invalid()
    return bytes
  } catch {
    throw invalid()
  }
}
async function hash(value: string | Uint8Array) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
}
const scopeDigest = (scope: { sellerAccountId: string; marketplaceId: string; warehouseCode: string }) =>
  hash(JSON.stringify([scope.sellerAccountId, scope.marketplaceId, scope.warehouseCode]))
async function scopeKey(device: PackDevice) {
  let scope: { sellerAccountId: string; marketplaceId: string; warehouseCode: string }
  try {
    scope = parse(
      z
        .object({
          sellerAccountId: z.string().min(1),
          marketplaceId: z.string().min(1),
          warehouseCode: z.literal('A1C5'),
        })
        .strict(),
      JSON.parse(device.scope_json),
    )
  } catch {
    throw new PublicError('FORBIDDEN', '设备没有此仓库的 Pack 权限。', 403)
  }
  return scopeDigest(scope)
}
const identity = (row: OrderRow) => JSON.stringify([row[3], row[1], row[2]])
const excludedFrame = (sku: string) => /^HUC\.FGGXHK(?:[.-]|$)/i.test(sku)
const observedRow = (row: OrderRow) => [row[3], row[1], row[2], row[4]] as const
const exportIdentity = (date: string, rows: OrderRow[]) =>
  hash(JSON.stringify([date, [...new Set(rows.map((row) => JSON.stringify(observedRow(row))))].sort()]))
type ImportSource = z.output<typeof importSchema>
type ExportIdentity = { date: string; canonical: string; snapshot: string }
type Env = { DB: D1Database; ARCHIVE: R2Bucket }
type BatchRecord = {
  id: string
  scope_key: string
  source_hash: string
  source_key: string
  result_key: string
  filename: string
  created_at: number
  order_date: string | null
  batch_number: number | null
  source_indexed: number
}
type RequestRecord = { source_hash: string; batch_id: string; order_date: string | null }
type ObservedRow = { sku: string; fnsku: string; transfer_id: string; units: number }
type LabelRecord = {
  row_index: number
  sha256: string | null
  object_key: string | null
  filename: string
}

export class PackOrders {
  constructor(private readonly env: Env) {}

  private async put(key: string, value: string | Uint8Array, type: string) {
    try {
      await this.env.ARCHIVE.put(key, value, { httpMetadata: { contentType: type } })
    } catch {
      throw unavailable()
    }
  }
  private async record(id: string, scope?: string): Promise<BatchRecord> {
    const record = await this.env.DB.prepare('SELECT * FROM pack_order_batches WHERE id=?')
      .bind(id)
      .first<BatchRecord>()
    if (!record || (scope !== undefined && record.scope_key !== scope)) throw missing()
    return record
  }
  private async currentScope() {
    return scopeDigest(await inventoryDeviceScope(this.env.DB))
  }
  private async request(scope: string, id: string, sourceHash: string, date?: string) {
    const record = await this.env.DB.prepare(
      `SELECT r.source_hash,r.batch_id,b.order_date FROM pack_order_requests r
       JOIN pack_order_batches b ON b.id=r.batch_id WHERE r.scope_key=? AND r.request_id=?`,
    )
      .bind(scope, id)
      .first<RequestRecord>()
    if (
      record &&
      (record.source_hash !== sourceHash || (date && record.order_date && date !== record.order_date))
    )
      throw conflict('同一请求编号不能对应不同订单文件或日期。')
    return record
  }
  private async replay(scope: string, requestId: string, sourceHash: string, keys: ExportIdentity) {
    const request = await this.request(scope, requestId, sourceHash, keys.date)
    if (request) return this.view(request.batch_id)
    const batch = await this.env.DB.prepare(
      `SELECT id FROM pack_order_batches WHERE scope_key=? AND
        (export_hash=? OR (export_hash=? AND source_indexed=0 AND (order_date=? OR order_date IS NULL)))`,
    )
      .bind(scope, keys.canonical, keys.snapshot, keys.date)
      .first<{ id: string }>()
    if (!batch) return null
    // Each replay request gets its own immutable mapping, including other devices.
    await this.env.DB.prepare(
      'INSERT INTO pack_order_requests(scope_key,request_id,source_hash,batch_id) VALUES(?,?,?,?) ON CONFLICT(scope_key,request_id) DO NOTHING',
    )
      .bind(scope, requestId, sourceHash, batch.id)
      .run()
    const saved = await this.request(scope, requestId, sourceHash, keys.date)
    return this.view(saved!.batch_id)
  }
  async import(device: PackDevice, input: unknown): Promise<PackBatch> {
    const data = parse(importSchema, input)
    return this.importSource(
      data,
      await scopeKey(device),
      `pack-device:${device.id}`,
      packDateFromFilename(data.filename),
    )
  }
  async importManual(actor: string, input: unknown): Promise<PackBatch> {
    const data = parse(manualSchema, input)
    const date = packDateFromFilename(data.filename, true)
    return this.importSource(data, await this.currentScope(), `pack-session:${actor}`, date)
  }
  private async importSource(
    data: ImportSource,
    scope: string,
    actor: string,
    filenameDate?: string,
  ): Promise<PackBatch> {
    const replayView = (batch: PackBatch) => (filenameDate ? { ...batch, replayed: true } : batch)
    const bytes = decode(data.base64)
    if (bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) throw invalid()
    const sourceHash = await hash(bytes)
    const known = await this.request(scope, data.requestId, sourceHash, filenameDate)
    if (known) return replayView(await this.view(known.batch_id))
    const { order, snapshot } = await parsePackSource(bytes, data.warehouse, filenameDate)
    const snapshotHash = await hash(snapshot)
    const exportHash = filenameDate ? await exportIdentity(order.date, order.rows) : snapshotHash
    const exportKeys = { date: order.date, canonical: exportHash, snapshot: snapshotHash }
    const replay = await this.replay(scope, data.requestId, sourceHash, exportKeys)
    if (replay) return replayView(replay)
    const sourceKey = `order-sorting/pack/sources/${scope}/${sourceHash}.xlsx`
    await this.put(sourceKey, bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    await this.put(
      `order-sorting/pack/sources/${scope}/${sourceHash}.json`,
      snapshot,
      'application/json',
    )
    // A losing transaction retries from the current attributes AND row ledger.
    // D1.batch is atomic: CHECK/unique failures roll back the entire attempt.
    for (let attempt = 0; attempt < 6; attempt++) {
      const replayed = await this.replay(scope, data.requestId, sourceHash, exportKeys)
      if (replayed) return replayView(replayed)
      const config = await readProductRecords(this.env.DB)
      if (!config) throw conflict('请先由管理员导入产品属性清单和分拣模板。')
      const keys = [...new Set(order.rows.map(identity))],
        previous = new Map<string, number>()
      for (let start = 0; start < keys.length; start += 100) {
        const records = await this.env.DB.prepare(
          'SELECT identity_key,units FROM pack_order_rows WHERE scope_key=? AND identity_key IN (SELECT value FROM json_each(?))',
        )
          .bind(scope, JSON.stringify(keys.slice(start, start + 100)))
          .all<{ identity_key: string; units: number }>()
        for (const record of records.results) previous.set(record.identity_key, record.units)
      }
      const variants = new Map<string, Set<number>>()
      for (const row of order.rows) {
        const key = identity(row),
          quantities = variants.get(key) ?? new Set<number>()
        quantities.add(row[4])
        variants.set(key, quantities)
      }
      const conflicts: PackBatch['conflicts'] = [],
        fresh: { row: OrderRow; rowIndex: number }[] = []
      let skippedRows = 0
      const seen = new Set<string>()
      order.rows.forEach((row, rowIndex) => {
        const key = identity(row),
          old = previous.get(key)
        if ((old !== undefined && old !== row[4]) || variants.get(key)!.size > 1) {
          conflicts.push({
            rowIndex,
            sku: row[1],
            fnsku: row[2],
            transferId: row[3],
            previousUnits: old ?? [...variants.get(key)!].find((q) => q !== row[4])!,
            units: row[4],
          })
        } else if (old !== undefined || seen.has(key)) skippedRows++
        else {
          fresh.push({ row, rowIndex })
          seen.add(key)
        }
      })
      let plan: SortPlan | null = null
      try {
        if (fresh.length)
          plan = sortOrders(
            { date: order.date, rows: fresh.map((r) => r.row) },
            productAttributeRows(config),
            filenameDate ? excludedFrame : undefined,
          )
      } catch {
        throw new PublicError(
          'INVALID_INPUT',
          '当前属性清单存在分类冲突或无效分类名称，请在 ERP 检查后重试。',
          400,
        )
      }
      for (const group of plan?.groups ?? []) checkPackLabelQuantity(group)
      const rowsJson = plan ? JSON.stringify(plan.attributes) : config.rows_json
      if (new TextEncoder().encode(rowsJson).length > 900_000) throw invalid()
      const grouped = new Map<string, string>()
      for (const group of plan?.groups ?? [])
        for (const row of group.raw) grouped.set(identity(row), group.name)
      const labels: PackLabel[] = fresh.map(({ row, rowIndex }) => ({
        rowIndex,
        sku: row[1],
        fnsku: row[2],
        transferId: row[3],
        units: row[4],
        group: grouped.get(identity(row))!,
        filename: `row-${rowIndex + 1}.pdf`,
        received: false,
      }))
      const id = crypto.randomUUID(),
        now = Date.now()
      const result: PackBatch = {
        id,
        createdAt: now,
        filename: data.filename,
        date: order.date,
        state: fresh.length ? 'LABELS_PENDING' : 'NO_NEW',
        totalRows: order.rows.length,
        newRows: fresh.length,
        skippedRows,
        conflicts,
        plan,
        templateKey: config.template_key,
        labels,
        sourceHash,
      }
      const resultKey = `order-sorting/pack/batches/${id}/result.json`
      await this.put(resultKey, JSON.stringify(result), 'application/json')
      const statements = [
        this.env.DB.prepare(
          `INSERT INTO pack_order_batches(id,scope_key,export_hash,source_hash,source_key,result_key,filename,created_at,guard,order_date,batch_number,source_indexed)
           VALUES(?,?,?,?,?,?,?,?,CASE WHEN (SELECT revision FROM order_sorting_config WHERE singleton=1)=? THEN 1 ELSE 0 END,?,
             CASE WHEN ? THEN (SELECT COALESCE(MAX(batch_number),0)+1 FROM pack_order_batches WHERE scope_key=? AND order_date=?) END,1)`,
        ).bind(
          id,
          scope,
          exportHash,
          sourceHash,
          sourceKey,
          resultKey,
          data.filename,
          now,
          config.revision,
          order.date,
          fresh.length ? 1 : 0,
          scope,
          order.date,
        ),
      ]
      if (plan) {
        const syncMaster = await hasProductMasterTables(this.env.DB)
        const masterSync = syncMaster
          ? prepareMasterSyncStatements(
              this.env.DB,
              plan.attributes,
              config.revision + 1,
              new Date(now).toISOString(),
            )
          : null
        statements.push(
          this.env.DB.prepare(
            `INSERT INTO order_sorting_versions(revision,rows_json,attribute_key,template_key,actor,created_at,guard) VALUES(?,?,?,?,?,?,CASE WHEN (SELECT revision FROM order_sorting_config WHERE singleton=1)=? THEN 1 ELSE 0 END)`,
          ).bind(
            config.revision + 1,
            rowsJson,
            config.attribute_key,
            config.template_key,
            actor,
            now,
            config.revision,
          ),
        )
        statements.push(
          this.env.DB.prepare(
            'UPDATE order_sorting_config SET revision=?,rows_json=?,updated_at=? WHERE singleton=1 AND revision=?',
          ).bind(config.revision + 1, rowsJson, now, config.revision),
        )
        if (masterSync) statements.push(...masterSync.statements)
      }
      statements.push(
        this.env.DB.prepare(
          'INSERT INTO pack_order_requests(scope_key,request_id,source_hash,batch_id) VALUES(?,?,?,?)',
        ).bind(scope, data.requestId, sourceHash, id),
      )
      for (let offset = 0; offset < fresh.length; offset += 100) {
        const part = fresh.slice(offset, offset + 100)
        statements.push(
          this.env.DB.prepare(
            `INSERT INTO pack_order_rows(scope_key,identity_key,units,batch_id,row_index)
             SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),?,json_extract(value,'$[2]') FROM json_each(?)`,
          ).bind(
            scope,
            id,
            JSON.stringify(part.map(({ row, rowIndex }) => [identity(row), row[4], rowIndex])),
          ),
        )
        statements.push(
          this.env.DB.prepare(
            `INSERT INTO pack_order_labels(batch_id,row_index,filename)
             SELECT ?,value,'row-' || (value+1) || '.pdf' FROM json_each(?)`,
          ).bind(id, JSON.stringify(part.map(({ rowIndex }) => rowIndex))),
        )
      }
      for (let offset = 0; offset < order.rows.length; offset += 100) {
        statements.push(
          this.env.DB.prepare(
            `INSERT INTO pack_order_observed_rows(scope_key,transfer_id,sku,fnsku,units)
           SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]')
           FROM json_each(?) WHERE 1 ON CONFLICT(scope_key,transfer_id,sku,fnsku) DO NOTHING`,
          ).bind(scope, JSON.stringify(order.rows.slice(offset, offset + 100).map(observedRow))),
        )
      }
      try {
        await this.env.DB.batch(statements)
      } catch {
        // A replay may have won while this import was preparing its archive.
        const saved = await this.replay(scope, data.requestId, sourceHash, exportKeys)
        if (saved) return replayView(saved)
        continue
      }
      const saved = await this.record(id)
      if (saved.batch_number != null) result.batchNumber = saved.batch_number
      return result
    }
    throw conflict('订单或属性清单正在更新，本次尚未提交，请重试同一请求。')
  }
  async get(device: PackDevice, id: string): Promise<PackBatch> {
    return this.read(await this.record(id, await scopeKey(device)))
  }
  private async read(record: BatchRecord): Promise<PackBatch> {
    let result: PackBatch
    try {
      const object = await this.env.ARCHIVE.get(record.result_key)
      if (!object) throw unavailable()
      result = await object.json<PackBatch>()
    } catch {
      throw unavailable()
    }
    if (record.order_date) result.date = record.order_date
    if (record.batch_number != null) result.batchNumber = record.batch_number
    const received = await this.env.DB.prepare(
      'SELECT row_index,sha256,filename FROM pack_order_labels WHERE batch_id=?',
    )
      .bind(record.id)
      .all<LabelRecord>()
    const slots = new Map(received.results.map((row) => [row.row_index, row]))
    result.labels = result.labels.map((label) => ({
      ...label,
      received: Boolean(slots.get(label.rowIndex)?.sha256),
      filename: slots.get(label.rowIndex)?.filename ?? label.filename,
    }))
    result.state =
      result.newRows === 0
        ? 'NO_NEW'
        : result.labels.every((label) => label.received)
          ? 'READY'
          : 'LABELS_PENDING'
    return result
  }
  async view(id: string): Promise<PackBatch> {
    return this.read(await this.record(id))
  }
  private async orderContext(scope: string, date: string, batches: PackBatch[]) {
    const ids = [...new Set(batches.flatMap((batch) => batch.labels.map((label) => label.transferId)))]
    if (!ids.length) return []
    const targets = new Set(ids)
    const rows = new Map<string, OrderRow>()
    const legacyRecords = new Map<string, BatchRecord>()
    const sameDay = await this.env.DB.prepare(
      'SELECT * FROM pack_order_batches WHERE scope_key=? AND order_date=? AND source_indexed=0',
    )
      .bind(scope, date)
      .all<BatchRecord>()
    for (const record of sameDay.results) legacyRecords.set(record.id, record)
    for (let offset = 0; offset < ids.length; offset += 500) {
      const part = JSON.stringify(ids.slice(offset, offset + 500))
      const [observed, old] = await Promise.all([
        this.env.DB.prepare(
          `SELECT transfer_id,sku,fnsku,units FROM pack_order_observed_rows
           WHERE scope_key=? AND transfer_id IN (SELECT value FROM json_each(?))`,
        )
          .bind(scope, part)
          .all<ObservedRow>(),
        this.env.DB.prepare(
          `SELECT * FROM pack_order_batches WHERE scope_key=? AND source_indexed=0 AND id IN
           (SELECT batch_id FROM pack_order_rows WHERE scope_key=? AND json_extract(identity_key,'$[0]') IN (SELECT value FROM json_each(?)))`,
        )
          .bind(scope, scope, part)
          .all<BatchRecord>(),
      ])
      for (const record of old.results) legacyRecords.set(record.id, record)
      for (const { transfer_id, sku, fnsku, units } of observed.results) {
        const row: OrderRow = [null, sku, fnsku, transfer_id, units]
        rows.set(identity(row), row)
      }
    }
    for (const record of legacyRecords.values()) {
      const { object } = await this.source(record.id)
      const bytes = new Uint8Array(await object.arrayBuffer())
      if ((await hash(bytes)) !== record.source_hash) throw unavailable()
      const { order } = await parsePackSource(bytes, 'A1C5')
      for (const row of order.rows) if (targets.has(row[3])) rows.set(identity(row), row)
    }
    // Accepted rows carry the original units/title even if a later observation disagrees.
    for (const batch of batches)
      for (const group of batch.plan?.groups ?? [])
        for (const row of group.raw) rows.set(identity(row), row)
    return [...rows.values()]
  }
  async orderRowsForBatch(id: string): Promise<OrderRow[]> {
    const scope = await this.currentScope()
    const batch = await this.read(await this.record(id, scope))
    return this.orderContext(scope, batch.date, [batch])
  }
  async recentDates() {
    const scope = await this.currentScope()
    const { results } = await this.env.DB.prepare(
      `SELECT order_date AS date, COUNT(*) AS batchCount FROM pack_order_batches
       WHERE scope_key=? AND order_date IS NOT NULL AND batch_number IS NOT NULL
       GROUP BY order_date ORDER BY MAX(created_at) DESC, order_date DESC LIMIT 12`,
    )
      .bind(scope)
      .all<{ date: string; batchCount: number }>()
    return results
  }
  async orderDateForBatch(id: string) {
    const record = await this.record(id, await this.currentScope())
    return { date: record.order_date ?? (await this.read(record)).date }
  }
  async day(date: string): Promise<PackOrderDay> {
    if (!isPackOrderDate(date)) throw invalid()
    const scope = await this.currentScope()
    const records = await this.env.DB.prepare(
      'SELECT * FROM pack_order_batches WHERE scope_key=? AND order_date=? AND batch_number IS NOT NULL ORDER BY batch_number',
    )
      .bind(scope, date)
      .all<BatchRecord>()
    const batches = await Promise.all(records.results.map((record) => this.read(record)))
    return { date, batches, orderRows: await this.orderContext(scope, date, batches) }
  }
  async list(input: unknown = null): Promise<PackBatchPage> {
    const cursor = parse(
      z.object({ time: z.number().int().nonnegative(), id: z.uuid() }).strict().nullable(),
      input,
    )
    const query = this.env.DB.prepare(
      `SELECT * FROM pack_order_batches ${cursor ? 'WHERE created_at < ? OR (created_at = ? AND id < ?)' : ''} ORDER BY created_at DESC,id DESC LIMIT 101`,
    )
    const records = await (cursor
      ? query.bind(cursor.time, cursor.time, cursor.id)
      : query
    ).all<BatchRecord>()
    const page = records.results.slice(0, 100),
      last = page.at(-1)
    return {
      batches: await Promise.all(page.map((record) => this.read(record))),
      next: records.results.length > 100 && last ? { time: last.created_at, id: last.id } : null,
    }
  }
  async source(id: string) {
    const record = await this.record(id)
    try {
      const object = await this.env.ARCHIVE.get(record.source_key)
      if (!object) throw unavailable()
      return { name: record.filename, object }
    } catch {
      throw unavailable()
    }
  }
  async label(device: PackDevice, id: string, input: unknown): Promise<PackBatch> {
    const data = parse(labelSchema, input),
      record = await this.record(id, await scopeKey(device))
    const slot = await this.env.DB.prepare(
      'SELECT * FROM pack_order_labels WHERE batch_id=? AND row_index=?',
    )
      .bind(id, data.rowIndex)
      .first<LabelRecord>()
    if (!slot) throw missing()
    const bytes = decode(data.base64)
    if (
      bytes.length < 32 ||
      !/^%PDF-\d\.\d/.test(new TextDecoder().decode(bytes.slice(0, 8))) ||
      !new TextDecoder().decode(bytes.slice(-1024)).includes('%%EOF')
    )
      throw invalid()
    try {
      const { PDFDocument } = await import('pdf-lib')
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true })
      if (pdf.isEncrypted || pdf.getPageCount() < 1) throw invalid()
    } catch {
      throw invalid()
    }
    const sha = await hash(bytes)
    if (slot.sha256 && slot.sha256 !== sha) throw conflict('此行已保存不同标签，不能覆盖原始标签。')
    if (!slot.sha256) {
      // Content-addressed objects make concurrent uploads unable to overwrite
      // the winning file, even before the database CAS chooses a winner.
      const key = `order-sorting/pack/batches/${id}/labels/${data.rowIndex}/${sha}.pdf`
      await this.put(key, bytes, 'application/pdf')
      await this.env.DB.prepare(
        'UPDATE pack_order_labels SET sha256=?,object_key=?,filename=? WHERE batch_id=? AND row_index=? AND sha256 IS NULL',
      )
        .bind(sha, key, data.filename, id, data.rowIndex)
        .run()
      const saved = await this.env.DB.prepare(
        'SELECT sha256 FROM pack_order_labels WHERE batch_id=? AND row_index=?',
      )
        .bind(id, data.rowIndex)
        .first<{ sha256: string }>()
      if (saved?.sha256 !== sha) throw conflict('此行已保存不同标签，不能覆盖原始标签。')
    }
    return this.read(record)
  }
  async labelFile(id: string, rowIndex: number) {
    await this.record(id)
    const label = await this.env.DB.prepare(
      'SELECT * FROM pack_order_labels WHERE batch_id=? AND row_index=?',
    )
      .bind(id, rowIndex)
      .first<LabelRecord>()
    if (!label?.object_key) throw missing()
    try {
      const object = await this.env.ARCHIVE.get(label.object_key)
      if (!object) throw unavailable()
      return { name: label.filename, object }
    } catch {
      throw unavailable()
    }
  }
}
