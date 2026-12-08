import { renderSvgToPng } from '../tk-orders/table-image'
import type {
  GroupAFbaChangeItem,
  GroupAFbaHighItem,
  GroupAFbaSeriesSummary,
  GroupAFbaSnapshot,
} from './a-fba-fees'

export type GroupAFbaRenderInput = Omit<GroupAFbaSnapshot, 'summaryText' | 'imageKeys'>

export interface RenderedGroupAFbaImage {
  name: 'overview' | 'anomalies'
  title: string
  png: Uint8Array
}

const PAD = 24
const TABLE_W = 1120
const SVG_W = TABLE_W + PAD * 2
const MAX_ANOMALY_ROWS = 30

const COLORS = {
  pageBg: '#F8FAFC',
  cardBg: '#FFFFFF',
  titleBg: '#1B365D',
  alertTitleBg: '#7F1D1D',
  titleText: '#FFFFFF',
  titleSub: '#CBD5E1',
  alertSub: '#FECACA',
  headerBg: '#2C4C7E',
  sectionBg: '#EFF6FF',
  sectionAlertBg: '#FEF2F2',
  sectionText: '#1E3A5F',
  sectionAlertText: '#991B1B',
  border: '#CBD5E1',
  borderLight: '#E2E8F0',
  borderStrong: '#94A3B8',
  rowEven: '#FFFFFF',
  rowOdd: '#F8FAFC',
  rowAlertBg: '#FFF5F5',
  totalBg: '#E2E8F0',
  text: '#0F172A',
  muted: '#64748B',
  subtle: '#94A3B8',
  okBg: '#DCFCE7',
  okText: '#166534',
  okCardBg: '#F0FDF4',
  okCardBorder: '#BBF7D0',
  dangerBg: '#FEE2E2',
  dangerText: '#B91C1C',
  dangerAccent: '#DC2626',
  dangerCardBg: '#FEF2F2',
  dangerCardBorder: '#FECACA',
  warnBg: '#FFEDD5',
  warnText: '#C2410C',
  warnCardBg: '#FFF7ED',
  warnCardBorder: '#FED7AA',
  neutralBg: '#F1F5F9',
  neutralText: '#64748B',
} as const

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function usd(cents: number): string {
  return '$' + (cents / 100).toFixed(2)
}

function fmtPrice(price: number | null): string {
  return price === null || !Number.isFinite(price) ? '—' : '$' + price.toFixed(2)
}

function beijingTime(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(11, 16)
}

function beijingDateTime(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
}

function truncate(text: string, maxUnits: number): string {
  let units = 0
  let out = ''
  for (const ch of text) {
    units += ch.charCodeAt(0) > 127 ? 1.85 : 1
    if (units > maxUnits) return `${out}…`
    out += ch
  }
  return out
}

