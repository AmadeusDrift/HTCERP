import type { WorkflowStep } from 'cloudflare:workers'
import { AmazonUS } from '../amazon/adapter'
import { PublicError } from '../contracts/errors'
import {
  drainGroupNotifications,
  enqueueDelivery,
  wecomTextBytes,
} from '../group-notifications/delivery'
import { serviceGroup } from '../group-notifications/model'
import { type SourceIdentity, sourceConnection } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import { renderGroupAFbaReportPngs } from './a-fba-fees-image'
import { type FeeRow, feeDay, orderEvidence } from './c-shirt-fees'

const dayMs = 86400000
const reportPrefix = 'reports/a-team-fba/v1/'
const usd = (cents: number) => '$' + (cents / 100).toFixed(2)
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const encoder = new TextEncoder()
const timeLabel = (iso: string) => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(11, 16)
const beijingDateTime = (iso: string) =>
  new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')

export const groupAFbaWorkflowPrefix = 'group-a-fba-fees-'
export type GroupAFbaSlot = 'morning' | 'afternoon'
export type GroupAFbaMode = 'auto' | 'send' | 'preview'

const groupAFbaSlotWindows: readonly {
  slot: GroupAFbaSlot
  warmStart: number
  sendStart: number
  sendEnd: number
}[] = [
  // Beijing 07:30 warm-up -> 08:00..08:50 push
  { slot: 'morning', warmStart: 7 * 60 + 30, sendStart: 8 * 60, sendEnd: 8 * 60 + 50 },
  // Beijing 15:40 warm-up -> 16:10..17:00 push
  { slot: 'afternoon', warmStart: 15 * 60 + 40, sendStart: 16 * 60 + 10, sendEnd: 17 * 60 },
]

export function groupAFbaScheduleSlot(tick: number) {
  const minute = (Math.floor(tick / 60000) + 480) % 1440
  for (const win of groupAFbaSlotWindows) {
    if (minute >= win.warmStart && minute <= win.sendEnd) {
      return {
        slot: win.slot,
        inSendWindow: minute >= win.sendStart && minute <= win.sendEnd,
      }
    }
  }
  return null
}

export interface GroupAFbaSeries {
  prefix: string
  label: string
}

export const groupAFbaSeries: readonly GroupAFbaSeries[] = [
  { prefix: 'HUVT-ZT', label: '抱枕套' },
  { prefix: 'HUVT-CSJ4060', label: '擦手巾4060' },
  { prefix: 'HUVT-MBGJ-FX18', label: '方形木板门牌' },
  { prefix: 'HUVT-MBGJ-1520', label: '木板门牌1520' },
  { prefix: 'HUVT.DD-3860', label: '硅藻泥地垫' },
  { prefix: 'HUVT-CWD-4030', label: '硅藻泥宠物垫' },
  { prefix: 'HUVT-LSD-5030', label: '沥水垫' },
  { prefix: 'HUVT-SBD-2025H', label: '鼠标垫2025横' },
  { prefix: 'HUVT-SBD-2025S', label: '鼠标垫2025竖' },
  { prefix: 'HUVT-SBD-20Y', label: '圆形鼠标垫20' },
  { prefix: 'HUNI-GT70100', label: '挂毯70*100' },
  { prefix: 'HUNI-TLB7575', label: '塔罗布7575' },
  { prefix: 'HUNI-ZB90140', label: '桌布90140' },
  { prefix: 'HUNI-ZBY150', label: '圆形桌布150' },
  { prefix: 'HUNI-FLPH2030', label: '1铝皮2030' },
  { prefix: 'HUNI-MT150100', label: '法兰绒毯150*100' },
  { prefix: 'HUNI-ML90180', label: '门帘90180' },
  { prefix: 'HUNI-MT10070', label: '法兰绒毯100*70' },
  { prefix: 'HUWE-ZQ33183', label: '桌旗33183' },
] as const

const seriesMatchers = [...groupAFbaSeries].sort((a, b) => b.prefix.length - a.prefix.length)

