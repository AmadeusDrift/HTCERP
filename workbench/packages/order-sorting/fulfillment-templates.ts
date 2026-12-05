import JSZip from 'jszip'
import { PublicError } from '../contracts/errors'
import type { ProductImage } from '../product-images/service'
import type { FulfillmentRow } from './fulfillment-rules'
import type { Cell } from './rules'

export const templateAssetPrefix = 'order-sorting/fulfillment/templates/v1/'
export const factoryTemplates = {
  高璐工厂: 'gaolu.xlsx',
  王总工厂: 'wang.xlsx',
  石狮工厂: 'shishi-93475427.xlsx',
  '8点半': 'pod.xlsx',
} as const
export type TemplateFactory = keyof typeof factoryTemplates
type Formula = { formula: string; result?: number | string }
type Value = Cell | Formula | undefined
const mainSheet = 'xl/worksheets/sheet1.xml'
const excelImage = 'xl/cellimages.xml'
const excelImageRelationships = 'xl/_rels/cellimages.xml.rels'
const rowPattern = /<row\b[^>]*\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g
const cellPattern = /<c\b[^>]*\br="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g
const xml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const number = (value: Cell | undefined) => {
  if (typeof value === 'number') return value
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim())) return null
  return Number(value)
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100
const names = (factory: TemplateFactory, date: string, units: number, total: number | string) => {
  const day = date.slice(2).replaceAll('-', '')
  if (factory === '石狮工厂')
    return `${day} U2HUC组【${typeof total === 'number' ? total.toFixed(2) : total}元】共${units}件-JIT-石狮帆布画芯货单.xlsx`
  if (factory === '王总工厂') return `JIT ${day} U2 C组备货单.xlsx`
  if (factory === '8点半') return `${date.replaceAll('-', '')}八点半.xlsx`
  return `HUC-GL-${day}-JIT-备货单.xlsx`
}

function cell(address: string, attrs: string, value: Value) {
  const clean = attrs.replace(/\s(?:t|cm|vm)="[^"]*"/g, '').replace(/\/$/, '')
  const open = '<c' + (clean.trim() ? clean : ' r="' + address + '"')
  if (value == null || value === '') return open + '/>'
  if (typeof value === 'number') return open + '><v>' + value + '</v></c>'
  if (typeof value === 'boolean') return open + ' t="b"><v>' + Number(value) + '</v></c>'
  if (typeof value === 'object') {
    const str = typeof value.result === 'string'
    return (
      open +
      (str ? ' t="str"' : '') +
      '><f>' +
      xml(value.formula) +
      '</f>' +
      (value.result == null ? '' : '<v>' + xml(String(value.result)) + '</v>') +
      '</c>'
    )
  }
  return open + ' t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>'
}

function replaceCells(row: string, index: number, values: Record<string, Value>) {
  const attrs = /<row\b([^>]+?)\/?>/.exec(row)?.[1] ?? ' r="' + index + '"'
  const existing = new Map([...row.matchAll(cellPattern)].map((m) => [m[1], m[0]]))
  for (const [key, value] of Object.entries(values)) {
    const address = key + index
    const old = existing.get(key)
    const fields = old ? (/^<c\b([^>]+)>/.exec(old)?.[1] ?? '') : ''
    existing.set(key, cell(address, fields, value))
  }
  return (
    '<row' +
    attrs +
    '>' +
    [...existing.entries()]
      .sort(([a], [b]) => a.length - b.length || a.localeCompare(b))
      .map(([, value]) => value)
      .join('') +
    '</row>'
  )
}

