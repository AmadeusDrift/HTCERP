import type { SalesProductIdentity } from '../product-data/sales-identities'
import { daysBefore, salesDay, skuIsJit } from './report'
import { matchSkuTeam, type SkuTeamPrefix } from './team-rules'

export interface HaulSaleOrder {
  id: string
  items: { id: string; sku: string | null; units: number }[]
}

export const dailySalesTeams = ['a', 'b', 'c', 'jimei'] as const
export type DailySalesTeam = (typeof dailySalesTeams)[number]
export type DailySalesGroups = Record<DailySalesTeam, string[]>
export type DailySalesGroupsInput = Partial<DailySalesGroups> & Pick<DailySalesGroups, 'a' | 'b' | 'c'>
const teamLabels: Record<DailySalesTeam, string> = {
  a: 'A 组',
  b: 'B 组',
  c: 'C 组',
  jimei: '集美',
}
type Counts = { units: number }
type SalesWindow = { start: string; end: string }
export interface DailySalesReport extends Record<'a' | 'b' | 'c', Counts | null> {
  date: string
  haul: Counts
  jit: Counts
  teamJit: Record<'a' | 'b' | 'c', Counts | null> & { jimei?: Counts | null }
  jimei: Counts & { marker?: 'J1T'; includedInJit?: true }
  unassignedUnits: number
  window?: SalesWindow
  cSkuUnits?: [sku: string, units: number][]
  aSkuUnits?: [sku: string, units: number, operator?: string | null][]
  abSkuUnits?: [sku: string, units: number, operator?: string | null][]
  jimeiSkuUnits?: [sku: string, units: number, operator?: string | null][]
  jitSkuUnits?: [sku: string, units: number, operator?: string | null][]
  allSkuUnits?: [sku: string, units: number, operator?: string | null][]
  salesProductIdentitiesBySku?: Record<string, SalesProductIdentity>
  seller?: string
  productNamesBySku?: Record<string, string>
  productOperatorsBySku?: Record<string, string>
  productGapsCaptured?: true
  previousUnits?: number | null
  previousJitUnits?: number | null
  previousCSpecialtyUnits?: number | null
  previousYearUnits?: number | null
}

const laOffset = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  timeZoneName: 'shortOffset',
})

function midnight(day: string) {
  const utc = Date.parse(day + 'T00:00:00Z')
  const offset = (time: number) =>
    Number(
      laOffset
        .formatToParts(time)
        .find((part) => part.type === 'timeZoneName')
        ?.value.slice(3),
    )
  // Use the offset at local midnight, which may differ from the offset at UTC midnight.
  return new Date(utc - offset(utc - offset(utc) * 3600000) * 3600000).toISOString()
}

export function dailySalesWindow(date: string) {
  return { start: midnight(date), end: midnight(daysBefore(date, -1)) }
}

export const lastSalesDay = (now: number) => daysBefore(salesDay(new Date(now)), 1)
export const skuIsJimei = (sku: string) => /j1t/i.test(sku)
export const dailySalesSkuTeam = (sku: string, assignedTeam?: DailySalesTeam) =>
  assignedTeam ?? (/ja/i.test(sku) ? 'b' : undefined)

// UTC equivalents of 05:00, 08:00, 14:00 and 20:00 Beijing time (11:00, 16:00 and 23:00 retired).
const additionalSalesHours = new Set([21, 0, 6, 12])

export function additionalSalesWindow(tick: number, includeRetiredCutoffs = false) {
  const end = new Date(tick)
  const hour = end.getUTCHours()
  // A workflow already created for an old cutoff can still resume.
  const retired = includeRetiredCutoffs && (hour === 3 || hour === 8 || hour === 15)
  if (end.getUTCMinutes() !== 0 || (!additionalSalesHours.has(hour) && !retired)) return null
  return cumulativeSalesWindow(end, (hour + 16) % 24 || 24)
}

export function groupASalesWindow(tick: number) {
  const end = new Date(tick)
  const hour = end.getUTCHours()
  if (end.getUTCMinutes() !== 0 || (hour !== 0 && hour !== 8)) return null
  // UTC 00:00 -> Beijing 08:00 (16h from prior day 16:00); UTC 08:00 -> Beijing 16:00 (24h, triggered at 16:10).
  return cumulativeSalesWindow(end, hour === 0 ? 16 : 24)
}