export function matchGroupAFbaSeries(sku: string): GroupAFbaSeries | null {
  const upper = sku.trim().toUpperCase()
  if (!upper || /J1T/i.test(upper)) return null
  for (const item of seriesMatchers) {
    if (upper === item.prefix) return item
    if (!upper.startsWith(item.prefix)) continue
    const next = upper[item.prefix.length]
    if (next === '-' || next === '.' || next === '_') return item
    // Allow alphabetic variant suffixes after numeric prefixes (e.g. 1520H, 1520S, 90180SD),
    // while blocking numeric extensions like CSJ4060 -> CSJ40600.
    if (/\d$/.test(item.prefix) && /[A-Z]/.test(next)) return item
  }
  return null
}

export interface GroupAFbaHighItem {
  prefix: string
  label: string
  sku: string
  asin: string | null
  price: number | null
  cents: number
  typical: number
  diff: number
}

export interface GroupAFbaChangeItem {
  prefix: string
  label: string
  sku: string
  asin: string | null
  price: number | null
  oldPrice: number | null
  oldCents: number
  cents: number
  diff: number
  priorDay: string
}

export interface GroupAFbaSeriesSummary {
  prefix: string
  label: string
  shippedCount: number
  quotedCount: number
  pendingCount: number
  dominantCents: number | null
  dominantCount: number
  avgCents: number | null
  minCents: number | null
  maxCents: number | null
  bandCount: number
  highCount: number
  riseCount: number
  dropCount: number
  status: 'alert' | 'normal' | 'no_orders' | 'no_quotes'
}

export interface GroupAFbaSnapshot {
  day: string
  scope: string
  observed: string
  coverageFrom: string | null
  throughAt: string | null
  pendingTotal: number
  comparableCount: number
  hasHistoryBaseline: boolean
  rows: FeeRow[]
  series: GroupAFbaSeriesSummary[]
  highs: GroupAFbaHighItem[]
  changes: GroupAFbaChangeItem[]
  summaryText: string
  imageKeys: string[]
}

export interface GroupAFbaRunRow {
  id: string
  report_date: string
  status: 'running' | 'ready' | 'failed'
  snapshot_key: string | null
  summary_text: string | null
  image_keys_json: string | null
  error: string | null
  updated_at: string
}

export const groupAFbaSnapshotKey = (day: string, slot?: GroupAFbaSlot) =>
  slot ? `${reportPrefix}${day}/${slot}/snapshot.json` : `${reportPrefix}${day}/snapshot.json`
export const groupAFbaImageKey = (day: string, token: string, name: string) =>
  `${reportPrefix}${day}/${token}/${name}.png`

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
}

async function queryWithRetry<T>(run: () => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      const status = (error as { status?: number }).status
      if (attempt >= 2 || !(status === 429 || (status !== undefined && status >= 500))) throw error
      await pause(4000 * 2 ** attempt)
    }
  }
}

