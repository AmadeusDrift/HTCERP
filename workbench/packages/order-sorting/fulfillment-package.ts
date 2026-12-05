import JSZip from 'jszip'
import type { Bindings } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { connectionDigest, inventoryDeviceScope } from '../inventory-sync/connection'
import { productAttributeRows, readProductRecords } from '../product-data/records'
import { readOriginalProductImages } from '../product-images/original-batch'
import { type ProductImage, ProductImages } from '../product-images/service'
import { salesSkuTeamPrefixes } from '../store-sales/team-rules'
import { archiveZip } from './fulfillment-archive'
import {
  buildFulfillmentRows,
  type FulfillmentRow,
  fulfillmentFactories,
  fulfillmentRules,
  pendingFulfillmentRules,
} from './fulfillment-rules'
import {
  factoryTemplates,
  populateFactoryTemplate,
  shishiSpecification,
  type TemplateFactory,
  templateAssetPrefix,
} from './fulfillment-templates'
import { PackApiLabels } from './pack-api-labels'
import { PackOrders } from './pack-service'
import { beijingPackDate } from './pack-source'
import type { PackBatch } from './pack-types'
import type { OrderRow, SortGroup, SortPlan } from './rules'

export type PackageLine = FulfillmentRow & { batch: number; labelPath?: string; labelPages?: number[] }
type PackageEnvironment = Pick<Bindings, 'DB' | 'ARCHIVE'> & Partial<Bindings>
type ShippingPackage = {
  id: string
  date: string
  preparedDate: string
  factoryOrderDate?: string
  createdAt: string
  archiveKey: string
}
const waiting = '待核对'
const templateFactories = [...fulfillmentFactories, '8点半'] as const
const labelTemplateKey = 'product-labels/eu-rep-ceramic-80mm-v1.pdf'
const retainedLimit = 72 * 1024 * 1024
const pickingColumns = [
  '批次',
  'Transshipment ID',
  'SKU',
  'FNSKU',
  '件数',
  '工厂',
  '工艺',
  '待核对',
  '商品名称',
  '规格',
  '材质',
  '单价',
  '包装',
  '配件',
  '备注',
  '八点半',
  '采购数量',
]
const sortInput = (batch: PackBatch) => batch.plan?.groups.flatMap((group) => group.raw) ?? []
const hasControlChar = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 0x1f) return true
  }
  return false
}
const segment = (value: string) => {
  if (!value || /[\\/:*?"<>|]/.test(value) || hasControlChar(value) || value === '.' || value === '..')
    throw new PublicError('INVALID_INPUT', '订单 SKU 含文件名不支持的字符。', 400)
  return value
}

function packageResponse(file: R2ObjectBody, name: string, cache: 'hit' | 'miss') {
  return new Response(file.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Cache-Control': 'no-store',
      'Content-Length': String(file.size),
      'X-Work-Package-Cache': cache,
      'Content-Disposition':
        'attachment; filename="fulfillment.zip"; filename*=UTF-8\'\'' + encodeURIComponent(name),
    },
  })
}

export async function pickingManifest(lines: PackageLine[]) {
  const { default: Workbook } = await import('exceljs/lib/doc/workbook.js')
  const book = new Workbook()
  const sheet = book.addWorksheet('拣货明细')
  sheet.addRow(pickingColumns)
  for (const row of lines) {
    const [name, spec, material, price, wrap, accessory, remark] = row.attributes
    sheet.addRow([
      row.batch,
      row.transferId,
      row.sku,
      row.fnsku,
      row.units,
      row.factory,
      row.craft,
      row.pending.join('、'),
      name ?? row.title,
      spec,
      material,
      price,
      wrap,
      accessory,
      remark,
      row.pod,
      row.procurementUnits ?? row.units,
    ])
  }
  sheet.columns = [8, 42, 34, 18, 8, 16, 12, 23, 28, 18, 18, 12, 16, 16, 25, 10, 12].map((width) => ({
    width,
  }))
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = 'A1:Q1'
  const sorting = book.addWorksheet('分拣表')
  sorting.addRow(pickingColumns.slice(0, 8))
  for (const row of lines)
    sorting.addRow([
      row.batch,
      row.transferId,
      row.sku,
      row.fnsku,
      row.units,
      row.factory,
      row.craft,
      row.pending.join('、'),
    ])
  sorting.columns = sheet.columns.slice(0, 8).map((column) => ({ width: column.width }))
  sorting.autoFilter = 'A1:H1'
  return new Uint8Array(await book.xlsx.writeBuffer())
}

