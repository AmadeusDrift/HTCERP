import JSZip from 'jszip'
import type { ProductImage } from '../product-images/service'
import type { Cell } from './rules'
import type { FulfillmentRow } from './fulfillment-rules'

export const templateAssetPrefix = 'order-sorting/fulfillment/templates/v1/'
export const factoryTemplates = {
  高璐工厂: 'gaolu.xlsx',
  王总工厂: 'wang.xlsx',
  石狮工厂: 'shishi.xlsx',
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
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const number = (value: Cell | undefined) => {
  if (typeof value === 'number') return value
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim())) return null
  return Number(value)
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100
const names = (factory: TemplateFactory, date: string, units: number, total: number) => {
  const day = date.slice(2).replaceAll('-', '')
  if (factory === '石狮工厂') return `${day} U2 C组【${money(total)}】共${units}件-JIT-石狮帆布画芯货单.xlsx`
  if (factory === '王总工厂') return `JIT ${day} U2 C组备货单.xlsx`
  if (factory === '8点半') return `${date.replaceAll('-', '')}八点半.xlsx`
  return `HUC-GL-${day}-备货单.xlsx`
}

function cell(address: string, attrs: string, value: Value) {
  const clean = attrs.replace(/\s(?:t|cm|vm)="[^"]*"/g, '').replace(/\/$/, '')
  const open = '<c' + (clean.trim() ? clean : ' r="' + address + '"')
  if (value == null || value === '') return open + '/>'
  if (typeof value === 'number') return open + '><v>' + value + '</v></c>'
  if (typeof value === 'boolean') return open + ' t="b"><v>' + Number(value) + '</v></c>'
  if (typeof value === 'object') {
    const str = typeof value.result === 'string'
    return open + (str ? ' t="str"' : '') + '><f>' + xml(value.formula) + '</f>' +
      (value.result == null ? '' : '<v>' + xml(String(value.result)) + '</v>') + '</c>'
  }
  return open + ' t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>'
}

function replaceCells(row: string, index: number, values: Record<string, Value>) {
  const attrs = /<row\b([^>]+?)\/?>/.exec(row)?.[1] ?? ' r="' + index + '"'
  const existing = new Map([...row.matchAll(cellPattern)].map(m => [m[1], m[0]]))
  for (const [key, value] of Object.entries(values)) {
    const address = key + index
    const old = existing.get(key)
    const fields = old ? /^<c\b([^>]+)>/.exec(old)?.[1] ?? '' : ''
    existing.set(key, cell(address, fields, value))
  }
  return '<row' + attrs + '>' + [...existing.entries()].sort(([a], [b]) => a.length - b.length || a.localeCompare(b))
    .map(([, value]) => value).join('') + '</row>'
}

