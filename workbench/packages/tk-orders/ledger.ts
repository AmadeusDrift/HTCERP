export const tkShops = ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'] as const
export type TkShopName = (typeof tkShops)[number]
export type TkSheetId = 'summary' | 'xizu' | 'zhiwe' | 'hufa'
export type TkCategory = 'tin' | 'brass' | 'clock' | 'other'
export type TkSecondaryCategory = 'brass' | 'clock'

export interface TkShopMeta {
  id: Exclude<TkSheetId, 'summary'>
  shop: TkShopName
  sheetName: string
  shortLabel: string
  title: string
  secondary: TkSecondaryCategory
  secondaryLabel: string
}

export const tkShopMetas: readonly TkShopMeta[] = [
  {
    id: 'xizu',
    shop: 'Xizu Home',
    sheetName: '一店-Xizu',
    shortLabel: '一店 · Xizu',
    title: '【附表1】TK家居一店 - Xizu 每日销售利润表（铁皮画 / 黄铜 · 单位：元）',
    secondary: 'brass',
    secondaryLabel: '黄铜',
  },
  {
    id: 'zhiwe',
    shop: 'Zhiwe HOME',
    sheetName: '二店-Zhiwe',
    shortLabel: '二店 · Zhiwe',
    title: '【附表2】TK家居二店 - Zhiwe 每日销售利润表（铁皮画 / 挂钟 · 单位：元）',
    secondary: 'clock',
    secondaryLabel: '挂钟',
  },
  {
    id: 'hufa',
    shop: 'Hufa Home',
    sheetName: '四店-Hufa',
    shortLabel: '四店 · Hufa',
    title: '【附表3】TK家居四店 - Hufa 每日销售利润表（铁皮画 / 黄铜 · 单位：元）',
    secondary: 'brass',
    secondaryLabel: '黄铜',
  },
] as const

export const tkSummaryMeta = {
  id: 'summary' as const,
  sheetName: '三店合并汇总',
  shortLabel: '三店合并汇总',
  title: '【主表】TK家居三店合并汇总表（自动汇总一店、二店、四店 · 利润单位：元）',
}

export const tkSheetOrder: readonly TkSheetId[] = ['summary', 'xizu', 'zhiwe', 'hufa'] as const

export interface TkOrderItem {
  sku: string
  name: string
  specification: string
  quantity: number
}

export interface TkShopDayRow {
  day: string
  source: 'manual' | 'synced' | 'empty'
  orders: number | null
  totalUnits: number | null
  tinQty: number | null
  tinUnitProfit: number | null
  tinProfitInherited: boolean
  tinProfit: number | null
  secQty: number | null
  secUnitProfit: number | null
  secProfitInherited: boolean
  secProfit: number | null
  otherQty: number
  dayProfit: number | null
  monthProfit: number | null
  cumProfit: number | null
  manualRemark: string | null
  autoOtherRemark: string | null
  remark: string | null
}

export interface TkShopTotals {
  orders: number
  totalUnits: number
  tinQty: number
  tinAvgProfit: number | null
  tinProfit: number
  secQty: number
  secAvgProfit: number | null
  secProfit: number
  otherQty: number
  dayProfit: number
  cumProfit: number
}

export interface TkShopSheet {
  meta: TkShopMeta
  rows: TkShopDayRow[]
  allRows: TkShopDayRow[]
  windowTotals: TkShopTotals
  allTotals: TkShopTotals
  latestUnitProfits: {
    tin: number | null
    sec: number | null
  }
}

export interface TkSummaryDayRow {
  day: string
  hasData: boolean
  orders: number | null
  totalUnits: number | null
  tinQty: number | null
  tinAvgProfit: number | null
  tinProfit: number | null
  brassQty: number | null
  brassAvgProfit: number | null
  brassProfit: number | null
  clockQty: number | null
  clockAvgProfit: number | null
  clockProfit: number | null
  otherQty: number | null
  dayProfit: number | null
  monthProfit: number | null
  cumProfit: number | null
  manualRemark: string | null
  autoOtherRemark: string | null
  remark: string | null
}

export interface TkSummaryTotals {
  orders: number
  totalUnits: number
  tinQty: number
  tinAvgProfit: number | null
  tinProfit: number
  brassQty: number
  brassAvgProfit: number | null
  brassProfit: number
  clockQty: number
  clockAvgProfit: number | null
  clockProfit: number
  otherQty: number
  dayProfit: number
  cumProfit: number
}

