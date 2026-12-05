import type { WorkflowStep } from 'cloudflare:workers'
import { forgetInventoryReport, requestU2Report } from '../inventory-sync/shared-inventory-report'
import { AmazonSourceClient, sourceConnection, sourceMarket } from '../inventory-sync/source'
import { u2InventorySeller } from '../inventory-sync/stock-cache'
import type { OpsBindings } from '../operations/model'
import { cacheInventoryCsv, lowCostInventoryFile, lowCostStore } from './cached-files'

const refreshInterval = 60 * 60_000
const rollingPrefix = 'u2-inventory-refresh-'
const legacyPrefix = 'u2-inventory-export-'
const rollingTable = 'u2_inventory_refresh_runs'
const legacyTable = 'u2_inventory_daily_exports'
const retry = { retries: { limit: 3, delay: '20 seconds', backoff: 'linear' } } as const

type InventoryRun = {
  id: string
  seller: string
  revision: string
  requested_at: string
  state: 'queued' | 'running' | 'complete' | 'failed'
  report_id: string | null
  report_created_at: string | null
}

export function isU2InventoryReportWorkflow(id: string) {
  return id.startsWith(rollingPrefix) || id.startsWith(legacyPrefix)
}

export const inventoryRefreshFile = (id: string) => 'inventory-daily-export/' + id + '/operations.csv'
export const rawInventoryRefreshFile = (id: string) => 'inventory-daily-export/' + id + '/raw.tsv'

export async function prepareCachedRollingInventory(env: OpsBindings) {
  const { identity } = await sourceConnection(env)
  const { latest } = await readInventoryRefresh(env.DB, identity.seller, identity.revision)
  if (!latest) return
  await cacheInventoryCsv(
    env.ARCHIVE,
    rawInventoryRefreshFile(latest.id),
    lowCostInventoryFile(inventoryRefreshFile(latest.id)),
    lowCostStore,
  )
}

export async function scheduleRollingInventory(env: OpsBindings, tick: number) {
  const { identity } = await sourceConnection(env)
  if (identity.seller !== u2InventorySeller) return
  const db = env.DB
  const latest = await db
    .prepare(`SELECT id,state,requested_at FROM ${rollingTable} WHERE seller=? AND revision=?
     UNION ALL SELECT id,state,requested_at FROM ${legacyTable} WHERE seller=? AND revision=?
     ORDER BY requested_at DESC LIMIT 1`)
    .bind(identity.seller, identity.revision, identity.seller, identity.revision)
    .first<Pick<InventoryRun, 'id' | 'state' | 'requested_at'>>()
  if (latest?.state === 'queued' || latest?.state === 'running') {
    await ensureWorkflow(env, latest.id)
    return
  }
  const revisionKey = identity.revision.slice(0, 24)
  const morningRetry =
    rollingPrefix + 'morning-retry-' + Math.floor(tick / 86_400_000) + '-' + revisionKey
  let id = rollingPrefix + Math.floor(tick / refreshInterval) + '-' + revisionKey
  let previousRequest = latest?.requested_at
  if (latest?.id === morningRetry && tick - Date.parse(latest.requested_at) < refreshInterval) {
    const normal = await db
      .prepare(`SELECT requested_at FROM ${rollingTable}
      WHERE seller=? AND revision=? AND id<>? ORDER BY requested_at DESC LIMIT 1`)
      .bind(identity.seller, identity.revision, morningRetry)
      .first<{ requested_at: string }>()
    previousRequest = normal?.requested_at ?? previousRequest
  }
  if (latest && previousRequest && tick - Date.parse(previousRequest) < refreshInterval) {
    // One early replacement leaves time for Amazon to finish before 09:10 Hong Kong.
    const utcMinute = Math.floor(tick / 60_000) % 1440
    if (
      utcMinute > 35 ||
      latest.state !== 'failed' ||
      latest.id === morningRetry ||
      tick - Date.parse(latest.requested_at) < 15 * 60_000
    )
      return
    id = morningRetry
  }
  const result = await db
    .prepare(`INSERT OR IGNORE INTO ${rollingTable}(id,seller,revision,requested_at,state)
      VALUES(?,?,?,?,'queued')`)
    .bind(id, identity.seller, identity.revision, new Date(tick).toISOString())
    .run()
  if (result.meta.changes) await ensureWorkflow(env, id)
}

async function ensureWorkflow(env: OpsBindings, id: string) {
  const existing = await env.RUNNER.get(id)
    .then((flow) => flow.status())
    .catch(() => null)
  if (!existing) {
    try {
      await env.RUNNER.create({ id, params: { runId: id } })
    } catch (error) {
      if (
        !(await env.RUNNER.get(id)
          .then((flow) => flow.status())
          .catch(() => null))
      )
        throw error
    }
  } else if (['errored', 'terminated', 'complete'].includes(existing.status)) {
    const table = id.startsWith(legacyPrefix) ? legacyTable : rollingTable
    await env.DB.prepare(
      `UPDATE ${table} SET state='failed' WHERE id=? AND state IN ('queued','running')`,
    )
      .bind(id)
      .run()
  }
}