export function scheduledSalesWindow(tick: number, includeRetiredCutoffs = false) {
  const end = new Date(tick)
  const hour = end.getUTCHours() + end.getUTCMinutes() / 60
  // Beijing 08:00 is reserved for the AB ranking. All windows start at Beijing 16:00.
  // Beijing 16:10 (UTC 08:00 cutoff) and 23:00 (UTC 15:00 cutoff) are retired.
  const activeHours = new Map([
    [23, 15],
    [0, 16],
    [3.5, 19.5],
  ])
  const retiredHours = new Map([
    [15, 7],
    [8, 24],
  ])
  const hours = activeHours.get(hour) ?? (includeRetiredCutoffs ? retiredHours.get(hour) : undefined)
  if (hours === undefined) return null
  return { ...cumulativeSalesWindow(end, hours), ...(hour === 0 ? { abOnly: true } : {}) }
}

function cumulativeSalesWindow(end: Date, hours: number) {
  const cutoff = end.setUTCSeconds(0, 0)
  const start = cutoff - hours * 3600000
  const day = 86400000
  return {
    start: new Date(start).toISOString(),
    end: end.toISOString(),
    includeDaily: hours === 24,
    previous: { start: new Date(start - day).toISOString(), end: new Date(cutoff - day).toISOString() },
  }
}

export function aggregateDailySales(
  date: string,
  orders: Iterable<HaulSaleOrder>,
  ownerOf: (sku: string) => string | null,
  groups: DailySalesGroupsInput,
  fallbackTeam: (sku: string) => DailySalesTeam | undefined = () => undefined,
  collectJitDetails = false,
  skuTeamPrefixes: readonly SkuTeamPrefix[] = [],
): DailySalesReport {
  const normalizedGroups: DailySalesGroups = {
    a: groups.a,
    b: groups.b,
    c: groups.c,
    jimei: groups.jimei ?? [],
  }
  const haul = { units: 0 }
  const jit = { units: 0 }
  const counts = (team: DailySalesTeam) =>
    normalizedGroups[team].length || skuTeamPrefixes.some((rule) => rule.team === team)
      ? { units: 0 }
      : null
  const teams = { a: counts('a'), b: counts('b'), c: counts('c') }
  const trackJimeiJit =
    'jimei' in groups ||
    normalizedGroups.jimei.length > 0 ||
    skuTeamPrefixes.some((rule) => rule.team === 'jimei')
  const jimeiJit = { units: 0 }
  let usedExplicitJimei = false
  const teamJit: DailySalesReport['teamJit'] = {
    a: counts('a'),
    b: counts('b'),
    c: counts('c'),
    ...(trackJimeiJit ? { jimei: jimeiJit } : {}),
  }
  const jimei = { units: 0, marker: 'J1T' as const, includedInJit: true as const }
  const teamByAccount = new Map<string, DailySalesTeam>()
  for (const team of dailySalesTeams) {
    for (const account of normalizedGroups[team]) teamByAccount.set(account, team)
  }
  const seenLines = new Map<string, Set<string>>()
  const cSkuUnits = new Map<string, number>()
  const aSkuUnits = new Map<string, number>()
  const abSkuUnits = new Map<string, number>()
  const jimeiSkuUnits = new Map<string, number>()
  const jitSkuUnits = collectJitDetails ? new Map<string, number>() : null
  let unassignedUnits = 0
  for (const order of orders) {
    const seen = seenLines.get(order.id) ?? new Set<string>()
    seenLines.set(order.id, seen)
    for (const line of order.items) {
      if (seen.has(line.id)) continue
      seen.add(line.id)
      haul.units += line.units
      if (!line.units) continue
      const isJimeiMarker = Boolean(line.sku && skuIsJimei(line.sku))
      const isJit = Boolean(line.sku && (isJimeiMarker || skuIsJit(line.sku)))
      const explicitTeam = line.sku ? matchSkuTeam(line.sku, skuTeamPrefixes) : undefined
      if (isJit && line.sku) {
        jit.units += line.units
        if (jitSkuUnits) jitSkuUnits.set(line.sku, (jitSkuUnits.get(line.sku) ?? 0) + line.units)
      }
      const owner = line.sku ? ownerOf(line.sku) : null
      const assignedTeam = owner
        ? teamByAccount.get(owner)
        : line.sku
          ? fallbackTeam(line.sku)
          : undefined
      const isJimeiRoute = Boolean(
        line.sku &&
          (explicitTeam === 'jimei' ||
            (!explicitTeam && assignedTeam === 'jimei') ||
            (isJimeiMarker && (!explicitTeam || explicitTeam === 'c'))),
      )
      if (isJimeiRoute && line.sku) {
        jimeiSkuUnits.set(line.sku, (jimeiSkuUnits.get(line.sku) ?? 0) + line.units)
        jimei.units += line.units
        if (explicitTeam === 'jimei' || (!explicitTeam && assignedTeam === 'jimei')) {
          usedExplicitJimei = true
        }
        if (isJit) jimeiJit.units += line.units
        continue
      }
      const team = line.sku ? (explicitTeam ?? dailySalesSkuTeam(line.sku, assignedTeam)) : undefined
      const total = team && team !== 'jimei' ? teams[team] : null
      if (team && team !== 'jimei' && total) {
        total.units += line.units
        if (line.sku) {
          const products = team === 'c' ? cSkuUnits : abSkuUnits
          products.set(line.sku, (products.get(line.sku) ?? 0) + line.units)
          if (team === 'a') aSkuUnits.set(line.sku, (aSkuUnits.get(line.sku) ?? 0) + line.units)
        }
        const jitTotal = teamJit[team]
        if (isJit && jitTotal) jitTotal.units += line.units
      } else unassignedUnits += line.units
    }
  }
  if (usedExplicitJimei && !teamJit.jimei) {
    teamJit.jimei = jimeiJit
  }
  return {
    date,
    haul,
    jit,
    ...teams,
    teamJit,
    jimei,
    unassignedUnits,
    cSkuUnits: [...cSkuUnits],
    aSkuUnits: [...aSkuUnits],
    abSkuUnits: [...abSkuUnits],
    jimeiSkuUnits: [...jimeiSkuUnits],
    ...(jitSkuUnits ? { jitSkuUnits: [...jitSkuUnits] } : {}),
  }
}

