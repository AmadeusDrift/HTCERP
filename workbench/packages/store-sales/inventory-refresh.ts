import type { WorkflowStep } from 'cloudflare:workers'
import {
  countExportInventoryDeltas,
  loadExportInventoryDeltas,
  pruneExportInventoryDeltas,
} from '../inventory-sync/export-stock-delta'
import { forgetInventoryReport, requestU2Report } from '../inventory-sync/shared-inventory-report'
import {
  AmazonSourceClient,
  archiveReportStream,
  sourceConnection,
  sourceMarket,
} from '../inventory-sync/source'
import { u2InventorySeller } from '../inventory-sync/stock-cache'
import type { OpsBindings } from '../operations/model'
import {
  cacheGzipInventoryCsv,
  cacheInventoryCsv,
  gzipInventoryFile,
  inventoryCsv,
  lowCostInventoryFile,
  lowCostStore,
} from './cached-files'

const refreshInterval = 60 * 60_000
const completionCooldown = 30 * 60_000
const mergeInterval = 10 * 60_000
const rollingPrefix = 'u2-inventory-refresh-'
const legacyPrefix = 'u2-inventory-export-'
const mergePrefix = 'u2-inventory-merge-'
const rollingTable = 'u2_inventory_refresh_runs'
const legacyTable = 'u2_inventory_daily_exports'
const retry = { retries: { limit: 3, delay: '20 seconds', backoff: 'linear' } } as const

type InventoryRun = {
  id: string
  seller: string
  revision: string
  requested_at: string
  finished_at: string | null
  state: 'queued' | 'running' | 'complete' | 'failed'
  report_id: string | null
  report_created_at: string | null
}

export function isU2InventoryReportWorkflow(id: string) {
  return id.startsWith(rollingPrefix) || id.startsWith(legacyPrefix)
}

export function isU2InventoryMergeWorkflow(id: string) {
  return id.startsWith(mergePrefix)
}

export const inventoryRefreshFile = (id: string) => 'inventory-daily-export/' + id + '/operations.csv'
export const rawInventoryRefreshFile = (id: string) => 'inventory-daily-export/' + id + '/raw.tsv'
export const mergedInventoryRefreshFile = (baseRunId: string, watermark: number) =>
  'inventory-daily-export/' + baseRunId + '/merged-' + watermark + '-low-cost.csv'

export type MergedInventoryExport = {
  base_run_id: string
  base_report_created_at: string
  delta_through_at: string
  applied_skus: number
  csv_key: string
  csv_size: number
  gz_key: string
  gz_size: number
  built_at: string
}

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
    .prepare(`SELECT id,state,requested_at,finished_at FROM ${rollingTable} WHERE seller=? AND revision=?
     UNION ALL SELECT id,state,requested_at,finished_at FROM ${legacyTable} WHERE seller=? AND revision=?
     ORDER BY requested_at DESC LIMIT 1`)
    .bind(identity.seller, identity.revision, identity.seller, identity.revision)
    .first<Pick<InventoryRun, 'id' | 'state' | 'requested_at' | 'finished_at'>>()
  if (latest?.state === 'queued' || latest?.state === 'running') {
    await ensureWorkflow(env, latest.id)
    return
  }
  // Amazon rejects back-to-back GET_FBA_MYI_ALL_INVENTORY_DATA requests with FATAL right
  // after a long-running report finishes. Wait at least 30 minutes after completion.
  if (
    latest?.state === 'complete' &&
    latest.finished_at &&
    tick - Date.parse(latest.finished_at) < completionCooldown
  )
    return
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
      `UPDATE ${table} SET state='failed',finished_at=? WHERE id=? AND state IN ('queued','running')`,
    )
      .bind(new Date().toISOString(), id)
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
          `UPDATE ${table} SET state='complete',report_created_at=?,finished_at=? WHERE id=? AND state='running'`,
        )
        .bind(sourceAt, new Date().toISOString(), id)
        .run()
    })
  } catch (error) {
    await step.do('inventory-export-fail', retry, async () => {
      await db
        .prepare(
          `UPDATE ${table} SET state='failed',finished_at=? WHERE id=? AND state IN ('queued','running')`,
        )
        .bind(new Date().toISOString(), id)
        .run()
    })
    throw error
  }
}

export async function readMergedInventoryExport(db: D1Database, seller: string, revision: string) {
  if (seller !== u2InventorySeller) return null
  return db
    .prepare(`SELECT base_run_id,base_report_created_at,delta_through_at,applied_skus,
      csv_key,csv_size,gz_key,gz_size,built_at
      FROM u2_inventory_merged_exports WHERE seller=? AND revision=?`)
    .bind(seller, revision)
    .first<MergedInventoryExport>()
    .catch(() => null)
}

export async function scheduleInventoryExportMerge(env: OpsBindings, tick: number) {
  const { identity } = await sourceConnection(env)
  if (identity.seller !== u2InventorySeller) return
  const [{ latest, stockThrough }, merged] = await Promise.all([
    readInventoryRefresh(env.DB, identity.seller, identity.revision),
    readMergedInventoryExport(env.DB, identity.seller, identity.revision),
  ])
  if (!latest?.report_created_at || !stockThrough) return
  const baseCreatedMs = Date.parse(latest.report_created_at)
  const stockMs = Date.parse(stockThrough)
  if (!Number.isFinite(baseCreatedMs) || !Number.isFinite(stockMs) || stockMs <= baseCreatedMs) return
  if (
    merged &&
    merged.base_run_id === latest.id &&
    (Date.parse(merged.delta_through_at) >= stockMs ||
      tick - Date.parse(merged.built_at) < mergeInterval)
  )
    return
  const deltaCount = await countExportInventoryDeltas(
    env.DB,
    identity.seller,
    identity.revision,
    baseCreatedMs,
  )
  if (deltaCount <= 0) return
  if (!(await env.ARCHIVE.head(rawInventoryRefreshFile(latest.id)))) return
  const id = mergePrefix + Math.floor(tick / mergeInterval) + '-' + identity.revision.slice(0, 24)
  await env.RUNNER.create({ id, params: { runId: id } }).catch(async (error) => {
    const existing = await env.RUNNER.get(id)
      .then((flow) => flow.status())
      .catch(() => null)
    if (!existing) throw error
  })
}