export function summarizeGroupAFbaFees(input: {
  day: string
  scope: string
  observed: string
  coverageFrom: string | null
  throughAt: string | null
  rows: FeeRow[]
  pendingByPrefix?: Readonly<Record<string, number>>
  history?: readonly GroupAFbaSnapshot[]
}): Omit<GroupAFbaSnapshot, 'imageKeys'> {
  const priorSnapshots = [...(input.history ?? [])]
    .filter((snap) => snap.scope === input.scope && snap.day < input.day)
    .sort((a, b) => b.day.localeCompare(a.day))

  const hasHistoryBaseline = priorSnapshots.some((snap) => snap.rows.some((r) => r.cents !== null))
  const rowsByPrefix = new Map<string, FeeRow[]>(groupAFbaSeries.map((s) => [s.prefix, []]))
  for (const row of input.rows) {
    const matched = matchGroupAFbaSeries(row.sku)
    if (matched) rowsByPrefix.get(matched.prefix)?.push(row)
  }

  const series: GroupAFbaSeriesSummary[] = []
  const highs: GroupAFbaHighItem[] = []
  const changes: GroupAFbaChangeItem[] = []
  let comparableCount = 0
  let pendingTotal = 0

  for (const item of groupAFbaSeries) {
    const seriesRows = rowsByPrefix.get(item.prefix) ?? []
    const valid = seriesRows.filter((r): r is FeeRow & { cents: number } => r.cents !== null)
    const pendingCount = input.pendingByPrefix?.[item.prefix] ?? 0
    pendingTotal += pendingCount

    const bands = new Map<number, number>()
    let totalCents = 0
    let minCents: number | null = null
    let maxCents: number | null = null
    for (const row of valid) {
      bands.set(row.cents, (bands.get(row.cents) ?? 0) + 1)
      totalCents += row.cents
      minCents = minCents === null ? row.cents : Math.min(minCents, row.cents)
      maxCents = maxCents === null ? row.cents : Math.max(maxCents, row.cents)
    }

    let dominantCents: number | null = null
    let dominantCount = 0
    for (const [cents, count] of bands) {
      if (
        count > dominantCount ||
        (count === dominantCount && (dominantCents === null || cents < dominantCents))
      ) {
        dominantCents = cents
        dominantCount = count
      }
    }

    const seriesHighs: GroupAFbaHighItem[] = []
    for (const row of valid) {
      const peers = valid.filter((p) => p.sku !== row.sku)
      if (peers.length < 2) continue
      if (valid.filter((p) => p.cents >= row.cents).length >= valid.length * 0.2) continue
      const typical = median(peers.map((p) => p.cents))
      const diff = row.cents - typical
      if (diff >= 50 && diff >= typical * 0.25) {
        seriesHighs.push({
          prefix: item.prefix,
          label: item.label,
          sku: row.sku,
          asin: row.asin,
          price: row.price,
          cents: row.cents,
          typical,
          diff,
        })
      }
    }
    highs.push(...seriesHighs)

    let riseCount = 0
    let dropCount = 0
    for (const row of valid) {
      for (const snap of priorSnapshots) {
        const old = snap.rows.find(
          (r) => r.sku === row.sku && r.cents !== null && r.asin === row.asin && r.asin !== null,
        )
        if (!old || old.cents === null) continue
        comparableCount++
        const diff = row.cents - old.cents
        if (Math.abs(diff) >= 30 && (Math.abs(diff) >= old.cents * 0.15 || Math.abs(diff) >= 100)) {
          if (diff > 0) riseCount++
          else dropCount++
          changes.push({
            prefix: item.prefix,
            label: item.label,
            sku: row.sku,
            asin: row.asin,
            price: row.price,
            oldPrice: old.price,
            oldCents: old.cents,
            cents: row.cents,
            diff,
            priorDay: snap.day,
          })
        }
        break
      }
    }

    const status: GroupAFbaSeriesSummary['status'] = !seriesRows.length
      ? 'no_orders'
      : !valid.length
        ? 'no_quotes'
        : seriesHighs.length > 0 || riseCount > 0 || dropCount > 0
          ? 'alert'
          : 'normal'

    series.push({
      prefix: item.prefix,
      label: item.label,
      shippedCount: seriesRows.length,
      quotedCount: valid.length,
      pendingCount,
      dominantCents,
      dominantCount,
      avgCents: valid.length ? Math.round(totalCents / valid.length) : null,
      minCents,
      maxCents,
      bandCount: bands.size,
      highCount: seriesHighs.length,
      riseCount,
      dropCount,
      status,
    })
  }

  highs.sort((a, b) => b.diff - a.diff || a.sku.localeCompare(b.sku))
  changes.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || a.sku.localeCompare(b.sku))

  const draft = {
    day: input.day,
    scope: input.scope,
    observed: input.observed,
    coverageFrom: input.coverageFrom,
    throughAt: input.throughAt,
    pendingTotal,
    comparableCount,
    hasHistoryBaseline,
    rows: input.rows,
    series,
    highs,
    changes,
  }
  return {
    ...draft,
    summaryText: formatGroupAFbaSummaryText(draft, false),
  }
}

