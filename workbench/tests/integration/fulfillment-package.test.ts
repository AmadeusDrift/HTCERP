import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bindings } from '../../apps/api/src/bindings'
import { FulfillmentPackages } from '../../packages/order-sorting/fulfillment-package'
import {
  factoryTemplates,
  templateAssetPrefix,
} from '../../packages/order-sorting/fulfillment-templates'
import { PackApiLabels } from '../../packages/order-sorting/pack-api-labels'
import { PackOrders } from '../../packages/order-sorting/pack-service'
import type { PackBatch } from '../../packages/order-sorting/pack-types'
import type { AttributeRow, OrderRow } from '../../packages/order-sorting/rules'
import { ProductImages } from '../../packages/product-images/service'

const date = '2026-11-27'
const sourceOrder = (sku: string, fnsku: string, id: string, units: number): OrderRow => [
  sku,
  sku,
  fnsku,
  id,
  units,
]
const gaolu = 'HUC.GL-PRINT',
  wang = 'HUC.WZ-DECAL',
  shishi = 'HUC.SS-1624',
  canvas = 'HUC.CANVAS30X40'
const first = [
  sourceOrder(gaolu, 'FN-Z', 'TR-READY-1', 2),
  sourceOrder(gaolu, 'FN-A', 'TR-CROSS', 1),
  sourceOrder(shishi, 'FN-S', 'TR-MIXED', 2),
  sourceOrder('HUC.FGGXHK-RED', 'FN-X', 'TR-EXCLUDED', 1),
]
const second = [
  sourceOrder(wang, 'FN-W', 'TR-CROSS', 2),
  sourceOrder(shishi, 'FN-S', 'TR-READY-2', 3),
  sourceOrder(gaolu, 'FN-Z', 'TR-READY-3', 2),
  sourceOrder(canvas, 'FN-C', 'TR-READY-4', 1),
  sourceOrder('HUA.UNRELATED', 'FN-B', 'TR-MIXED', 1),
  sourceOrder('HUB.OTHER', 'FN-H', 'TR-AB', 1),
  sourceOrder('HUC.UNKNOWN', 'FN-U', 'TR-UNKNOWN', 1),
]
const rules = [
  { code: gaolu, factory: '高璐工厂', craft: 'UV', pod: 0, excluded: 0, pieces_per_sale: 2 },
  { code: wang, factory: '王总工厂', craft: '水晶标', pod: 0, excluded: 0 },
  { code: shishi, factory: '石狮工厂', craft: '帆布画', pod: 0, excluded: 0 },
  { code: canvas, factory: '高璐工厂', craft: '帆布画', pod: 1, excluded: 0 },
  { code: 'HUC.FGGXHK', factory: null, craft: null, pod: 0, excluded: 1 },
]
const attributes: AttributeRow[] = [
  ['HUC-SS', null, shishi, shishi, '1624 内框帆布画', '1624', '帆布', 7.5, '纸盒', null, null],
  [
    'HUC-GL',
    null,
    gaolu,
    gaolu,
    '测试挂件',
    '测试规格',
    '测试材质',
    null,
    null,
    null,
    null,
    null,
    '280 × 280 mm',
  ],
  ['HUC-WZ', null, wang, null, null, null, null, null, null, null, null, '40×20 mm'],
]
const picture = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAHgAAAB4CAIAAAC2BqGFAAABMUlEQVR4nO3d0QmAMAxAwVbcf+W4RH2g3A2QwiOfheyZWbzvCt5A6I6NjggdEToidEToiNARoSNCR4SOCB0ROiJ0ROiI0BGhI0JHhI4IHRE6InRE6Mh9bNLe66/mwNcXGx0ROiJ0ROiI0BGhI0JHhI4IHRE6InRE6IjQEaEjQkeEjggdEToidEToiNARoSNCR4SOCB0ROiJ0ROiI0BGhI0JHhI4IHRE6InRE6IjQEaEjQkeEjggdEToidEToiNARoSNCR4SOCB0ROiJ0ROiI0BGhI0JHhI4IHRE6InRE6IjQEaEjQkeEjggdEToidEToiNARoSNCR4T+3MGbE1dhfsxGR4SOCB0ROiJ0ROiI0BGhI0JHhI4IHRE6InRE6IjQEaEjQkeEjggdEToidETo1XgAproH7/ePoLoAAAAASUVORK5CYII=',
    'base64',
  ),
)
const pdfWidth = (fnsku: string) => 100 + fnsku.charCodeAt(fnsku.length - 1)
const sampleDirectory = process.env.FULFILLMENT_TEST_TEMPLATES
type ManifestLine = {
  transferId: string
  sku: string
  fnsku: string
  units: number
  labelPath: string
  labelPages: number[]
}
type Manifest = {
  schemaVersion: number
  date: string
  batches: { number: number; id: string; rows: ManifestLine[] }[]
}

