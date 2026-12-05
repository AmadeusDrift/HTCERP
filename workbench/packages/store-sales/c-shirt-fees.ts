import type { WorkflowStep } from 'cloudflare:workers'
import { z } from 'zod'
import { AmazonUS } from '../amazon/adapter'
import { sourceConnection } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import { remotePerformanceIdentity, remotePerformanceState } from '../remote-amazon/performance'
import { remoteWorkflowRead } from '../remote-amazon/read-workflow'
import { matchSkuTeam, salesSkuTeamPrefixes } from './team-rules'

const dayMs = 86400000
type Product = 'shirt' | 'frame'
const policies = {
  shirt: {
    label: 'T恤',
    prefix: 'reports/c-team-shirt-fba/shipped-v2/',
    globs: ['HUC.TX-BLACK-*', 'HUBTX-BLACK-*'],
  },
  frame: {
    label: '三联帆布内框画 1624',
    prefix: 'reports/c-team-frame-fba/shipped-v1/',
    globs: ['HUC.SLNKH-1624-*', 'HUC.SLNKFBH-1624-*'],
  },
} as const
const usd = (cents: number) => '$' + (cents / 100).toFixed(2)
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
export const feeDay = (time: number) => new Date(time + 8 * 3600000).toISOString().slice(0, 10)
export const snapshotKey = (day: string, product: Product = 'shirt') =>
  policies[product].prefix + day + '/snapshot.json'
export const remoteFeeSnapshotKey = (day: string, product: Product) =>
  'remote-amazon/U4/' + snapshotKey(day, product)
type RemoteFees = { step: WorkflowStep; seller: string }
const timeLabel = (iso: string) => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(11, 16)
type Env = OpsBindings & { C_TEAM_TSHIRT_FEE_WEBHOOK?: string }
export type FeeRow = {
  sku: string
  asin: string | null
  price: number | null
  cents: number | null
  at: string | null
  error: string | null
}
export type Snapshot = {
  day: string
  scope: string
  observed: string
  rows: FeeRow[]
  follow: string[]
  text: string
}
const family = (sku: string) => (sku.startsWith('HUBTX-BLACK-') ? 'HUBTX' : 'HUC.TX')
const size = (sku: string) => sku.slice(sku.lastIndexOf('-') + 1)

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

export function orderEvidence(
  status: string | null,
  cancelled: number,
  carrier: string | null,
  fulfilled: number | null,
  quantity: number,
) {
  if (cancelled || carrier !== 'AMAZON' || quantity <= 0 || status === 'CANCELLED') return 0
  if ((fulfilled !== null && fulfilled > 0) || (fulfilled === null && status === 'SHIPPED')) return 2
  return 1
}