export function formatGroupAFbaSummaryText(
  report: Omit<GroupAFbaSnapshot, 'summaryText' | 'imageKeys'>,
  trial = false,
): string {
  const prefix = trial ? '【测试】' : ''
  const totalShipped = report.series.reduce((sum, s) => sum + s.shippedCount, 0)
  const totalQuoted = report.series.reduce((sum, s) => sum + s.quotedCount, 0)
  const alertSeriesCount = report.series.filter((s) => s.status === 'alert').length
  const totalAlerts = report.highs.length + report.changes.length

  const headerLines = [
    `${prefix}【A组 FBA 配送费异常日报】${report.day} ${timeLabel(report.observed)}（北京时间）`,
    `监测 ${report.series.length} 个系列｜已发货应查 ${totalShipped} 个 SKU（有效报价 ${totalQuoted}，待核实 ${report.pendingTotal}）`,
  ]

  const footerParts: string[] = []
  if (report.coverageFrom && report.throughAt && Number.isFinite(Date.parse(report.throughAt))) {
    footerParts.push(
      `订单覆盖自 ${report.coverageFrom.slice(0, 10)}，同步截至 ${beijingDateTime(report.throughAt)}（北京时间）。`,
    )
  }
  if (totalAlerts > 0) {
    footerParts.push('详见下方《19 系列总览》与《异常明细》图片。')
  } else if (totalShipped > 0 && totalQuoted > 0) {
    footerParts.push('详见下方《19 系列总览》图片。')
  }
  const footer = footerParts.join('\n')

  if (totalShipped === 0) {
    return [
      ...headerLines,
      '',
      '已同步订单中暂无符合条件的已发货 SKU。',
      ...(footer ? ['', footer] : []),
    ].join('\n')
  }
  if (totalQuoted === 0) {
    return [
      ...headerLines,
      '',
      '本次未取得有效配送费报价，暂无法判断异常。',
      ...(footer ? ['', footer] : []),
    ].join('\n')
  }
  if (totalAlerts === 0) {
    const baselineNote = report.hasHistoryBaseline
      ? `历史对比 ${report.comparableCount} 个 SKU，无异常涨跌。`
      : '首次建立基线，后续将自动对比近 7 天运费涨跌。'
    return [
      ...headerLines,
      '',
      `全部 ${report.series.length} 个系列今日均无费用偏高或运费涨跌。`,
      baselineNote,
      ...(footer ? ['', footer] : []),
    ].join('\n')
  }

  const alertLead = `发现 ${alertSeriesCount} 个系列共 ${totalAlerts} 项异常：费用偏高 ${report.highs.length} 款，运费涨跌 ${report.changes.length} 款。`
  const itemLines = [
    ...report.highs.map(
      (item) =>
        `• [偏高] ${item.sku}（${item.label}）${usd(item.cents)}，参考 ${usd(item.typical)}（+${usd(item.diff)}）`,
    ),
    ...report.changes.map(
      (item) =>
        `• [${item.diff > 0 ? '涨价' : '降价'}] ${item.sku}（${item.label}）${usd(item.oldCents)}→${usd(item.cents)}（${item.diff > 0 ? '涨' : '跌'}${usd(Math.abs(item.diff))}，对比 ${item.priorDay.slice(5)}${item.oldPrice !== item.price ? '，售价变动' : ''}）`,
    ),
  ]

  const intro = [...headerLines, alertLead].join('\n')
  const listTitle = '优先核查 SKU（可直接复制）：'
  const picked: string[] = []
  for (let i = 0; i < itemLines.length; i++) {
    const remaining = itemLines.length - (i + 1)
    const overflowNote = remaining > 0 ? `\n…另有 ${remaining} 项异常，详见下方异常明细图。` : ''
    const listBlock = [listTitle, ...picked, itemLines[i]].join('\n') + overflowNote
    const candidate = [intro, listBlock, footer].filter(Boolean).join('\n\n')
    if (encoder.encode(candidate).length > wecomTextBytes) {
      const skipped = itemLines.length - picked.length
      const fallbackNote = skipped > 0 ? `…另有 ${skipped} 项异常，详见下方异常明细图。` : ''
      const fallbackBlock = [listTitle, ...picked, fallbackNote].filter(Boolean).join('\n')
      return [intro, fallbackBlock, footer].filter(Boolean).join('\n\n')
    }
    picked.push(itemLines[i])
  }

  return [intro, [listTitle, ...picked].join('\n'), footer].filter(Boolean).join('\n\n')
}