export async function inventoryExportMergeWorkflow(env: OpsBindings, step: WorkflowStep, _id: string) {
  const plan = await step.do('inventory-merge-prepare', retry, async () => {
    const { identity } = await sourceConnection(env)
    if (identity.seller !== u2InventorySeller) return null
    const [{ latest, stockThrough }, merged] = await Promise.all([
      readInventoryRefresh(env.DB, identity.seller, identity.revision),
      readMergedInventoryExport(env.DB, identity.seller, identity.revision),
    ])
    if (!latest?.report_created_at || !stockThrough) return null
    const baseCreatedMs = Date.parse(latest.report_created_at)
    const stockMs = Date.parse(stockThrough)
    if (!Number.isFinite(baseCreatedMs) || !Number.isFinite(stockMs) || stockMs <= baseCreatedMs)
      return null
    if (merged && merged.base_run_id === latest.id && Date.parse(merged.delta_through_at) >= stockMs)
      return null
    await pruneExportInventoryDeltas(
      env.DB,
      identity.seller,
      identity.revision,
      baseCreatedMs - 3600_000,
    )
    const count = await countExportInventoryDeltas(
      env.DB,
      identity.seller,
      identity.revision,
      baseCreatedMs,
    )
    if (count <= 0) return null
    return {
      identity,
      baseRunId: latest.id,
      baseCreatedAt: latest.report_created_at,
      baseCreatedMs,
      stockMs,
      deltaThroughAt: new Date(stockMs).toISOString(),
      previousCsvKey: merged?.csv_key ?? null,
      previousGzKey: merged?.gz_key ?? null,
    }
  })
  if (!plan) return null
  const built = await step.do('inventory-merge-build', { ...retry, timeout: '5 minutes' }, async () => {
    const deltas = await loadExportInventoryDeltas(
      env.DB,
      plan.identity.seller,
      plan.identity.revision,
      plan.baseCreatedMs,
    )
    if (!deltas || !deltas.size) return null
    const raw = await env.ARCHIVE.get(rawInventoryRefreshFile(plan.baseRunId))
    if (!raw) return null
    const csvKey = mergedInventoryRefreshFile(plan.baseRunId, plan.stockMs)
    const gzKey = gzipInventoryFile(csvKey)
    let applied = 0
    await archiveReportStream(
      env.ARCHIVE,
      csvKey,
      inventoryCsv(raw.body, lowCostStore, deltas, () => {
        applied++
      }),
      'utf-8',
      'text/csv; charset=utf-8',
    )
    if (applied === 0) {
      await env.ARCHIVE.delete?.(csvKey).catch(() => {})
      return null
    }
    await cacheGzipInventoryCsv(env.ARCHIVE, csvKey, gzKey)
    const [csvHead, gzHead] = await Promise.all([env.ARCHIVE.head(csvKey), env.ARCHIVE.head(gzKey)])
    if (!csvHead || !gzHead || csvHead.size <= 0 || gzHead.size <= 0) return null
    return {
      csvKey,
      csvSize: csvHead.size,
      gzKey,
      gzSize: gzHead.size,
      applied,
    }
  })
  if (!built) return null
  await step.do('inventory-merge-publish', retry, async () => {
    await sourceConnection(env, plan.identity)
    const builtAt = new Date().toISOString()
    const saved = await env.DB.prepare(`INSERT INTO u2_inventory_merged_exports(
      seller,revision,base_run_id,base_report_created_at,delta_through_at,applied_skus,
      csv_key,csv_size,gz_key,gz_size,built_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(seller,revision) DO UPDATE SET
      base_run_id=excluded.base_run_id,
      base_report_created_at=excluded.base_report_created_at,
      delta_through_at=excluded.delta_through_at,
      applied_skus=excluded.applied_skus,
      csv_key=excluded.csv_key,
      csv_size=excluded.csv_size,
      gz_key=excluded.gz_key,
      gz_size=excluded.gz_size,
      built_at=excluded.built_at
    WHERE excluded.base_report_created_at>u2_inventory_merged_exports.base_report_created_at
      OR (excluded.base_report_created_at=u2_inventory_merged_exports.base_report_created_at
        AND excluded.delta_through_at>=u2_inventory_merged_exports.delta_through_at)`)
      .bind(
        plan.identity.seller,
        plan.identity.revision,
        plan.baseRunId,
        plan.baseCreatedAt,
        plan.deltaThroughAt,
        built.applied,
        built.csvKey,
        built.csvSize,
        built.gzKey,
        built.gzSize,
        builtAt,
      )
      .run()
    if (saved.meta.changes) {
      const obsolete = [plan.previousCsvKey, plan.previousGzKey].filter((key): key is string =>
        Boolean(key && key !== built.csvKey && key !== built.gzKey),
      )
      if (obsolete.length) await env.ARCHIVE.delete?.(obsolete).catch(() => {})
    }
  })
  return {
    baseRunId: plan.baseRunId,
    deltaThroughAt: plan.deltaThroughAt,
    applied: built.applied,
    csvSize: built.csvSize,
    gzSize: built.gzSize,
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