function drawBadge(
  parts: string[],
  cx: number,
  cy: number,
  text: string,
  bg: string,
  color: string,
  minWidth = 56,
) {
  let textUnits = 0
  for (const ch of text) textUnits += ch.charCodeAt(0) > 127 ? 1.85 : 1
  const w = Math.max(minWidth, Math.ceil(textUnits * 6.8 + 18))
  const h = 22
  const x = cx - w / 2
  const y = cy - h / 2
  parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="11" fill="${bg}"/>`)
  parts.push(
    `<text x="${cx}" y="${cy + 4}" text-anchor="middle" fill="${color}" font-family="Noto Sans SC" font-size="11" font-weight="700">${escapeXml(text)}</text>`,
  )
}

function seriesStatusSpec(status: GroupAFbaSeriesSummary['status']) {
  switch (status) {
    case 'alert':
      return { text: '需关注', bg: COLORS.dangerBg, color: COLORS.dangerText }
    case 'normal':
      return { text: '正常', bg: COLORS.okBg, color: COLORS.okText }
    case 'no_quotes':
      return { text: '缺报价', bg: COLORS.warnBg, color: COLORS.warnText }
    case 'no_orders':
      return { text: '无已发货', bg: COLORS.neutralBg, color: COLORS.neutralText }
  }
}

export function renderGroupAFbaOverviewSvg(report: GroupAFbaRenderInput): string {
  const totalShipped = report.series.reduce((sum, s) => sum + s.shippedCount, 0)
  const totalQuoted = report.series.reduce((sum, s) => sum + s.quotedCount, 0)
  const quotedSeriesCount = report.series.filter((s) => s.quotedCount > 0).length
  const totalCents = report.rows.reduce((sum, r) => sum + (r.cents ?? 0), 0)
  const weightedAvg = totalQuoted ? Math.round(totalCents / totalQuoted) : null
  const riseTotal = report.changes.filter((c) => c.diff > 0).length
  const dropTotal = report.changes.filter((c) => c.diff < 0).length

  const titleH = 68
  const kpiTop = PAD + titleH + 14
  const kpiH = 72
  const tableTop = kpiTop + kpiH + 16
  const headerH = 38
  const rowH = 44
  const totalH = 40
  const rowsBottom = tableTop + headerH + report.series.length * rowH
  const tableBottom = rowsBottom + totalH
  const footerH = 46
  const svgH = tableBottom + footerH + PAD

  const cols = [
    { width: 42, label: '#', align: 'center' as const },
    { width: 236, label: '系列品名 / SKU 前缀', align: 'left' as const },
    { width: 100, label: '已查 SKU', align: 'right' as const },
    { width: 156, label: '主流费档', align: 'right' as const },
    { width: 106, label: '平均配送费', align: 'right' as const },
    { width: 164, label: '费档区间', align: 'center' as const },
    { width: 96, label: '偏高款', align: 'center' as const },
    { width: 112, label: '涨跌款', align: 'center' as const },
    { width: 108, label: '状态', align: 'center' as const },
  ]
  const colX: number[] = []
  let cursor = PAD
  for (const col of cols) {
    colX.push(cursor)
    cursor += col.width
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_W}" height="${svgH}" viewBox="0 0 ${SVG_W} ${svgH}">`,
    `<rect width="${SVG_W}" height="${svgH}" fill="${COLORS.pageBg}"/>`,
    // Title banner
    `<rect x="${PAD}" y="${PAD}" width="${TABLE_W}" height="${titleH}" rx="8" fill="${COLORS.titleBg}"/>`,
    `<text x="${PAD + 20}" y="${PAD + 30}" fill="${COLORS.titleText}" font-family="Noto Sans SC" font-size="20" font-weight="700">A 组 FBA 配送费监控日报 · ${report.series.length} 系列总览</text>`,
    `<text x="${PAD + 20}" y="${PAD + 53}" fill="${COLORS.titleSub}" font-family="Noto Sans SC" font-size="12" font-weight="400">${escapeXml(report.day)} 北京时间 ${beijingTime(report.observed)} · 美国站 Haul U2 · 单位：美元/件</text>`,
  ]

  // 4 KPI summary cards
  const cardGap = 12
  const cardW = (TABLE_W - cardGap * 3) / 4
  const kpiCards = [
    {
      label: '已查 SKU（有效 / 应查）',
      value: `${totalQuoted} / ${totalShipped}`,
      sub: `覆盖 ${quotedSeriesCount}/${report.series.length} 系列 · 待核实 ${report.pendingTotal} 个`,
      bg: COLORS.cardBg,
      border: COLORS.border,
      valColor: COLORS.text,
    },
    {
      label: '全组平均配送费',
      value: weightedAvg !== null ? `${usd(weightedAvg)} / 件` : '暂无报价',
      sub: totalQuoted ? `共 ${totalQuoted} 个有效 SKU 各计 1 件均值` : '当前无有效 FBA 配送费报价',
      bg: COLORS.cardBg,
      border: COLORS.border,
      valColor: COLORS.titleBg,
    },
    {
      label: '同系列费用偏高',
      value: `${report.highs.length} 款`,
      sub: report.highs.length
        ? `涉及 ${report.series.filter((s) => s.highCount > 0).length} 个系列，请优先核查`
        : '全部系列均无高费异常',
      bg: report.highs.length ? COLORS.dangerCardBg : COLORS.okCardBg,
      border: report.highs.length ? COLORS.dangerCardBorder : COLORS.okCardBorder,
      valColor: report.highs.length ? COLORS.dangerText : COLORS.okText,
    },
    {
      label: '近 7 天运费涨跌',
      value: `${report.changes.length} 款`,
      sub: report.changes.length
        ? `涨价 ${riseTotal} 款 · 降价 ${dropTotal} 款`
        : report.hasHistoryBaseline
          ? `对比 ${report.comparableCount} 个历史 SKU，无异常涨跌`
          : '首次建立基线，后续自动对比涨跌',
      bg: report.changes.length ? COLORS.warnCardBg : COLORS.okCardBg,
      border: report.changes.length ? COLORS.warnCardBorder : COLORS.okCardBorder,
      valColor: report.changes.length ? COLORS.warnText : COLORS.okText,
    },
  ]
  for (let i = 0; i < kpiCards.length; i++) {
    const card = kpiCards[i]
    const x = PAD + i * (cardW + cardGap)
    parts.push(
      `<rect x="${x}" y="${kpiTop}" width="${cardW}" height="${kpiH}" rx="8" fill="${card.bg}" stroke="${card.border}" stroke-width="1"/>`,
    )
    parts.push(
      `<text x="${x + 14}" y="${kpiTop + 20}" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11" font-weight="700">${escapeXml(card.label)}</text>`,
    )
    parts.push(
      `<text x="${x + 14}" y="${kpiTop + 45}" fill="${card.valColor}" font-family="Noto Sans SC" font-size="20" font-weight="700">${escapeXml(card.value)}</text>`,
    )
    parts.push(
      `<text x="${x + 14}" y="${kpiTop + 62}" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">${escapeXml(card.sub)}</text>`,
    )
  }

  // Table header
  parts.push(
    `<rect x="${PAD}" y="${tableTop}" width="${TABLE_W}" height="${headerH}" fill="${COLORS.headerBg}"/>`,
  )
  for (let c = 0; c < cols.length; c++) {
    const col = cols[c]
    const x = colX[c]
    if (c > 0) {
      parts.push(
        `<line x1="${x}" y1="${tableTop}" x2="${x}" y2="${tableTop + headerH}" stroke="#3E639B" stroke-width="1"/>`,
      )
    }
    const anchor = col.align === 'right' ? 'end' : col.align === 'center' ? 'middle' : 'start'
    const tx =
      col.align === 'right' ? x + col.width - 12 : col.align === 'center' ? x + col.width / 2 : x + 12
    parts.push(
      `<text x="${tx}" y="${tableTop + 24}" text-anchor="${anchor}" fill="${COLORS.titleText}" font-family="Noto Sans SC" font-size="12" font-weight="700">${escapeXml(col.label)}</text>`,
    )
  }

  // 19 Series rows
  for (let r = 0; r < report.series.length; r++) {
    const item = report.series[r]
    const y = tableTop + headerH + r * rowH
    const cy = y + rowH / 2
    const isAlert = item.status === 'alert'
    const isEmpty = item.status === 'no_orders'
    const rowBg = isAlert ? COLORS.rowAlertBg : r % 2 === 1 ? COLORS.rowOdd : COLORS.rowEven
    const textColor = isEmpty ? COLORS.subtle : COLORS.text

    parts.push(`<rect x="${PAD}" y="${y}" width="${TABLE_W}" height="${rowH}" fill="${rowBg}"/>`)
    parts.push(
      `<line x1="${PAD}" y1="${y + rowH}" x2="${PAD + TABLE_W}" y2="${y + rowH}" stroke="${COLORS.borderLight}" stroke-width="1"/>`,
    )
    if (isAlert) {
      parts.push(
        `<rect x="${PAD}" y="${y}" width="3.5" height="${rowH}" fill="${COLORS.dangerAccent}"/>`,
      )
    }

    // Col 0: #
    parts.push(
      `<text x="${colX[0] + cols[0].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="12" font-weight="700">${r + 1}</text>`,
    )
    // Col 1: label + prefix
    parts.push(
      `<text x="${colX[1] + 12}" y="${y + 19}" fill="${textColor}" font-family="Noto Sans SC" font-size="13" font-weight="700">${escapeXml(truncate(item.label, 22))}</text>`,
    )
    parts.push(
      `<text x="${colX[1] + 12}" y="${y + 35}" fill="${isEmpty ? COLORS.subtle : COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">${escapeXml(item.prefix)}</text>`,
    )
    // Col 2: shipped / quoted
    const countText = item.shippedCount ? `${item.quotedCount} / ${item.shippedCount}` : '0'
    parts.push(
      `<text x="${colX[2] + cols[2].width - 12}" y="${cy + 4}" text-anchor="end" fill="${textColor}" font-family="Noto Sans SC" font-size="12" font-weight="400">${countText}</text>`,
    )
    // Col 3: dominant band
    const dominantText =
      item.dominantCents !== null && item.quotedCount > 0
        ? `${usd(item.dominantCents)} (${Math.round((item.dominantCount / item.quotedCount) * 100)}%)`
        : '—'
    parts.push(
      `<text x="${colX[3] + cols[3].width - 12}" y="${cy + 4}" text-anchor="end" fill="${textColor}" font-family="Noto Sans SC" font-size="12" font-weight="400">${dominantText}</text>`,
    )
    // Col 4: average fee
    const avgText = item.avgCents !== null ? usd(item.avgCents) : '—'
    parts.push(
      `<text x="${colX[4] + cols[4].width - 12}" y="${cy + 4}" text-anchor="end" fill="${isAlert ? COLORS.dangerText : textColor}" font-family="Noto Sans SC" font-size="12.5" font-weight="700">${avgText}</text>`,
    )
    // Col 5: fee range
    const rangeText =
      item.minCents === null || item.maxCents === null
        ? '—'
        : item.minCents === item.maxCents
          ? `${usd(item.minCents)} (1档)`
          : `${usd(item.minCents)} ~ ${usd(item.maxCents)} (${item.bandCount}档)`
    parts.push(
      `<text x="${colX[5] + cols[5].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${isEmpty ? COLORS.subtle : COLORS.muted}" font-family="Noto Sans SC" font-size="11.5" font-weight="400">${rangeText}</text>`,
    )
    // Col 6: high outliers
    if (item.highCount > 0) {
      drawBadge(
        parts,
        colX[6] + cols[6].width / 2,
        cy,
        `${item.highCount} 款`,
        COLORS.dangerBg,
        COLORS.dangerText,
        52,
      )
    } else {
      parts.push(
        `<text x="${colX[6] + cols[6].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.subtle}" font-family="Noto Sans SC" font-size="12" font-weight="400">—</text>`,
      )
    }
    // Col 7: changes
    if (item.riseCount > 0 || item.dropCount > 0) {
      const label = [
        ...(item.riseCount ? [`↑${item.riseCount}`] : []),
        ...(item.dropCount ? [`↓${item.dropCount}`] : []),
      ].join(' ')
      drawBadge(
        parts,
        colX[7] + cols[7].width / 2,
        cy,
        label,
        item.riseCount > 0 ? COLORS.warnBg : COLORS.okBg,
        item.riseCount > 0 ? COLORS.warnText : COLORS.okText,
        56,
      )
    } else {
      parts.push(
        `<text x="${colX[7] + cols[7].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.subtle}" font-family="Noto Sans SC" font-size="12" font-weight="400">—</text>`,
      )
    }
    // Col 8: status badge
    const badge = seriesStatusSpec(item.status)
    drawBadge(parts, colX[8] + cols[8].width / 2, cy, badge.text, badge.bg, badge.color, 64)
  }

  // Summary total row
  parts.push(
    `<rect x="${PAD}" y="${rowsBottom}" width="${TABLE_W}" height="${totalH}" fill="${COLORS.totalBg}"/>`,
  )
  parts.push(
    `<line x1="${PAD}" y1="${rowsBottom}" x2="${PAD + TABLE_W}" y2="${rowsBottom}" stroke="${COLORS.borderStrong}" stroke-width="1.5"/>`,
  )
  const totalCy = rowsBottom + totalH / 2 + 4
  parts.push(
    `<text x="${colX[1] + 12}" y="${totalCy}" fill="${COLORS.titleBg}" font-family="Noto Sans SC" font-size="12.5" font-weight="700">合计（${report.series.length} 个系列）</text>`,
  )
  parts.push(
    `<text x="${colX[2] + cols[2].width - 12}" y="${totalCy}" text-anchor="end" fill="${COLORS.titleBg}" font-family="Noto Sans SC" font-size="12.5" font-weight="700">${totalQuoted} / ${totalShipped}</text>`,
  )
  parts.push(
    `<text x="${colX[4] + cols[4].width - 12}" y="${totalCy}" text-anchor="end" fill="${COLORS.titleBg}" font-family="Noto Sans SC" font-size="12.5" font-weight="700">${weightedAvg !== null ? usd(weightedAvg) : '—'}</text>`,
  )
  parts.push(
    `<text x="${colX[6] + cols[6].width / 2}" y="${totalCy}" text-anchor="middle" fill="${report.highs.length ? COLORS.dangerText : COLORS.muted}" font-family="Noto Sans SC" font-size="12" font-weight="700">${report.highs.length ? `${report.highs.length} 款` : '0 款'}</text>`,
  )
  parts.push(
    `<text x="${colX[7] + cols[7].width / 2}" y="${totalCy}" text-anchor="middle" fill="${report.changes.length ? COLORS.warnText : COLORS.muted}" font-family="Noto Sans SC" font-size="12" font-weight="700">${report.changes.length ? `↑${riseTotal} ↓${dropTotal}` : '0 款'}</text>`,
  )
  const alertSeries = report.series.filter((s) => s.status === 'alert').length
  parts.push(
    `<text x="${colX[8] + cols[8].width / 2}" y="${totalCy}" text-anchor="middle" fill="${alertSeries ? COLORS.dangerText : COLORS.okText}" font-family="Noto Sans SC" font-size="12" font-weight="700">${alertSeries ? `${alertSeries} 系列异常` : '全部正常'}</text>`,
  )

  // Outer table frame
  parts.push(
    `<rect x="${PAD}" y="${tableTop}" width="${TABLE_W}" height="${tableBottom - tableTop}" fill="none" stroke="${COLORS.borderStrong}" stroke-width="1.2"/>`,
  )

  // Footer
  const syncNote =
    report.coverageFrom && report.throughAt && Number.isFinite(Date.parse(report.throughAt))
      ? `订单覆盖自 ${report.coverageFrom.slice(0, 10)}，同步截至 ${beijingDateTime(report.throughAt)}（北京时间）`
      : '订单同步时间待更新'
  parts.push(
    `<text x="${PAD + 2}" y="${tableBottom + 19}" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">高费用：该价位及以上占比低于 20%，且高于同系列参考 ≥ $0.50 及 25%｜变动：对比近 7 天上次有效报价涨跌 ≥ $0.30 且 ≥ 15%，或 ≥ $1.00</text>`,
  )
  parts.push(
    `<text x="${PAD + 2}" y="${tableBottom + 37}" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">${escapeXml(syncNote)}</text>`,
  )
  parts.push(
    `<text x="${PAD + TABLE_W - 2}" y="${tableBottom + 37}" text-anchor="end" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">海天城 ERP 自动生成</text>`,
  )
  parts.push('</svg>')
  return parts.join('')
}