async function loadSnapshot(
  bucket: R2Bucket,
  day: string,
  slot?: GroupAFbaSlot,
): Promise<GroupAFbaSnapshot | null> {
  if (slot) {
    return (await bucket.get(groupAFbaSnapshotKey(day, slot)))?.json<GroupAFbaSnapshot>() ?? null
  }
  for (const key of [
    groupAFbaSnapshotKey(day, 'afternoon'),
    groupAFbaSnapshotKey(day, 'morning'),
    groupAFbaSnapshotKey(day),
  ]) {
    const snap = (await bucket.get(key))?.json<GroupAFbaSnapshot>() ?? null
    if (snap) return snap
  }
  return null
}

async function collectGroupAFbaCandidates(env: OpsBindings) {
  const direct = await sourceConnection(env).catch(() => null)
  if (!direct) throw new PublicError('NOT_CONFIGURED', '请先保存美国站店铺和 Amazon 连接。', 409)
  const { identity } = direct
  const state = await env.DB.prepare(
    'SELECT coverage_from,through_at FROM performance_sync_state WHERE seller=? AND connection_revision=?',
  )
    .bind(identity.seller, identity.revision)
    .first<{ coverage_from: string; through_at: string }>()
  if (!state?.coverage_from || !state.through_at || !Number.isFinite(Date.parse(state.through_at))) {
    throw new PublicError('DATA_INCOMPLETE', '订单缓存尚未覆盖所需数据，请稍后重试。', 503)
  }

  const facts = await env.DB.prepare(`SELECT sku,status,cancelled,quantity,
    json_extract(raw_json,'$.fulfillment.fulfilledBy') carrier,
    json_extract(raw_json,'$.orderItems[0].fulfillment.quantityFulfilled') fulfilled
    FROM performance_order_lines WHERE seller=? AND connection_revision=?
    AND (sku GLOB 'HUVT*' OR sku GLOB 'HUNI*' OR sku GLOB 'HUWE*'
      OR sku GLOB 'huvt*' OR sku GLOB 'huni*' OR sku GLOB 'huwe*')
    GROUP BY sku,status,cancelled,quantity,carrier,fulfilled`)
    .bind(identity.seller, identity.revision)
    .all<{
      sku: string
      status: string | null
      cancelled: number
      quantity: number
      carrier: string | null
      fulfilled: number | null
    }>()

  const eligibility = new Map<string, { level: number; prefix: string }>()
  for (const fact of facts.results) {
    const matched = matchGroupAFbaSeries(fact.sku)
    if (!matched) continue
    const level = orderEvidence(fact.status, fact.cancelled, fact.carrier, fact.fulfilled, fact.quantity)
    const prev = eligibility.get(fact.sku)
    if (!prev || level > prev.level) {
      eligibility.set(fact.sku, { level, prefix: matched.prefix })
    }
  }

  const skus: string[] = []
  const pendingByPrefix: Record<string, number> = {}
  for (const [sku, info] of eligibility) {
    if (info.level === 2) skus.push(sku)
    else if (info.level === 1) pendingByPrefix[info.prefix] = (pendingByPrefix[info.prefix] ?? 0) + 1
  }
  skus.sort()

  return {
    identity,
    scope: `${identity.seller}/${identity.revision}`,
    coverageFrom: state.coverage_from,
    throughAt: state.through_at,
    skus,
    pendingByPrefix,
  }
}