export async function readShirtFees(
  env: Env,
  day: string,
  history: Snapshot[] = [],
  product: Product = 'shirt',
  remote?: RemoteFees,
) {
  const direct = remote ? null : await sourceConnection(env)
  const identity = direct?.identity ?? (await remotePerformanceIdentity(env.DB))
  if (!identity || (remote && remote.seller !== identity.seller))
    throw new Error('SOURCE_CONNECTION_CHANGED')
  const scope = identity.seller + '/' + identity.revision
  const previous = history
    .filter((h) => h.scope === scope && h.day < day)
    .sort((a, b) => b.day.localeCompare(a.day))
  const teams = await salesSkuTeamPrefixes(env.DB, identity.seller)
  const state = remote
    ? await remotePerformanceState(env.DB, identity.seller)
    : await env.DB.prepare(
        'SELECT coverage_from,through_at FROM performance_sync_state WHERE seller=? AND connection_revision=?',
      )
        .bind(identity.seller, identity.revision)
        .first<{ coverage_from: string; through_at: string }>()
  if (!state?.coverage_from || !state.through_at || !Number.isFinite(Date.parse(state.through_at)))
    throw new Error('ORDER_COVERAGE_MISSING')
  const facts = await env.DB.prepare(`SELECT sku,status,cancelled,quantity,
    json_extract(raw_json,'$.fulfillment.fulfilledBy') carrier,
    json_extract(raw_json,'$.orderItems[0].fulfillment.quantityFulfilled') fulfilled
    FROM performance_order_lines WHERE seller=? AND connection_revision=?
    AND (sku GLOB ? OR sku GLOB ?)
    GROUP BY sku,status,cancelled,quantity,carrier,fulfilled`)
    .bind(identity.seller, identity.revision, ...policies[product].globs)
    .all<{
      sku: string
      status: string | null
      cancelled: number
      quantity: number
      carrier: string | null
      fulfilled: number | null
    }>()
  const eligibility = new Map<string, number>()
  for (const f of facts.results) {
    if (/J1T/i.test(f.sku) || matchSkuTeam(f.sku, teams) !== 'c') continue
    eligibility.set(
      f.sku,
      Math.max(
        eligibility.get(f.sku) ?? 0,
        orderEvidence(f.status, f.cancelled, f.carrier, f.fulfilled, f.quantity),
      ),
    )
  }
  const skus = [...eligibility]
    .filter(([, v]) => v === 2)
    .map(([sku]) => sku)
    .sort()
  const pending = [...eligibility.values()].filter((v) => v === 1).length
  const amazon = direct ? new AmazonUS(direct.credentials) : null
  const rows: FeeRow[] = []
  for (let i = 0; i < skus.length; i += 20) {
    if (i && amazon) await pause(3200)
    const batch = skus.slice(i, i + 20)
    let stage = 'LISTINGS'
    try {
      const listings = remote
        ? z
            .array(
              z.object({ sku: z.string(), asin: z.string().nullable(), price: z.number().nullable() }),
            )
            .parse(
              await remoteWorkflowRead(env.DB, remote.step, 'u4-fee-prices-' + i, remote.seller, {
                kind: 'fee-prices',
                skus: batch,
              }),
            )
        : await queryWithRetry(() => amazon!.haulPricesForFees(identity.seller, batch))
      const quotes = new Map(listings.map((item) => [item.sku, item]))
      const priced = listings.filter(
        (q): q is typeof q & { price: number } => batch.includes(q.sku) && q.price !== null,
      )
      stage = 'FEES'
      const estimates = !priced.length
        ? []
        : remote
          ? z
              .array(
                z.object({
                  sku: z.string(),
                  cents: z.number().nullable(),
                  at: z.string().nullable(),
                  error: z.string().nullable(),
                }),
              )
              .parse(
                await remoteWorkflowRead(env.DB, remote.step, 'u4-fees-' + i, remote.seller, {
                  kind: 'fees',
                  items: priced.map(({ sku, price }) => ({ sku, price })),
                }),
              )
          : await queryWithRetry(() => amazon!.fbaFeesForSkus(priced))
      const fees = new Map(estimates.map((f) => [f.sku, f]))
      for (const sku of batch) {
        const q = quotes.get(sku),
          f = fees.get(sku)
        rows.push({
          sku,
          asin: q?.asin ?? null,
          price: q?.price ?? null,
          cents: f?.cents ?? null,
          at: f?.at ?? null,
          error: f?.error ?? (f ? null : 'NO_HAUL_PRICE'),
        })
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'WorkflowInternalError') throw error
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
  const observed = new Date().toISOString()
  const summary = summarizeFees(day, observed, rows, previous, product)
  return {
    day,
    scope,
    observed,
    rows,
    ...summary,
    text:
      summary.text +
      '\n\n待核实 ' +
      pending +
      ' 个 SKU。订单覆盖自 ' +
      state.coverage_from.slice(0, 10) +
      '，同步截至 ' +
      new Date(Date.parse(state.through_at) + 28800000).toISOString().slice(0, 16).replace('T', ' ') +
      '（北京时间）。',
  }
}

export function summarizeFees(
  day: string,
  observed: string,
  rows: FeeRow[],
  history: Snapshot[],
  product: Product = 'shirt',
) {
  const valid = rows.filter((r): r is FeeRow & { cents: number } => r.cents !== null)
  const peerLabel = product === 'frame' ? '同规格' : '同尺码'
  const median = (list: number[]) => {
    const a = [...list].sort((x, y) => x - y),
      m = Math.floor(a.length / 2)
    return (a[m] + a[Math.floor((a.length - 1) / 2)]) / 2
  }
  const highs = valid
    .flatMap((row) => {
      const peers = valid.filter(
        (p) =>
          p.sku !== row.sku &&
          (product === 'frame' || (family(p.sku) === family(row.sku) && size(p.sku) === size(row.sku))),
      )
      if (peers.length < 2) return []
      if (product === 'frame' && valid.filter((p) => p.cents >= row.cents).length >= valid.length * 0.2)
        return []
      const typical = median(peers.map((p) => p.cents)),
        diff = row.cents - typical
      return diff >= 50 && diff >= typical * 0.25 ? [{ row, typical, diff }] : []
    })
    .sort((a, b) => b.diff - a.diff || a.row.sku.localeCompare(b.row.sku))
  let comparisons = 0
  const changes = valid
    .flatMap((row) => {
      for (const snap of history) {
        const old = snap.rows.find(
          (r) => r.sku === row.sku && r.cents !== null && r.asin === row.asin && r.asin !== null,
        )
        if (!old || old.cents === null) continue
        comparisons++
        const diff = row.cents - old.cents
        return Math.abs(diff) >= 30 && (Math.abs(diff) >= old.cents * 0.15 || Math.abs(diff) >= 100)
          ? [{ row, old: old.cents, oldPrice: old.price, day: snap.day, diff }]
          : []
      }
      return []
    })
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || a.row.sku.localeCompare(b.row.sku))
  const summary = [
    `C组 ${policies[product].label}｜FBA 配送费异常日报\n${day} 北京时间 ${timeLabel(observed)} · 美国站 Haul`,
    `已发货应查 ${rows.length} 个 SKU，取得报价 ${valid.length}/${rows.length}，单位为美元/件。`,
  ]
  const bands = new Map<number, number>()
  let total = 0
  for (const row of valid) {
    bands.set(row.cents, (bands.get(row.cents) ?? 0) + 1)
    total += row.cents
  }
  summary.push(
    [
      '一、配送费分布',
      '共 ' + bands.size + ' 档，每件预估配送费如下：',
      ...[...bands]
        .sort(([a], [b]) => a - b)
        .map(([cents, count]) => usd(cents) + '/件｜' + count + ' 个 SKU'),
      '合计｜' + valid.length + ' 个 SKU',
    ].join('\n'),
  )
  summary.push(
    '二、平均配送费\n' +
      (valid.length
        ? '每个取得报价的 SKU 各计 1 件，合计 ' +
          usd(total) +
          '。\n' +
          usd(total) +
          ' ÷ ' +
          valid.length +
          ' = ' +
          usd(Math.round(total / valid.length)) +
          '/件（四舍五入）'
        : '没有有效报价，无法计算。'),
  )
  summary.push('三、费用偏高的款')
  if (highs.length)
    summary.push(
      (product === 'frame' ? '同规格少见高费 ' : '同系列同尺码偏高 ') +
        highs.length +
        ' 款，优先看：\n' +
        highs
          .slice(0, 3)
          .map(
            (h) =>
              `${h.row.sku}  ${usd(h.row.cents)}，${peerLabel}参考 ${usd(h.typical)}，高出 ${usd(h.diff)}`,
          )
          .join('\n'),
    )
  else if (valid.length) summary.push(peerLabel + '比较：本次未检出达到阈值的高费用款。')
  summary.push('四、运费涨跌')
  if (changes.length)
    summary.push(
      '异常变动 ' +
        changes.length +
        ' 款，优先看：\n' +
        changes
          .slice(0, 3)
          .map(
            (c) =>
              `${c.row.sku}  ${usd(c.old)} → ${usd(c.row.cents)}（${c.diff > 0 ? '涨' : '跌'}${usd(Math.abs(c.diff))}，对比 ${c.day.slice(5)}${c.oldPrice !== c.row.price ? '，售价也有变化' : ''}）`,
          )
          .join('\n'),
    )
  else if (!history.some((h) => h.rows.some((r) => r.cents !== null)))
    summary.push('首次建立基线，后续与同一 SKU 上次有效报价比较。')
  else if (valid.length)
    summary.push(
      `历史比较：${comparisons} 个 SKU 可对比${comparisons ? '，未检出达到阈值的涨跌。' : '，本次仅建立新基线。'}`,
    )
  if (!rows.length)
    return {
      text: summary.slice(0, 2).concat('已同步订单中暂无符合条件的已发货 SKU。').join('\n\n'),
      follow: [],
    }
  if (!valid.length) summary.push('本次未取得有效配送费，无法判断异常。')
  summary.push(
    (product === 'frame'
      ? '高费用：该价位及以上占比低于 20%，且比同规格参考高至少 $0.50 和 25%。'
      : '高费用：比同款型同尺码参考高至少 $0.50 且高出 25%。') +
      '变动：涨跌至少 $0.30 且达 15%，或涨跌达 $1。',
  )
  return {
    text: summary.join('\n\n'),
    follow: [...new Set([...changes.map((c) => c.row.sku), ...highs.map((h) => h.row.sku)])].slice(
      0,
      20,
    ),
  }
}

async function snapshot(bucket: R2Bucket, day: string, product: Product) {
  return (await bucket.get(snapshotKey(day, product)))?.json<Snapshot>() ?? null
}
export async function captureShirtFees(env: Env, day: string, product: Product = 'shirt') {
  const existing = await snapshot(env.ARCHIVE, day, product)
  if (existing) return existing
  const today = Date.parse(day + 'T00:00:00Z')
  const history = await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      snapshot(env.ARCHIVE, new Date(today - (i + 1) * dayMs).toISOString().slice(0, 10), product),
    ),
  )
  const snap = await readShirtFees(
    env,
    day,
    history.filter((v): v is Snapshot => v !== null),
    product,
  )
  if (snap.rows.length && !snap.rows.some((r) => r.cents !== null))
    throw new Error('FEE_NO_VALID_QUOTES')
  const saved = await env.ARCHIVE.put(snapshotKey(day, product), JSON.stringify(snap), {
    onlyIf: { etagDoesNotMatch: '*' },
  })
  if (!saved) {
    const other = await snapshot(env.ARCHIVE, day, product)
    if (other) return other
    throw new Error('FEE_SNAPSHOT_CONFLICT')
  }
  return snap
}

