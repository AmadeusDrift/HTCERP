import ExcelJS from 'exceljs'
import { type TkShopName, type TkWorkbook, tkShopMetas, tkSummaryMeta } from './ledger'

export interface ImportedLedgerRow {
  shop: TkShopName
  day: string
  manualOrders: number | null
  manualTin: number | null
  manualBrass: number | null
  manualClock: number | null
  tinUnitProfit: number | null
  brassUnitProfit: number | null
  clockUnitProfit: number | null
  remark: string | null
}

export interface ImportedTkWorkbook {
  ledgerRows: ImportedLedgerRow[]
  summaryRemarks: { day: string; remark: string }[]
}

function parseIsoDay(value: ExcelJS.CellValue): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const y = value.getUTCFullYear()
    const m = String(value.getUTCMonth() + 1).padStart(2, '0')
    const d = String(value.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  if (typeof value === 'string') {
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(value.trim())
    if (match) {
      return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
    }
  }
  return null
}

function isFormulaObject(value: ExcelJS.CellValue): boolean {
  return Boolean(value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value))
}

function parseManualNumber(value: ExcelJS.CellValue): number | null {
  if (value === null || value === undefined || isFormulaObject(value)) return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed || trimmed.startsWith('=')) return null
    const parsed = Number(trimmed.replaceAll(',', ''))
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function parseManualInt(value: ExcelJS.CellValue): number | null {
  const num = parseManualNumber(value)
  return num === null ? null : Math.round(num)
}

function parseManualText(value: ExcelJS.CellValue): string | null {
  if (value === null || value === undefined || isFormulaObject(value)) return null
  if (typeof value === 'object' && 'richText' in value && Array.isArray(value.richText)) {
    const combined = value.richText
      .map((part) => part.text ?? '')
      .join('')
      .trim()
    return combined || null
  }
  const text = String(value).trim()
  if (!text || text.startsWith('=')) return null
  return text
}

function findShopSheet(workbook: ExcelJS.Workbook, meta: (typeof tkShopMetas)[number]) {
  return (
    workbook.getWorksheet(meta.sheetName) ??
    workbook.worksheets.find((ws) => {
      const name = ws.name.toLowerCase()
      return name.includes(meta.id) || name.includes(meta.shop.toLowerCase())
    })
  )
}

function findRemarkColumn(sheet: ExcelJS.Worksheet, fallbackCol: number): number {
  const maxCol = Math.max(fallbackCol + 2, sheet.columnCount)
  for (let c = 1; c <= maxCol; c++) {
    const h2 = parseManualText(sheet.getCell(2, c).value)
    const h3 = parseManualText(sheet.getCell(3, c).value)
    if (h2 === '备注' || h3 === '备注') return c
  }
  return fallbackCol
}

function stripAutoOtherRemark(remark: string | null): string | null {
  if (!remark) return null
  const cleaned = remark.replace(/(?:；|^)其他：.*$/, '').trim()
  return cleaned || null
}