async function fetchFeeChunk(
  env: OpsBindings,
  identity: SourceIdentity,
  skus: readonly string[],
): Promise<FeeRow[]> {
  const direct = await sourceConnection(env, identity)
  const amazon = new AmazonUS(direct.credentials)
  const rows: FeeRow[] = []
  for (let i = 0; i < skus.length; i += 20) {
    if (i > 0) await pause(3200)
    const batch = skus.slice(i, i + 20)
    let stage = 'LISTINGS'
    try {
      const listings = await queryWithRetry(() => amazon.haulPricesForFees(identity.seller, [...batch]))
      const quotes = new Map(listings.map((item) => [item.sku, item]))
      const priced = listings.filter(
        (q): q is typeof q & { price: number } => batch.includes(q.sku) && q.price !== null,
      )
      stage = 'FEES'
      const estimates = priced.length ? await queryWithRetry(() => amazon.fbaFeesForSkus(priced)) : []
      const fees = new Map(estimates.map((f) => [f.sku, f]))
      for (const sku of batch) {
        const quote = quotes.get(sku)
        const fee = fees.get(sku)
        rows.push({
          sku,
          asin: quote?.asin ?? null,
          price: quote?.price ?? null,
          cents: fee?.cents ?? null,
          at: fee?.at ?? null,
          error: fee?.error ?? (fee ? null : 'NO_HAUL_PRICE'),
        })
      }
    } catch (error) {
      const status = (error as { status?: number }).status
      if (!status) throw error
      rows.push(
        ...batch.map((sku) => ({
          sku,
          asin: null,
          price: null,
          cents: null,
          at: null,
          error: stage + '_HTTP_' + status,
        })),
      )
    }
  }
  return rows
}

async function enqueueGroupAFbaDelivery(
  env: OpsBindings,
  day: string,
  slot: GroupAFbaSlot,
  snap: GroupAFbaSnapshot,
) {
  const group = await serviceGroup(env.DB, 'fba-fees-a')
  if (!group?.enabled) return false
  const deliveryId = `fba-fees-a/${day}/${slot}`
  const existing = await env.DB.prepare('SELECT 1 FROM notification_deliveries WHERE id=?')
    .bind(deliveryId)
    .first()
  if (existing) return false

  const imageRefs = snap.imageKeys.map((key) => `r2:${key}`)
  await enqueueDelivery(env.DB, {
    id: deliveryId,
    service: 'fba-fees-a',
    groupId: group.id,
    accountId: null,
    phase: 'text',
    content: snap.summaryText,
    image: imageRefs.length ? JSON.stringify(imageRefs) : null,
  }).run()
  await drainGroupNotifications(env, 'fba-fees-a')
  return true
}