function batch(number: number, raw: OrderRow[]): PackBatch {
  const units = raw.reduce((sum, row) => sum + row[4], 0)
  return {
    id: `sequence-${number}`,
    batchNumber: number,
    date,
    createdAt: number,
    filename: `import-${number}.xlsx`,
    state: 'LABELS_PENDING',
    totalRows: raw.length,
    newRows: raw.length,
    skippedRows: 0,
    conflicts: [],
    sourceHash: 'fixture',
    templateKey: 'fixture',
    labels: [],
    plan: {
      date,
      groups: [{ name: 'Original group', filename: 'first.xlsx', raw, detail: [], units }],
      attributes: [],
      additions: [],
      filled: 0,
      totalRows: raw.length,
      totalUnits: units,
    },
  }
}

async function sourceWorkbook(file: string) {
  if (file === factoryTemplates.石狮工厂)
    return new Uint8Array(
      await readFile(
        new URL('../../../plugins/c-group-fulfillment/assets/shishi.xlsx', import.meta.url),
      ),
    )
  if (sampleDirectory) return new Uint8Array(await readFile(join(sampleDirectory, file)))
  const zip = new JSZip()
  const placeholderRows = Array.from({ length: 130 }, (_, index) => {
    const row = index + 1
    return `<row r="${row}" ht="22" customHeight="1"><c r="A${row}" s="3"/></row>`
  }).join('')
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><cols><col min="1" max="1" width="20"/></cols><sheetData>' +
      placeholderRows +
      '</sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells><pageSetup orientation="landscape"/></worksheet>',
  )
  zip.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData/></worksheet>')
  zip.file(
    'xl/workbook.xml',
    '<workbook><definedNames><definedName name="_xlnm.Print_Area">Sheet1!$A$1:$H$16</definedName></definedNames></workbook>',
  )
  zip.file('xl/styles.xml', '<styleSheet/>')
  zip.file('xl/cellimages.xml', '<etc:cellImages/>')
  zip.file('xl/_rels/cellimages.xml.rels', '<Relationships/>')
  zip.file('[Content_Types].xml', '<Types></Types>')
  return zip.generateAsync({ type: 'uint8array' })
}

function fakeD1(crystalFactory = '王总工厂', heat = false) {
  return {
    prepare(sql: string) {
      if (sql.includes('title_audit_store')) return { first: async () => ({ seller: 'test-seller' }) }
      if (sql.includes('order_sorting_config'))
        return { first: async () => ({ rows_json: JSON.stringify(attributes) }) }
      if (sql.includes('order_fulfillment_rules'))
        return {
          all: async () => ({
            results: rules.map((rule) =>
              rule.code === wang
                ? { ...rule, factory: crystalFactory }
                : heat && rule.code === gaolu
                  ? { ...rule, craft: '烫画', pod: 0, pieces_per_sale: 1 }
                  : rule,
            ),
          }),
        }
      if (sql.includes('sku_team_prefixes'))
        return {
          bind: () => ({
            all: async () => ({
              results: [
                { prefix: 'HUA', team: 'a' },
                { prefix: 'HUB', team: 'b' },
                { prefix: 'HUC', team: 'c' },
              ],
            }),
          }),
        }
      if (sql.includes('product_image_cache'))
        return { bind: () => ({ all: async () => ({ results: [] }) }) }
      throw new Error('Unexpected test statement: ' + sql)
    },
  }
}

async function readSheet(zip: JSZip, path: string) {
  const book = new ExcelJS.Workbook()
  const bytes = await zip.file(path)!.async('uint8array')
  await book.xlsx.load(bytes.slice().buffer)
  return book.worksheets[0]
    .getRows(2, book.worksheets[0].rowCount - 1)!
    .map((row) => row.values as ExcelJS.CellValue[])
}

