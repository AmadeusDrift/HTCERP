import type { ConnectionBindings } from '../connections/credentials'
import { PublicError } from '../contracts/errors'
import { sourceConnection, sourceMarket } from '../inventory-sync/source'
import { dailySalesWindow, lastSalesDay } from '../store-sales/daily'
import { daysBefore } from '../store-sales/report'
import { type CaptainClient, type CaptainOrder, captainOrderPageSize } from './client'
import { connectionChanged } from './connection'
import { type ComparisonRow, comparisonSql, unpackComparison } from './reconciliation'

export type CaptainStoreContext = {
  id: number
  seller: string
  siteId: number
  country: string
  currency: string
  openChannelId: string
  revision: string
}

type Run = {
  id: string
  modified_from: number
  modified_until: number
  next_page: number
  last_rows: number
  lease: string | null
  completed_at: string | null
}
type Summary = {
  snapshotId: string | null
  nextPage: number | null
  through: number | null
  orders: number
  lines: number
  units: number
  itemCents: number | null
  missingAmounts: number
}

// Every read, page claim and publication checks the current saved credential and directory.
const authorizedStore = `SELECT revision,id,seller,site_id,channel_hash FROM captainbi_stores
  WHERE revision=? AND id=? AND seller=? AND site_id=? AND channel_hash=?
    AND active=1 AND country='US' AND currency='USD'
    AND revision=(SELECT nonce FROM captainbi_connection WHERE singleton=1)`
const scopedRuns = `WITH authorized AS (${authorizedStore}), scoped AS (
  SELECT r.* FROM captainbi_sales_runs r JOIN authorized a
    ON r.revision=a.revision AND r.store_id=a.id AND r.seller=a.seller
      AND r.site_id=a.site_id AND r.channel_hash=a.channel_hash WHERE r.business_date=?
)`
const published = `${scopedRuns}, published AS (
  SELECT id,modified_until FROM scoped WHERE completed_at IS NOT NULL ORDER BY modified_until DESC LIMIT 1
)`
const winningRun = 'SELECT id FROM captainbi_sales_runs WHERE id=? AND writer=?'
const asOf = (seconds: number) => new Date(seconds * 1000).toISOString()

async function digest(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function scopeFor(store: CaptainStoreContext, date: string) {
  if (store.country !== 'US' || store.currency !== 'USD' || !store.openChannelId)
    throw new PublicError(
      'CAPTAINBI_STORE_UNAVAILABLE',
      '请选择已授权的美国站美元店铺。',
      404,
      'captainbi',
    )
  return [store.revision, store.id, store.seller, store.siteId, await digest(store.openChannelId), date]
}

function businessWindow(date: string) {
  const at = Date.parse(date + 'T12:00:00Z')
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(at) ||
    new Date(at).toISOString().slice(0, 10) !== date
  )
    throw new PublicError('INVALID_INPUT', '请选择有效的美西营业日期。', 400)
  return dailySalesWindow(date)
}

function pageResult(run: Run) {
  return {
    complete: run.completed_at !== null,
    page: run.next_page - 1,
    rows: run.last_rows,
    checkedAt: asOf(run.modified_until),
  }
}

function pageLines(orders: CaptainOrder[], window: ReturnType<typeof dailySalesWindow>) {
  const selected = orders.filter(
    (o) =>
      o.marketplaceId === sourceMarket && o.purchasedAt >= window.start && o.purchasedAt < window.end,
  )
  // Client validation guarantees unique, nonempty order/item IDs and at least one item per order.
  const versions = selected.map(({ orderId, updatedAt }) => ({ orderId, updatedAt }))
  const lines = selected.flatMap(({ orderId, purchasedAt, updatedAt, status, items }) =>
    items.map(({ itemId, sku, quantity, itemCents }) => ({
      orderId,
      itemId,
      purchasedAt,
      updatedAt,
      status,
      sku,
      quantity,
      itemCents,
    })),
  )
  return { versions, lines }
}