export async function groupAFbaWorkflow(
  env: OpsBindings,
  step: WorkflowStep,
  runId: string,
  day: string,
  mode: GroupAFbaMode,
  slot: GroupAFbaSlot = 'morning',
) {
  const db = env.DB
  const persistSlot = mode === 'auto' || mode === 'send'
  try {
    await step.do('start-group-a-fba', async () => {
      await db
        .prepare(`INSERT INTO group_a_fba_fee_runs(id,report_date,status,updated_at) VALUES(?,?,'running',?)
          ON CONFLICT(id) DO NOTHING`)
        .bind(runId, day, new Date().toISOString())
        .run()
    })

    const candidates = await step.do('load-group-a-fba-candidates', () =>
      collectGroupAFbaCandidates(env),
    )

    const rows: FeeRow[] = []
    const chunkSize = 100
    for (let offset = 0; offset < candidates.skus.length; offset += chunkSize) {
      const slice = candidates.skus.slice(offset, offset + chunkSize)
      const chunkRows = await step.do(
        `fetch-group-a-fba-fees-${offset}`,
        { retries: { limit: 2, delay: '15 seconds' } },
        () => fetchFeeChunk(env, candidates.identity, slice),
      )
      rows.push(...chunkRows)
    }

    const snap = await step.do('finalize-group-a-fba-report', async () => {
      const todayMs = Date.parse(day + 'T00:00:00Z')
      const history = (
        await Promise.all(
          Array.from({ length: 7 }, (_, i) =>
            loadSnapshot(env.ARCHIVE, new Date(todayMs - (i + 1) * dayMs).toISOString().slice(0, 10)),
          ),
        )
      ).filter((item): item is GroupAFbaSnapshot => item !== null)

      const observed = new Date().toISOString()
      const summarized = summarizeGroupAFbaFees({
        day,
        scope: candidates.scope,
        observed,
        coverageFrom: candidates.coverageFrom,
        throughAt: candidates.throughAt,
        rows,
        pendingByPrefix: candidates.pendingByPrefix,
        history,
      })

      if (summarized.rows.length > 0 && !summarized.rows.some((r) => r.cents !== null)) {
        throw new PublicError(
          'FEE_NO_VALID_QUOTES',
          '未能取得任何有效 FBA 配送费报价，请检查 Amazon 连接。',
          503,
        )
      }

      const token = crypto.randomUUID()
      const rendered = await renderGroupAFbaReportPngs(summarized)
      const imageKeys: string[] = []
      for (const image of rendered) {
        const key = groupAFbaImageKey(day, token, image.name)
        await env.ARCHIVE.put(key, image.png, {
          httpMetadata: { contentType: 'image/png' },
        })
        imageKeys.push(key)
      }

      const snapshot: GroupAFbaSnapshot = {
        ...summarized,
        imageKeys,
      }
      const key = groupAFbaSnapshotKey(day, slot)
      if (persistSlot) {
        await env.ARCHIVE.put(key, JSON.stringify(snapshot), {
          onlyIf: { etagDoesNotMatch: '*' },
          httpMetadata: { contentType: 'application/json' },
        })
      } else {
        await env.ARCHIVE.put(`${reportPrefix}${day}/preview-${token}.json`, JSON.stringify(snapshot), {
          httpMetadata: { contentType: 'application/json' },
        })
      }

      const persistedKey = persistSlot ? key : `${reportPrefix}${day}/preview-${token}.json`
      await db
        .prepare(
          `UPDATE group_a_fba_fee_runs
           SET status='ready',snapshot_key=?,summary_text=?,image_keys_json=?,error=NULL,updated_at=?
           WHERE id=?`,
        )
        .bind(
          persistedKey,
          snapshot.summaryText,
          JSON.stringify(imageKeys),
          new Date().toISOString(),
          runId,
        )
        .run()

      return snapshot
    })

    if (mode === 'send') {
      await step.do('send-group-a-fba-now', async () => {
        await enqueueGroupAFbaDelivery(env, day, slot, snap)
      })
    } else if (mode === 'auto') {
      await step.do('maybe-send-group-a-fba', async () => {
        const current = groupAFbaScheduleSlot(Date.now())
        if (current?.slot === slot && current.inSendWindow) {
          await enqueueGroupAFbaDelivery(env, day, slot, snap)
        }
      })
    }

    return {
      day,
      slot,
      skus: snap.rows.length,
      highs: snap.highs.length,
      changes: snap.changes.length,
      images: snap.imageKeys.length,
    }
  } catch (error) {
    await step.do('record-group-a-fba-failure', async () => {
      const message =
        error instanceof PublicError
          ? error.message
          : 'FBA 配送费抓取失败，请检查 Amazon 连接或稍后重试。'
      await db
        .prepare(`UPDATE group_a_fba_fee_runs SET status='failed',error=?,updated_at=? WHERE id=?`)
        .bind(message, new Date().toISOString(), runId)
        .run()
    })
    throw error
  }
}

export async function scheduleGroupAFbaFees(env: OpsBindings, tick: number) {
  const group = await serviceGroup(env.DB, 'fba-fees-a')
  if (!group?.enabled) return

  const window = groupAFbaScheduleSlot(tick)
  if (!window) return

  const day = feeDay(tick)
  const deliveryId = `fba-fees-a/${day}/${window.slot}`
  if (window.inSendWindow) {
    const alreadyDelivered = await env.DB.prepare('SELECT 1 FROM notification_deliveries WHERE id=?')
      .bind(deliveryId)
      .first()
    if (alreadyDelivered) return
  }

  const existingSnap = await loadSnapshot(env.ARCHIVE, day, window.slot)
  if (existingSnap) {
    if (window.inSendWindow) {
      await enqueueGroupAFbaDelivery(env, day, window.slot, existingSnap)
    }
    return
  }

  const runId = `${groupAFbaWorkflowPrefix}auto-${day}-${window.slot}`
  try {
    await env.RUNNER.create({ id: runId, params: { runId } })
  } catch (error) {
    const existing = await env.RUNNER.get(runId)
      .then((instance) => instance.status())
      .catch(() => null)
    if (!existing) throw error
  }
}