afterEach(() => vi.restoreAllMocks())

it('packages two dated C group batches, traceable labels and orders that need review', async () => {
  const batches = [batch(1, first), batch(2, second)]
  const orderRows = [...first, ...second]
  vi.spyOn(PackOrders.prototype, 'day').mockResolvedValue({ date, batches, orderRows })
  vi.spyOn(PackOrders.prototype, 'orderRowsForBatch').mockResolvedValue(orderRows)
  vi.spyOn(PackOrders.prototype, 'view').mockImplementation(
    async (id) => batches.find((entry) => entry.id === id)!,
  )
  let activeImages = 0,
    peakImages = 0
  const imageLookup = vi.spyOn(ProductImages.prototype, 'lookupOriginals').mockResolvedValue(new Map())
  const getImage = vi.spyOn(ProductImages.prototype, 'get').mockImplementation(async () => {
    peakImages = Math.max(peakImages, ++activeImages)
    await Promise.resolve()
    activeImages--
    return { extension: 'png', bytes: picture, width: 120, height: 120, asin: 'B000000001', url: '' }
  })
  const getLabels = vi
    .spyOn(PackApiLabels.prototype, 'download')
    .mockImplementation(async (pack, factory) => {
      const pdf = await PDFDocument.create()
      const group = pack.plan?.groups.find((item) => item.name === factory)
      expect(group, factory).toBeDefined()
      for (const [, , fnsku, , units] of group!.raw) {
        for (let index = 0; index < units; index++) pdf.addPage([pdfWidth(fnsku), 200])
      }
      return new Response((await pdf.save()).slice().buffer, {
        headers: { 'Content-Type': 'application/pdf' },
      })
    })
  const sources = new Map<string, Uint8Array>(
    await Promise.all(
      Object.values(factoryTemplates).map(async (file) => [file, await sourceWorkbook(file)] as const),
    ),
  )
  const published = new Map<string, Uint8Array>()
  const env = {
    DB: fakeD1(),
    ARCHIVE: {
      head: async (key: string) =>
        !key.startsWith('dispatch/') || published.has(key) ? { etag: key } : null,
      get: async (key: string) => {
        const bytes = published.get(key) ?? sources.get(key.slice(templateAssetPrefix.length))
        return bytes
          ? {
              etag: key,
              size: bytes.byteLength,
              body: bytes.slice(),
              arrayBuffer: async () => bytes.slice().buffer,
            }
          : null
      },
      put: async (key: string, data: Uint8Array) => published.set(key, data.slice()),
    },
  } as unknown as Bindings
  const service = new FulfillmentPackages(env)
  const preparedAt = new Date('2026-11-27T16:30:00Z')
  expect(await service.pendingRules(date)).toEqual([
    {
      code: 'HUC.UNKNOWN',
      name: 'HUC.UNKNOWN',
      skus: ['HUC.UNKNOWN'],
      units: 1,
      suggestion: null,
      relatedCodes: [],
    },
  ])
  const response = await service.download({ date }, preparedAt)
  expect(response.headers.get('content-type')).toBe('application/zip')
  expect(response.headers.get('x-work-package-cache')).toBe('miss')
  expect(decodeURIComponent(response.headers.get('content-disposition')!)).toContain(
    `${date}-当日汇总-C组原始工作包.zip`,
  )
  const bytes = await response.arrayBuffer()
  const before = [getImage.mock.calls.length, getLabels.mock.calls.length]
  const cached = await service.download({ date }, preparedAt)
  expect(cached.headers.get('x-work-package-cache')).toBe('hit')
  expect(await cached.arrayBuffer()).toEqual(bytes)
  expect([getImage.mock.calls.length, getLabels.mock.calls.length]).toEqual(before)
  const zip = await JSZip.loadAsync(bytes)
  const manifest = JSON.parse(await zip.file('批次说明.json')!.async('string')) as Manifest
  expect(manifest).toMatchObject({
    schemaVersion: 1,
    date,
    batches: [
      { number: 1, id: 'sequence-1' },
      { number: 2, id: 'sequence-2' },
    ],
  })
  expect(manifest.batches.map((entry) => entry.rows.length)).toEqual([3, 5])
  const lines = manifest.batches.flatMap((entry) => entry.rows)
  expect(lines.find((line) => line.sku === wang)).not.toHaveProperty('crystalPrintSize')
  expect(lines.find((line) => line.sku === gaolu)).not.toHaveProperty('crystalPrintSize')
  expect(lines.find((line) => line.sku === gaolu)).not.toHaveProperty('heatPrintArea')
  expect(lines.some((line) => ['TR-AB', 'TR-EXCLUDED'].includes(line.transferId))).toBe(false)
  const labelFiles = zip.filter((path, file) => !file.dir && path.endsWith('.pdf'))
  expect(labelFiles).toHaveLength(4)
  for (const file of labelFiles) {
    const label = await PDFDocument.load(await file.async('uint8array'))
    const pages = lines
      .filter((line) => line.labelPath === file.name)
      .flatMap((line) => {
        expect(line.labelPages).toHaveLength(line.units)
        return line.labelPages.map((index) => [index, line.fnsku] as const)
      })
      .sort(([a], [b]) => a - b)
    expect(pages.map(([index]) => index)).toEqual(
      Array.from({ length: label.getPageCount() }, (_, index) => index),
    )
    expect(pages.map(([, fnsku]) => fnsku)).toEqual(pages.map(([, fnsku]) => fnsku).sort())
    expect(label.getPages().map((page) => page.getWidth())).toEqual(
      pages.map(([, fnsku]) => pdfWidth(fnsku)),
    )
  }

  const picking = await readSheet(zip, '拣货明细.xlsx')
  expect(picking.filter((row) => row[3] === gaolu).map((row) => row[16])).toEqual([true, true, true])
  expect(picking[0].slice(9, 12)).toEqual(['测试挂件', '测试规格', '测试材质'])
  expect(picking[0][17]).toBe(4)
  const gaoluWorkbook = zip.filter(
    (path, file) => !file.dir && path.startsWith('高璐工厂/') && path.endsWith('.xlsx'),
  )[0]
  const gaoluXml = await (await JSZip.loadAsync(await gaoluWorkbook.async('uint8array')))
    .file('xl/worksheets/sheet1.xml')!
    .async('string')
  expect(gaoluXml).toMatch(/<c r="I5"[^>]*><v>8<\/v>/)
  expect(picking.map((row) => [row[1], row[2], row[3], row[5], row[6] ?? null, row[7] ?? null])).toEqual(
    [
      [1, 'TR-READY-1', gaolu, 2, '高璐工厂', 'UV'],
      [1, 'TR-CROSS', gaolu, 1, '高璐工厂', 'UV'],
      [1, 'TR-MIXED', shishi, 2, '石狮工厂', '帆布画'],
      [2, 'TR-CROSS', wang, 2, '王总工厂', '水晶标'],
      [2, 'TR-READY-2', shishi, 3, '石狮工厂', '帆布画'],
      [2, 'TR-READY-3', gaolu, 2, '高璐工厂', 'UV'],
      [2, 'TR-READY-4', canvas, 1, '高璐工厂', '帆布画'],
      [2, 'TR-UNKNOWN', 'HUC.UNKNOWN', 1, null, null],
    ],
  )
  const review = await readSheet(zip, '待核对/分拣待核对.xlsx')
  expect(review.map((row) => [row[2], row[6] ?? null, row[8]])).toEqual([
    ['TR-CROSS', '高璐工厂', '跨工厂'],
    ['TR-MIXED', '石狮工厂', '混组订单'],
    ['TR-CROSS', '王总工厂', '跨工厂'],
    ['TR-UNKNOWN', null, '缺工厂或工艺规则'],
  ])
  expect(getImage.mock.calls.map((call) => call[1]).sort()).toEqual(
    [gaolu, wang, shishi, canvas, 'HUC.UNKNOWN'].sort(),
  )
  expect(imageLookup.mock.calls[0][1].slice().sort()).toEqual(
    [gaolu, wang, shishi, canvas, 'HUC.UNKNOWN'].sort(),
  )
  expect(peakImages).toBeGreaterThan(1)
  expect(peakImages).toBeLessThanOrEqual(5)
  expect(await zip.file(`8点半/产品主图/${canvas}.png`)!.async('uint8array')).toEqual(picture)
  expect(await zip.file(`8点半/产品主图/${gaolu}.png`)!.async('uint8array')).toEqual(picture)
  expect(zip.file(`8点半/产品主图/${wang}.png`)).toBeNull()
  expect(zip.file(`王总工厂/产品主图/${wang}.png`)).toBeTruthy()

  for (const [factory, sourceFile] of Object.entries(factoryTemplates)) {
    const [workbook] = zip.filter(
      (path, file) => !file.dir && path.startsWith(factory + '/') && path.endsWith('.xlsx'),
    )
    expect(workbook, factory).toBeDefined()
    const output = await JSZip.loadAsync(await workbook.async('uint8array'))
    const source = await JSZip.loadAsync(sources.get(sourceFile)!)
    for (const path of ['xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet2.xml']) {
      expect(await output.file(path)?.async('string'), `${factory} ${path}`).toBe(
        await source.file(path)?.async('string'),
      )
    }
    const sheet = await output.file('xl/worksheets/sheet1.xml')!.async('string')
    const original = await source.file('xl/worksheets/sheet1.xml')!.async('string')
    for (const element of ['cols', 'mergeCells', 'pageSetup']) {
      const block = new RegExp(`<${element}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${element}>)`, 'g')
      expect(sheet.match(block), `${factory} ${element}`).toEqual(original.match(block))
    }
    if (factory === '8点半') {
      expect(workbook.name).toContain('20261127八点半.xlsx')
      expect(sheet).toContain('20261128HUC')
      expect(sheet).toContain(canvas)
    } else {
      expect(workbook.name).toContain('261127')
      expect(sheet).toMatch(/<f>_xlfn.DISPIMG/)
      expect(Object.keys(output.files).some((path) => path.startsWith('xl/media/fulfillment-'))).toBe(
        true,
      )
      if (factory === '石狮工厂') {
        expect(sheet).toMatch(
          /<c r="A1"[^>]*><f>[^<]*C3[^<]*<\/f><v>261127 U2HUC组【41.50元】共5件-JIT-石狮帆布画芯货单<\/v>/,
        )
        expect(sheet).toMatch(/<c r="C3"[^>]*><f>SUM\(E5:K5\)<\/f><v>41\.5<\/v><\/c>/)
        expect(sheet).toMatch(/<c r="K10"[^>]*><v>5<\/v><\/c>/)
      }
    }
  }

  const single = await service.download({ batchId: 'sequence-1' })
  expect(decodeURIComponent(single.headers.get('content-disposition')!)).toContain(
    `${date}-第1批-C组原始工作包.zip`,
  )
  const singleBytes = await single.arrayBuffer()
  const singleZip = await JSZip.loadAsync(singleBytes)
  expect(JSON.parse(await singleZip.file('批次说明.json')!.async('string')).batches).toHaveLength(1)
  const entries = await readSheet(singleZip, '拣货明细.xlsx')
  expect(entries.map((row) => [row[1], row[2], row[8] ?? ''])).toEqual([
    [1, 'TR-READY-1', ''],
    [1, 'TR-CROSS', '跨工厂'],
    [1, 'TR-MIXED', '混组订单'],
  ])

  const dispatchId = '524d932a-0c37-467c-a539-65298d457fdd'
  const dispatchObject = {
    id: dispatchId,
    date,
    preparedDate: '2026-11-28',
    factoryOrderDate: '2026-11-28',
    createdAt: '2026-11-28T01:00:00Z',
    archiveKey: 'dispatch/fixture.zip',
  }
  const classified = await service.classifiedDay(date)
  const selected = classified.lines.filter((row) => row.transferId === 'TR-READY-4')
  await service.buildDispatch(dispatchObject, 'sequence-1', selected, classified.scope)
  const dispatched = await JSZip.loadAsync(published.get(dispatchObject.archiveKey)!)
  expect(JSON.parse(await dispatched.file('批次说明.json')!.async('string'))).toMatchObject({
    date,
    dispatch: {
      mode: 'flat',
      exportId: dispatchId,
      preparedDate: '2026-11-28',
      factoryOrderDate: '2026-11-28',
      supplement: false,
    },
    batches: [{ number: 1, id: dispatchId, rows: [{ transferId: 'TR-READY-4' }] }],
  })
  expect(dispatched.file('8点半/20261128八点半.xlsx')).not.toBeNull()
  const providerCalls = getImage.mock.calls.length + getLabels.mock.calls.length
  await service.buildDispatch(dispatchObject, 'sequence-1', selected, classified.scope)
  expect(getImage.mock.calls.length + getLabels.mock.calls.length).toBe(providerCalls)

  const flexDispatch = {
    ...dispatchObject,
    factoryOrderDate: undefined,
    archiveKey: 'dispatch/flex-fixture.zip',
  }
  await service.buildDispatch(flexDispatch, 'sequence-1', selected, classified.scope)
  const flexZip = await JSZip.loadAsync(published.get(flexDispatch.archiveKey)!)
  const flexManifest = JSON.parse(await flexZip.file('批次说明.json')!.async('string'))
  expect(flexManifest).toMatchObject({
    date,
    dispatch: { mode: 'flat', dateSource: 'flex', exportDate: '2026-11-28' },
  })
  expect(flexManifest.dispatch).not.toHaveProperty('factoryOrderDate')
  expect(flexZip.file('8点半/20261127八点半.xlsx')).not.toBeNull()

  const gaoluCrystal = new FulfillmentPackages({
    ...env,
    DB: fakeD1('高璐工厂') as unknown as D1Database,
  })
  const archived = await gaoluCrystal.download({ date }, preparedAt)
  expect(await archived.arrayBuffer()).toEqual(bytes)
  batches[0] = { ...batches[0], id: 'new-crystal-batch' }
  const gaoluCrystalExport = await gaoluCrystal.download({ date }, preparedAt)
  const crystalBundle = await JSZip.loadAsync(await gaoluCrystalExport.arrayBuffer())
  const crystalManifest = JSON.parse(
    await crystalBundle.file('批次说明.json')!.async('string'),
  ) as Manifest
  expect(
    crystalManifest.batches.flatMap((entry) => entry.rows).find((line) => line.sku === wang),
  ).toMatchObject({
    crystalPrintSize: { mode: 'box', widthMm: 40, heightMm: 20 },
  })
  expect((await readSheet(crystalBundle, '拣货明细.xlsx')).flat()).not.toContain('40×20 mm')
  for (const file of crystalBundle.filter(
    (path, file) => !file.dir && path.startsWith('高璐工厂/') && path.endsWith('.xlsx'),
  )) {
    const workbook = await JSZip.loadAsync(await file.async('uint8array'))
    for (const xml of workbook.filter((path) =>
      /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/.test(path),
    ))
      expect(await xml.async('string')).not.toContain('40×20 mm')
  }

  const heatService = new FulfillmentPackages({
    ...env,
    DB: fakeD1('王总工厂', true) as unknown as D1Database,
  })
  batches[0] = { ...batches[0], id: 'new-heat-batch' }
  const heatExport = await heatService.download({ date }, preparedAt)
  const heatBundle = await JSZip.loadAsync(await heatExport.arrayBuffer())
  const heatManifest = JSON.parse(await heatBundle.file('批次说明.json')!.async('string')) as Manifest
  const heatRows = heatManifest.batches.flatMap((entry) => entry.rows)
  expect(heatRows.filter((line) => line.sku === gaolu)).toHaveLength(3)
  for (const line of heatRows.filter((line) => line.sku === gaolu)) {
    expect(line).toMatchObject({ heatPrintArea: { widthMm: 280, heightMm: 280 } })
  }
  for (const line of heatRows.filter((line) => line.sku !== gaolu)) {
    expect(line).not.toHaveProperty('heatPrintArea')
  }
  expect((await readSheet(heatBundle, '拣货明细.xlsx')).flat()).not.toContain('280 × 280 mm')

  if (process.env.FULFILLMENT_TEST_WORKPACKAGES) {
    const supplemental = await service.download({ batchId: 'sequence-2' })
    await writeFile(
      join(process.env.FULFILLMENT_TEST_WORKPACKAGES, 'qa-daily.zip'),
      new Uint8Array(bytes),
    )
    await writeFile(
      join(process.env.FULFILLMENT_TEST_WORKPACKAGES, 'qa-first-batch.zip'),
      new Uint8Array(singleBytes),
    )
    await writeFile(
      join(process.env.FULFILLMENT_TEST_WORKPACKAGES, 'qa-second-batch.zip'),
      new Uint8Array(await supplemental.arrayBuffer()),
    )
  }
}, 20_000)