export async function syncCaptainPage(
  env: ConnectionBindings,
  store: CaptainStoreContext,
  date: string,
  client: Pick<CaptainClient, 'orders'>,
) {
  const now = Date.now()
  const window = businessWindow(date)
  const last = lastSalesDay(now)
  if (date > last || date < daysBefore(last, 6))
    throw new PublicError('INVALID_INPUT', '只可同步最近七个已结束的美西营业日。', 400)
  const scope = await scopeFor(store, date)
  const through = Math.floor(now / 1000)
  const from = Date.parse(window.start) / 1000
  const db = env.DB
  const lease = crypto.randomUUID()
  // Concurrent callers share a pending generation and its fixed modified-time interval.
  const [, , started] = await db.batch<Run>([
    db
      .prepare(`${scopedRuns} INSERT INTO captainbi_sales_runs
      (id,revision,store_id,seller,site_id,channel_hash,business_date,modified_from,modified_until)
      SELECT ?,revision,id,seller,site_id,channel_hash,?,?,? FROM authorized
      WHERE NOT EXISTS(SELECT 1 FROM scoped WHERE completed_at IS NULL OR modified_until=?)`)
      .bind(...scope, crypto.randomUUID(), date, from, through, through),
    db
      .prepare(`${scopedRuns} UPDATE captainbi_sales_runs SET lease=?,lease_until=?
      WHERE id IN (SELECT id FROM scoped WHERE completed_at IS NULL) AND (lease IS NULL OR lease_until<=?)`)
      .bind(...scope, lease, now + 90_000, now),
    db
      .prepare(`${scopedRuns} SELECT * FROM scoped WHERE completed_at IS NULL OR modified_until=?
      ORDER BY completed_at IS NULL DESC LIMIT 1`)
      .bind(...scope, through),
  ])
  const run = started.results[0]
  if (!run) throw connectionChanged()
  if (run.completed_at) return pageResult(run)
  if (run.lease !== lease) return { ...pageResult(run), busy: true }
  try {
    const orders = await client.orders(
      store.openChannelId,
      run.next_page,
      run.modified_from,
      run.modified_until,
    )
    return await commitPage(db, scope, run, lease, orders, window)
  } catch (error) {
    // Stop serving cached store data when the vendor explicitly rejects the authorization.
    if (
      error instanceof PublicError &&
      error.source === 'captainbi' &&
      [401, 403].includes(error.status)
    ) {
      await db
        .prepare(`${scopedRuns} UPDATE captainbi_stores SET active=0,automatic=0,
          auto_error='船长拒绝了店铺订单读取授权，已停止同步。请检查凭据后重新发现店铺。'
        WHERE (revision,id) IN (SELECT revision,store_id FROM scoped WHERE id=? AND lease=?)`)
        .bind(...scope, run.id, lease)
        .run()
    } else {
      await db
        .prepare('UPDATE captainbi_sales_runs SET lease=NULL,lease_until=NULL WHERE id=? AND lease=?')
        .bind(run.id, lease)
        .run()
    }
    throw error
  }
}

async function commitPage(
  db: D1Database,
  scope: (number | string)[],
  run: Run,
  lease: string,
  orders: CaptainOrder[],
  window: ReturnType<typeof dailySalesWindow>,
) {
  const page = run.next_page
  if (orders.length > captainOrderPageSize)
    throw new PublicError('CAPTAINBI_DATA_INVALID', '船长返回的订单数超出本页范围。', 502, 'captainbi')
  const complete = orders.length < captainOrderPageSize
  const fingerprint = complete ? null : await digest(JSON.stringify(orders.map((o) => o.orderId).sort()))
  const { versions, lines } = pageLines(orders, window)
  const writer = crypto.randomUUID()
  // D1 batch is transactional. Only the winning page may replace lines, advance or retire a snapshot.
  const statements = [
    db
      .prepare(`${scopedRuns} UPDATE captainbi_sales_runs SET next_page=next_page+1,
      last_rows=?,writer=?,completed_at=?,lease=NULL,lease_until=NULL WHERE id=? AND id IN (SELECT id FROM scoped)
      AND completed_at IS NULL AND next_page=? AND lease=?
      AND NOT EXISTS(SELECT 1 FROM captainbi_sales_pages WHERE run_id=? AND page_hash=?)`)
      .bind(
        ...scope,
        lines.length,
        writer,
        complete ? new Date().toISOString() : null,
        run.id,
        page,
        lease,
        run.id,
        fingerprint,
      ),
  ]
  if (fingerprint)
    statements.push(
      db
        .prepare(`INSERT INTO captainbi_sales_pages(run_id,page_hash)
      SELECT id,? FROM (${winningRun})`)
        .bind(fingerprint, run.id, writer),
    )
  if (versions.length) {
    // Overlapping pages can repeat an order. A newer whole order replaces all of its former items.
    statements.push(
      db
        .prepare(`DELETE FROM captainbi_sales_lines
      WHERE run_id IN (${winningRun}) AND order_id IN (
        SELECT j.value->>'$.orderId' FROM json_each(?) j JOIN captainbi_sales_lines l
          ON l.run_id=? AND l.order_id=j.value->>'$.orderId' AND l.updated_at<=j.value->>'$.updatedAt'
      )`)
        .bind(run.id, writer, JSON.stringify(versions), run.id),
    )
  }
  for (let offset = 0; offset < lines.length; offset += 100) {
    statements.push(
      db
        .prepare(`INSERT INTO captainbi_sales_lines
      (run_id,order_id,item_id,purchased_at,updated_at,sku,quantity,item_cents,status)
      SELECT r.id,j.value->>'$.orderId',j.value->>'$.itemId',j.value->>'$.purchasedAt',
        j.value->>'$.updatedAt',j.value->>'$.sku',j.value->>'$.quantity',j.value->>'$.itemCents',j.value->>'$.status'
      FROM (${winningRun}) r,json_each(?) j WHERE NOT EXISTS(
        SELECT 1 FROM captainbi_sales_lines l WHERE l.run_id=r.id AND l.order_id=j.value->>'$.orderId'
          AND l.updated_at>j.value->>'$.updatedAt'
      )`)
        .bind(run.id, writer, JSON.stringify(lines.slice(offset, offset + 100))),
    )
  }
  if (complete) {
    statements.push(
      db
        .prepare(`${scopedRuns} DELETE FROM captainbi_sales_runs
      WHERE id IN (SELECT id FROM scoped WHERE completed_at IS NOT NULL AND id<>?)
        AND EXISTS(${winningRun})`)
        .bind(...scope, run.id, run.id, writer),
    )
  }
  statements.push(
    db
      .prepare(`${scopedRuns} SELECT * FROM scoped
    ORDER BY (id=?) DESC,completed_at IS NULL DESC,modified_until DESC LIMIT 1`)
      .bind(...scope, run.id),
  )
  const result = await db.batch<Run>(statements)
  const saved = result.at(-1)?.results[0]
  if (!saved) throw connectionChanged()
  if (saved.id === run.id && saved.next_page === page && !saved.completed_at) {
    if (saved.lease !== lease) return { ...pageResult(saved), busy: true }
    throw new PublicError(
      'CAPTAINBI_PAGE_REPEATED',
      '船长返回了相同的整页订单，已暂停发布，可重新读取此页。',
      502,
      'captainbi',
      true,
    )
  }
  return pageResult(saved)
}

