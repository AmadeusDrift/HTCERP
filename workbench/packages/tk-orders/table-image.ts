import { initWasm, Resvg } from '@resvg/resvg-wasm'
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm'
import boldFontBytes from './assets/noto-sans-sc-bold.bin'
import regularFontBytes from './assets/noto-sans-sc-regular.bin'
import type { TkSheetId, TkShopSheet, TkWorkbook } from './ledger'

let wasmReady: Promise<void> | null = null
let cachedFonts: Uint8Array[] | null = null

function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = initWasm(resvgWasm).catch((error: unknown) => {
      wasmReady = null
      throw error
    })
  }
  return wasmReady
}

function fontBuffers(): Uint8Array[] {
  if (!cachedFonts) {
    cachedFonts = [new Uint8Array(regularFontBytes), new Uint8Array(boldFontBytes)]
  }
  return cachedFonts
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function fmtInt(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  return Math.trunc(value).toLocaleString('en-US')
}

function fmtMoney(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function truncateText(text: string | null, maxUnits: number): string {
  if (!text) return ''
  let units = 0
  let out = ''
  for (const ch of text.trim()) {
    units += ch.charCodeAt(0) > 127 ? 1.85 : 1
    if (units > maxUnits) return `${out}…`
    out += ch
  }
  return out
}

interface ColumnDef {
  width: number
  label: string
  subLabel?: string
  align: 'left' | 'center' | 'right'
  bg?: string
  bold?: boolean
  isMoney?: boolean
}

interface GroupHeaderDef {
  span: number
  label: string
  bg: string
  color: string
  rowSpan?: 1 | 2
}

interface CellSpec {
  text: string
  align?: 'left' | 'center' | 'right'
  color?: string
  bg?: string
  bold?: boolean
}

interface TableVisualSpec {
  title: string
  subtitle: string
  groups: GroupHeaderDef[]
  columns: ColumnDef[]
  rows: CellSpec[][]
  windowRow: CellSpec[]
  totalRow: CellSpec[]
  footerNote: string
}

const COLORS = {
  titleBg: '#1F3864',
  titleText: '#FFFFFF',
  groupDarkBg: '#2F5597',
  groupDarkText: '#FFFFFF',
  groupTinBg: '#D9E1F2',
  groupSecBg: '#E4ECF8',
  groupProfitBg: '#BDD7EE',
  groupLightText: '#1F3864',
  subHeaderBaseBg: '#E8EEF5',
  subHeaderCatBg: '#EDF2FA',
  subHeaderProfitBg: '#D9E8F5',
  subHeaderText: '#1F2937',
  border: '#CBD5E1',
  borderStrong: '#94A3B8',
  rowEven: '#FFFFFF',
  rowOdd: '#F8FAFC',
  calcCell: '#F4F7FB',
  profitCell: '#EBF3FA',
  windowBg: '#EEF2F7',
  totalBg: '#DCE6F2',
  text: '#111827',
  muted: '#4B5563',
  negative: '#C62828',
  navyText: '#1F3864',
}

function moneyColor(value: number | null, fallback = COLORS.text): string {
  if (value !== null && value < 0) return COLORS.negative
  return fallback
}

function buildSummarySpec(workbook: TkWorkbook): TableVisualSpec {
  const { summary, windowStart, windowEnd, windowDays } = workbook
  const columns: ColumnDef[] = [
    { width: 96, label: '日期', align: 'center', bg: COLORS.calcCell },
    { width: 66, label: '总单量', subLabel: '(单)', align: 'right', bg: COLORS.calcCell, bold: true },
    { width: 66, label: '总件数', subLabel: '(件)', align: 'right', bg: COLORS.calcCell, bold: true },
    { width: 58, label: '件数', subLabel: '(件)', align: 'right' },
    { width: 68, label: '单件均利', subLabel: '(元)', align: 'right', isMoney: true },
    { width: 76, label: '总利润', subLabel: '(元)', align: 'right', bg: COLORS.calcCell, isMoney: true },
    { width: 58, label: '件数', subLabel: '(件)', align: 'right' },
    { width: 68, label: '单件均利', subLabel: '(元)', align: 'right', isMoney: true },
    { width: 76, label: '总利润', subLabel: '(元)', align: 'right', bg: COLORS.calcCell, isMoney: true },
    { width: 58, label: '件数', subLabel: '(件)', align: 'right' },
    { width: 68, label: '单件均利', subLabel: '(元)', align: 'right', isMoney: true },
    { width: 76, label: '总利润', subLabel: '(元)', align: 'right', bg: COLORS.calcCell, isMoney: true },
    { width: 60, label: '件数', subLabel: '(件)', align: 'right' },
    {
      width: 84,
      label: '单日总利润',
      subLabel: '(元)',
      align: 'right',
      bg: COLORS.profitCell,
      bold: true,
      isMoney: true,
    },
    {
      width: 88,
      label: '月度利润',
      subLabel: '(元)',
      align: 'right',
      bg: COLORS.profitCell,
      bold: true,
      isMoney: true,
    },
    {
      width: 92,
      label: '累计利润',
      subLabel: '(元)',
      align: 'right',
      bg: COLORS.profitCell,
      bold: true,
      isMoney: true,
    },
    { width: 210, label: '备注', align: 'left' },
  ]
  const groups: GroupHeaderDef[] = [
    { span: 3, label: '每日基础数据（自动汇总）', bg: COLORS.groupDarkBg, color: COLORS.groupDarkText },
    { span: 3, label: '铁皮画', bg: COLORS.groupTinBg, color: COLORS.groupLightText },
    { span: 3, label: '黄铜', bg: COLORS.groupSecBg, color: COLORS.groupLightText },
    { span: 3, label: '挂钟', bg: COLORS.groupTinBg, color: COLORS.groupLightText },
    { span: 1, label: '其他产品', bg: COLORS.groupSecBg, color: COLORS.groupLightText },
    {
      span: 3,
      label: '利润统计（自动计算 · 元）',
      bg: COLORS.groupProfitBg,
      color: COLORS.groupLightText,
    },
    { span: 1, label: '备注', bg: COLORS.groupDarkBg, color: COLORS.groupDarkText, rowSpan: 2 },
  ]

  const rows: CellSpec[][] = summary.rows.map((row) => [
    { text: row.day },
    { text: fmtInt(row.orders) },
    { text: fmtInt(row.totalUnits) },
    { text: fmtInt(row.tinQty) },
    { text: fmtMoney(row.tinAvgProfit), color: moneyColor(row.tinAvgProfit) },
    { text: fmtMoney(row.tinProfit), color: moneyColor(row.tinProfit) },
    { text: fmtInt(row.brassQty) },
    { text: fmtMoney(row.brassAvgProfit), color: moneyColor(row.brassAvgProfit) },
    { text: fmtMoney(row.brassProfit), color: moneyColor(row.brassProfit) },
    { text: fmtInt(row.clockQty) },
    { text: fmtMoney(row.clockAvgProfit), color: moneyColor(row.clockAvgProfit) },
    { text: fmtMoney(row.clockProfit), color: moneyColor(row.clockProfit) },
    { text: fmtInt(row.otherQty) },
    { text: fmtMoney(row.dayProfit), color: moneyColor(row.dayProfit) },
    { text: fmtMoney(row.monthProfit), color: moneyColor(row.monthProfit) },
    { text: fmtMoney(row.cumProfit), color: moneyColor(row.cumProfit) },
    { text: truncateText(row.remark, 28), color: COLORS.muted },
  ])

  const w = summary.windowTotals
  const a = summary.allTotals
  const windowRow: CellSpec[] = [
    { text: `近${windowDays}天小计` },
    { text: fmtInt(w.orders) },
    { text: fmtInt(w.totalUnits) },
    { text: fmtInt(w.tinQty) },
    { text: fmtMoney(w.tinAvgProfit), color: moneyColor(w.tinAvgProfit) },
    { text: fmtMoney(w.tinProfit), color: moneyColor(w.tinProfit) },
    { text: fmtInt(w.brassQty) },
    { text: fmtMoney(w.brassAvgProfit), color: moneyColor(w.brassAvgProfit) },
    { text: fmtMoney(w.brassProfit), color: moneyColor(w.brassProfit) },
    { text: fmtInt(w.clockQty) },
    { text: fmtMoney(w.clockAvgProfit), color: moneyColor(w.clockAvgProfit) },
    { text: fmtMoney(w.clockProfit), color: moneyColor(w.clockProfit) },
    { text: fmtInt(w.otherQty) },
    { text: fmtMoney(w.dayProfit), color: moneyColor(w.dayProfit) },
    { text: '—', align: 'center', color: COLORS.muted },
    { text: '—', align: 'center', color: COLORS.muted },
    { text: `${windowStart} ~ ${windowEnd}`, color: COLORS.muted },
  ]
  const totalRow: CellSpec[] = [
    { text: '历史累计合计' },
    { text: fmtInt(a.orders) },
    { text: fmtInt(a.totalUnits) },
    { text: fmtInt(a.tinQty) },
    { text: fmtMoney(a.tinAvgProfit), color: moneyColor(a.tinAvgProfit, COLORS.navyText) },
    { text: fmtMoney(a.tinProfit), color: moneyColor(a.tinProfit, COLORS.navyText) },
    { text: fmtInt(a.brassQty) },
    { text: fmtMoney(a.brassAvgProfit), color: moneyColor(a.brassAvgProfit, COLORS.navyText) },
    { text: fmtMoney(a.brassProfit), color: moneyColor(a.brassProfit, COLORS.navyText) },
    { text: fmtInt(a.clockQty) },
    { text: fmtMoney(a.clockAvgProfit), color: moneyColor(a.clockAvgProfit, COLORS.navyText) },
    { text: fmtMoney(a.clockProfit), color: moneyColor(a.clockProfit, COLORS.navyText) },
    { text: fmtInt(a.otherQty) },
    { text: fmtMoney(a.dayProfit), color: moneyColor(a.dayProfit, COLORS.navyText) },
    { text: '—', align: 'center' },
    { text: fmtMoney(a.cumProfit), color: moneyColor(a.cumProfit, COLORS.navyText) },
    { text: `自 ${workbook.startDay} 起全量汇总`, color: COLORS.navyText },
  ]

  return {
    title: summary.meta.title,
    subtitle: `近 ${windowDays} 天：${windowStart} 至 ${windowEnd}`,
    groups,
    columns,
    rows,
    windowRow,
    totalRow,
    footerNote: '注：月度利润与累计利润均按全量历史自动累计计算，仅明细展示最近 14 天窗口。',
  }
}

function buildShopSpec(workbook: TkWorkbook, sheet: TkShopSheet): TableVisualSpec {
  const { meta, windowTotals: w, allTotals: a } = sheet
  const { windowStart, windowEnd, windowDays } = workbook
  const columns: ColumnDef[] = [
    { width: 98, label: '日期', align: 'center' },
    { width: 68, label: '总单量', subLabel: '(单)', align: 'right', bold: true },
    { width: 68, label: '总件数', subLabel: '(件)', align: 'right', bg: COLORS.calcCell, bold: true },
    { width: 62, label: '件数', subLabel: '(件)', align: 'right' },
    { width: 72, label: '单件利润', subLabel: '(元)', align: 'right', isMoney: true },
    { width: 82, label: '总利润', subLabel: '(元)', align: 'right', bg: COLORS.calcCell, isMoney: true },
    { width: 62, label: '件数', subLabel: '(件)', align: 'right' },
    { width: 72, label: '单件利润', subLabel: '(元)', align: 'right', isMoney: true },
    { width: 82, label: '总利润', subLabel: '(元)', align: 'right', bg: COLORS.calcCell, isMoney: true },
    { width: 64, label: '件数', subLabel: '(件)', align: 'right' },
    {
      width: 88,
      label: '单日总利润',
      subLabel: '(元)',
      align: 'right',
      bg: COLORS.profitCell,
      bold: true,
      isMoney: true,
    },
    {
      width: 92,
      label: '月度利润',
      subLabel: '(元)',
      align: 'right',
      bg: COLORS.profitCell,
      bold: true,
      isMoney: true,
    },
    {
      width: 96,
      label: '累计利润',
      subLabel: '(元)',
      align: 'right',
      bg: COLORS.profitCell,
      bold: true,
      isMoney: true,
    },
    { width: 224, label: '备注', align: 'left' },
  ]
  const groups: GroupHeaderDef[] = [
    { span: 3, label: '每日基础数据', bg: COLORS.groupDarkBg, color: COLORS.groupDarkText },
    { span: 3, label: '铁皮画', bg: COLORS.groupTinBg, color: COLORS.groupLightText },
    { span: 3, label: meta.secondaryLabel, bg: COLORS.groupSecBg, color: COLORS.groupLightText },
    { span: 1, label: '其他产品', bg: COLORS.groupTinBg, color: COLORS.groupLightText },
    {
      span: 3,
      label: '利润统计（自动计算 · 元）',
      bg: COLORS.groupProfitBg,
      color: COLORS.groupLightText,
    },
    { span: 1, label: '备注', bg: COLORS.groupDarkBg, color: COLORS.groupDarkText, rowSpan: 2 },
  ]

  const rows: CellSpec[][] = sheet.rows.map((row) => [
    { text: row.day },
    { text: fmtInt(row.orders) },
    { text: fmtInt(row.totalUnits) },
    { text: fmtInt(row.tinQty) },
    { text: fmtMoney(row.tinUnitProfit), color: moneyColor(row.tinUnitProfit) },
    { text: fmtMoney(row.tinProfit), color: moneyColor(row.tinProfit) },
    { text: fmtInt(row.secQty) },
    { text: fmtMoney(row.secUnitProfit), color: moneyColor(row.secUnitProfit) },
    { text: fmtMoney(row.secProfit), color: moneyColor(row.secProfit) },
    { text: row.source === 'empty' ? '' : fmtInt(row.otherQty) },
    { text: fmtMoney(row.dayProfit), color: moneyColor(row.dayProfit) },
    { text: fmtMoney(row.monthProfit), color: moneyColor(row.monthProfit) },
    { text: fmtMoney(row.cumProfit), color: moneyColor(row.cumProfit) },
    { text: truncateText(row.remark, 30), color: COLORS.muted },
  ])

  const windowRow: CellSpec[] = [
    { text: `近${windowDays}天小计` },
    { text: fmtInt(w.orders) },
    { text: fmtInt(w.totalUnits) },
    { text: fmtInt(w.tinQty) },
    { text: fmtMoney(w.tinAvgProfit), color: moneyColor(w.tinAvgProfit) },
    { text: fmtMoney(w.tinProfit), color: moneyColor(w.tinProfit) },
    { text: fmtInt(w.secQty) },
    { text: fmtMoney(w.secAvgProfit), color: moneyColor(w.secAvgProfit) },
    { text: fmtMoney(w.secProfit), color: moneyColor(w.secProfit) },
    { text: fmtInt(w.otherQty) },
    { text: fmtMoney(w.dayProfit), color: moneyColor(w.dayProfit) },
    { text: '—', align: 'center', color: COLORS.muted },
    { text: '—', align: 'center', color: COLORS.muted },
    { text: `${windowStart} ~ ${windowEnd}`, color: COLORS.muted },
  ]

  const totalRow: CellSpec[] = [
    { text: '历史累计合计' },
    { text: fmtInt(a.orders) },
    { text: fmtInt(a.totalUnits) },
    { text: fmtInt(a.tinQty) },
    { text: fmtMoney(a.tinAvgProfit), color: moneyColor(a.tinAvgProfit, COLORS.navyText) },
    { text: fmtMoney(a.tinProfit), color: moneyColor(a.tinProfit, COLORS.navyText) },
    { text: fmtInt(a.secQty) },
    { text: fmtMoney(a.secAvgProfit), color: moneyColor(a.secAvgProfit, COLORS.navyText) },
    { text: fmtMoney(a.secProfit), color: moneyColor(a.secProfit, COLORS.navyText) },
    { text: fmtInt(a.otherQty) },
    { text: fmtMoney(a.dayProfit), color: moneyColor(a.dayProfit, COLORS.navyText) },
    { text: '—', align: 'center' },
    { text: fmtMoney(a.cumProfit), color: moneyColor(a.cumProfit, COLORS.navyText) },
    { text: `自 ${workbook.startDay} 起全量累计`, color: COLORS.navyText },
  ]

  return {
    title: meta.title,
    subtitle: `近 ${windowDays} 天：${windowStart} 至 ${windowEnd}`,
    groups,
    columns,
    rows,
    windowRow,
    totalRow,
    footerNote: `店铺：${meta.shop} · 月度利润与累计利润均按全量历史自动累计。`,
  }
}

export function renderTkTableSvg(workbook: TkWorkbook, sheetId: TkSheetId): string {
  const spec =
    sheetId === 'summary' ? buildSummarySpec(workbook) : buildShopSpec(workbook, workbook.shops[sheetId])

  const pad = 16
  const titleH = 44
  const groupH = 30
  const subH = 36
  const rowH = 29
  const footerH = 28
  const tableW = spec.columns.reduce((sum, col) => sum + col.width, 0)
  const totalW = tableW + pad * 2
  const bodyRowsCount = spec.rows.length
  const totalH = pad + titleH + groupH + subH + (bodyRowsCount + 2) * rowH + footerH + pad

  const colX: number[] = []
  let cursor = pad
  for (const col of spec.columns) {
    colX.push(cursor)
    cursor += col.width
  }

  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">`,
  )
  parts.push(`<rect width="${totalW}" height="${totalH}" fill="#FFFFFF"/>`)

  // Outer card border
  const tableTop = pad
  const tableBottom = pad + titleH + groupH + subH + (bodyRowsCount + 2) * rowH

  // Title banner
  parts.push(
    `<rect x="${pad}" y="${tableTop}" width="${tableW}" height="${titleH}" fill="${COLORS.titleBg}"/>`,
  )
  parts.push(
    `<text x="${pad + 14}" y="${tableTop + 28}" fill="${COLORS.titleText}" font-family="Noto Sans SC" font-size="15.5" font-weight="700">${escapeXml(spec.title)}</text>`,
  )
  parts.push(
    `<text x="${pad + tableW - 14}" y="${tableTop + 27}" text-anchor="end" fill="#CBD5E1" font-family="Noto Sans SC" font-size="12" font-weight="400">${escapeXml(spec.subtitle)}</text>`,
  )

  // Group header tier 1
  const groupY = tableTop + titleH
  const subY = groupY + groupH
  let colIndex = 0
  for (const group of spec.groups) {
    const x = colX[colIndex]
    let w = 0
    for (let k = 0; k < group.span; k++) w += spec.columns[colIndex + k].width
    const h = group.rowSpan === 2 ? groupH + subH : groupH
    parts.push(
      `<rect x="${x}" y="${groupY}" width="${w}" height="${h}" fill="${group.bg}" stroke="${COLORS.border}" stroke-width="1"/>`,
    )
    const textY = group.rowSpan === 2 ? groupY + h / 2 + 5 : groupY + 20
    parts.push(
      `<text x="${x + w / 2}" y="${textY}" text-anchor="middle" fill="${group.color}" font-family="Noto Sans SC" font-size="12.5" font-weight="700">${escapeXml(group.label)}</text>`,
    )
    colIndex += group.span
  }

  // Sub-header tier 2
  const remarkIndex = spec.columns.length - 1
  const profitStartIndex = remarkIndex - 3
  for (let c = 0; c < spec.columns.length; c++) {
    if (c === remarkIndex) continue
    const col = spec.columns[c]
    const x = colX[c]
    const bg =
      c < 3
        ? COLORS.subHeaderBaseBg
        : c >= profitStartIndex
          ? COLORS.subHeaderProfitBg
          : COLORS.subHeaderCatBg
    parts.push(
      `<rect x="${x}" y="${subY}" width="${col.width}" height="${subH}" fill="${bg}" stroke="${COLORS.border}" stroke-width="1"/>`,
    )
    if (col.subLabel) {
      parts.push(
        `<text x="${x + col.width / 2}" y="${subY + 15}" text-anchor="middle" fill="${COLORS.subHeaderText}" font-family="Noto Sans SC" font-size="11.5" font-weight="700">${escapeXml(col.label)}</text>`,
      )
      parts.push(
        `<text x="${x + col.width / 2}" y="${subY + 29}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">${escapeXml(col.subLabel)}</text>`,
      )
    } else {
      parts.push(
        `<text x="${x + col.width / 2}" y="${subY + 23}" text-anchor="middle" fill="${COLORS.subHeaderText}" font-family="Noto Sans SC" font-size="11.5" font-weight="700">${escapeXml(col.label)}</text>`,
      )
    }
  }

  // Helper to draw a data or summary row
  const drawRow = (
    y: number,
    cells: CellSpec[],
    defaultBg: string,
    defaultColor: string,
    forceBold: boolean,
    isSummaryRow: boolean,
  ) => {
    for (let c = 0; c < spec.columns.length; c++) {
      const col = spec.columns[c]
      const cell = cells[c] ?? { text: '' }
      const x = colX[c]
      const bg = isSummaryRow ? defaultBg : (cell.bg ?? col.bg ?? defaultBg)
      parts.push(
        `<rect x="${x}" y="${y}" width="${col.width}" height="${rowH}" fill="${bg}" stroke="${COLORS.border}" stroke-width="0.8"/>`,
      )
      if (!cell.text) continue
      const align = cell.align ?? col.align
      const bold = forceBold || cell.bold || col.bold
      const color = cell.color ?? defaultColor
      const fontSize = c === remarkIndex ? 11 : 12
      const anchor = align === 'right' ? 'end' : align === 'center' ? 'middle' : 'start'
      const tx = align === 'right' ? x + col.width - 8 : align === 'center' ? x + col.width / 2 : x + 8
      parts.push(
        `<text x="${tx}" y="${y + 19}" text-anchor="${anchor}" fill="${color}" font-family="Noto Sans SC" font-size="${fontSize}" font-weight="${bold ? 700 : 400}">${escapeXml(cell.text)}</text>`,
      )
    }
  }

  let rowY = subY + subH
  for (let r = 0; r < spec.rows.length; r++) {
    drawRow(rowY, spec.rows[r], r % 2 === 1 ? COLORS.rowOdd : COLORS.rowEven, COLORS.text, false, false)
    rowY += rowH
  }

  // Window subtotal row
  drawRow(rowY, spec.windowRow, COLORS.windowBg, COLORS.text, true, true)
  parts.push(
    `<line x1="${pad}" y1="${rowY}" x2="${pad + tableW}" y2="${rowY}" stroke="${COLORS.borderStrong}" stroke-width="1.5"/>`,
  )
  rowY += rowH

  // Cumulative total row
  drawRow(rowY, spec.totalRow, COLORS.totalBg, COLORS.navyText, true, true)

  // Crisp outer frame
  parts.push(
    `<rect x="${pad}" y="${tableTop}" width="${tableW}" height="${tableBottom - tableTop}" fill="none" stroke="${COLORS.borderStrong}" stroke-width="1.2"/>`,
  )

  // Footer note
  parts.push(
    `<text x="${pad + 4}" y="${tableBottom + 19}" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11" font-weight="400">${escapeXml(spec.footerNote)}</text>`,
  )
  parts.push(
    `<text x="${pad + tableW - 4}" y="${tableBottom + 19}" text-anchor="end" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11" font-weight="400">海天城 ERP 自动生成</text>`,
  )

  parts.push('</svg>')
  return parts.join('')
}

export async function renderSvgToPng(svg: string, zoom = 2): Promise<Uint8Array> {
  await ensureWasm()
  const resvg = new Resvg(svg, {
    font: {
      fontBuffers: fontBuffers(),
      loadSystemFonts: false,
      defaultFontFamily: 'Noto Sans SC',
    },
    fitTo: { mode: 'zoom', value: zoom },
  })
  return resvg.render().asPng()
}

export async function renderTkTablePng(workbook: TkWorkbook, sheetId: TkSheetId): Promise<Uint8Array> {
  return renderSvgToPng(renderTkTableSvg(workbook, sheetId), 2)
}