function shiftRefs(text: string, after: number, offset: number) {
  return text.replace(
    /(\$?[A-Z]{1,3}\$?)([1-9]\d*)\b/g,
    (_, column: string, line: string) => column + (Number(line) > after ? Number(line) + offset : line),
  )
}
function moveRow(row: string, from: number, to: number) {
  return row.replace(
    /(\br=")([A-Z]*)(\d+)"/g,
    (_, quote: string, column: string, line: string) =>
      quote + column + (Number(line) === from ? to : line) + '"',
  )
}

function updateSheet(
  source: string,
  first: number,
  last: number,
  values: Map<number, Record<string, Value>>,
  count: number,
  trimDetail = false,
) {
  const rows = new Map([...source.matchAll(rowPattern)].map((m) => [Number(m[1]), m[0]]))
  const extra = Math.max(0, first + count - 1 - last)
  const model = rows.get(first)
  if (!model) throw new Error('工厂母版缺少明细行')
  const empty = (i: number) => '<row r="' + i + '"></row>'
  for (const [line, data] of values) {
    const old =
      line > last ? moveRow(model, first, line) : (rows.get(line) ?? moveRow(model, first, line))
    rows.set(line > last ? -line : line, replaceCells(old || empty(line), line, data))
  }
  const lastWritten = first + count - 1
  const result = [...rows.entries()]
    .filter(([line]) => !trimDetail || line < first || line <= Math.min(last, lastWritten))
    .map(([line, row]) => {
      if (line < 0) return [-line, row] as const
      if (line > last && extra)
        return [
          line + extra,
          moveRow(row, line, line + extra).replace(
            /<f(\s[^>]*)?>([\s\S]*?)<\/f>/g,
            (full, attrs = '', formula) => '<f' + attrs + '>' + shiftRefs(formula, last, extra) + '</f>',
          ),
        ] as const
      return [line, row] as const
    })
    .sort(([a], [b]) => a - b)
    .map(([, row]) => row)
    .join('')
  const target = source.replace(/(<sheetData>)[\s\S]*?(<\/sheetData>)/, (_, a, b) => a + result + b)
  if (trimDetail)
    return {
      source: target.replace(
        /(<dimension\b[^>]*\bref=")[^"]+"/,
        '$1A1:Z' + Math.max(1, lastWritten) + '"',
      ),
      extra,
    }
  return {
    source: extra
      ? target.replace(/<(?:dimension|mergeCell|autoFilter|selection)\b[^>]*>/g, (tag) =>
          shiftRefs(tag, last, extra),
        )
      : target,
    extra,
  }
}

async function imagesForWorkbook(zip: JSZip) {
  let imageXml = await zip.file(excelImage)?.async('string')
  let relations = await zip.file(excelImageRelationships)?.async('string')
  if (!imageXml || !relations) throw new Error('工厂母版缺少单元格图片结构')
  const sample =
    /<etc:cellImage>[\s\S]*?<\/etc:cellImage>/.exec(imageXml)?.[0] ??
    '<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="placeholder"/>' +
      '<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>' +
      '<xdr:blipFill><a:blip r:embed="placeholder"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>' +
      '<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></xdr:spPr>' +
      '</xdr:pic></etc:cellImage>'
  let types = await zip.file('[Content_Types].xml')!.async('string')
  const used = new Map<string, Formula>()
  const add = (sku: string, image: ProductImage) => {
    const previous = used.get(sku)
    if (previous) return previous
    const n = used.size + 1
    const id = 'ID_' + crypto.randomUUID().replaceAll('-', '').toUpperCase()
    const rel = 'fulfillmentImage' + n
    const media = 'media/fulfillment-' + n + '.' + image.extension
    const entry = sample
      .replace(/(<xdr:cNvPr\b[^>]*\bid=")\d+/, (_, start) => start + String(10_000 + n))
      .replace(/(\bname=")[^"]+/, '$1' + id)
      .replace(/(\br:embed=")[^"]+/, '$1' + rel)
      .replace(
        /<a:ext cx="\d+" cy="\d+"\/>/,
        '<a:ext cx="' + image.width * 9525 + '" cy="' + image.height * 9525 + '"/>',
      )
    imageXml = imageXml!.includes('</etc:cellImages>')
      ? imageXml!.replace('</etc:cellImages>', entry + '</etc:cellImages>')
      : imageXml!.replace(/\/>$/, '>' + entry + '</etc:cellImages>')
    const relation =
      '<Relationship Id="' +
      rel +
      '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="' +
      media +
      '"/>'
    relations = relations!.includes('</Relationships>')
      ? relations!.replace('</Relationships>', relation + '</Relationships>')
      : relations!.replace(/\/>$/, '>' + relation + '</Relationships>')
    if (!types.includes('Extension="' + image.extension + '"')) {
      types = types.replace(
        '</Types>',
        '<Default Extension="' +
          image.extension +
          '" ContentType="image/' +
          image.extension +
          '"/></Types>',
      )
    }
    zip.file('xl/' + media, image.bytes, { compression: 'STORE' })
    const formula = { formula: '_xlfn.DISPIMG("' + id + '",1)', result: '=DISPIMG("' + id + '",1)' }
    used.set(sku, formula)
    return formula
  }
  const finish = () => {
    zip.file(excelImage, imageXml!)
    zip.file(excelImageRelationships, relations!)
    zip.file('[Content_Types].xml', types)
  }
  return { add, finish }
}

function totalLines(rows: FulfillmentRow[]) {
  const grouped = new Map<string, FulfillmentRow>()
  for (const row of rows) {
    const key = JSON.stringify([row.sku, row.fnsku])
    const before = grouped.get(key)
    grouped.set(key, {
      ...row,
      units: row.units + (before?.units ?? 0),
      procurementUnits: (row.procurementUnits ?? row.units) + (before?.procurementUnits ?? 0),
    })
  }
  return [...grouped.values()]
}

const shishiSizes = {
  '2030': 'E',
  '3030': 'F',
  '3045': 'G',
  '3040': 'H',
  '3090': 'I',
  '2020': 'J',
  '1624': 'K',
} as const
type ShishiSize = keyof typeof shishiSizes

export function shishiSpecification(row: Pick<FulfillmentRow, 'sku' | 'title' | 'attributes'>) {
  const family = row.sku.split(/-JIT(?:-|$)/i, 1)[0]
  for (const field of [family, row.attributes[1], row.attributes[0], row.title]) {
    // Only the part before -JIT describes the product. The artwork number can also look like a size.
    const text = String(field ?? '').split(/-JIT(?:-|$)/i, 1)[0]
    const sizes = new Set<ShishiSize>()
    for (const match of text.matchAll(
      /(?<![\d.])(\d{2,3})\s*[×x*]\s*(\d{2,3})\s*(mm|cm|毫米|厘米)?(?![\d.])|(?<![\d.])(2030|3030|3045|3040|3090|2020|1624)(?![\d.])/gi,
    )) {
      const divisor = /^(mm|毫米)$/i.test(match[3] ?? '') ? 10 : 1
      const size = (match[4] ??
        String(Number(match[1]) / divisor) + String(Number(match[2]) / divisor)) as ShishiSize
      if (Object.hasOwn(shishiSizes, size)) sizes.add(size)
    }
    if (sizes.size === 1) {
      const [shishiSize] = sizes
      return { shishiSize, quantityColumn: shishiSizes[shishiSize] }
    }
    if (sizes.size > 1) break
  }
  throw new PublicError(
    'INVALID_INPUT',
    '石狮母版无法确定 ' + row.sku + ' 的规格栏，请核对产品规格。',
    400,
  )
}

function shishiOrder(source: string, lines: FulfillmentRow[]) {
  const detail = lines.map((row) => ({
    column: shishiSpecification(row).quantityColumn,
    quantity: row.units * (/^HUC\.SLFBHHX-3030-JIT-[^-]+$/i.test(row.sku) ? 3 : 1),
  }))
  const numbers = new Map<string, number>()
  for (const match of source.matchAll(/<c\b[^>]*\br="([E-K][47])"[^>]*>\s*<v>([\d.]+)<\/v>\s*<\/c>/g))
    numbers.set(match[1], Number(match[2]))
  const lanes = Object.values(shishiSizes).map((column) => {
    const rate = numbers.get(column + '4'),
      multiplier = numbers.get(column + '7')
    if (
      rate == null ||
      !Number.isFinite(rate) ||
      multiplier == null ||
      !Number.isInteger(multiplier) ||
      multiplier < 1
    )
      throw new Error('石狮母版 ' + column + ' 栏的单价或张数无效')
    const quantity = sum(detail.filter((line) => line.column === column).map((line) => line.quantity))
    return { column, quantity, amount: money(quantity * rate), sheets: quantity * multiplier }
  })
  return {
    detail,
    lanes,
    total: money(sum(lanes.map((lane) => lane.amount))),
    sheets: sum(lanes.map((lane) => lane.sheets)),
  }
}

export async function populateFactoryTemplate(
  factory: TemplateFactory,
  template: Uint8Array,
  date: string,
  rows: FulfillmentRow[],
  productImages: Map<string, ProductImage>,
  preparationDate = date,
) {
  const zip = await JSZip.loadAsync(template)
  const source = await zip.file(mainSheet)?.async('string')
  if (!source) throw new Error('找不到母版主表')
  const pod = factory === '8点半'
  const shishi = factory === '石狮工厂'
  const first = pod ? 2 : shishi ? 10 : 5
  const last = pod
    ? 34
    : shishi
      ? Math.max(first, ...Array.from(source.matchAll(rowPattern), (match) => Number(match[1])))
      : factory === '高璐工厂'
        ? 14
        : 10
  const lines = pod ? rows : totalLines(rows)
  const quantities = lines.map((line) =>
    factory === '高璐工厂' ? (line.procurementUnits ?? line.units) : line.units,
  )
  const pictures = pod ? null : await imagesForWorkbook(zip)
  const values = new Map<number, Record<string, Value>>()
  const prices = lines.map((line) => number(line.attributes[3]))
  const units = sum(quantities)
  const totals = quantities.map((quantity, i) => money(quantity * (prices[i] ?? 0)))
  const total = money(sum(totals))
  const missingPrice = '待补单价'
  const amountTotal = prices.some((price) => price === null) ? missingPrice : total
  const shishiData = shishi ? shishiOrder(source, lines) : null
  const filename = names(factory, date, units, shishiData?.total ?? amountTotal)
  const stop = Math.max(first, first + lines.length - 1)
  const orderId = preparationDate.replaceAll('-', '') + 'HUC'

  for (let i = 0; i < lines.length; i += 1) {
    const row = lines[i],
      r = first + i
    const [title, spec, material, , wrap, , remark] = row.attributes
    const image = productImages.get(row.sku)
    const picture = image && pictures ? pictures.add(row.sku, image) : null
    const price = prices[i]
    values.set(
      r,
      pod
        ? { A: orderId, C: row.sku, D: row.units, E: title ?? row.title }
        : shishiData
          ? {
              A: i + 1,
              B: picture,
              C: row.sku,
              D: row.fnsku,
              [shishiData.detail[i].column]: shishiData.detail[i].quantity,
            }
          : {
              A: i + 1,
              B: title ?? row.title,
              C: spec,
              D: material,
              E: picture,
              F: null,
              G: row.sku,
              H: row.fnsku,
              I: quantities[i],
              J: price,
              K: wrap,
              L: {
                formula: `IF(J${r}="","待补单价",I${r}*J${r})`,
                result: price == null ? missingPrice : totals[i],
              },
              N: remark,
            },
    )
  }
  if (!pod) values.set(1, { A: filename.replace(/\.xlsx$/, '') })
  if (shishiData) {
    const day = date.slice(2).replaceAll('-', '')
    const rangeEnd = Math.max(last, stop)
    const skuRange = `C10:C${rangeEnd}`
    // F holds physical panels. Each unsuffixed 3030 triptych represents one sale per three panels.
    const setPanels = `SUMIFS(F10:F${rangeEnd},${skuRange},"HUC.SLFBHHX-3030-JIT-*",${skuRange},"<>HUC.SLFBHHX-3030-JIT-*-*")`
    const sales = `(SUM(E9:K9)-2*${setPanels}/3)`
    values.set(1, {
      A: {
        formula: `"${day} U2HUC组【"&TEXT(C3,"0.00")&"元】共"&${sales}&"件-JIT-石狮帆布画芯货单"`,
        result: filename.slice(0, -5),
      },
    })
    values.set(3, {
      C: { formula: 'SUM(E5:K5)', result: shishiData.total },
      E: { formula: 'SUM(E6:K6)', result: shishiData.sheets },
    })
    for (const { column, quantity, amount, sheets } of shishiData.lanes) {
      for (const [r, formula, result] of [
        [5, `${column}4*${column}9`, amount],
        [6, `${column}7*${column}9`, sheets],
        [9, `SUM(${column}10:${column}${rangeEnd})`, quantity],
      ] as const) {
        const row = values.get(r) ?? {}
        row[column] = { formula, result }
        values.set(r, row)
      }
    }
    for (let r = first + lines.length; r <= last; r++) values.set(r, { A: null })
  } else if (!pod) {
    const amounts = `L5:L${stop}`
    values.set(3, {
      I: { formula: 'SUM(I5:I' + stop + ')', result: units },
      L: {
        formula: `IF(COUNTIF(${amounts},"待补单价"),"待补单价",SUM(${amounts}))`,
        result: amountTotal,
      },
    })
  }
  const updated = updateSheet(source, first, last, values, lines.length, pod)
  const content =
    shishiData && stop > last
      ? updated.source.replace(
          /(<dimension\b[^>]*\bref="A1:[A-Z]+)\d+"/,
          (_, start: string) => start + stop + '"',
        )
      : updated.source
  zip.file(mainSheet, content)
  if (updated.extra) {
    const path = 'xl/workbook.xml',
      workbook = await zip.file(path)!.async('string')
    zip.file(
      path,
      workbook.replace(
        /<definedName\b[^>]*name="_xlnm\.Print_Area"[^>]*>[\s\S]*?<\/definedName>/,
        (area) => shiftRefs(area, last, updated.extra),
      ),
    )
  }
  pictures?.finish()
  return { filename, bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) }
}