function shiftRefs(text: string, after: number, offset: number) {
  return text.replace(/(\$?[A-Z]{1,3}\$?)([1-9]\d*)\b/g, (_, column: string, line: string) =>
    column + (Number(line) > after ? Number(line) + offset : line))
}
function moveRow(row: string, from: number, to: number) {
  return row.replace(/(\br=")([A-Z]*)(\d+)"/g, (_, quote: string, column: string, line: string) =>
    quote + column + (Number(line) === from ? to : line) + '"')
}

function updateSheet(source: string, first: number, last: number, values: Map<number, Record<string, Value>>, count: number,
  trimDetail = false) {
  const rows = new Map([...source.matchAll(rowPattern)].map(m => [Number(m[1]), m[0]]))
  const extra = Math.max(0, first + count - 1 - last)
  const model = rows.get(first)
  if (!model) throw new Error('工厂母版缺少明细行')
  const empty = (i: number) => '<row r="' + i + '"></row>'
  for (const [line, data] of values) {
    const old = line > last ? moveRow(model, first, line) : rows.get(line) ?? moveRow(model, first, line)
    rows.set(line > last ? -line : line, replaceCells(old || empty(line), line, data))
  }
  const lastWritten = first + count - 1
  const result = [...rows.entries()]
    .filter(([line]) => !trimDetail || line < first || line <= Math.min(last, lastWritten))
    .map(([line, row]) => {
    if (line < 0) return [-line, row] as const
    if (line > last && extra) return [line + extra, moveRow(row, line, line + extra)
      .replace(/<f(\s[^>]*)?>([\s\S]*?)<\/f>/g, (full, attrs = '', formula) => '<f' + attrs + '>' + shiftRefs(formula, last, extra) + '</f>')] as const
    return [line, row] as const
  }).sort(([a], [b]) => a - b).map(([, row]) => row).join('')
  const target = source.replace(/(<sheetData>)[\s\S]*?(<\/sheetData>)/, (_, a, b) => a + result + b)
  if (trimDetail) return {
    source: target.replace(/(<dimension\b[^>]*\bref=")[^"]+"/, '$1A1:Z' + Math.max(1, lastWritten) + '"'), extra,
  }
  return { source: extra ? target.replace(/<(?:dimension|mergeCell|autoFilter|selection)\b[^>]*>/g, tag => shiftRefs(tag, last, extra)) : target, extra }
}

async function imagesForWorkbook(zip: JSZip) {
  let imageXml = await zip.file(excelImage)?.async('string')
  let relations = await zip.file(excelImageRelationships)?.async('string')
  if (!imageXml || !relations) throw new Error('工厂母版缺少单元格图片结构')
  const sample = /<etc:cellImage>[\s\S]*?<\/etc:cellImage>/.exec(imageXml)?.[0] ??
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
    const entry = sample.replace(/(<xdr:cNvPr\b[^>]*\bid=")\d+/, (_, start) => start + String(10_000 + n))
      .replace(/(\bname=")[^"]+/, '$1' + id).replace(/(\br:embed=")[^"]+/, '$1' + rel)
      .replace(/<a:ext cx="\d+" cy="\d+"\/>/, '<a:ext cx="' + image.width * 9525 + '" cy="' + image.height * 9525 + '"/>')
    imageXml = imageXml!.includes('</etc:cellImages>')
      ? imageXml!.replace('</etc:cellImages>', entry + '</etc:cellImages>')
      : imageXml!.replace(/\/>$/, '>' + entry + '</etc:cellImages>')
    const relation = '<Relationship Id="' + rel + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="' + media + '"/>'
    relations = relations!.includes('</Relationships>')
      ? relations!.replace('</Relationships>', relation + '</Relationships>')
      : relations!.replace(/\/>$/, '>' + relation + '</Relationships>')
    if (!types.includes('Extension="' + image.extension + '"')) {
      types = types.replace('</Types>', '<Default Extension="' + image.extension + '" ContentType="image/' + image.extension + '"/></Types>')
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
    grouped.set(key, { ...row, units: row.units + (before?.units ?? 0),
      procurementUnits: (row.procurementUnits ?? row.units) + (before?.procurementUnits ?? 0) })
  }
  return [...grouped.values()]
}

export async function populateFactoryTemplate(
  factory: TemplateFactory, template: Uint8Array, date: string, rows: FulfillmentRow[],
  productImages: Map<string, ProductImage>,
) {
  const zip = await JSZip.loadAsync(template)
  const source = await zip.file(mainSheet)?.async('string')
  if (!source) throw new Error('找不到母版主表')
  const pod = factory === '8点半'
  const shishi = factory === '石狮工厂'
  const first = pod ? 2 : shishi ? 10 : 5
  const last = pod ? 34 : shishi ? 130 : factory === '高璐工厂' ? 14 : 10
  const lines = pod ? rows : totalLines(rows)
  const quantities = lines.map(line => factory === '高璐工厂' ? line.procurementUnits ?? line.units : line.units)
  const pictures = pod ? null : await imagesForWorkbook(zip)
  const values = new Map<number, Record<string, Value>>()
  const prices = lines.map(line => number(line.attributes[3]))
  const units = sum(quantities)
  const totals = quantities.map((quantity, i) => money(quantity * (prices[i] ?? 0)))
  const total = money(sum(totals))
  const filename = names(factory, date, units, total)
  const stop = Math.max(first, first + lines.length - 1)
  const mark = date.replaceAll('-', '')

  for (let i = 0; i < lines.length; i += 1) {
    const row = lines[i], r = first + i
    const [title, spec, material, , wrap, , remark] = row.attributes
    const image = productImages.get(row.sku)
    const picture = image && pictures ? pictures.add(row.sku, image) : null
    const price = prices[i]
    values.set(r, pod
      ? { A: mark + 'HUC', C: row.sku, D: row.units, E: title ?? row.title }
      : shishi
        ? { A: i + 1, B: picture, C: row.sku, D: row.fnsku, J: row.units }
        : {
          A: i + 1, B: title ?? row.title, C: spec, D: material, E: picture, F: null,
          G: row.sku, H: row.fnsku, I: quantities[i], J: price, K: wrap,
          L: { formula: 'IF(J' + r + '="","",I' + r + '*J' + r + ')', result: price == null ? '' : totals[i] },
          N: remark,
        })
  }
  if (!pod) values.set(1, { A: filename.replace(/\.xlsx$/, '') })
  if (shishi) {
    const unique = new Set(prices)
    const rate = unique.size === 1 ? prices[0] : null
    const known = totals.filter((_, i) => prices[i] !== null)
    const missingUnits = sum(lines.filter((_, i) => prices[i] === null).map(row => row.units))
    const amount = rate != null
      ? 'IF(J4="","",J4*J9)'
      : (known.length ? 'SUM(' + known.join(',') + ')' : '0') + (missingUnits ? '+IF(J4="",0,J4*' + missingUnits + ')' : '')
    values.set(3, { C: { formula: 'SUM(E5:J5)', result: total }, E: { formula: 'SUM(E6:J6)', result: units } })
    values.set(4, { J: rate })
    values.set(5, { J: { formula: amount, result: known.length ? total : 0 } })
    values.set(6, { J: { formula: 'J7*J9', result: units } })
    values.set(9, { J: { formula: 'SUM(J10:J' + stop + ')', result: units } })
  } else if (!pod) {
    values.set(3, { I: { formula: 'SUM(I5:I' + stop + ')', result: units }, L: { formula: 'SUM(L5:L' + stop + ')', result: total } })
  }
  const updated = updateSheet(source, first, last, values, lines.length, pod)
  zip.file(mainSheet, updated.source)
  if (updated.extra) {
    const path = 'xl/workbook.xml', workbook = await zip.file(path)!.async('string')
    zip.file(path, workbook.replace(/<definedName\b[^>]*name="_xlnm\.Print_Area"[^>]*>[\s\S]*?<\/definedName>/, area => shiftRefs(area, last, updated.extra)))
  }
  pictures?.finish()
  return { filename, bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) }
}