export class FulfillmentPackages {
  constructor(private readonly env: PackageEnvironment) {}

  summary(batch: PackBatch) {
    return {
      id: batch.id,
      date: batch.date,
      batchNumber: batch.batchNumber,
      filename: batch.filename,
      newRows: batch.newRows,
      skippedRows: batch.skippedRows,
      conflicts: batch.conflicts.length,
      state: batch.state,
      replayed: batch.replayed,
    }
  }

  async day(date: string) {
    const day = await new PackOrders(this.env).day(date)
    return { date: day.date, batches: day.batches.map((batch) => this.summary(batch)) }
  }

  private async classification(existingScope?: Awaited<ReturnType<typeof inventoryDeviceScope>>) {
    const scope = existingScope ?? (await inventoryDeviceScope(this.env.DB))
    const [config, rules, teams] = await Promise.all([
      readProductRecords(this.env.DB),
      fulfillmentRules(this.env.DB),
      salesSkuTeamPrefixes(this.env.DB, scope.sellerAccountId),
    ])
    const attributes = productAttributeRows(config)
    return { scope, attributes, rules, teams }
  }

  async pendingRules(date: string) {
    const day = await new PackOrders(this.env).day(date)
    if (!day.batches.length) return []
    const { attributes, rules, teams } = await this.classification()
    const selected = day.batches.flatMap(sortInput)
    return pendingFulfillmentRules(
      buildFulfillmentRows(selected, day.orderRows, attributes, teams, rules),
      attributes,
      rules,
    )
  }

  async classifiedDay(date: string) {
    const selection = await new PackOrders(this.env).day(date)
    const { scope, attributes, rules, teams } = await this.classification()
    const eligible = selection.batches.flatMap(sortInput)
    const lines = buildFulfillmentRows(eligible, selection.orderRows, attributes, teams, rules)
    return { scope, lines, sourceBatch: selection.batches[0]?.id }
  }

  async download(input: { batchId: string } | { date: string }, now = new Date()) {
    const orders = new PackOrders(this.env)
    const selection =
      'date' in input
        ? await orders.day(input.date)
        : await (async () => {
            const orderRows = await orders.orderRowsForBatch(input.batchId)
            const batch = await orders.view(input.batchId)
            return { orderRows, batches: [batch], date: batch.date }
          })()
    const batches = selection.batches.filter((batch) => batch.newRows > 0)
    if (!batches.length) throw new PublicError('NOT_FOUND', '没有可导出的新增订单。', 404)
    const batchNumber = batches[0].batchNumber ?? 1
    const title = 'date' in input ? '当日汇总' : '第' + batchNumber + '批'
    const name = selection.date + '-' + title + '-C组原始工作包.zip'
    const scope = await inventoryDeviceScope(this.env.DB)
    const selectionId = await connectionDigest(
      JSON.stringify([scope, input, batches.map((batch) => batch.id)]),
    )
    const index = 'order-sorting/fulfillment/work-packages/snapshots/' + selectionId
    const readSnapshot = async (pointer: R2ObjectBody, cache: 'hit' | 'miss') => {
      const key = new TextDecoder().decode(await pointer.arrayBuffer())
      const file = await this.env.ARCHIVE.get(key)
      if (!file) throw new PublicError('UNAVAILABLE', '已归档的工作包暂时无法读取。', 503)
      return packageResponse(file, name, cache)
    }
    const saved = await this.env.ARCHIVE.get(index)
    if (saved) return readSnapshot(saved, 'hit')
    const { attributes, rules, teams } = await this.classification(scope)
    const lines: PackageLine[] = []
    for (const [index, batch] of batches.entries()) {
      const number = batch.batchNumber ?? index + 1
      lines.push(
        ...buildFulfillmentRows(sortInput(batch), selection.orderRows, attributes, teams, rules).map(
          (row) => ({ ...row, batch: number }),
        ),
      )
    }
    if (!lines.length) throw new PublicError('NOT_FOUND', '本次没有可交付的 C 组订单。', 404)
    const artifact = await this.build(
      scope,
      selection.date,
      batches,
      lines,
      crypto.randomUUID(),
      beijingPackDate(now),
    )
    const acquired = await this.env.ARCHIVE.put(index, new TextEncoder().encode(artifact.key), {
      onlyIf: { etagDoesNotMatch: '*' },
    })
    const winner = await this.env.ARCHIVE.get(index)
    if (!winner) throw new PublicError('UNAVAILABLE', '工作包暂时无法读取，请重新下载。', 503)
    if (acquired === null) await this.env.ARCHIVE.delete(artifact.key)
    return readSnapshot(winner, acquired === null ? 'hit' : 'miss')
  }