export interface TkCollectorInfo {
  pairedAt: number | null
  syncedAt: number | null
  lastAttemptAt: number | null
  lastState: string | null
  lastErrorCode: string | null
  lastErrorDetail: string | null
  extensionVersion: string | null
}

export interface TkWorkbook {
  startDay: string
  endDay: string
  windowDays: number
  windowStart: string
  windowEnd: string
  latestDataDay: string | null
  summary: {
    meta: typeof tkSummaryMeta
    rows: TkSummaryDayRow[]
    allRows: TkSummaryDayRow[]
    windowTotals: TkSummaryTotals
    allTotals: TkSummaryTotals
  }
  shops: Record<Exclude<TkSheetId, 'summary'>, TkShopSheet>
  collector: TkCollectorInfo
  unmatchedItems: { shop: TkShopName; name: string; count: number }[]
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

export function hongKongDay(timestamp = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp))
}

export function shiftIsoDay(day: string, deltaDays: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return dt.toISOString().slice(0, 10)
}

function enumerateDays(start: string, end: string): string[] {
  if (start > end) return []
  const result: string[] = []
  let current = start
  while (current <= end) {
    result.push(current)
    current = shiftIsoDay(current, 1)
  }
  return result
}

export function classifyTkItem(item: Pick<TkOrderItem, 'sku' | 'name' | 'specification'>): TkCategory {
  const text = `${item.name ?? ''} ${item.specification ?? ''} ${item.sku ?? ''}`
  if (/黄铜|纯铜|紫铜|铜摆件|铜像|brass|copper|htbj/i.test(text)) return 'brass'
  if (/挂钟|壁钟|时钟|钟表|\bclock\b/i.test(text)) return 'clock'
  if (
    /铁皮|铝皮|铝板|铁画|铝画|金属画|tin\s*(?:sign|plaque)|metal\s*(?:sign|plaque)|iron\s*(?:sheet|sign|plaque|kitchen|wall)|aluminum/i.test(
      text,
    )
  )
    return 'tin'
  return 'other'
}

export function classifyAluminumSize(item: Pick<TkOrderItem, 'name' | 'specification'>) {
  if (!/铝(?:板|皮)/.test(item.name)) return null
  const size = (item.specification || item.name).replace(/\s/g, '')
  if (/(?:20[x×*]30|30[x×*]20)(?:cm|厘米)/i.test(size)) return '2030'
  if (/(?:10[x×*]40|40[x×*]10)(?:cm|厘米)/i.test(size)) return '1040'
  return null
}

interface LedgerDbRow {
  shop: TkShopName
  day: string
  manual_orders: number | null
  manual_tin: number | null
  manual_brass: number | null
  manual_clock: number | null
  tin_unit_profit: number | null
  brass_unit_profit: number | null
  clock_unit_profit: number | null
  remark: string | null
}

interface OrderDbRow {
  shop: TkShopName
  order_day: string
  items_json: string
}

interface SyncedDayAgg {
  orders: number
  tin: number
  brass: number
  clock: number
  other: number
  otherItems: Map<string, number>
  brassItems: Map<string, number>
  clockItems: Map<string, number>
}

function addItemCount(map: Map<string, number>, rawName: string, qty: number) {
  const name = rawName.replace(/\s+/g, ' ').trim() || '未命名商品'
  map.set(name, (map.get(name) ?? 0) + qty)
}

function shortOtherName(name: string, maxLen = 40): string {
  const clean = name.replace(/\s+/g, ' ').trim()
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean
}

function formatOtherRemark(items: ReadonlyMap<string, number>): string | null {
  if (!items.size) return null
  const parts = [...items.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, qty]) => `${shortOtherName(name)}×${qty}`)
  return `其他：${parts.join('、')}`
}

function combineRemarks(manualRemark: string | null, autoOtherRemark: string | null): string | null {
  const manual = manualRemark?.trim() || null
  const auto = autoOtherRemark?.trim() || null
  if (manual && auto) return `${manual}；${auto}`
  return manual ?? auto ?? null
}