export async function parseTkWorkbookXlsx(buffer: ArrayBuffer): Promise<ImportedTkWorkbook> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)

  const summaryRemarks: { day: string; remark: string }[] = []
  const summarySheet =
    workbook.getWorksheet(tkSummaryMeta.sheetName) ??
    workbook.worksheets.find((ws) => ws.name.includes('合并') || ws.name.includes('汇总'))

  if (summarySheet) {
    const remarkCol = findRemarkColumn(summarySheet, 16)
    for (let r = 4; r <= summarySheet.rowCount; r++) {
      const day = parseIsoDay(summarySheet.getCell(r, 1).value)
      if (!day) continue
      const remark = stripAutoOtherRemark(parseManualText(summarySheet.getCell(r, remarkCol).value))
      if (remark) summaryRemarks.push({ day, remark })
    }
  }

  const ledgerRows: ImportedLedgerRow[] = []
  for (const meta of tkShopMetas) {
    const sheet = findShopSheet(workbook, meta)
    if (!sheet) continue
    const remarkCol = findRemarkColumn(sheet, 13)
    for (let r = 4; r <= sheet.rowCount; r++) {
      const day = parseIsoDay(sheet.getCell(r, 1).value)
      if (!day) continue
      const manualOrders = parseManualInt(sheet.getCell(r, 2).value)
      const manualTin = parseManualInt(sheet.getCell(r, 4).value)
      const tinUnitProfit = parseManualNumber(sheet.getCell(r, 5).value)
      const secQty = parseManualInt(sheet.getCell(r, 7).value)
      const secProfit = parseManualNumber(sheet.getCell(r, 8).value)
      const remark = stripAutoOtherRemark(parseManualText(sheet.getCell(r, remarkCol).value))

      if (
        manualOrders === null &&
        manualTin === null &&
        tinUnitProfit === null &&
        secQty === null &&
        secProfit === null &&
        remark === null
      ) {
        continue
      }

      ledgerRows.push({
        shop: meta.shop,
        day,
        manualOrders,
        manualTin,
        manualBrass: meta.secondary === 'brass' ? secQty : null,
        manualClock: meta.secondary === 'clock' ? secQty : null,
        tinUnitProfit,
        brassUnitProfit: meta.secondary === 'brass' ? secProfit : null,
        clockUnitProfit: meta.secondary === 'clock' ? secProfit : null,
        remark,
      })
    }
  }

  return { ledgerRows, summaryRemarks }
}

const headerBorder: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
}

const moneyFmt = '#,##0.00;[Red]-#,##0.00;0.00'
const intFmt = '#,##0'