const salesPercentage = (value: number, total: number) => {
  if (!total) return '—'
  const percent = (value / total) * 100
  return percent > 0 && percent < 0.05 ? '<0.1%' : percent.toFixed(1) + '%'
}

export function salesComparison(current: number, period: string, baseline?: number | null) {
  if (baseline === undefined) return ''
  if (baseline === null) return `${period}暂无数据`
  if (baseline === 0) return `${period} 0 件`
  const change = current - baseline
  return change === 0
    ? `与${period}持平`
    : `比${period}${change > 0 ? '增加' : '减少'} ${salesPercentage(Math.abs(change), baseline)}`
}

export function dailySalesText(report: DailySalesReport, window = report.window) {
  const number = new Intl.NumberFormat('en-US')
  const units = (value: number) => number.format(value) + ' 件'
  const share = (value: number) =>
    report.haul.units ? `（${salesPercentage(value, report.haul.units)}）` : ''
  const parentheses = (value: string) => (value ? `（${value}）` : '')
  const haulComparison = [
    salesComparison(report.haul.units, '昨天同期', report.previousUnits),
    salesComparison(report.haul.units, '去年同期', report.previousYearUnits),
  ]
    .filter(Boolean)
    .join('，')
  const format = (label: string, metric: Counts | null) =>
    `${label}｜${metric ? units(metric.units) + share(metric.units) : '待配置'}`
  const beijing = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  return [
    window
      ? `【美国站 Haul U2 时段销量】\n${beijing.format(new Date(window.start))} 至 ${beijing.format(new Date(window.end))}（北京时间）`
      : `【美国站 Haul U2 销量日报】${report.date}（美西）`,
    `Haul U2 总计｜${units(report.haul.units)}${parentheses(haulComparison)}`,
    format('　└ 其中 JIT', report.jit) +
      parentheses(salesComparison(report.jit.units, '昨天同期', report.previousJitUnits)),
    '',
    '　按运营组',
    ...dailySalesTeams.map((team) => {
      const jit = report.teamJit?.[team]
      const total = report[team]
      const group = format('　　' + teamLabels[team], total)
      if (team === 'jimei') {
        if (jit && jit.units !== report.jimei.units) {
          const withinGroup = salesPercentage(jit.units, report.jimei.units)
          const ofTotalJit = salesPercentage(jit.units, report.jit.units)
          return `${group}｜含 JIT ${units(jit.units)}（组内 ${withinGroup}，占总 JIT ${ofTotalJit}）`
        }
        return report.jimei.includedInJit
          ? `${group}｜占总 JIT ${salesPercentage(report.jimei.units, report.jit.units)}`
          : group
      }
      if (!total || !jit) return group
      const withinGroup = salesPercentage(jit.units, total.units)
      const ofTotalJit = salesPercentage(jit.units, report.jit.units)
      return `${group}｜含 JIT ${units(jit.units)}（组内 ${withinGroup}，占总 JIT ${ofTotalJit}）`
    }),
    `　　未归类｜${units(report.unassignedUnits)}${share(report.unassignedUnits)}`,
    '',
    '占比按件数计算，分母分别为 Haul U2 总件数、各组总件数、JIT 总件数。',
  ].join('\n')
}