export async function shirtFeeTick(env: Env, tick: number, product: Product = 'shirt') {
  const { prefix } = policies[product]
  if (!env.C_TEAM_TSHIRT_FEE_WEBHOOK) return
  const minute = (Math.floor(tick / 60000) + 480) % 1440
  if (minute < 535 || minute > 590) {
    const initialized = prefix + 'initialized.json'
    if (!(await env.ARCHIVE.head(initialized))) {
      const first = await captureShirtFees(env, feeDay(tick), product)
      if (!first.rows.length || first.rows.some((r) => r.cents !== null)) {
        await env.ARCHIVE.put(initialized, JSON.stringify({ day: first.day }))
        console.info(
          'C_TEAM_SHIRT_FEE_BASELINE',
          first.day,
          first.rows.filter((r) => r.cents !== null).length,
          first.rows.length,
        )
      }
    }
    return
  }
  const day = feeDay(tick),
    delivery = prefix + day + '/delivery.json'
  const resend =
    product === 'shirt' && day === '2026-11-21' && minute >= 545 && (await env.ARCHIVE.head(delivery))
  const deliveryKey = resend ? prefix + day + '/distribution-resend.json' : delivery
  if (minute >= 540 && (await env.ARCHIVE.head(deliveryKey))) return
  let snap: Snapshot | null = null
  try {
    snap = await captureShirtFees(env, day, product)
  } catch (err) {
    if (minute < 540) throw err
  }
  if (minute < 540) return
  const url = new URL(env.C_TEAM_TSHIRT_FEE_WEBHOOK)
  if (
    url.origin !== 'https://qyapi.weixin.qq.com' ||
    url.pathname !== '/cgi-bin/webhook/send' ||
    !/^[\da-f-]{36}$/i.test(url.searchParams.get('key') ?? '')
  )
    throw new Error('INVALID_FEE_ROBOT')
  if (snap && Array.isArray(snap.rows) && !snap.text.includes('一、配送费分布')) {
    const history = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        snapshot(
          env.ARCHIVE,
          new Date(Date.parse(day + 'T00:00:00Z') - (i + 1) * dayMs).toISOString().slice(0, 10),
          product,
        ),
      ),
    )
    const footer = snap.text.split('\n\n').find((line) => line.startsWith('待核实 '))
    snap = {
      ...snap,
      text:
        summarizeFees(
          day,
          snap.observed,
          snap.rows,
          history.filter((h): h is Snapshot => !!h && h.scope === snap?.scope),
          product,
        ).text + (footer ? '\n\n' + footer : ''),
    }
  }
  const content =
    snap?.text ??
    `C组 ${policies[product].label}｜${day} 配送费日报\nAmazon 查询或快照存储未完成。今日没有可核实的异常结论。`
  const claimed = await env.ARCHIVE.put(
    deliveryKey,
    JSON.stringify({ status: 'sending', at: new Date().toISOString() }),
    { onlyIf: { etagDoesNotMatch: '*' } },
  )
  if (!claimed) return
  // WeCom has no idempotency key. A lost acknowledgement must never cause a second group post.
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ msgtype: 'text', text: { content } }),
    signal: AbortSignal.timeout(12000),
  })
  const ack = await response.json<{ errcode?: number }>()
  if (response.ok && ack.errcode === 0) {
    await env.ARCHIVE.put(deliveryKey, JSON.stringify({ status: 'sent', at: new Date().toISOString() }))
    console.info(
      resend ? 'C_TEAM_FEE_DISTRIBUTION_RESENT' : 'C_TEAM_SHIRT_FEE_SENT',
      day,
      ack.errcode,
      snap?.text.split('三、')[0],
    )
  } else {
    if (ack.errcode === 45009 || ack.errcode === -1) await env.ARCHIVE.delete(deliveryKey)
    else
      await env.ARCHIVE.put(
        deliveryKey,
        JSON.stringify({ status: 'failed', http: response.status, code: ack.errcode }),
      )
    throw new Error('FEE_ROBOT_REJECTED')
  }
}