function styleHeaderCell(cell: ExcelJS.Cell, bg: string, fg: string, size = 10, bold = true) {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${bg}` } }
  cell.font = { name: '微软雅黑', size, bold, color: { argb: `FF${fg}` } }
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  cell.border = headerBorder
}

export async function buildTkWorkbookXlsx(data: TkWorkbook): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  wb.created = new Date()

  // 1. Summary sheet
  const wsSum = wb.addWorksheet(tkSummaryMeta.sheetName)
  wsSum.mergeCells('A1:Q1')
  wsSum.getCell('A1').value = tkSummaryMeta.title
  styleHeaderCell(wsSum.getCell('A1'), '1F3864', 'FFFFFF', 12, true)
  wsSum.getRow(1).height = 28

  const sumGroups: [string, string, string, string][] = [
    ['A2:C2', '每日基础数据（自动汇总）', '2F5597', 'FFFFFF'],
    ['D2:F2', '铁皮画', 'D9E1F2', '1F3864'],
    ['G2:I2', '黄铜', 'E4ECF8', '1F3864'],
    ['J2:L2', '挂钟', 'D9E1F2', '1F3864'],
    ['M2:M2', '其他产品', 'E4ECF8', '1F3864'],
    ['N2:P2', '利润统计（自动计算 · 单位：元）', 'BDD7EE', '1F3864'],
    ['Q2:Q3', '备注', '2F5597', 'FFFFFF'],
  ]
  for (const [range, label, bg, fg] of sumGroups) {
    wsSum.mergeCells(range)
    const cell = wsSum.getCell(range.split(':')[0])
    cell.value = label
    styleHeaderCell(cell, bg, fg, 10, true)
  }
  const sumSubHeaders = [
    '日期',
    '总单量\n（单）',
    '总件数\n（件）',
    '件数\n（件）',
    '单件均利\n（元）',
    '总利润\n（元）',
    '件数\n（件）',
    '单件均利\n（元）',
    '总利润\n（元）',
    '件数\n（件）',
    '单件均利\n（元）',
    '总利润\n（元）',
    '件数\n（件）',
    '单日总利润\n（元）',
    '月度利润\n（元）',
    '累计利润\n（元）',
  ]
  sumSubHeaders.forEach((label, idx) => {
    const cell = wsSum.getCell(3, idx + 1)
    cell.value = label
    const bg = idx < 3 ? 'E8EEF5' : idx >= 13 ? 'D9E8F5' : 'EDF2FA'
    styleHeaderCell(cell, bg, '1F2937', 9.5, true)
  })
  wsSum.getRow(2).height = 22
  wsSum.getRow(3).height = 28

  for (const row of data.summary.allRows) {
    const r = wsSum.addRow([
      row.day,
      row.orders,
      row.totalUnits,
      row.tinQty,
      row.tinAvgProfit,
      row.tinProfit,
      row.brassQty,
      row.brassAvgProfit,
      row.brassProfit,
      row.clockQty,
      row.clockAvgProfit,
      row.clockProfit,
      row.otherQty,
      row.dayProfit,
      row.monthProfit,
      row.cumProfit,
      row.remark,
    ])
    r.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.font = {
        name: '微软雅黑',
        size: 10,
        bold: col === 2 || col === 3 || (col >= 14 && col <= 16),
      }
      cell.border = headerBorder
      if (col === 1) cell.alignment = { horizontal: 'center', vertical: 'middle' }
      else if (col === 17) cell.alignment = { horizontal: 'left', vertical: 'middle' }
      else cell.alignment = { horizontal: 'right', vertical: 'middle' }
      if ([2, 3, 4, 7, 10, 13].includes(col)) cell.numFmt = intFmt
      if ([5, 6, 8, 9, 11, 12, 14, 15, 16].includes(col)) cell.numFmt = moneyFmt
      if (col >= 14 && col <= 16) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF3FA' } }
      }
    })
  }
  const sumTot = data.summary.allTotals
  const totSumRow = wsSum.addRow([
    '累计合计',
    sumTot.orders,
    sumTot.totalUnits,
    sumTot.tinQty,
    sumTot.tinAvgProfit,
    sumTot.tinProfit,
    sumTot.brassQty,
    sumTot.brassAvgProfit,
    sumTot.brassProfit,
    sumTot.clockQty,
    sumTot.clockAvgProfit,
    sumTot.clockProfit,
    sumTot.otherQty,
    sumTot.dayProfit,
    '—',
    sumTot.cumProfit,
    '主表全自动汇总，日常只需维护3个店铺附表',
  ])
  totSumRow.eachCell({ includeEmpty: true }, (cell, col) => {
    styleHeaderCell(cell, 'DCE6F2', '1F3864', 10, true)
    if (col === 17) cell.alignment = { horizontal: 'left', vertical: 'middle' }
    else if (col !== 1 && col !== 15) cell.alignment = { horizontal: 'right', vertical: 'middle' }
    if ([2, 3, 4, 7, 10, 13].includes(col)) cell.numFmt = intFmt
    if ([5, 6, 8, 9, 11, 12, 14, 16].includes(col)) cell.numFmt = moneyFmt
  })
  wsSum.columns = [
    { width: 13 },
    { width: 11 },
    { width: 11 },
    { width: 9.5 },
    { width: 11 },
    { width: 11.5 },
    { width: 9.5 },
    { width: 11 },
    { width: 11.5 },
    { width: 9.5 },
    { width: 11 },
    { width: 11.5 },
    { width: 10 },
    { width: 13 },
    { width: 13 },
    { width: 13 },
    { width: 34 },
  ]

  // 2. Three per-shop sheets
  for (const meta of tkShopMetas) {
    const sheetData = data.shops[meta.id]
    const ws = wb.addWorksheet(meta.sheetName)
    ws.mergeCells('A1:N1')
    ws.getCell('A1').value = meta.title
    styleHeaderCell(ws.getCell('A1'), '1F3864', 'FFFFFF', 12, true)
    ws.getRow(1).height = 28

    const groups: [string, string, string, string][] = [
      ['A2:C2', '每日基础数据', '2F5597', 'FFFFFF'],
      ['D2:F2', '铁皮画', 'D9E1F2', '1F3864'],
      ['G2:I2', meta.secondaryLabel, 'E4ECF8', '1F3864'],
      ['J2:J2', '其他产品', 'D9E1F2', '1F3864'],
      ['K2:M2', '利润统计（自动计算 · 单位：元）', 'BDD7EE', '1F3864'],
      ['N2:N3', '备注', '2F5597', 'FFFFFF'],
    ]
    for (const [range, label, bg, fg] of groups) {
      ws.mergeCells(range)
      const cell = ws.getCell(range.split(':')[0])
      cell.value = label
      styleHeaderCell(cell, bg, fg, 10, true)
    }
    const subHeaders = [
      '日期',
      '总单量\n（单）',
      '总件数\n（件）',
      '件数\n（件）',
      '单件利润\n（元）',
      '总利润\n（元）',
      '件数\n（件）',
      '单件利润\n（元）',
      '总利润\n（元）',
      '件数\n（件）',
      '单日总利润\n（元）',
      '月度利润\n（元）',
      '累计利润\n（元）',
    ]
    subHeaders.forEach((label, idx) => {
      const cell = ws.getCell(3, idx + 1)
      cell.value = label
      const bg = idx < 3 ? 'E8EEF5' : idx >= 10 ? 'D9E8F5' : 'EDF2FA'
      styleHeaderCell(cell, bg, '1F2937', 9.5, true)
    })
    ws.getRow(2).height = 22
    ws.getRow(3).height = 28

    for (const row of sheetData.allRows) {
      const r = ws.addRow([
        row.day,
        row.orders,
        row.totalUnits,
        row.tinQty,
        row.tinUnitProfit,
        row.tinProfit,
        row.secQty,
        row.secUnitProfit,
        row.secProfit,
        row.source === 'empty' ? null : row.otherQty,
        row.dayProfit,
        row.monthProfit,
        row.cumProfit,
        row.remark,
      ])
      r.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.font = { name: '微软雅黑', size: 10, bold: col >= 11 && col <= 13 }
        cell.border = headerBorder
        if (col === 1) cell.alignment = { horizontal: 'center', vertical: 'middle' }
        else if (col === 14) cell.alignment = { horizontal: 'left', vertical: 'middle' }
        else cell.alignment = { horizontal: 'right', vertical: 'middle' }
        if ([2, 3, 4, 7, 10].includes(col)) cell.numFmt = intFmt
        if ([5, 6, 8, 9, 11, 12, 13].includes(col)) cell.numFmt = moneyFmt
        if (col >= 11 && col <= 13) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF3FA' } }
        }
      })
    }
    const tot = sheetData.allTotals
    const totRow = ws.addRow([
      '累计合计',
      tot.orders,
      tot.totalUnits,
      tot.tinQty,
      tot.tinAvgProfit,
      tot.tinProfit,
      tot.secQty,
      tot.secAvgProfit,
      tot.secProfit,
      tot.otherQty,
      tot.dayProfit,
      '—',
      tot.cumProfit,
      '由海天城 ERP 自动汇总生成',
    ])
    totRow.eachCell({ includeEmpty: true }, (cell, col) => {
      styleHeaderCell(cell, 'DCE6F2', '1F3864', 10, true)
      if (col === 14) cell.alignment = { horizontal: 'left', vertical: 'middle' }
      else if (col !== 1 && col !== 12) cell.alignment = { horizontal: 'right', vertical: 'middle' }
      if ([2, 3, 4, 7, 10].includes(col)) cell.numFmt = intFmt
      if ([5, 6, 8, 9, 11, 13].includes(col)) cell.numFmt = moneyFmt
    })
    ws.columns = [
      { width: 13 },
      { width: 11 },
      { width: 11 },
      { width: 9.5 },
      { width: 11 },
      { width: 11.5 },
      { width: 9.5 },
      { width: 11 },
      { width: 11.5 },
      { width: 10 },
      { width: 13 },
      { width: 13 },
      { width: 13 },
      { width: 34 },
    ]
  }

  const output = await wb.xlsx.writeBuffer()
  return new Uint8Array(output as ArrayBuffer)
}
