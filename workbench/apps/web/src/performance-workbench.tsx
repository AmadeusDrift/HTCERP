import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
} from 'lucide-react'
import { Fragment, useDeferredValue, useMemo, useState } from 'react'
import type {
  PerformanceSettings,
  WeeklyFulfillmentFee,
} from '../../../packages/store-sales/performance-settings'
import type {
  PerformanceWorkbenchResponse,
  WorkbenchDailyPoint,
  WorkbenchEntityFilter,
  WorkbenchEntityKey,
  WorkbenchRangePreset,
  WorkbenchShopFilter,
  WorkbenchSkuRow,
} from '../../../packages/store-sales/performance-workbench'
import { loginPath } from './session'
import {
  Dialog,
  Empty,
  ErrorBox,
  Loading,
  Notice,
  PageLink,
  Pager,
  Panel,
  request,
  useAccess,
  useGo,
  useLocation,
} from './ui'
import './performance-workbench.css'

const WORKBENCH_REQUEST_TIMEOUT_MS = 25_000

async function fetchWorkbench(
  path: string,
  externalSignal?: AbortSignal,
): Promise<PerformanceWorkbenchResponse> {
  const controller = new AbortController()
  let timedOut = false
  const timer = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, WORKBENCH_REQUEST_TIMEOUT_MS)
  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer)
      controller.abort()
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }
  try {
    const response = await fetch('/api' + path, {
      method: 'GET',
      credentials: 'same-origin',
      signal: controller.signal,
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || data === null) {
      if (response.status === 401 && window.location.pathname !== '/login') {
        window.location.replace(loginPath(true))
      }
      const message =
        data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
          ? data.message
          : ''
      throw new Error(
        message ||
          (response.status === 401
            ? '请使用已授权的工作账号登录。'
            : `读取业绩工作台数据失败（HTTP ${response.status}），请稍后重试。`),
      )
    }
    return data as PerformanceWorkbenchResponse
  } catch (error) {
    if (timedOut) {
      throw new Error('读取业绩工作台数据超时（超过 25 秒），请点击重试或缩小时间范围。')
    }
    throw error
  } finally {
    window.clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

const usdFmt = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const cnyFmt = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const intFmt = new Intl.NumberFormat('zh-CN')

const WORKBENCH_ENTITIES: readonly WorkbenchEntityKey[] = ['a', 'b', 'c', 'jimei']

const entityLabelMap: Record<WorkbenchEntityKey, string> = {
  a: 'A组',
  b: 'B组',
  c: 'C组',
  jimei: '集美',
}

const entityChartColor: Record<WorkbenchEntityKey, string> = {
  a: '#625fa3',
  b: '#35859e',
  c: '#2b5d8f',
  jimei: '#0f766e',
}

function isEntityInFilter(entity: WorkbenchEntityKey, filter: WorkbenchEntityFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'c_jimei') return entity === 'c' || entity === 'jimei'
  return entity === filter
}

function fmtUsd(value: number | null | undefined) {
  return value == null ? '—' : usdFmt.format(value)
}
function fmtCny(value: number | null | undefined) {
  return value == null ? '—' : cnyFmt.format(value)
}
function fmtPct(value: number | null | undefined) {
  return value == null ? '—' : `${value.toFixed(1)}%`
}
function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return '未同步'
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

function escapeCsvCell(value: unknown) {
  const text = value == null ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function downloadSkuCsv(rows: WorkbenchSkuRow[], filename: string) {
  const headers = [
    '店铺',
    '运营组',
    'SKU',
    '产品代码',
    '品名',
    '运营',
    '渠道',
    '工厂',
    '工艺',
    '销量(件)',
    '取消(件)',
    '销售额(USD)',
    '均价(USD)',
    '佣金(USD)',
    '尾程配送费(USD)',
    '采购单价(CNY)',
    '头程运费(CNY)',
    '估算毛利(CNY)',
    '毛利率(%)',
    '成本状态',
    'FBA可售',
    '在途库存',
    '14天日均',
    '可售天数',
    '预警状态',
    '上架时间',
  ]
  const body = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.shop,
        entityLabelMap[r.entity],
        r.sku,
        r.code,
        r.name,
        r.operator,
        r.channel,
        r.factory ?? '',
        r.craft ?? '',
        r.units,
        r.cancelledUnits,
        r.salesUsd,
        r.avgPriceUsd ?? '',
        r.referralFeeUsd,
        r.fulfillmentFeeUsd,
        r.purchaseUnitCny ?? '',
        r.freightUnitCny ?? '',
        r.grossProfitCny ?? '',
        r.grossMarginRate ?? '',
        r.costMissing ? '成本待补' : '已核算',
        r.sellableQty ?? '',
        r.inboundQty ?? '',
        r.dailyRate14d,
        r.daysOfSupply ?? '',
        r.stockAlert,
        r.firstListedAt ? r.firstListedAt.slice(0, 10) : '',
      ]
        .map(escapeCsvCell)
        .join(','),
    ),
  ].join('\r\n')
  const blob = new Blob(['\ufeff' + body], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

const sparkDays = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'] as const

function SparkBars({ values }: { values: number[] }) {
  const max = Math.max(1, ...values)
  return (
    <span className="perf-spark" role="img" aria-label={`近7日销量 ${values.join(', ')}`}>
      {values.map((v, idx) => (
        <span
          key={sparkDays[idx] ?? `d${idx}`}
          className={v > 0 ? 'has-val' : ''}
          style={{ height: `${Math.max(14, Math.round((v / max) * 100))}%` }}
          title={`第 ${idx + 1} 天：${v} 件`}
        />
      ))}
    </span>
  )
}

const alertMeta: Record<WorkbenchSkuRow['stockAlert'], { label: string; cls: string }> = {
  stockout: { label: '已断货', cls: 'danger' },
  urgent: { label: '紧急补货', cls: 'warn' },
  safety: { label: '低于安全天数', cls: 'amber' },
  overstock: { label: '滞销/积压', cls: 'purple' },
  healthy: { label: '健康', cls: 'ok' },
  unknown: { label: '待同步库存', cls: 'muted' },
}

type WorkTab = 'products' | 'skus' | 'jit' | 'alerts' | 'growth'
type TrendMetric = 'sales' | 'units' | 'profit' | 'avgPrice'
type TrendDimension = 'total' | 'entity' | 'channel' | 'shop'
type OperatorMetric = 'sales' | 'units' | 'profit'

type ChartSeries = {
  id: string
  label: string
  color: string
  values: number[]
}

function metricValue(salesUsd: number, units: number, profitCny: number, metric: TrendMetric): number {
  if (metric === 'units') return units
  if (metric === 'profit') return profitCny
  if (metric === 'avgPrice') return units > 0 ? Math.round((salesUsd / units) * 100) / 100 : 0
  return salesUsd
}

function formatTrendMetric(value: number, metric: TrendMetric) {
  if (metric === 'units') return `${intFmt.format(Math.round(value))} 件`
  if (metric === 'profit') return fmtCny(value)
  return fmtUsd(value)
}

function formatAxisTick(value: number, metric: TrendMetric) {
  if (metric === 'units') return intFmt.format(Math.round(value))
  const prefix = metric === 'profit' ? '¥' : '$'
  if (Math.abs(value) >= 1000) return `${prefix}${(value / 1000).toFixed(1)}k`
  return metric === 'avgPrice' ? `${prefix}${value.toFixed(1)}` : `${prefix}${Math.round(value)}`
}

function niceMax(rawMax: number) {
  if (rawMax <= 0) return 10
  const exp = 10 ** Math.floor(Math.log10(rawMax))
  const norm = rawMax / exp
  const step = norm <= 1.2 ? 1.2 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10
  return step * exp
}

function TrendLineChart({
  points,
  metric,
  dimension,
  entityFilter = 'all',
}: {
  points: WorkbenchDailyPoint[]
  metric: TrendMetric
  dimension: TrendDimension
  entityFilter?: WorkbenchEntityFilter
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const series = useMemo<ChartSeries[]>(() => {
    if (dimension === 'entity') {
      const entitySeries: Array<{ key: WorkbenchEntityKey; series: ChartSeries }> = [
        {
          key: 'a',
          series: {
            id: 'a',
            label: entityLabelMap.a,
            color: entityChartColor.a,
            values: points.map((p) => metricValue(p.aSalesUsd, p.aUnits, p.aProfitCny, metric)),
          },
        },
        {
          key: 'b',
          series: {
            id: 'b',
            label: entityLabelMap.b,
            color: entityChartColor.b,
            values: points.map((p) => metricValue(p.bSalesUsd, p.bUnits, p.bProfitCny, metric)),
          },
        },
        {
          key: 'c',
          series: {
            id: 'c',
            label: entityLabelMap.c,
            color: entityChartColor.c,
            values: points.map((p) => metricValue(p.cSalesUsd, p.cUnits, p.cProfitCny, metric)),
          },
        },
        {
          key: 'jimei',
          series: {
            id: 'jimei',
            label: entityLabelMap.jimei,
            color: entityChartColor.jimei,
            values: points.map((p) =>
              metricValue(p.jimeiSalesUsd, p.jimeiUnits, p.jimeiProfitCny, metric),
            ),
          },
        },
      ]
      return entitySeries
        .filter((item) => isEntityInFilter(item.key, entityFilter))
        .map((item) => item.series)
    }
    if (dimension === 'channel') {
      return [
        {
          id: 'fba',
          label: '常规 FBA',
          color: '#2b5d8f',
          values: points.map((p) => metricValue(p.fbaSalesUsd, p.fbaUnits, p.fbaProfitCny, metric)),
        },
        {
          id: 'jit',
          label: 'JIT 渠道',
          color: '#6d4aff',
          values: points.map((p) => metricValue(p.jitSalesUsd, p.jitUnits, p.jitProfitCny, metric)),
        },
      ]
    }
    if (dimension === 'shop') {
      return [
        {
          id: 'u2',
          label: 'U2',
          color: '#2b5d8f',
          values: points.map((p) => metricValue(p.u2SalesUsd, p.u2Units, p.u2ProfitCny, metric)),
        },
        {
          id: 'u4',
          label: 'U4',
          color: '#c26d1f',
          values: points.map((p) => metricValue(p.u4SalesUsd, p.u4Units, p.u4ProfitCny, metric)),
        },
      ]
    }
    return [
      {
        id: 'total',
        label: '总计',
        color: '#2b5d8f',
        values: points.map((p) => metricValue(p.totalSalesUsd, p.totalUnits, p.totalProfitCny, metric)),
      },
    ]
  }, [points, metric, dimension, entityFilter])

  if (!points.length) {
    return <Empty title="当前周期暂无订单数据" detail="可切换时间周期或点击右上角同步数据。" />
  }

  const W = 680
  const H = 220
  const pad = { top: 18, right: 18, bottom: 28, left: 54 }
  const plotW = W - pad.left - pad.right
  const plotH = H - pad.top - pad.bottom

  const allValues = series.flatMap((s) => s.values)
  const rawMax = Math.max(0, ...allValues)
  const rawMin = Math.min(0, ...allValues)
  const yMax = niceMax(rawMax)
  const yMin = rawMin < 0 ? -niceMax(Math.abs(rawMin)) : 0
  const ySpan = yMax - yMin || 1

  const xAt = (i: number) =>
    points.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (points.length - 1)) * plotW
  const yAt = (val: number) => pad.top + ((yMax - val) / ySpan) * plotH

  const gridTicks = Array.from({ length: 5 }, (_, idx) => yMin + (ySpan * idx) / 4)
  const totalSeries = points.map((p) =>
    metricValue(p.totalSalesUsd, p.totalUnits, p.totalProfitCny, metric),
  )
  const avgVal = totalSeries.reduce((s, v) => s + v, 0) / totalSeries.length
  const peakVal = Math.max(...totalSeries)
  const peakIdx = totalSeries.indexOf(peakVal)
  const latestVal = totalSeries[totalSeries.length - 1] ?? 0
  const vsAvgPct = avgVal > 0 ? Math.round(((latestVal - avgVal) / avgVal) * 100) : null

  const activeIdx = hoverIdx !== null && hoverIdx < points.length ? hoverIdx : null
  const labelStride = points.length > 10 ? Math.ceil(points.length / 7) : 1

  return (
    <div className="perf-line-chart">
      <div className="perf-chart-meta-row">
        <div className="perf-bar-legend">
          {series.map((s) => (
            <span key={s.id}>
              <i className="legend-line" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
          {dimension === 'total' && points.length > 1 && (
            <span className="muted">
              <i className="legend-dash" /> 日均 {formatTrendMetric(avgVal, metric)}
            </span>
          )}
        </div>
        <div className="perf-chart-stats">
          <span>
            峰值 <strong>{formatTrendMetric(peakVal, metric)}</strong>（{points[peakIdx]?.date.slice(5)}
            ）
          </span>
          {vsAvgPct !== null && (
            <span className={vsAvgPct >= 0 ? 'trend-up' : 'trend-down'}>
              最新日较日均 {vsAvgPct >= 0 ? `+${vsAvgPct}%` : `${vsAvgPct}%`}
            </span>
          )}
        </div>
      </div>

      <div className="perf-svg-wrap">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="perf-svg"
          role="img"
          aria-label="每日多维销售折线走势图"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            if (!box.width) return
            const relX = ((event.clientX - box.left) / box.width) * W
            if (relX < pad.left - 12 || relX > W - pad.right + 12) {
              setHoverIdx(null)
              return
            }
            const ratio = Math.min(1, Math.max(0, (relX - pad.left) / plotW))
            const idx = points.length === 1 ? 0 : Math.round(ratio * (points.length - 1))
            setHoverIdx(idx)
          }}
        >
          <defs>
            <linearGradient id="perf-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2b5d8f" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#2b5d8f" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {gridTicks.map((tick) => {
            const y = yAt(tick)
            return (
              <g key={tick}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={W - pad.right}
                  y2={y}
                  stroke="#e6ecf2"
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="#697586"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {formatAxisTick(tick, metric)}
                </text>
              </g>
            )
          })}

          {dimension === 'total' && points.length > 1 && (
            <line
              x1={pad.left}
              y1={yAt(avgVal)}
              x2={W - pad.right}
              y2={yAt(avgVal)}
              stroke="#94a3b8"
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
          )}

          {dimension === 'total' && series[0] && points.length > 1 && (
            <path
              d={
                series[0].values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i)} ${yAt(v)}`).join(' ') +
                ` L ${xAt(points.length - 1)} ${yAt(yMin)} L ${xAt(0)} ${yAt(yMin)} Z`
              }
              fill="url(#perf-area-grad)"
            />
          )}

          {activeIdx !== null && (
            <line
              x1={xAt(activeIdx)}
              y1={pad.top}
              x2={xAt(activeIdx)}
              y2={H - pad.bottom}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
          )}

          {series.map((s) => (
            <g key={s.id}>
              {points.length > 1 && (
                <path
                  d={s.values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i)} ${yAt(v)}`).join(' ')}
                  fill="none"
                  stroke={s.color}
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {s.values.map((v, i) => {
                const isHot = activeIdx === i
                return (
                  <circle
                    key={`${s.id}-${points[i].date}`}
                    cx={xAt(i)}
                    cy={yAt(v)}
                    r={isHot ? 4.8 : 3}
                    fill="#fff"
                    stroke={s.color}
                    strokeWidth={isHot ? 2.5 : 2}
                  />
                )
              })}
            </g>
          ))}

          {points.map((p, i) => {
            if (i % labelStride !== 0 && i !== points.length - 1) return null
            return (
              <text
                key={`x-${p.date}`}
                x={xAt(i)}
                y={H - 8}
                textAnchor="middle"
                fontSize="11"
                fill={activeIdx === i ? '#202934' : '#697586'}
                fontWeight={activeIdx === i ? '600' : '400'}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {p.date.slice(5)}
              </text>
            )
          })}
        </svg>

        {activeIdx !== null && (
          <div
            className="perf-chart-tooltip"
            style={{
              left: `${Math.min(76, Math.max(8, (xAt(activeIdx) / W) * 100))}%`,
            }}
          >
            <div className="perf-tooltip-date">{points[activeIdx].date}</div>
            {series.map((s) => (
              <div key={s.id} className="perf-tooltip-row">
                <span>
                  <i className="legend-dot" style={{ background: s.color }} />
                  {s.label}
                </span>
                <strong>{formatTrendMetric(s.values[activeIdx] ?? 0, metric)}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function PerformanceWorkbenchPage() {
  const { admin, edit, session } = useAccess()
  const { params } = useLocation()
  const go = useGo()
  const queryClient = useQueryClient()

  const preview = admin && params.get('view') === 'preview'
  const [shop, setShop] = useState<WorkbenchShopFilter>(() => {
    const q = params.get('shop')
    return q === 'U2' || q === 'U4' ? q : 'all'
  })
  const [entity, setEntity] = useState<WorkbenchEntityFilter>('all')
  const [range, setRange] = useState<WorkbenchRangePreset>('7d')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [activeTab, setActiveTab] = useState<WorkTab>('products')
  const [trendMetric, setTrendMetric] = useState<TrendMetric>('sales')
  const [trendDimension, setTrendDimension] = useState<TrendDimension>('entity')
  const [operatorMetric, setOperatorMetric] = useState<OperatorMetric>('sales')

  const [skuSearch, setSkuSearch] = useState('')
  const deferredSearch = useDeferredValue(skuSearch)
  const [operatorFilter, setOperatorFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState<'' | 'FBA' | 'JIT'>('')
  const [costStatusFilter, setCostStatusFilter] = useState<'' | 'missing' | 'ready'>('')
  const [alertFilter, setAlertFilter] = useState<'' | 'stockout' | 'urgent' | 'safety' | 'overstock'>('')
  const [pageSize, setPageSize] = useState(50)

  const filterKey = `${activeTab}|${shop}|${entity}|${range}|${customFrom}|${customTo}|${deferredSearch}|${operatorFilter}|${channelFilter}|${costStatusFilter}|${alertFilter}`
  const [pageState, setPageState] = useState<{ key: string; value: number }>({
    key: filterKey,
    value: 1,
  })
  const page = pageState.key === filterKey ? pageState.value : 1
  const setPage = (value: number) => setPageState({ key: filterKey, value })

  const [expandedState, setExpandedState] = useState<{ key: string; sku: string | null }>({
    key: filterKey,
    sku: null,
  })
  const expandedSku = expandedState.key === filterKey ? expandedState.sku : null
  const setExpandedSku = (sku: string | null) => setExpandedState({ key: filterKey, sku })

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncNotice, setSyncNotice] = useState('')

  const queryPath = useMemo(() => {
    const sp = new URLSearchParams()
    sp.set('shop', shop)
    sp.set('entity', entity)
    sp.set('range', range)
    if (range === 'custom' && customFrom) sp.set('from', customFrom)
    if (range === 'custom' && customTo) sp.set('to', customTo)
    if (preview) sp.set('view', 'preview')
    return '/performance/workbench?' + sp.toString()
  }, [shop, entity, range, customFrom, customTo, preview])

  const wbQuery = useQuery({
    queryKey: [queryPath],
    queryFn: ({ signal }) => fetchWorkbench(queryPath, signal),
    enabled: !!session,
    retry: false,
    refetchOnWindowFocus: false,
    // Only poll when a live sync is actively running or queued (eliminates idle 15s polling)
    refetchInterval: (query) => {
      const data = query.state.data
      if (preview || !data) return false
      const busy = data.shops.some((s) => s.status === 'running' || s.status === 'queued')
      return busy ? 15_000 : false
    },
  })

  const data = wbQuery.data

  async function triggerSync() {
    setSyncing(true)
    setSyncNotice('')
    try {
      await request('/performance/sync', {})
      setSyncNotice('已触发 U2/U4 订单与刊登库存快照同步，完成后将自动刷新。')
      await wbQuery.refetch()
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : '启动同步失败。')
    } finally {
      setSyncing(false)
    }
  }

  const filteredSkus = useMemo(() => {
    if (!data) return []
    const term = deferredSearch.trim().toLowerCase()
    return data.skuRows.filter((row) => {
      if (operatorFilter && row.operator !== operatorFilter) return false
      if (channelFilter && row.channel !== channelFilter) return false
      if (costStatusFilter === 'missing' && !(row.units > 0 && row.costMissing)) return false
      if (costStatusFilter === 'ready' && row.costMissing) return false
      if (!term) return true
      return [row.sku, row.code, row.name, row.operator, row.factory, row.craft].some((v) =>
        v?.toLowerCase().includes(term),
      )
    })
  }, [data, deferredSearch, operatorFilter, channelFilter, costStatusFilter])

  const filteredGroups = useMemo(() => {
    if (!data) return []
    const term = deferredSearch.trim().toLowerCase()
    return data.productGroups.filter((g) => {
      if (operatorFilter && !g.operators.includes(operatorFilter)) return false
      if (costStatusFilter === 'missing' && g.missingCostSkuCount === 0) return false
      if (costStatusFilter === 'ready' && g.missingCostSkuCount > 0) return false
      if (!term) return true
      return [g.code, g.name, g.factory, g.craft, ...g.operators].some((v) =>
        v?.toLowerCase().includes(term),
      )
    })
  }, [data, deferredSearch, operatorFilter, costStatusFilter])

  const filteredAlerts = useMemo(() => {
    if (!data) return []
    return data.inventoryAlerts.filter((row) => {
      if (alertFilter && row.stockAlert !== alertFilter) return false
      if (operatorFilter && row.operator !== operatorFilter) return false
      return true
    })
  }, [data, alertFilter, operatorFilter])

  const activeListTotal =
    activeTab === 'products'
      ? filteredGroups.length
      : activeTab === 'skus'
        ? filteredSkus.length
        : activeTab === 'jit'
          ? (data?.jitMonitor.length ?? 0)
          : activeTab === 'alerts'
            ? filteredAlerts.length
            : (data?.newProducts.length ?? 0)
  const currentPage = Math.min(page, Math.max(1, Math.ceil(activeListTotal / pageSize)))
  const pageStart = (currentPage - 1) * pageSize
  const pagedGroups = useMemo(
    () => filteredGroups.slice(pageStart, pageStart + pageSize),
    [filteredGroups, pageStart, pageSize],
  )
  const pagedSkus = useMemo(
    () => filteredSkus.slice(pageStart, pageStart + pageSize),
    [filteredSkus, pageStart, pageSize],
  )
  const pagedJit = useMemo(
    () => (data?.jitMonitor ?? []).slice(pageStart, pageStart + pageSize),
    [data?.jitMonitor, pageStart, pageSize],
  )
  const pagedAlerts = useMemo(
    () => filteredAlerts.slice(pageStart, pageStart + pageSize),
    [filteredAlerts, pageStart, pageSize],
  )
  const pagedNewProducts = useMemo(
    () => (data?.newProducts ?? []).slice(pageStart, pageStart + pageSize),
    [data?.newProducts, pageStart, pageSize],
  )

  function jumpToRegisterCost(code: string, rowShop: 'U2' | 'U4', month: string) {
    const sp = new URLSearchParams({
      search: code,
      costStore: rowShop,
      costMonth: month,
    })
    go('/product-data?' + sp.toString())
  }

  const totalEntitySalesUsd = data
    ? WORKBENCH_ENTITIES.reduce((sum, key) => sum + data.entities[key].salesUsd, 0)
    : 0

  const rankedOperators = useMemo(() => {
    if (!data) return []
    const getVal = (op: (typeof data.operators)[number]) =>
      operatorMetric === 'units'
        ? op.units
        : operatorMetric === 'profit'
          ? op.grossProfitCny
          : op.salesUsd
    const sorted = [...data.operators].sort((a, b) => getVal(b) - getVal(a))
    const total = sorted.reduce((s, op) => s + Math.max(0, getVal(op)), 0) || 1
    return sorted.map((op, index) => {
      const val = getVal(op)
      return {
        ...op,
        rank: index + 1,
        metricVal: val,
        sharePct: Math.round((Math.max(0, val) / total) * 100),
      }
    })
  }, [data, operatorMetric])

  return (
    <div className="perf-workbench">
      {/* Top Header & Command Bar */}
      <header className="perf-header">
        <div className="perf-title-row">
          <div>
            <span className="perf-eyebrow">MULTI-TEAM PERFORMANCE WORKBENCH</span>
            <h1>
              业绩工作台
              {preview && <span className="perf-preview-badge">模拟样张</span>}
            </h1>
          </div>
          <div className="perf-header-actions">
            {admin && (
              <PageLink
                className="btn secondary"
                href={preview ? '/performance' : '/performance?view=preview'}
              >
                {preview ? '返回实时数据' : '查看模拟样张'}
              </PageLink>
            )}
            {edit && !preview && (
              <PageLink className="btn secondary" href="/download-center">
                <Download size={14} aria-hidden="true" /> 前往下载专区
              </PageLink>
            )}
            <button type="button" className="secondary" onClick={() => setSettingsOpen(true)}>
              <Settings size={14} aria-hidden="true" /> 核算参数
            </button>
            <button type="button" className="secondary" onClick={() => setToolsOpen(true)}>
              <FileSpreadsheet size={14} aria-hidden="true" /> 导出与对账
            </button>
            {admin && !preview && (
              <button
                type="button"
                className="primary"
                disabled={syncing}
                onClick={() => void triggerSync()}
              >
                <RefreshCw size={14} className={syncing ? 'spin' : ''} aria-hidden="true" />
                {syncing ? '同步中…' : '同步数据'}
              </button>
            )}
          </div>
        </div>

        <section className="perf-command-bar" aria-label="业绩全局筛选">
          <div className="perf-command-group">
            <span className="perf-cmd-label">店铺</span>
            <fieldset className="perf-seg" aria-label="店铺范围">
              {(
                [
                  ['all', '双店汇总'],
                  ['U2', 'U2'],
                  ['U4', 'U4'],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={shop === id} onClick={() => setShop(id)}>
                  {label}
                </button>
              ))}
            </fieldset>
          </div>

          <div className="perf-command-group">
            <span className="perf-cmd-label">运营组</span>
            <fieldset className="perf-seg" aria-label="运营组">
              {(
                [
                  ['all', '全部 4 组'],
                  ['c_jimei', 'C组 + 集美'],
                  ['a', '仅 A组'],
                  ['b', '仅 B组'],
                  ['c', '仅 C组'],
                  ['jimei', '仅集美'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={entity === id}
                  onClick={() => setEntity(id)}
                >
                  {label}
                </button>
              ))}
            </fieldset>
          </div>

          <div className="perf-command-group">
            <span className="perf-cmd-label">周期</span>
            <fieldset className="perf-seg" aria-label="时间范围">
              {(
                [
                  ['yesterday', '昨日'],
                  ['7d', '近 7 天'],
                  ['14d', '近 14 天'],
                  ['30d', '近 30 天'],
                  ['custom', '自定义'],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)}>
                  {label}
                </button>
              ))}
            </fieldset>
            {range === 'custom' && (
              <div className="perf-custom-dates">
                <input
                  type="date"
                  aria-label="开始日期"
                  value={customFrom || data?.range.from || ''}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
                <span>至</span>
                <input
                  type="date"
                  aria-label="结束日期"
                  value={customTo || data?.range.to || ''}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </div>
            )}
          </div>

          {data && (
            <div className="perf-sync-pills">
              <span className="perf-date-chip">
                {data.range.from === data.range.to
                  ? data.range.from
                  : `${data.range.from} ~ ${data.range.to}`}{' '}
                · 美西
              </span>
              <span className="perf-fx-chip">
                汇率 {data.settings.usdToCny} · 佣金 {Math.round(data.settings.referralFeeRate * 100)}%
              </span>
              {data.shops.map((s) => (
                <span
                  key={s.shop}
                  className={`perf-shop-status state-${s.status}`}
                  title={`订单覆盖截至 ${fmtDateTime(s.through)}；刊登/库存快照 ${fmtDateTime(s.catalogUpdatedAt)}`}
                >
                  <i />
                  {s.shop} {s.configured ? fmtDateTime(s.through) : '未连接'}
                </span>
              ))}
            </div>
          )}
        </section>
      </header>

      {syncNotice && <Notice>{syncNotice}</Notice>}

      {wbQuery.isPending || (wbQuery.isFetching && !data) ? (
        <Loading />
      ) : wbQuery.isError ? (
        <ErrorBox error={wbQuery.error} retry={() => void wbQuery.refetch()} />
      ) : !data ? null : (
        <>
          {/* Layer 1: Carbon 6-Tile KPI Strip */}
          <section className="perf-kpi-strip" aria-label="核心业绩指标">
            <article className="perf-kpi-tile">
              <span className="perf-kpi-label">销售额（USD）</span>
              <strong className="perf-kpi-value">{fmtUsd(data.totals.salesUsd)}</strong>
              <span className="perf-kpi-sub">折合 {fmtCny(data.totals.salesCny)}</span>
            </article>

            <article className="perf-kpi-tile">
              <span className="perf-kpi-label">总销量（件）</span>
              <strong className="perf-kpi-value">{intFmt.format(data.totals.units)}</strong>
              <span className="perf-kpi-sub">
                均价 {fmtUsd(data.totals.avgPriceUsd)}
                {data.totals.cancelledUnits > 0 ? ` · 取消 ${data.totals.cancelledUnits}` : ''}
              </span>
            </article>

            <article className="perf-kpi-tile">
              <span className="perf-kpi-label">已核算估算毛利（CNY）</span>
              <strong className="perf-kpi-value profit">{fmtCny(data.totals.grossProfitCny)}</strong>
              <span className="perf-kpi-sub">
                毛利率 {fmtPct(data.totals.grossMarginRate)}
                {data.totals.missingCostSkuCount > 0 && (
                  <button
                    type="button"
                    className="perf-missing-cost-pill"
                    onClick={() => {
                      setActiveTab('skus')
                      setCostStatusFilter('missing')
                    }}
                  >
                    <AlertTriangle size={12} aria-hidden="true" />
                    {data.totals.missingCostSkuCount} SKU 成本待补
                  </button>
                )}
              </span>
            </article>

            <article className="perf-kpi-tile">
              <span className="perf-kpi-label">JIT 销量 / 占比</span>
              <strong className="perf-kpi-value">
                {intFmt.format(data.totals.jitUnits)} <small>{fmtPct(data.totals.jitShare)}</small>
              </strong>
              <span className="perf-kpi-sub">
                常规 FBA {intFmt.format(data.totals.units - data.totals.jitUnits)} 件
              </span>
            </article>

            <article className="perf-kpi-tile">
              <span className="perf-kpi-label">FBA 可售库存</span>
              <strong className="perf-kpi-value">{intFmt.format(data.totals.sellableQty)} 件</strong>
              <span className="perf-kpi-sub">
                在途 {intFmt.format(data.totals.inboundQty)} · 货值约{' '}
                {fmtCny(data.totals.inventoryValueCny)}
              </span>
            </article>

            <article className="perf-kpi-tile">
              <span className="perf-kpi-label">动销 / 库存预警</span>
              <strong className="perf-kpi-value">{data.totals.activeSkuCount} SKU</strong>
              <span className="perf-kpi-sub perf-alert-mini">
                <button
                  type="button"
                  className="mini-badge danger"
                  onClick={() => {
                    setActiveTab('alerts')
                    setAlertFilter('stockout')
                  }}
                >
                  断货 {data.totals.alertCounts.stockout}
                </button>
                <button
                  type="button"
                  className="mini-badge warn"
                  onClick={() => {
                    setActiveTab('alerts')
                    setAlertFilter('urgent')
                  }}
                >
                  紧急 {data.totals.alertCounts.urgent}
                </button>
                <button
                  type="button"
                  className="mini-badge purple"
                  onClick={() => {
                    setActiveTab('alerts')
                    setAlertFilter('overstock')
                  }}
                >
                  积压 {data.totals.alertCounts.overstock}
                </button>
              </span>
            </article>
          </section>

          {/* Layer 2: 4 Peer Teams Independent Split Comparison */}
          <section className="perf-entity-split" aria-label="四组独立拆分对比">
            {WORKBENCH_ENTITIES.map((key) => {
              const summary = data.entities[key]
              const selected = entity === key
              const inScope = isEntityInFilter(key, entity)
              const pct =
                totalEntitySalesUsd > 0 ? Math.round((summary.salesUsd / totalEntitySalesUsd) * 100) : 0
              return (
                <article
                  key={key}
                  className={`perf-entity-card tone-${key}${selected ? ' is-selected' : ''}${inScope ? '' : ' is-muted'}`}
                >
                  <div className="perf-entity-head">
                    <div className="perf-entity-title">
                      <span className={`entity-dot tone-${key}`} />
                      <strong>{summary.label}</strong>
                      <span className="perf-entity-share" title={`占当前销售额 ${pct}%`}>
                        占 {pct}%
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary perf-entity-focus"
                      onClick={() => setEntity(selected ? 'all' : key)}
                    >
                      {selected ? '查看全部' : `仅看${entityLabelMap[key]}`}
                    </button>
                  </div>
                  <div className="perf-entity-metrics">
                    <div>
                      <span>销售额</span>
                      <strong>{fmtUsd(summary.salesUsd)}</strong>
                    </div>
                    <div>
                      <span>销量</span>
                      <strong>{intFmt.format(summary.units)} 件</strong>
                    </div>
                    <div>
                      <span>已核算毛利</span>
                      <strong>{fmtCny(summary.grossProfitCny)}</strong>
                    </div>
                    <div>
                      <span>毛利率</span>
                      <strong>{fmtPct(summary.grossMarginRate)}</strong>
                    </div>
                    <div>
                      <span>JIT 占比</span>
                      <strong>{fmtPct(summary.jitShare)}</strong>
                    </div>
                    <div>
                      <span>可售库存</span>
                      <strong>{intFmt.format(summary.sellableQty)} 件</strong>
                    </div>
                  </div>
                  {summary.missingCostSkuCount > 0 && (
                    <div className="perf-entity-foot">
                      <span className="perf-warn-text">
                        含 {summary.missingCostSkuCount} 个待补成本 SKU（未计入上方毛利）
                      </span>
                    </div>
                  )}
                </article>
              )
            })}
          </section>

          {/* Layer 3: Multi-Dimensional Line Trend & Compact Operator Ranking */}
          <section className="perf-analytics-grid" aria-label="走势与运营拆解">
            <Panel
              title="销售走势分析"
              extra={
                <div className="perf-chart-controls">
                  <fieldset className="perf-seg compact" aria-label="走势维度对比">
                    {(
                      [
                        ['total', '总盘'],
                        ['entity', '按组拆分'],
                        ['channel', 'FBA/JIT'],
                        ['shop', 'U2/U4'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={trendDimension === id}
                        onClick={() => setTrendDimension(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </fieldset>
                  <fieldset className="perf-seg compact" aria-label="走势指标">
                    {(
                      [
                        ['sales', '销售额'],
                        ['units', '销量'],
                        ['profit', '毛利'],
                        ['avgPrice', '均价'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={trendMetric === id}
                        onClick={() => setTrendMetric(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </fieldset>
                </div>
              }
            >
              <div className="panel-body">
                <TrendLineChart
                  points={data.dailyTrend}
                  metric={trendMetric}
                  dimension={trendDimension}
                  entityFilter={entity}
                />
              </div>
            </Panel>

            <Panel
              title="运营表现排行"
              extra={
                <div className="perf-chart-controls">
                  <fieldset className="perf-seg compact" aria-label="运营排行指标">
                    {(
                      [
                        ['sales', '销售额'],
                        ['units', '销量'],
                        ['profit', '毛利'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={operatorMetric === id}
                        onClick={() => setOperatorMetric(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </fieldset>
                  {operatorFilter && (
                    <button
                      type="button"
                      className="secondary perf-clear-op"
                      onClick={() => setOperatorFilter('')}
                    >
                      重置
                    </button>
                  )}
                </div>
              }
            >
              <div className="panel-body">
                {rankedOperators.length ? (
                  <div className="perf-operator-list">
                    {rankedOperators.map((op) => {
                      const active = operatorFilter === op.operator
                      const primaryDisplay =
                        operatorMetric === 'units'
                          ? `${intFmt.format(op.units)} 件`
                          : operatorMetric === 'profit'
                            ? fmtCny(op.grossProfitCny)
                            : fmtUsd(op.salesUsd)
                      return (
                        <button
                          key={`${op.entity}-${op.operator}`}
                          type="button"
                          className={`perf-operator-row${active ? ' active' : ''}`}
                          aria-pressed={active}
                          title={`${entityLabelMap[op.entity]} · ${op.operator} · ${op.skuCount} SKU · 销量 ${op.units} 件 · 销售额 ${fmtUsd(op.salesUsd)} · 毛利 ${fmtCny(op.grossProfitCny)}（毛利率 ${fmtPct(op.grossMarginRate)}）`}
                          onClick={() => setOperatorFilter(active ? '' : op.operator)}
                        >
                          <div className="perf-op-line">
                            <span className="perf-op-left">
                              <span className="perf-op-rank">{op.rank}</span>
                              <span className={`entity-dot tone-${op.entity}`} />
                              <strong>{op.operator}</strong>
                              <span className={`perf-entity-badge tone-${op.entity}`}>
                                {entityLabelMap[op.entity]}
                              </span>
                              {op.missingCostSkuCount > 0 && (
                                <span className="perf-op-missing">缺成本 {op.missingCostSkuCount}</span>
                              )}
                            </span>
                            <span className="perf-op-right">
                              <strong>{primaryDisplay}</strong>
                              <span className="perf-op-pct">{op.sharePct}%</span>
                            </span>
                          </div>
                          <div className="perf-op-bar">
                            <span
                              className={`tone-${op.entity}`}
                              style={{ width: `${Math.max(3, op.sharePct)}%` }}
                            />
                          </div>
                        </button>
                      )
                    })}
                    <p className="perf-op-hint">点击任意运营可筛选下方明细，悬停查看毛利率与 SKU 数</p>
                  </div>
                ) : (
                  <Empty
                    title="暂无运营拆解"
                    detail="请先在产品资料管理或运营账号设置维护各组归属运营。"
                  />
                )}
              </div>
            </Panel>
          </section>

          {/* Layer 4: Focused Task Views */}
          <section className="perf-work-panel" aria-label="业绩工作视图">
            <div className="perf-work-head">
              <div className="perf-work-tabs" role="tablist" aria-label="业绩分析视角">
                {(
                  [
                    ['products', '品名业绩', data.productGroups.length],
                    ['skus', 'SKU 明细', data.skuRows.length],
                    ['jit', 'JIT 监控', data.jitMonitor.length],
                    ['alerts', '库存预警', data.inventoryAlerts.length],
                    ['growth', '新品与月复盘', data.newProducts.length],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === id}
                    className={activeTab === id ? 'active' : ''}
                    onClick={() => setActiveTab(id)}
                  >
                    {label}
                    <span className="tab-count">{count}</span>
                  </button>
                ))}
              </div>

              {(activeTab === 'products' || activeTab === 'skus') && (
                <div className="perf-work-filters">
                  <label className="perf-inline-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      placeholder="搜 SKU / 产品代码 / 品名 / 运营"
                      value={skuSearch}
                      onChange={(e) => setSkuSearch(e.target.value)}
                    />
                  </label>
                  {activeTab === 'skus' && (
                    <select
                      aria-label="渠道筛选"
                      value={channelFilter}
                      onChange={(e) => setChannelFilter(e.target.value as '' | 'FBA' | 'JIT')}
                    >
                      <option value="">全部渠道</option>
                      <option value="FBA">常规 FBA</option>
                      <option value="JIT">JIT / J1T</option>
                    </select>
                  )}
                  <select
                    aria-label="成本核算状态筛选"
                    value={costStatusFilter}
                    onChange={(e) => setCostStatusFilter(e.target.value as '' | 'missing' | 'ready')}
                  >
                    <option value="">全部成本状态</option>
                    <option value="missing">仅看成本待补</option>
                    <option value="ready">仅看已核算成本</option>
                  </select>
                  {activeTab === 'skus' && filteredSkus.length > 0 && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        downloadSkuCsv(
                          filteredSkus,
                          `performance-${entity}-${data.range.from}_${data.range.to}.csv`,
                        )
                      }
                    >
                      <Download size={14} aria-hidden="true" /> 导出明细
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="perf-work-body">
              {activeTab === 'products' && (
                <>
                  <div className="table-wrap perf-table">
                    <table aria-label="品名业绩表">
                      <thead>
                        <tr>
                          <th>产品代码 / 品名</th>
                          <th>运营组</th>
                          <th>运营 / 工厂工艺</th>
                          <th className="num">SKU 数</th>
                          <th className="num">销量</th>
                          <th className="num">销售额</th>
                          <th className="num">均价</th>
                          <th className="num">已核算毛利</th>
                          <th className="num">FBA 可售 / 在途</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedGroups.map((g) => (
                          <tr key={`${g.entity}-${g.code}`}>
                            <td>
                              <strong className="perf-code">{g.code}</strong>
                              <div className="perf-subline" title={g.name}>
                                {g.name}
                              </div>
                            </td>
                            <td>
                              <span className={`perf-entity-badge tone-${g.entity}`}>
                                {entityLabelMap[g.entity]}
                              </span>
                            </td>
                            <td>
                              <div>{g.operators.join('、') || '—'}</div>
                              <div className="perf-subline">
                                {[g.factory, g.craft].filter(Boolean).join(' · ') || '未设工厂工艺'}
                              </div>
                            </td>
                            <td className="num">{g.skuCount}</td>
                            <td className="num">
                              <strong>{intFmt.format(g.units)}</strong>
                              {g.jitUnits > 0 && <div className="perf-subline">JIT {g.jitUnits}</div>}
                            </td>
                            <td className="num">{fmtUsd(g.salesUsd)}</td>
                            <td className="num">{fmtUsd(g.avgPriceUsd)}</td>
                            <td className="num">
                              {g.grossProfitCny !== 0 || g.missingCostSkuCount === 0 ? (
                                <>
                                  <strong>{fmtCny(g.grossProfitCny)}</strong>
                                  <div className="perf-subline">{fmtPct(g.grossMarginRate)}</div>
                                </>
                              ) : (
                                <span className="perf-cost-missing-tag">成本待补</span>
                              )}
                              {g.missingCostSkuCount > 0 && g.grossProfitCny !== 0 && (
                                <div className="perf-warn-text">{g.missingCostSkuCount} 待补</div>
                              )}
                            </td>
                            <td className="num">
                              {intFmt.format(g.sellableQty)}
                              {g.inboundQty > 0 ? ` / +${g.inboundQty}` : ''}
                              {g.daysOfSupply !== null && (
                                <div className="perf-subline">约 {g.daysOfSupply} 天</div>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="secondary perf-row-btn"
                                onClick={() => {
                                  setSkuSearch(g.code)
                                  setActiveTab('skus')
                                }}
                              >
                                看 SKU
                              </button>
                            </td>
                          </tr>
                        ))}
                        {!filteredGroups.length && (
                          <tr>
                            <td colSpan={10} className="perf-empty-cell">
                              当前条件下没有品名业绩数据
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {filteredGroups.length > 20 && (
                    <Pager
                      total={filteredGroups.length}
                      page={currentPage}
                      size={pageSize}
                      onPage={setPage}
                      onSize={(nextSize) => {
                        setPageSize(nextSize)
                        setPage(1)
                      }}
                    />
                  )}
                </>
              )}

              {activeTab === 'skus' && (
                <>
                  <div className="table-wrap perf-table">
                    <table aria-label="SKU 业绩明细表">
                      <thead>
                        <tr>
                          <th style={{ width: '28px' }} />
                          <th>SKU / 品名</th>
                          <th>店铺 · 运营组</th>
                          <th>运营 · 渠道</th>
                          <th className="num">销量</th>
                          <th className="num">销售额 / 均价</th>
                          <th className="num">估算毛利（CNY）</th>
                          <th>7日走势</th>
                          <th className="num">可售 / 可售天</th>
                          <th>状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedSkus.map((row) => {
                          const rowKey = `${row.shop}::${row.sku}`
                          const isOpen = expandedSku === rowKey
                          const badge = alertMeta[row.stockAlert]
                          return (
                            <Fragment key={rowKey}>
                              <tr
                                className={isOpen ? 'is-expanded' : ''}
                                onClick={() => setExpandedSku(isOpen ? null : rowKey)}
                              >
                                <td>
                                  <button
                                    type="button"
                                    className="perf-expand-btn"
                                    aria-expanded={isOpen}
                                    aria-label={`展开 ${row.sku} 成本拆解`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setExpandedSku(isOpen ? null : rowKey)
                                    }}
                                  >
                                    {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                                  </button>
                                </td>
                                <td>
                                  <strong className="perf-code">{row.sku}</strong>
                                  <div className="perf-subline" title={row.name}>
                                    {row.name}
                                  </div>
                                </td>
                                <td>
                                  <span className="perf-shop-tag">{row.shop}</span>{' '}
                                  <span className={`perf-entity-badge tone-${row.entity}`}>
                                    {entityLabelMap[row.entity]}
                                  </span>
                                </td>
                                <td>
                                  <div>{row.operator}</div>
                                  <span className={`perf-channel-tag ch-${row.channel.toLowerCase()}`}>
                                    {row.channel}
                                  </span>
                                </td>
                                <td className="num">
                                  <strong>{intFmt.format(row.units)}</strong>
                                  {row.cancelledUnits > 0 && (
                                    <div className="perf-subline">取消 {row.cancelledUnits}</div>
                                  )}
                                </td>
                                <td className="num">
                                  <strong>{fmtUsd(row.salesUsd)}</strong>
                                  <div className="perf-subline">均 {fmtUsd(row.avgPriceUsd)}</div>
                                </td>
                                <td className="num">
                                  {row.costMissing ? (
                                    <button
                                      type="button"
                                      className="perf-cost-missing-btn"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        jumpToRegisterCost(row.code, row.shop, row.costMonth)
                                      }}
                                    >
                                      成本待补 <ArrowUpRight size={12} aria-hidden="true" />
                                    </button>
                                  ) : (
                                    <>
                                      <strong>{fmtCny(row.grossProfitCny)}</strong>
                                      <div className="perf-subline">{fmtPct(row.grossMarginRate)}</div>
                                    </>
                                  )}
                                </td>
                                <td>
                                  <SparkBars values={row.spark7} />
                                </td>
                                <td className="num">
                                  {row.sellableQty == null
                                    ? '—'
                                    : `${intFmt.format(row.sellableQty)} 件`}
                                  <div className="perf-subline">
                                    {row.daysOfSupply == null ? '—' : `${row.daysOfSupply} 天`}
                                  </div>
                                </td>
                                <td>
                                  <span className={`perf-status-pill ${badge.cls}`}>{badge.label}</span>
                                </td>
                              </tr>
                              {isOpen && (
                                <tr className="perf-detail-row">
                                  <td colSpan={10}>
                                    <div className="perf-detail-drawer">
                                      <div className="perf-detail-block">
                                        <h4>财务分科目拆解（汇率 {data.settings.usdToCny}）</h4>
                                        <dl className="perf-kv-grid">
                                          <div>
                                            <dt>销售额（USD）</dt>
                                            <dd>{fmtUsd(row.salesUsd)}</dd>
                                          </div>
                                          <div>
                                            <dt>
                                              平台佣金（{Math.round(data.settings.referralFeeRate * 100)}
                                              %）
                                            </dt>
                                            <dd>-{fmtUsd(row.referralFeeUsd)}</dd>
                                          </div>
                                          <div>
                                            <dt>
                                              尾程 FBA 配送费（
                                              {row.fulfillmentFeeSource === 'default'
                                                ? '默认'
                                                : row.fulfillmentFeeSource === 'weekly-manual'
                                                  ? '周均手录'
                                                  : '周均自动'}
                                              ）
                                            </dt>
                                            <dd>-{fmtUsd(row.fulfillmentFeeUsd)}</dd>
                                          </div>
                                          <div>
                                            <dt>采购单价 / 合计（CNY）</dt>
                                            <dd>
                                              {row.purchaseUnitCny != null
                                                ? `${fmtCny(row.purchaseUnitCny)} / ${fmtCny(row.purchaseCostCny)}`
                                                : '未登记'}
                                            </dd>
                                          </div>
                                          <div>
                                            <dt>头程单件 / 合计（CNY）</dt>
                                            <dd>
                                              {row.freightUnitCny != null
                                                ? `${fmtCny(row.freightUnitCny)} / ${fmtCny(row.firstLegFreightCny)}`
                                                : '未登记'}
                                            </dd>
                                          </div>
                                          <div>
                                            <dt>单件估算毛利</dt>
                                            <dd>{fmtCny(row.unitProfitCny)}</dd>
                                          </div>
                                          <div>
                                            <dt>月估算仓储费</dt>
                                            <dd>{fmtUsd(row.monthlyStorageUsd)}</dd>
                                          </div>
                                        </dl>
                                      </div>
                                      <div className="perf-detail-block">
                                        <h4>商品主数据与库存（产品资料管理）</h4>
                                        <dl className="perf-kv-grid">
                                          <div>
                                            <dt>产品代码 / ASIN</dt>
                                            <dd>
                                              {row.code} / {row.asin || '—'}
                                            </dd>
                                          </div>
                                          <div>
                                            <dt>工厂 / 工艺</dt>
                                            <dd>
                                              {[row.factory, row.craft].filter(Boolean).join(' · ') ||
                                                '—'}
                                            </dd>
                                          </div>
                                          <div>
                                            <dt>材质 / 重量</dt>
                                            <dd>
                                              {row.material || '—'} /{' '}
                                              {row.weightGrams != null ? `${row.weightGrams} g` : '—'}
                                            </dd>
                                          </div>
                                          <div>
                                            <dt>库存构成（可售 / 预留 / 在途）</dt>
                                            <dd>
                                              {row.sellableQty ?? '—'} / {row.reservedQty ?? '—'} /{' '}
                                              {row.inboundQty ?? '—'}
                                            </dd>
                                          </div>
                                          <div>
                                            <dt>14天日均销量</dt>
                                            <dd>{row.dailyRate14d} 件/天</dd>
                                          </div>
                                          <div>
                                            <dt>首次上架时间</dt>
                                            <dd>
                                              {row.firstListedAt
                                                ? `${row.firstListedAt.slice(0, 10)}（${row.ageDays} 天）`
                                                : '待巡检沉淀'}
                                            </dd>
                                          </div>
                                        </dl>
                                        <div className="actions perf-detail-actions">
                                          <button
                                            type="button"
                                            className="secondary"
                                            onClick={() =>
                                              jumpToRegisterCost(row.code, row.shop, row.costMonth)
                                            }
                                          >
                                            去产品资料管理维护 / 登记月度成本{' '}
                                            <ArrowUpRight size={13} aria-hidden="true" />
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          )
                        })}
                        {!filteredSkus.length && (
                          <tr>
                            <td colSpan={10} className="perf-empty-cell">
                              当前筛选条件下没有 SKU 明细
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {filteredSkus.length > 20 && (
                    <Pager
                      total={filteredSkus.length}
                      page={currentPage}
                      size={pageSize}
                      onPage={setPage}
                      onSize={(nextSize) => {
                        setPageSize(nextSize)
                        setPage(1)
                      }}
                    />
                  )}
                </>
              )}

              {activeTab === 'jit' && (
                <>
                  <div className="table-wrap perf-table">
                    <table aria-label="JIT 与 J1T 监控表">
                      <thead>
                        <tr>
                          <th>SKU / 品名</th>
                          <th>店铺 · 运营组</th>
                          <th>运营</th>
                          <th className="num">近 7 天销量</th>
                          <th className="num">近 14 天销量</th>
                          <th className="num">周期销售额</th>
                          <th className="num">当前虚库可售</th>
                          <th>动作建议</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedJit.map((item) => (
                          <tr key={`${item.shop}-${item.sku}`}>
                            <td>
                              <strong className="perf-code">{item.sku}</strong>
                              <div className="perf-subline">{item.name}</div>
                            </td>
                            <td>
                              <span className="perf-shop-tag">{item.shop}</span>{' '}
                              <span className={`perf-entity-badge tone-${item.entity}`}>
                                {entityLabelMap[item.entity]}
                              </span>
                            </td>
                            <td>{item.operator}</td>
                            <td className="num">
                              <strong>{item.units7d}</strong>
                            </td>
                            <td className="num">{item.units14d}</td>
                            <td className="num">{fmtUsd(item.salesUsd)}</td>
                            <td className="num">{item.sellableQty ?? '—'}</td>
                            <td>
                              {item.recommendation === 'zero_stock_alert' ? (
                                <span className="perf-status-pill danger">
                                  零库存有动销 · 急需补虚库
                                </span>
                              ) : item.recommendation === 'transfer_to_fba' ? (
                                <span className="perf-status-pill warn">高动销 · 建议转 FBA 备货</span>
                              ) : (
                                <span className="perf-status-pill ok">持续观察</span>
                              )}
                            </td>
                          </tr>
                        ))}
                        {!data.jitMonitor.length && (
                          <tr>
                            <td colSpan={8} className="perf-empty-cell">
                              当前周期暂无 JIT / J1T 监控项
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {data.jitMonitor.length > 20 && (
                    <Pager
                      total={data.jitMonitor.length}
                      page={currentPage}
                      size={pageSize}
                      onPage={setPage}
                      onSize={(nextSize) => {
                        setPageSize(nextSize)
                        setPage(1)
                      }}
                    />
                  )}
                </>
              )}

              {activeTab === 'alerts' && (
                <div className="stack">
                  <div className="perf-alert-filter-strip">
                    {(
                      [
                        ['', '全部预警', data.inventoryAlerts.length, ''],
                        ['stockout', '已断货', data.totals.alertCounts.stockout, 'danger'],
                        [
                          'urgent',
                          `紧急 (<${data.settings.urgentDays}天)`,
                          data.totals.alertCounts.urgent,
                          'warn',
                        ],
                        [
                          'safety',
                          `低于安全 (<${data.settings.safetyDays}天)`,
                          data.totals.alertCounts.safety,
                          'amber',
                        ],
                        [
                          'overstock',
                          `积压 (>${data.settings.overstockDays}天)`,
                          data.totals.alertCounts.overstock,
                          'purple',
                        ],
                      ] as const
                    ).map(([id, label, count, tone]) => (
                      <button
                        key={id}
                        type="button"
                        className={`perf-alert-pill ${tone}${alertFilter === id ? ' active' : ''}`}
                        aria-pressed={alertFilter === id}
                        onClick={() => setAlertFilter(id)}
                      >
                        {label} <strong>{count}</strong>
                      </button>
                    ))}
                  </div>
                  <div className="table-wrap perf-table">
                    <table aria-label="库存预警表">
                      <thead>
                        <tr>
                          <th>预警类型</th>
                          <th>SKU / 品名</th>
                          <th>店铺 · 运营组 · 运营</th>
                          <th className="num">FBA 可售</th>
                          <th className="num">在途库存</th>
                          <th className="num">14天日均</th>
                          <th className="num">可售天数</th>
                          <th className="num">周期销售额</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedAlerts.map((row) => {
                          const meta = alertMeta[row.stockAlert]
                          return (
                            <tr key={`${row.shop}-${row.sku}`}>
                              <td>
                                <span className={`perf-status-pill ${meta.cls}`}>{meta.label}</span>
                              </td>
                              <td>
                                <strong className="perf-code">{row.sku}</strong>
                                <div className="perf-subline">{row.name}</div>
                              </td>
                              <td>
                                {row.shop} · {entityLabelMap[row.entity]} · {row.operator}
                              </td>
                              <td className="num">
                                <strong>{row.sellableQty ?? '—'}</strong>
                              </td>
                              <td className="num">{row.inboundQty ?? '—'}</td>
                              <td className="num">{row.dailyRate14d} 件/天</td>
                              <td className="num">
                                {row.daysOfSupply == null ? '—' : `${row.daysOfSupply} 天`}
                              </td>
                              <td className="num">{fmtUsd(row.salesUsd)}</td>
                            </tr>
                          )
                        })}
                        {!filteredAlerts.length && (
                          <tr>
                            <td colSpan={8} className="perf-empty-cell">
                              当前无匹配库存预警（若刚上线，等待巡检自动同步最新 R2 库存快照后即展示）
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {filteredAlerts.length > 20 && (
                    <Pager
                      total={filteredAlerts.length}
                      page={currentPage}
                      size={pageSize}
                      onPage={setPage}
                      onSize={(nextSize) => {
                        setPageSize(nextSize)
                        setPage(1)
                      }}
                    />
                  )}
                </div>
              )}

              {activeTab === 'growth' && (
                <div className="perf-growth-grid">
                  <div className="perf-growth-card">
                    <div className="perf-growth-head">
                      <h3>新品自动追踪（上架 ≤ {Math.max(data.settings.newProductDays, 30)} 天）</h3>
                      <span className="muted">
                        达标线 ≥ {data.settings.newProductDailyTarget} 件/天 · 自动读取 Amazon open-date
                      </span>
                    </div>
                    <div className="table-wrap perf-table">
                      <table aria-label="新品自动追踪表">
                        <thead>
                          <tr>
                            <th>SKU / 品名</th>
                            <th>运营组 · 运营</th>
                            <th>上架日期</th>
                            <th className="num">周期销量</th>
                            <th className="num">日均</th>
                            <th>状态</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pagedNewProducts.map((np) => (
                            <tr key={`${np.shop}-${np.sku}`}>
                              <td>
                                <strong className="perf-code">{np.sku}</strong>
                                <div className="perf-subline">{np.name}</div>
                              </td>
                              <td>
                                {entityLabelMap[np.entity]} · {np.operator}
                              </td>
                              <td>
                                {np.firstListedAt.slice(0, 10)}
                                <div className="perf-subline">第 {np.ageDays} 天</div>
                              </td>
                              <td className="num">{np.units}</td>
                              <td className="num">{np.dailyAvg}</td>
                              <td>
                                <span className={`perf-status-pill ${np.targetMet ? 'ok' : 'amber'}`}>
                                  {np.targetMet ? '已达标' : '培育中'}
                                </span>
                              </td>
                            </tr>
                          ))}
                          {!data.newProducts.length && (
                            <tr>
                              <td colSpan={6} className="perf-empty-cell">
                                暂无近 30 天内新上架 SKU（巡检自动沉淀上架时间后持续追踪）
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    {data.newProducts.length > 20 && (
                      <Pager
                        total={data.newProducts.length}
                        page={currentPage}
                        size={pageSize}
                        onPage={setPage}
                        onSize={(nextSize) => {
                          setPageSize(nextSize)
                          setPage(1)
                        }}
                      />
                    )}
                  </div>

                  <div className="perf-growth-card">
                    <div className="perf-growth-head">
                      <h3>月度业绩复盘（近 6 个月）</h3>
                      <span className="muted">自动聚合自日级 SKU 事实表</span>
                    </div>
                    <div className="table-wrap perf-table">
                      <table aria-label="月度业绩复盘表">
                        <thead>
                          <tr>
                            <th>月份</th>
                            <th className="num">A组</th>
                            <th className="num">B组</th>
                            <th className="num">C组</th>
                            <th className="num">集美</th>
                            <th className="num">合计</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.monthlyReview.map((m) => (
                            <tr key={m.month}>
                              <td>
                                <strong>{m.month}</strong>
                              </td>
                              <td className="num">
                                {fmtUsd(m.aSalesUsd)}
                                <div className="perf-subline">{intFmt.format(m.aUnits)} 件</div>
                              </td>
                              <td className="num">
                                {fmtUsd(m.bSalesUsd)}
                                <div className="perf-subline">{intFmt.format(m.bUnits)} 件</div>
                              </td>
                              <td className="num">
                                {fmtUsd(m.cSalesUsd)}
                                <div className="perf-subline">{intFmt.format(m.cUnits)} 件</div>
                              </td>
                              <td className="num">
                                {fmtUsd(m.jimeiSalesUsd)}
                                <div className="perf-subline">{intFmt.format(m.jimeiUnits)} 件</div>
                              </td>
                              <td className="num">
                                <strong>{fmtUsd(m.totalSalesUsd)}</strong>
                                <div className="perf-subline">{intFmt.format(m.totalUnits)} 件</div>
                              </td>
                            </tr>
                          ))}
                          {!data.monthlyReview.length && (
                            <tr>
                              <td colSpan={6} className="perf-empty-cell">
                                暂无历史月度沉淀数据
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {/* Settings & Weekly Fulfillment Fee Dialog */}
      {settingsOpen && data && (
        <PerformanceSettingsDialog
          admin={admin}
          settings={data.settings}
          weeklyFees={data.weeklyFees}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => {
            void queryClient.invalidateQueries({
              predicate: ({ queryKey }) => String(queryKey[0]).startsWith('/performance/workbench'),
            })
          }}
        />
      )}

      {/* Secondary Drawer/Dialog for Download Center Redirect & Captain BI Reconciliation */}
      {toolsOpen && (
        <Dialog
          title="导出与船长 BI 对账工具"
          className="perf-tools-dialog"
          onClose={() => setToolsOpen(false)}
        >
          <div className="dialog-body stack">
            <p className="muted">
              U2 / U4 原始订单 CSV、FBA 库存报表 CSV 与船长 BI
              报表已统一收口至「下载专区」，业绩工作台保持纯粹；SKU 明细 CSV 可直接在下方「SKU
              明细」标签页内导出。
            </p>
            {edit && (
              <div className="perf-tools-links">
                <PageLink
                  className="btn primary"
                  href="/download-center?tab=reports"
                  onClick={() => setToolsOpen(false)}
                >
                  <Download size={14} aria-hidden="true" /> 前往下载专区（订单 / 库存报表）
                </PageLink>
                <PageLink
                  className="btn secondary"
                  href="/download-center?tab=reports&source=captain"
                  onClick={() => setToolsOpen(false)}
                >
                  <FileSpreadsheet size={14} aria-hidden="true" /> 船长 BI 报表下载
                </PageLink>
              </div>
            )}
            <div className="perf-tools-links">
              {admin && (
                <PageLink
                  className="btn secondary"
                  href="/performance?source=captainbi"
                  onClick={() => setToolsOpen(false)}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" /> 打开船长 BI 对账视图
                </PageLink>
              )}
              <PageLink
                className="btn secondary"
                href="/performance?view=legacy"
                onClick={() => setToolsOpen(false)}
              >
                旧版单日业绩与 SKU 负责人视图
              </PageLink>
              {edit && (
                <PageLink
                  className="btn secondary"
                  href="/product-data"
                  onClick={() => setToolsOpen(false)}
                >
                  前往产品资料管理登记月度成本
                </PageLink>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function PerformanceSettingsDialog({
  admin,
  settings,
  weeklyFees,
  onClose,
  onSaved,
}: {
  admin: boolean
  settings: PerformanceSettings
  weeklyFees: WeeklyFulfillmentFee[]
  onClose: () => void
  onSaved: () => void
}) {
  const [usdToCny, setUsdToCny] = useState(String(settings.usdToCny))
  const [referralPct, setReferralPct] = useState(
    String(Math.round(settings.referralFeeRate * 10000) / 100),
  )
  const [defaultFeeUsd, setDefaultFeeUsd] = useState(String(settings.defaultFulfillmentFeeUsd))
  const [storageUsd, setStorageUsd] = useState(String(settings.storageFeeUsdPerCuft))
  const [newDays, setNewDays] = useState(String(settings.newProductDays))
  const [newTarget, setNewTarget] = useState(String(settings.newProductDailyTarget))
  const [urgentDays, setUrgentDays] = useState(String(settings.urgentDays))
  const [safetyDays, setSafetyDays] = useState(String(settings.safetyDays))
  const [overstockDays, setOverstockDays] = useState(String(settings.overstockDays))
  const [effectiveFrom, setEffectiveFrom] = useState(() => new Date().toISOString().slice(0, 10))
  const [saving, setSaving] = useState(false)
  const [syncingFees, setSyncingFees] = useState(false)
  const [fees, setFees] = useState(weeklyFees)
  const [feeShop, setFeeShop] = useState<'U2' | 'U4'>('U2')
  const [feeSeries, setFeeSeries] = useState(settings.feeMonitorSeries[0]?.code ?? 'shirt')
  const [feeWeek, setFeeWeek] = useState(() => new Date().toISOString().slice(0, 10))
  const [feeUsd, setFeeUsd] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState<Error | null>(null)

  async function saveParams() {
    setSaving(true)
    setErr(null)
    setMsg('')
    try {
      await request('/performance/settings', {
        effectiveFrom,
        usdToCny: Number(usdToCny),
        referralFeeRate: Number(referralPct) / 100,
        defaultFulfillmentFeeUsd: Number(defaultFeeUsd),
        storageFeeUsdPerCuft: Number(storageUsd),
        newProductDays: Number(newDays),
        newProductDailyTarget: Number(newTarget),
        safetyDays: Number(safetyDays),
        urgentDays: Number(urgentDays),
        leadTimeDays: settings.leadTimeDays,
        overstockDays: Number(overstockDays),
        slowSaleAgeDays: settings.slowSaleAgeDays,
        feeMonitorSeries: settings.feeMonitorSeries,
      })
      setMsg('核算参数已保存并立即生效。')
      onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e : new Error('保存核算参数失败。'))
    } finally {
      setSaving(false)
    }
  }

  async function syncWeeklyFees() {
    setSyncingFees(true)
    setErr(null)
    setMsg('')
    try {
      const res = await request<{ synced: WeeklyFulfillmentFee[]; items: WeeklyFulfillmentFee[] }>(
        '/performance/weekly-fees',
        { action: 'sync' },
      )
      setFees(res.items)
      setMsg(`已同步本周均值，更新 ${res.synced.length} 条系列记录。`)
      onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e : new Error('同步周尾程费失败。'))
    } finally {
      setSyncingFees(false)
    }
  }

  async function saveWeeklyFee() {
    if (!feeUsd.trim()) return
    setSaving(true)
    setErr(null)
    setMsg('')
    try {
      const label = settings.feeMonitorSeries.find((s) => s.code === feeSeries)?.label ?? feeSeries
      const saved = await request<WeeklyFulfillmentFee>('/performance/weekly-fees', {
        shop: feeShop,
        seriesCode: feeSeries,
        seriesLabel: label,
        effectiveWeek: feeWeek,
        avgFeeUsd: Number(feeUsd),
      })
      setFees((prev) => [
        saved,
        ...prev.filter(
          (f) =>
            !(
              f.shop === saved.shop &&
              f.seriesCode === saved.seriesCode &&
              f.effectiveWeek === saved.effectiveWeek
            ),
        ),
      ])
      setFeeUsd('')
      setMsg('该周尾程配送费已登记（不覆盖历史周记录）。')
      onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e : new Error('保存周尾程费失败。'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog title="业绩核算参数与按周尾程配送费" className="perf-settings-dialog" onClose={onClose}>
      <div className="dialog-body stack">
        <ErrorBox error={err} />
        {msg && <Notice success>{msg}</Notice>}

        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (admin) void saveParams()
          }}
        >
          <div className="perf-settings-grid">
            <label>
              固定汇率（USD → CNY）
              <input
                type="number"
                step="0.01"
                disabled={!admin || saving}
                value={usdToCny}
                onChange={(e) => setUsdToCny(e.target.value)}
              />
            </label>
            <label>
              平台佣金率（%）
              <input
                type="number"
                step="0.1"
                disabled={!admin || saving}
                value={referralPct}
                onChange={(e) => setReferralPct(e.target.value)}
              />
            </label>
            <label>
              默认尾程配送费（USD）
              <input
                type="number"
                step="0.01"
                disabled={!admin || saving}
                value={defaultFeeUsd}
                onChange={(e) => setDefaultFeeUsd(e.target.value)}
              />
            </label>
            <label>
              月仓储费率（USD/cuft）
              <input
                type="number"
                step="0.01"
                disabled={!admin || saving}
                value={storageUsd}
                onChange={(e) => setStorageUsd(e.target.value)}
              />
            </label>
            <label>
              紧急预警天数
              <input
                type="number"
                disabled={!admin || saving}
                value={urgentDays}
                onChange={(e) => setUrgentDays(e.target.value)}
              />
            </label>
            <label>
              安全库存天数
              <input
                type="number"
                disabled={!admin || saving}
                value={safetyDays}
                onChange={(e) => setSafetyDays(e.target.value)}
              />
            </label>
            <label>
              积压预警天数
              <input
                type="number"
                disabled={!admin || saving}
                value={overstockDays}
                onChange={(e) => setOverstockDays(e.target.value)}
              />
            </label>
            <label>
              新品追踪天数 / 日均目标
              <div className="perf-dual-input">
                <input
                  type="number"
                  aria-label="新品追踪天数"
                  disabled={!admin || saving}
                  value={newDays}
                  onChange={(e) => setNewDays(e.target.value)}
                />
                <input
                  type="number"
                  step="0.1"
                  aria-label="新品日均目标"
                  disabled={!admin || saving}
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                />
              </div>
            </label>
            <label>
              参数生效日期
              <input
                type="date"
                disabled={!admin || saving}
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            </label>
          </div>
          {admin && (
            <div className="actions">
              <button type="submit" className="primary" disabled={saving}>
                {saving ? '保存中…' : '保存新版本参数'}
              </button>
            </div>
          )}
        </form>

        <hr className="perf-divider" />

        <div className="stack">
          <div className="perf-growth-head">
            <h3>系列按周尾程 FBA 配送费（按周切换，历史不覆盖）</h3>
            {admin && (
              <button
                type="button"
                className="secondary"
                disabled={syncingFees}
                onClick={() => void syncWeeklyFees()}
              >
                {syncingFees ? '同步中…' : '从近 7 天监控快照同步本周均值'}
              </button>
            )}
          </div>
          {admin && (
            <div className="perf-weekly-fee-form">
              <select value={feeShop} onChange={(e) => setFeeShop(e.target.value as 'U2' | 'U4')}>
                <option value="U2">U2</option>
                <option value="U4">U4</option>
              </select>
              <select value={feeSeries} onChange={(e) => setFeeSeries(e.target.value)}>
                {settings.feeMonitorSeries.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.label}
                  </option>
                ))}
              </select>
              <input
                type="date"
                aria-label="所属周日期"
                value={feeWeek}
                onChange={(e) => setFeeWeek(e.target.value)}
              />
              <input
                type="number"
                step="0.01"
                placeholder="周均尾程 USD"
                value={feeUsd}
                onChange={(e) => setFeeUsd(e.target.value)}
              />
              <button
                type="button"
                className="secondary"
                disabled={saving || !feeUsd.trim()}
                onClick={() => void saveWeeklyFee()}
              >
                登记该周费用
              </button>
            </div>
          )}
          <div className="table-wrap perf-table">
            <table>
              <thead>
                <tr>
                  <th>生效周</th>
                  <th>店铺</th>
                  <th>系列</th>
                  <th className="num">周均尾程（USD）</th>
                  <th className="num">样本数</th>
                  <th>来源</th>
                </tr>
              </thead>
              <tbody>
                {fees.map((f) => (
                  <tr key={`${f.shop}-${f.seriesCode}-${f.effectiveWeek}`}>
                    <td>
                      {f.weekStart} ~ {f.weekEnd}
                    </td>
                    <td>{f.shop}</td>
                    <td>{f.seriesLabel}</td>
                    <td className="num">
                      <strong>{fmtUsd(f.avgFeeCents / 100)}</strong>
                    </td>
                    <td className="num">{f.sampleCount}</td>
                    <td>{f.source === 'manual' ? '手工登记' : '自动周均'}</td>
                  </tr>
                ))}
                {!fees.length && (
                  <tr>
                    <td colSpan={6} className="perf-empty-cell">
                      暂未生成周尾程费记录，当前回退使用默认尾程费{' '}
                      {fmtUsd(settings.defaultFulfillmentFeeUsd)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