export async function captainReport(env: ConnectionBindings, store: CaptainStoreContext, date: string) {
  const window = businessWindow(date)
  const scope = await scopeFor(store, date)
  const source = await sourceConnection(env).catch(() => null)
  const amazon =
    source?.identity.seller === store.seller &&
    source.credentials.SP_CLIENT_ID &&
    source.credentials.SP_CLIENT_SECRET &&
    source.credentials.SP_REFRESH_TOKEN
      ? source.identity
      : null
  const statements = [
    env.DB.prepare(`${published} SELECT
      p.id AS snapshotId,(SELECT next_page FROM scoped WHERE completed_at IS NULL) AS nextPage,p.modified_until AS through,
      COUNT(DISTINCT l.order_id) AS orders,COUNT(l.item_id) AS lines,COALESCE(SUM(l.quantity),0) AS units,
      CASE WHEN COUNT(l.item_cents)=COUNT(l.item_id) THEN COALESCE(SUM(l.item_cents),0) END AS itemCents,
      COUNT(l.item_id)-COUNT(l.item_cents) AS missingAmounts
      FROM authorized a LEFT JOIN published p ON 1 LEFT JOIN captainbi_sales_lines l ON l.run_id=p.id
      GROUP BY a.revision,a.id`).bind(...scope),
  ]
  if (amazon)
    statements.push(
      env.DB.prepare(published + comparisonSql).bind(
        ...scope,
        amazon.seller,
        amazon.revision,
        window.start,
        window.end,
        amazon.seller,
        amazon.revision,
      ),
    )
  for (let read = 0; read < 2; read++) {
    const [summary, compared] = await env.DB.batch<Summary | ComparisonRow>(statements)
    const row = summary.results[0] as Summary | undefined
    if (!row) throw connectionChanged()
    const { snapshotId, nextPage, through, ...totals } = row
    const comparison = compared?.results[0] as ComparisonRow | undefined
    // Check both authorizations after reading both datasets. A routine concurrent publication gets one fresh read.
    const sameAmazon =
      amazon && comparison && through !== null && (await sourceConnection(env, amazon).catch(() => null))
    const access = await env.DB.prepare(
      `${published} SELECT (? IS (SELECT id FROM published)) AS current FROM authorized`,
    )
      .bind(...scope, snapshotId)
      .first<{ current: number }>()
    if (!access) throw connectionChanged()
    if (access.current)
      return {
        date,
        report: through === null ? null : { ...totals, asOf: asOf(through) },
        progress: nextPage === null ? null : { nextPage },
        comparison: sameAmazon && comparison ? unpackComparison(comparison, window) : null,
      }
  }
  throw new PublicError('CONFLICT', '订单快照正在更新，请刷新查看。', 409, 'captainbi', true)
}