function computeShopTotals(rows: TkShopDayRow[], cumProfitOverride?: number): TkShopTotals {
  let orders = 0
  let totalUnits = 0
  let tinQty = 0
  let tinProfit = 0
  let secQty = 0
  let secProfit = 0
  let otherQty = 0
  let dayProfit = 0
  for (const row of rows) {
    orders += row.orders ?? 0
    totalUnits += row.totalUnits ?? 0
    tinQty += row.tinQty ?? 0
    tinProfit += row.tinProfit ?? 0
    secQty += row.secQty ?? 0
    secProfit += row.secProfit ?? 0
    otherQty += row.otherQty ?? 0
    dayProfit += row.dayProfit ?? 0
  }
  tinProfit = round2(tinProfit)
  secProfit = round2(secProfit)
  dayProfit = round2(dayProfit)
  return {
    orders,
    totalUnits,
    tinQty,
    tinAvgProfit: tinQty > 0 ? round2(tinProfit / tinQty) : null,
    tinProfit,
    secQty,
    secAvgProfit: secQty > 0 ? round2(secProfit / secQty) : null,
    secProfit,
    otherQty,
    dayProfit,
    cumProfit: cumProfitOverride ?? dayProfit,
  }
}

function computeSummaryTotals(rows: TkSummaryDayRow[], cumProfitOverride?: number): TkSummaryTotals {
  let orders = 0
  let totalUnits = 0
  let tinQty = 0
  let tinProfit = 0
  let brassQty = 0
  let brassProfit = 0
  let clockQty = 0
  let clockProfit = 0
  let otherQty = 0
  let dayProfit = 0
  for (const row of rows) {
    orders += row.orders ?? 0
    totalUnits += row.totalUnits ?? 0
    tinQty += row.tinQty ?? 0
    tinProfit += row.tinProfit ?? 0
    brassQty += row.brassQty ?? 0
    brassProfit += row.brassProfit ?? 0
    clockQty += row.clockQty ?? 0
    clockProfit += row.clockProfit ?? 0
    otherQty += row.otherQty ?? 0
    dayProfit += row.dayProfit ?? 0
  }
  tinProfit = round2(tinProfit)
  brassProfit = round2(brassProfit)
  clockProfit = round2(clockProfit)
  dayProfit = round2(dayProfit)
  return {
    orders,
    totalUnits,
    tinQty,
    tinAvgProfit: tinQty > 0 ? round2(tinProfit / tinQty) : null,
    tinProfit,
    brassQty,
    brassAvgProfit: brassQty > 0 ? round2(brassProfit / brassQty) : null,
    brassProfit,
    clockQty,
    clockAvgProfit: clockQty > 0 ? round2(clockProfit / clockQty) : null,
    clockProfit,
    otherQty,
    dayProfit,
    cumProfit: cumProfitOverride ?? dayProfit,
  }
}