  async buildDispatch(
    shipping: ShippingPackage,
    sourceBatch: string,
    rows: FulfillmentRow[],
    scope: Awaited<ReturnType<typeof inventoryDeviceScope>>,
  ) {
    const batch = await new PackOrders(this.env).view(sourceBatch)
    await this.build(
      scope,
      shipping.date,
      [batch],
      rows.map((row) => ({ ...row, batch: 1 })),
      shipping.id,
      shipping.preparedDate,
      shipping,
    )
  }

  private async build(
    scope: Awaited<ReturnType<typeof inventoryDeviceScope>>,
    orderDate: string,
    batches: PackBatch[],
    lines: PackageLine[],
    name: string,
    preparedDate: string,
    shipping?: ShippingPackage,
  ) {
    const templates = await Promise.all(
      templateFactories.map(async (factory) => {
        const key = templateAssetPrefix + factoryTemplates[factory]
        const header = await this.env.ARCHIVE.head(key)
        if (!header)
          throw new PublicError(
            'TEMPLATE_UNAVAILABLE',
            '找不到' + factory + '原始母版，请联系管理员。',
            503,
          )
        return { factory, key, etag: header.etag }
      }),
    )
    const labelTemplate = await this.env.ARCHIVE.head(labelTemplateKey)
    if (!labelTemplate)
      throw new PublicError('PRODUCT_LABEL_TEMPLATE_UNAVAILABLE', '固定欧代标签模板尚未配置。', 503)
    const revision = await connectionDigest(
      JSON.stringify([
        scope,
        name,
        preparedDate,
        batches.map((batch) => batch.id),
        lines,
        templates.map((entry) => entry.etag),
        labelTemplate.etag,
        ...(lines.some((line) => line.factory === '高璐工厂' && line.craft === '水晶标')
          ? ['crystal-print-v1']
          : []),
        ...(lines.some((line) => line.craft === '烫画') ? ['heat-print-area-v1'] : []),
      ]),
    )
    const archiveKey =
      shipping?.archiveKey ?? `order-sorting/fulfillment/work-packages/v3/${revision}.zip`
    const existing = shipping
      ? await this.env.ARCHIVE.head(archiveKey)
      : await this.env.ARCHIVE.get(archiveKey)
    if (existing) return { key: archiveKey, cached: true }
    const zip = new JSZip()
    const images = new ProductImages(this.env, undefined, undefined, shipping ? 30_000 : undefined)
    const pictures = new Map<string, ProductImage>()
    const retained = new Set<Uint8Array>()
    let size = 0
    const add = (name: string, bytes: Uint8Array) => {
      if (!retained.has(bytes)) {
        retained.add(bytes)
        size += bytes.byteLength
        if (size > retainedLimit)
          throw new PublicError('FACTORY_TOO_LARGE', '本次工作包素材超过导出容量，请联系管理员。', 413)
      }
      zip.file(name, bytes)
    }
    const destinations = new Map<string, Set<string>>()
    for (const row of lines) {
      const sku = segment(row.sku)
      const roots = destinations.get(sku) ?? new Set<string>()
      for (const root of [row.factory ?? waiting, ...(row.pod ? ['8点半'] : [])]) {
        roots.add(root)
      }
      destinations.set(sku, roots)
    }
    const loadLabels = async () => {
      const labeler = new PackApiLabels(this.env)
      for (const factory of [...fulfillmentFactories, waiting]) {
        const rows = lines.filter((row) => (row.factory ?? waiting) === factory)
        if (!rows.length) continue
        rows.sort(
          (a, b) => a.fnsku.localeCompare(b.fnsku) || a.sku.localeCompare(b.sku) || a.batch - b.batch,
        )
        const units = rows.reduce((count, row) => count + row.units, 0)
        const raw: OrderRow[] = rows.map((row) => [
          row.title,
          row.sku,
          row.fnsku,
          row.transferId,
          row.units,
        ])
        const group: SortGroup = { name: factory, filename: factory + '.xlsx', raw, detail: [], units }
        const plan: SortPlan = {
          date: orderDate,
          groups: [group],
          attributes: [],
          additions: [],
          filled: 0,
          totalRows: rows.length,
          totalUnits: units,
        }
        const pdf = await labeler.download({ ...batches[0], date: orderDate, plan }, factory)
        const path = factory + '/标签/SKU标签.pdf'
        add(path, new Uint8Array(await pdf.arrayBuffer()))
        let index = 0
        for (const row of rows) {
          row.labelPath = path
          row.labelPages = Array.from({ length: row.units }, () => index++)
        }
      }
    }
    const reads = await Promise.allSettled([
      readOriginalProductImages(
        this.env,
        images,
        scope,
        [...destinations.keys()],
        (sku, picture) => {
          pictures.set(sku, picture)
          for (const root of destinations.get(sku)!)
            add(root + '/产品主图/' + sku + '.' + picture.extension, picture.bytes)
        },
        (imageScope, skus) => images.lookupOriginals(imageScope, skus),
      ),
      loadLabels(),
    ])
    for (const read of reads) if (read.status === 'rejected') throw read.reason

    for (const { factory, key, etag } of templates) {
      const source = await this.env.ARCHIVE.get(key)
      if (!source || source.etag !== etag)
        throw new PublicError(
          'TEMPLATE_UNAVAILABLE',
          factory + '原始母版已更新或暂时不可用，请重新导出。',
          503,
        )
      const rows = lines.filter((row) => (factory === '8点半' ? row.pod : row.factory === factory))
      const workbookDate = shipping?.factoryOrderDate ?? orderDate
      const result = await populateFactoryTemplate(
        factory as TemplateFactory,
        new Uint8Array(await source.arrayBuffer()),
        workbookDate,
        rows,
        pictures,
        preparedDate,
      )
      add(factory + '/' + result.filename, result.bytes)
    }
    add('拣货明细.xlsx', await pickingManifest(lines))
    const pending = lines.filter((row) => row.pending.length)
    if (pending.length) add(waiting + '/分拣待核对.xlsx', await pickingManifest(pending))
    zip.file(
      '批次说明.json',
      JSON.stringify(
        {
          schemaVersion: 1,
          date: orderDate,
          ...(shipping
            ? {
                dispatch: {
                  mode: 'flat',
                  exportId: shipping.id,
                  preparedDate: shipping.preparedDate,
                  createdAt: shipping.createdAt,
                  ...(shipping.factoryOrderDate
                    ? { factoryOrderDate: shipping.factoryOrderDate, supplement: false }
                    : { dateSource: 'flex', exportDate: shipping.preparedDate }),
                },
              }
            : {}),
          batches: batches.map((batch, index) => {
            const number = shipping ? 1 : (batch.batchNumber ?? index + 1)
            return {
              number,
              id: shipping?.id ?? batch.id,
              rows: lines
                .filter((line) => line.batch === number)
                .map(
                  ({
                    transferId,
                    sku,
                    title,
                    fnsku,
                    units,
                    procurementUnits,
                    attributes,
                    labelPath,
                    labelPages,
                    factory,
                    craft,
                    crystalPrintSize,
                    heatPrintArea,
                  }) => ({
                    transferId,
                    sku,
                    fnsku,
                    units,
                    procurementUnits: procurementUnits ?? units,
                    productName: attributes[0] || null,
                    labelPath,
                    labelPages,
                    ...(factory === '石狮工厂' ? shishiSpecification({ sku, title, attributes }) : {}),
                    ...(factory === '高璐工厂' && craft === '水晶标'
                      ? { crystalPrintSize: crystalPrintSize ?? null }
                      : {}),
                    ...(craft === '烫画' ? { heatPrintArea: heatPrintArea ?? null } : {}),
                  }),
                ),
            }
          }),
        },
        null,
        2,
      ),
    )
    if ((await this.env.ARCHIVE.head(labelTemplateKey))?.etag !== labelTemplate.etag)
      throw new PublicError('TEMPLATE_UNAVAILABLE', '欧代标签模板已更新，请重新导出。', 503)
    await archiveZip(this.env.ARCHIVE, archiveKey, zip)
    return { key: archiveKey, cached: false }
  }
}