function drawAnomalySectionHeader(
  parts: string[],
  y: number,
  title: string,
  subtitle: string,
  bg: string,
  color: string,
) {
  parts.push(`<rect x="${PAD}" y="${y}" width="${TABLE_W}" height="34" fill="${bg}"/>`)
  parts.push(
    `<text x="${PAD + 14}" y="${y + 22}" fill="${color}" font-family="Noto Sans SC" font-size="13" font-weight="700">${escapeXml(title)}</text>`,
  )
  parts.push(
    `<text x="${PAD + TABLE_W - 14}" y="${y + 21}" text-anchor="end" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11" font-weight="400">${escapeXml(subtitle)}</text>`,
  )
}

export function renderGroupAFbaAnomaliesSvg(report: GroupAFbaRenderInput): string | null {
  if (!report.highs.length && !report.changes.length) return null

  const highRows: readonly GroupAFbaHighItem[] = report.highs.slice(0, MAX_ANOMALY_ROWS)
  const changeRows: readonly GroupAFbaChangeItem[] = report.changes.slice(0, MAX_ANOMALY_ROWS)
  const titleH = 68
  const sectionHeaderH = 34
  const colHeaderH = 34
  const rowH = 34
  const sectionGap = 18

  let yCursor = PAD + titleH + 16
  const highBlockTop = highRows.length ? yCursor : null
  if (highRows.length) {
    yCursor += sectionHeaderH + colHeaderH + highRows.length * rowH + sectionGap
  }
  const changeBlockTop = changeRows.length ? yCursor : null
  if (changeRows.length) {
    yCursor += sectionHeaderH + colHeaderH + changeRows.length * rowH
  }
  const contentBottom = changeRows.length ? yCursor : yCursor - sectionGap
  const svgH = contentBottom + 44 + PAD

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_W}" height="${svgH}" viewBox="0 0 ${SVG_W} ${svgH}">`,
    `<rect width="${SVG_W}" height="${svgH}" fill="${COLORS.pageBg}"/>`,
    `<rect x="${PAD}" y="${PAD}" width="${TABLE_W}" height="${titleH}" rx="8" fill="${COLORS.alertTitleBg}"/>`,
    `<text x="${PAD + 20}" y="${PAD + 30}" fill="${COLORS.titleText}" font-family="Noto Sans SC" font-size="20" font-weight="700">A 组 FBA 配送费异常明细</text>`,
    `<text x="${PAD + 20}" y="${PAD + 53}" fill="${COLORS.alertSub}" font-family="Noto Sans SC" font-size="12" font-weight="400">${escapeXml(report.day)} 北京时间 ${beijingTime(report.observed)} · 费用偏高 ${report.highs.length} 款 · 近 7 天涨跌 ${report.changes.length} 款</text>`,
  ]

  // Section 1: High fee outliers
  if (highBlockTop !== null) {
    const cols = [
      { width: 44, label: '#', align: 'center' as const },
      { width: 166, label: '所属系列', align: 'left' as const },
      { width: 314, label: 'SKU', align: 'left' as const },
      { width: 116, label: '当前配送费', align: 'right' as const },
      { width: 116, label: '同规格参考', align: 'right' as const },
      { width: 148, label: '高出差额', align: 'center' as const },
      { width: 100, label: 'Haul 售价', align: 'right' as const },
      { width: 116, label: 'ASIN', align: 'center' as const },
    ]
    const colX: number[] = []
    let xPos = PAD
    for (const col of cols) {
      colX.push(xPos)
      xPos += col.width
    }
    const subtitle =
      report.highs.length > highRows.length
        ? `按高出差额降序，展示前 ${highRows.length} / ${report.highs.length} 款`
        : `按高出差额降序，共 ${report.highs.length} 款`
    drawAnomalySectionHeader(
      parts,
      highBlockTop,
      '一、同系列费用偏高款',
      subtitle,
      COLORS.sectionAlertBg,
      COLORS.sectionAlertText,
    )
    const headerY = highBlockTop + sectionHeaderH
    parts.push(
      `<rect x="${PAD}" y="${headerY}" width="${TABLE_W}" height="${colHeaderH}" fill="${COLORS.headerBg}"/>`,
    )
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c]
      const anchor = col.align === 'right' ? 'end' : col.align === 'center' ? 'middle' : 'start'
      const tx =
        col.align === 'right'
          ? colX[c] + col.width - 10
          : col.align === 'center'
            ? colX[c] + col.width / 2
            : colX[c] + 10
      parts.push(
        `<text x="${tx}" y="${headerY + 21}" text-anchor="${anchor}" fill="${COLORS.titleText}" font-family="Noto Sans SC" font-size="11.5" font-weight="700">${escapeXml(col.label)}</text>`,
      )
    }

    for (let r = 0; r < highRows.length; r++) {
      const row = highRows[r]
      const y = headerY + colHeaderH + r * rowH
      const cy = y + rowH / 2
      const pct = row.typical > 0 ? Math.round((row.diff / row.typical) * 100) : 0
      parts.push(
        `<rect x="${PAD}" y="${y}" width="${TABLE_W}" height="${rowH}" fill="${r % 2 === 1 ? COLORS.rowOdd : COLORS.rowEven}"/>`,
      )
      parts.push(
        `<line x1="${PAD}" y1="${y + rowH}" x2="${PAD + TABLE_W}" y2="${y + rowH}" stroke="${COLORS.borderLight}" stroke-width="1"/>`,
      )
      parts.push(
        `<text x="${colX[0] + cols[0].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11.5" font-weight="700">${r + 1}</text>`,
      )
      parts.push(
        `<text x="${colX[1] + 10}" y="${cy + 4}" fill="${COLORS.text}" font-family="Noto Sans SC" font-size="12" font-weight="700">${escapeXml(truncate(row.label, 18))}</text>`,
      )
      parts.push(
        `<text x="${colX[2] + 10}" y="${cy + 4}" fill="${COLORS.text}" font-family="Noto Sans SC" font-size="11.5" font-weight="400">${escapeXml(truncate(row.sku, 36))}</text>`,
      )
      parts.push(
        `<text x="${colX[3] + cols[3].width - 10}" y="${cy + 4}" text-anchor="end" fill="${COLORS.dangerText}" font-family="Noto Sans SC" font-size="12" font-weight="700">${usd(row.cents)}</text>`,
      )
      parts.push(
        `<text x="${colX[4] + cols[4].width - 10}" y="${cy + 4}" text-anchor="end" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="12" font-weight="400">${usd(Math.round(row.typical))}</text>`,
      )
      drawBadge(
        parts,
        colX[5] + cols[5].width / 2,
        cy,
        `+${usd(Math.round(row.diff))} (+${pct}%)`,
        COLORS.dangerBg,
        COLORS.dangerText,
        110,
      )
      parts.push(
        `<text x="${colX[6] + cols[6].width - 10}" y="${cy + 4}" text-anchor="end" fill="${COLORS.text}" font-family="Noto Sans SC" font-size="11.5" font-weight="400">${fmtPrice(row.price)}</text>`,
      )
      parts.push(
        `<text x="${colX[7] + cols[7].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11" font-weight="400">${escapeXml(row.asin ?? '—')}</text>`,
      )
    }

    const blockH = sectionHeaderH + colHeaderH + highRows.length * rowH
    parts.push(
      `<rect x="${PAD}" y="${highBlockTop}" width="${TABLE_W}" height="${blockH}" fill="none" stroke="${COLORS.borderStrong}" stroke-width="1.2"/>`,
    )
  }

  // Section 2: Recent fee changes
  if (changeBlockTop !== null) {
    const cols = [
      { width: 44, label: '#', align: 'center' as const },
      { width: 160, label: '所属系列', align: 'left' as const },
      { width: 300, label: 'SKU', align: 'left' as const },
      { width: 156, label: '上次 → 当前', align: 'center' as const },
      { width: 136, label: '涨跌变动', align: 'center' as const },
      { width: 88, label: '对比日期', align: 'center' as const },
      { width: 120, label: '售价变化', align: 'center' as const },
      { width: 116, label: 'ASIN', align: 'center' as const },
    ]
    const colX: number[] = []
    let xPos = PAD
    for (const col of cols) {
      colX.push(xPos)
      xPos += col.width
    }
    const subtitle =
      report.changes.length > changeRows.length
        ? `按变动幅度降序，展示前 ${changeRows.length} / ${report.changes.length} 款`
        : `按变动幅度降序，共 ${report.changes.length} 款`
    drawAnomalySectionHeader(
      parts,
      changeBlockTop,
      highRows.length ? '二、近 7 天运费涨跌款' : '一、近 7 天运费涨跌款',
      subtitle,
      COLORS.sectionBg,
      COLORS.sectionText,
    )
    const headerY = changeBlockTop + sectionHeaderH
    parts.push(
      `<rect x="${PAD}" y="${headerY}" width="${TABLE_W}" height="${colHeaderH}" fill="${COLORS.headerBg}"/>`,
    )
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c]
      const anchor = col.align === 'center' ? 'middle' : 'start'
      const tx = col.align === 'center' ? colX[c] + col.width / 2 : colX[c] + 10
      parts.push(
        `<text x="${tx}" y="${headerY + 21}" text-anchor="${anchor}" fill="${COLORS.titleText}" font-family="Noto Sans SC" font-size="11.5" font-weight="700">${escapeXml(col.label)}</text>`,
      )
    }

    for (let r = 0; r < changeRows.length; r++) {
      const row = changeRows[r]
      const y = headerY + colHeaderH + r * rowH
      const cy = y + rowH / 2
      const isRise = row.diff > 0
      const priceNote =
        row.oldPrice !== row.price ? `${fmtPrice(row.oldPrice)}→${fmtPrice(row.price)}` : '无变化'
      parts.push(
        `<rect x="${PAD}" y="${y}" width="${TABLE_W}" height="${rowH}" fill="${r % 2 === 1 ? COLORS.rowOdd : COLORS.rowEven}"/>`,
      )
      parts.push(
        `<line x1="${PAD}" y1="${y + rowH}" x2="${PAD + TABLE_W}" y2="${y + rowH}" stroke="${COLORS.borderLight}" stroke-width="1"/>`,
      )
      parts.push(
        `<text x="${colX[0] + cols[0].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11.5" font-weight="700">${r + 1}</text>`,
      )
      parts.push(
        `<text x="${colX[1] + 10}" y="${cy + 4}" fill="${COLORS.text}" font-family="Noto Sans SC" font-size="12" font-weight="700">${escapeXml(truncate(row.label, 18))}</text>`,
      )
      parts.push(
        `<text x="${colX[2] + 10}" y="${cy + 4}" fill="${COLORS.text}" font-family="Noto Sans SC" font-size="11.5" font-weight="400">${escapeXml(truncate(row.sku, 34))}</text>`,
      )
      parts.push(
        `<text x="${colX[3] + cols[3].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.text}" font-family="Noto Sans SC" font-size="12" font-weight="700">${usd(row.oldCents)} → ${usd(row.cents)}</text>`,
      )
      drawBadge(
        parts,
        colX[4] + cols[4].width / 2,
        cy,
        `${isRise ? '涨' : '跌'} ${usd(Math.abs(row.diff))}`,
        isRise ? COLORS.dangerBg : COLORS.okBg,
        isRise ? COLORS.dangerText : COLORS.okText,
        84,
      )
      parts.push(
        `<text x="${colX[5] + cols[5].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11.5" font-weight="400">${escapeXml(row.priorDay.slice(5))}</text>`,
      )
      parts.push(
        `<text x="${colX[6] + cols[6].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${row.oldPrice !== row.price ? COLORS.warnText : COLORS.subtle}" font-family="Noto Sans SC" font-size="11" font-weight="${row.oldPrice !== row.price ? 700 : 400}">${escapeXml(priceNote)}</text>`,
      )
      parts.push(
        `<text x="${colX[7] + cols[7].width / 2}" y="${cy + 4}" text-anchor="middle" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="11" font-weight="400">${escapeXml(row.asin ?? '—')}</text>`,
      )
    }

    const blockH = sectionHeaderH + colHeaderH + changeRows.length * rowH
    parts.push(
      `<rect x="${PAD}" y="${changeBlockTop}" width="${TABLE_W}" height="${blockH}" fill="none" stroke="${COLORS.borderStrong}" stroke-width="1.2"/>`,
    )
  }

  parts.push(
    `<text x="${PAD + 2}" y="${contentBottom + 24}" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">建议优先核对配送费突增或显著高于同规格中位数的 SKU，必要时申请 Amazon 重测尺寸重量。</text>`,
  )
  parts.push(
    `<text x="${PAD + TABLE_W - 2}" y="${contentBottom + 24}" text-anchor="end" fill="${COLORS.muted}" font-family="Noto Sans SC" font-size="10.5" font-weight="400">海天城 ERP 自动生成</text>`,
  )
  parts.push('</svg>')
  return parts.join('')
}

export async function renderGroupAFbaReportPngs(
  report: GroupAFbaRenderInput,
): Promise<RenderedGroupAFbaImage[]> {
  const images: RenderedGroupAFbaImage[] = [
    {
      name: 'overview',
      title: '19 系列总览',
      png: await renderSvgToPng(renderGroupAFbaOverviewSvg(report), 2),
    },
  ]
  const anomaliesSvg = renderGroupAFbaAnomaliesSvg(report)
  if (anomaliesSvg) {
    images.push({
      name: 'anomalies',
      title: '异常 SKU 明细',
      png: await renderSvgToPng(anomaliesSvg, 2),
    })
  }
  return images
}