export async function buildTkWorkbook(
  db: D1Database,
  options: { windowDays?: number; endDay?: string } = {},
): Promise<TkWorkbook> {
  const windowDays = Math.min(90, Math.max(7, Math.trunc(options.windowDays ?? 14)))
  const [ledgerRes, remarksRes, ordersRes, collectorRow] = await Promise.all([
    db
      .prepare(
        `SELECT shop,day,manual_orders,manual_tin,manual_brass,manual_clock,
         tin_unit_profit,brass_unit_profit,clock_unit_profit,remark
         FROM tk_daily_ledger ORDER BY day ASC`,
      )
      .all<LedgerDbRow>(),
    db
      .prepare('SELECT day,remark FROM tk_summary_remarks ORDER BY day ASC')
      .all<{ day: string; remark: string }>(),
    db
      .prepare('SELECT shop,order_day,items_json FROM tk_orders ORDER BY order_day ASC')
      .all<OrderDbRow>(),
    db
      .prepare(
        `SELECT paired_at AS pairedAt, synced_at AS syncedAt,
         last_attempt_at AS lastAttemptAt, last_state AS lastState,
         last_error_code AS lastErrorCode, last_error_detail AS lastErrorDetail,
         extension_version AS extensionVersion
         FROM tk_order_collector WHERE singleton=1`,
      )
      .first<TkCollectorInfo>(),
  ])

  const collector: TkCollectorInfo = collectorRow ?? {
    pairedAt: null,
    syncedAt: null,
    lastAttemptAt: null,
    lastState: null,
    lastErrorCode: null,
    lastErrorDetail: null,
    extensionVersion: null,
  }

  const ledgerByShopDay = new Map<string, LedgerDbRow>()
  let minDay: string | null = null
  let maxManualDay: string | null = null
  for (const row of ledgerRes.results) {
    ledgerByShopDay.set(`${row.shop}|${row.day}`, row)
    if (!minDay || row.day < minDay) minDay = row.day
    if (
      row.manual_orders !== null ||
      row.manual_tin !== null ||
      row.manual_brass !== null ||
      row.manual_clock !== null
    ) {
      if (!maxManualDay || row.day > maxManualDay) maxManualDay = row.day
    }
  }

  const summaryRemarkByDay = new Map<string, string>()
  for (const row of remarksRes.results) {
    summaryRemarkByDay.set(row.day, row.remark)
    if (!minDay || row.day < minDay) minDay = row.day
  }

  const syncedByShopDay = new Map<string, SyncedDayAgg>()
  const unmatchedMap = new Map<string, { shop: TkShopName; name: string; count: number }>()
  let maxOrderDay: string | null = null
  for (const row of ordersRes.results) {
    if (!minDay || row.order_day < minDay) minDay = row.order_day
    if (!maxOrderDay || row.order_day > maxOrderDay) maxOrderDay = row.order_day
    const key = `${row.shop}|${row.order_day}`
    const agg = syncedByShopDay.get(key) ?? {
      orders: 0,
      tin: 0,
      brass: 0,
      clock: 0,
      other: 0,
      otherItems: new Map<string, number>(),
      brassItems: new Map<string, number>(),
      clockItems: new Map<string, number>(),
    }
    agg.orders++
    let items: TkOrderItem[] = []
    try {
      items = JSON.parse(row.items_json) as TkOrderItem[]
    } catch {
      items = []
    }
    for (const item of items) {
      const cat = classifyTkItem(item)
      agg[cat] += item.quantity
      if (cat === 'other') {
        addItemCount(agg.otherItems, item.name, item.quantity)
        const uk = `${row.shop}|${item.name}`
        const existing = unmatchedMap.get(uk)
        if (existing) existing.count += item.quantity
        else unmatchedMap.set(uk, { shop: row.shop, name: item.name, count: item.quantity })
      } else if (cat === 'brass') {
        addItemCount(agg.brassItems, item.name, item.quantity)
      } else if (cat === 'clock') {
        addItemCount(agg.clockItems, item.name, item.quantity)
      }
    }
    syncedByShopDay.set(key, agg)
  }

  const syncedHorizonDay = collector.syncedAt
    ? maxOrderDay && maxOrderDay > hongKongDay(collector.syncedAt)
      ? maxOrderDay
      : hongKongDay(collector.syncedAt)
    : maxOrderDay

  const latestDataDay =
    [maxManualDay, syncedHorizonDay]
      .filter((d): d is string => Boolean(d))
      .sort()
      .at(-1) ?? null

  const defaultEndDay = latestDataDay ?? hongKongDay()
  const endDay = options.endDay ?? defaultEndDay
  const startDay = minDay && minDay <= endDay ? minDay : shiftIsoDay(endDay, -(windowDays - 1))
  const allDays = enumerateDays(startDay, endDay)

  const windowStartCandidate = shiftIsoDay(endDay, -(windowDays - 1))
  const windowStart = windowStartCandidate < startDay ? startDay : windowStartCandidate
  const windowEnd = endDay

  // Build per-shop sheets
  const shopSheets = {} as Record<Exclude<TkSheetId, 'summary'>, TkShopSheet>

  for (const meta of tkShopMetas) {
    const allRows: TkShopDayRow[] = []
    let carriedTinProfit: number | null = null
    let carriedSecProfit: number | null = null
    let cumProfit = 0
    let currentMonth = ''
    let monthProfit = 0

    for (const day of allDays) {
      const month = day.slice(0, 7)
      if (month !== currentMonth) {
        currentMonth = month
        monthProfit = 0
      }

      const manual = ledgerByShopDay.get(`${meta.shop}|${day}`)
      const synced = syncedByShopDay.get(`${meta.shop}|${day}`)

      const hasManualData =
        manual !== undefined &&
        (manual.manual_orders !== null ||
          manual.manual_tin !== null ||
          manual.manual_brass !== null ||
          manual.manual_clock !== null)

      const isSyncedZeroDay =
        !hasManualData &&
        !synced &&
        syncedHorizonDay !== null &&
        day <= syncedHorizonDay &&
        (maxManualDay === null || day > maxManualDay)

      // Update carried profits whenever explicit profit is configured
      if (manual?.tin_unit_profit !== null && manual?.tin_unit_profit !== undefined) {
        carriedTinProfit = manual.tin_unit_profit
      }
      const explicitSecProfit =
        meta.secondary === 'brass'
          ? (manual?.brass_unit_profit ?? null)
          : (manual?.clock_unit_profit ?? null)
      if (explicitSecProfit !== null) {
        carriedSecProfit = explicitSecProfit
      }

      let source: TkShopDayRow['source'] = 'empty'
      let orders: number | null = null
      let tinQty: number | null = null
      let secQty: number | null = null
      let otherQty = 0
      const dayOtherItems = new Map<string, number>()
      let tinUnitProfit: number | null = manual?.tin_unit_profit ?? null
      let secUnitProfit: number | null = explicitSecProfit
      let tinProfitInherited = false
      let secProfitInherited = false

      if (hasManualData && manual) {
        source = 'manual'
        orders = manual.manual_orders
        tinQty = manual.manual_tin
        secQty = meta.secondary === 'brass' ? manual.manual_brass : manual.manual_clock
      } else if (synced || isSyncedZeroDay) {
        source = 'synced'
        orders = synced?.orders ?? 0
        tinQty = synced?.tin ?? 0
        secQty = meta.secondary === 'brass' ? (synced?.brass ?? 0) : (synced?.clock ?? 0)
        otherQty =
          (synced?.other ?? 0) +
          (meta.secondary === 'brass' ? (synced?.clock ?? 0) : (synced?.brass ?? 0))
        if (synced) {
          for (const [name, qty] of synced.otherItems) addItemCount(dayOtherItems, name, qty)
          const extraSecItems = meta.secondary === 'brass' ? synced.clockItems : synced.brassItems
          for (const [name, qty] of extraSecItems) addItemCount(dayOtherItems, name, qty)
        }
        if (tinUnitProfit === null && carriedTinProfit !== null) {
          tinUnitProfit = carriedTinProfit
          tinProfitInherited = true
        }
        if (secUnitProfit === null && carriedSecProfit !== null) {
          secUnitProfit = carriedSecProfit
          secProfitInherited = true
        }
      }

      const hasData = source !== 'empty'
      const totalUnits = hasData ? (tinQty ?? 0) + (secQty ?? 0) + otherQty : null
      const tinProfit = tinQty !== null ? round2(tinQty * (tinUnitProfit ?? 0)) : null
      const secProfit = secQty !== null ? round2(secQty * (secUnitProfit ?? 0)) : null
      const dayProfit = hasData ? round2((tinProfit ?? 0) + (secProfit ?? 0)) : null

      if (dayProfit !== null) {
        monthProfit = round2(monthProfit + dayProfit)
        cumProfit = round2(cumProfit + dayProfit)
      }

      const manualRemark = manual?.remark?.trim() || null
      const autoOtherRemark = formatOtherRemark(dayOtherItems)
      allRows.push({
        day,
        source,
        orders,
        totalUnits,
        tinQty,
        tinUnitProfit,
        tinProfitInherited,
        tinProfit,
        secQty,
        secUnitProfit,
        secProfitInherited,
        secProfit,
        otherQty,
        dayProfit,
        monthProfit: hasData ? monthProfit : null,
        cumProfit: hasData ? cumProfit : null,
        manualRemark,
        autoOtherRemark,
        remark: combineRemarks(manualRemark, autoOtherRemark),
      })
    }

    const windowRows = allRows.filter((r) => r.day >= windowStart && r.day <= windowEnd)
    shopSheets[meta.id] = {
      meta,
      rows: windowRows,
      allRows,
      windowTotals: computeShopTotals(windowRows),
      allTotals: computeShopTotals(allRows, round2(cumProfit)),
      latestUnitProfits: {
        tin: carriedTinProfit,
        sec: carriedSecProfit,
      },
    }
  }

  // Build summary sheet (主表) from all 3 shop sheets
  const summaryAllRows: TkSummaryDayRow[] = []
  let sumCumProfit = 0
  let sumCurrentMonth = ''
  let sumMonthProfit = 0

  for (let i = 0; i < allDays.length; i++) {
    const day = allDays[i]
    const month = day.slice(0, 7)
    if (month !== sumCurrentMonth) {
      sumCurrentMonth = month
      sumMonthProfit = 0
    }

    const xizu = shopSheets.xizu.allRows[i]
    const zhiwe = shopSheets.zhiwe.allRows[i]
    const hufa = shopSheets.hufa.allRows[i]

    const hasAnyOrders = xizu.orders !== null || zhiwe.orders !== null || hufa.orders !== null
    const hasAnyTin = xizu.tinQty !== null || zhiwe.tinQty !== null || hufa.tinQty !== null
    const hasAnyBrass = xizu.secQty !== null || hufa.secQty !== null
    const hasAnyClock = zhiwe.secQty !== null
    const hasData = hasAnyOrders || hasAnyTin || hasAnyBrass || hasAnyClock

    const orders = hasAnyOrders ? (xizu.orders ?? 0) + (zhiwe.orders ?? 0) + (hufa.orders ?? 0) : null
    const tinQty = hasAnyTin ? (xizu.tinQty ?? 0) + (zhiwe.tinQty ?? 0) + (hufa.tinQty ?? 0) : null
    const tinProfit = hasAnyTin
      ? round2((xizu.tinProfit ?? 0) + (zhiwe.tinProfit ?? 0) + (hufa.tinProfit ?? 0))
      : null
    const tinAvgProfit = tinQty && tinQty > 0 && tinProfit !== null ? round2(tinProfit / tinQty) : null

    const brassQty = hasAnyBrass ? (xizu.secQty ?? 0) + (hufa.secQty ?? 0) : null
    const brassProfit = hasAnyBrass ? round2((xizu.secProfit ?? 0) + (hufa.secProfit ?? 0)) : null
    const brassAvgProfit =
      brassQty && brassQty > 0 && brassProfit !== null ? round2(brassProfit / brassQty) : null

    const clockQty = hasAnyClock ? (zhiwe.secQty ?? 0) : null
    const clockProfit = hasAnyClock ? round2(zhiwe.secProfit ?? 0) : null
    const clockAvgProfit =
      clockQty && clockQty > 0 && clockProfit !== null ? round2(clockProfit / clockQty) : null

    const extraOther = xizu.otherQty + zhiwe.otherQty + hufa.otherQty
    const totalUnits = hasData ? (tinQty ?? 0) + (brassQty ?? 0) + (clockQty ?? 0) + extraOther : null
    const dayProfit = hasData ? round2((tinProfit ?? 0) + (brassProfit ?? 0) + (clockProfit ?? 0)) : null

    const summaryOtherItems = new Map<string, number>()
    for (const meta of tkShopMetas) {
      const synced = syncedByShopDay.get(`${meta.shop}|${day}`)
      const shopRow = shopSheets[meta.id].allRows[i]
      if (!synced || shopRow.source !== 'synced') continue
      for (const [name, qty] of synced.otherItems) addItemCount(summaryOtherItems, name, qty)
      const extraSecItems = meta.secondary === 'brass' ? synced.clockItems : synced.brassItems
      for (const [name, qty] of extraSecItems) addItemCount(summaryOtherItems, name, qty)
    }
    const summaryManualRemark = summaryRemarkByDay.get(day)?.trim() || null
    const summaryAutoOtherRemark = formatOtherRemark(summaryOtherItems)

    if (dayProfit !== null) {
      sumMonthProfit = round2(sumMonthProfit + dayProfit)
      sumCumProfit = round2(sumCumProfit + dayProfit)
    }

    summaryAllRows.push({
      day,
      hasData,
      orders,
      totalUnits,
      tinQty,
      tinAvgProfit,
      tinProfit,
      brassQty,
      brassAvgProfit,
      brassProfit,
      clockQty,
      clockAvgProfit,
      clockProfit,
      otherQty: hasData ? extraOther : null,
      dayProfit,
      monthProfit: hasData ? sumMonthProfit : null,
      cumProfit: hasData ? sumCumProfit : null,
      manualRemark: summaryManualRemark,
      autoOtherRemark: summaryAutoOtherRemark,
      remark: combineRemarks(summaryManualRemark, summaryAutoOtherRemark),
    })
  }

  const summaryWindowRows = summaryAllRows.filter((r) => r.day >= windowStart && r.day <= windowEnd)

  return {
    startDay,
    endDay,
    windowDays,
    windowStart,
    windowEnd,
    latestDataDay,
    summary: {
      meta: tkSummaryMeta,
      rows: summaryWindowRows,
      allRows: summaryAllRows,
      windowTotals: computeSummaryTotals(summaryWindowRows),
      allTotals: computeSummaryTotals(summaryAllRows, round2(sumCumProfit)),
    },
    shops: shopSheets,
    collector,
    unmatchedItems: [...unmatchedMap.values()].sort((a, b) => b.count - a.count).slice(0, 20),
  }
}