export async function inventoryReportWorkflow(env: OpsBindings, step: WorkflowStep, id: string) {
  const table = id.startsWith(legacyPrefix) ? legacyTable : rollingTable
  const db = env.DB
  try {
    const run = await step.do('inventory-export-start', retry, async () => {
      const row = await db.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first<InventoryRun>()
      if (!row || row.seller !== u2InventorySeller || row.state === 'failed')
        throw Error('U2_INVENTORY_EXPORT_UNAVAILABLE')
      await sourceConnection(env, row)
      await db
        .prepare(`UPDATE ${table} SET state='running' WHERE id=? AND state='queued'`)
        .bind(id)
        .run()
      return row
    })
    if (run.state === 'complete') return
    const client = new AmazonSourceClient(env, undefined, run)
    const saved: string | { id: string; requestedAt: number } = await step.do(
      'inventory-export-request',
      retry,
      () => requestU2Report(db, table, id, run, sourceMarket, () => client.create('inventory')),
    )
    // Workflows already in flight can replay a string from the old request step.
    const report = typeof saved === 'string' ? saved : saved.id
    const upstreamRequest = typeof saved === 'string' ? Date.parse(run.requested_at) : saved.requestedAt
    const forget = () =>
      step.do('inventory-export-forget', retry, () =>
        forgetInventoryReport(db, run, sourceMarket, report),
      )
    let result: Awaited<ReturnType<AmazonSourceClient['poll']>> | undefined
    for (let attempt = 0; attempt <= 240; attempt++) {
      const checked = await step.do('inventory-export-check-' + attempt, retry, async () => ({
        ...(await client.poll(report)),
        checkedAt: Date.now(),
      }))
      result = checked
      if (checked.status === 'DONE') break
      if (!['IN_QUEUE', 'IN_PROGRESS'].includes(checked.status)) {
        await forget()
        throw Error('U2_INVENTORY_REPORT_FAILED')
      }
      // Older in-flight workflows can replay checks from the original one-minute schedule.
      const checkedAt = checked.checkedAt ?? upstreamRequest + attempt * 60_000
      const remaining = upstreamRequest + 4 * 60 * 60_000 - checkedAt
      if (remaining <= 0) break
      const utcMinute = Math.floor(checkedAt / 60_000) % 1440
      const nearMorningDeadline = utcMinute >= 55 && utcMinute < 70 // 08:55–09:10 Hong Kong
      const minutes = attempt === 0 || nearMorningDeadline ? 1 : 5
      await step.sleep('inventory-export-wait-' + attempt, Math.min(remaining, minutes * 60_000))
    }
    if (result?.status !== 'DONE' || !result.documentId) {
      await forget()
      throw Error('U2_INVENTORY_REPORT_NOT_READY')
    }
    const { documentId, sourceAt } = result
    const created = sourceAt ? Date.parse(sourceAt) : NaN
    if (!sourceAt || !Number.isFinite(created) || created < upstreamRequest - 1000) {
      await forget()
      throw Error('U2_INVENTORY_REPORT_PRECEDES_REQUEST')
    }
    const rawKey = rawInventoryRefreshFile(id)
    await step.do('inventory-export-archive', { ...retry, timeout: '5 minutes' }, async () => {
      await client.download(documentId, env.ARCHIVE, rawKey)
    })
    await step.do('inventory-export-csv', { ...retry, timeout: '5 minutes' }, async () => {
      await cacheInventoryCsv(
        env.ARCHIVE,
        rawKey,
        lowCostInventoryFile(inventoryRefreshFile(id)),
        lowCostStore,
      )
    })
    await step.do('inventory-export-publish', retry, async () => {
      await sourceConnection(env, run)
      await db
        .prepare(
          `UPDATE ${table} SET state='complete',report_created_at=? WHERE id=? AND state='running'`,
        )
        .bind(sourceAt, id)
        .run()
    })
  } catch (error) {
    await step.do('inventory-export-fail', retry, async () => {
      await db
        .prepare(`UPDATE ${table} SET state='failed' WHERE id=? AND state IN ('queued','running')`)
        .bind(id)
        .run()
    })
    throw error
  }
}

export async function readInventoryRefresh(db: D1Database, seller: string, revision: string) {
  if (seller !== u2InventorySeller) return { latest: null, refresh: null, stockThrough: null }
  const [latest, refresh, stock] = await Promise.all([
    db
      .prepare(`SELECT id,requested_at,report_created_at FROM ${rollingTable} WHERE seller=? AND revision=? AND state='complete'
      UNION ALL SELECT id,requested_at,report_created_at FROM ${legacyTable} WHERE seller=? AND revision=? AND state='complete'
      ORDER BY report_created_at DESC LIMIT 1`)
      .bind(seller, revision, seller, revision)
      .first<Pick<InventoryRun, 'id' | 'requested_at' | 'report_created_at'>>(),
    db
      .prepare(`SELECT state,requested_at FROM ${rollingTable} WHERE seller=? AND revision=?
      UNION ALL SELECT state,requested_at FROM ${legacyTable} WHERE seller=? AND revision=?
      ORDER BY requested_at DESC LIMIT 1`)
      .bind(seller, revision, seller, revision)
      .first<Pick<InventoryRun, 'state' | 'requested_at'>>(),
    db
      .prepare(`SELECT watermark FROM inventory_delta_cursors WHERE seller=? AND revision=? AND lane='stock'
      AND last_success_at>?`)
      .bind(seller, revision, Date.now() - 20 * 60_000)
      .first<number>('watermark'),
  ])
  return { latest, refresh, stockThrough: stock ? new Date(stock).toISOString() : null }
}
