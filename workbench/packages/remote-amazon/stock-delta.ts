import type { WorkflowStep } from 'cloudflare:workers'
import { z } from 'zod'
import { lowCostStockObservations } from '../inventory-sync/inventory-delta'
import { resumeStockWindow, stockWindowBusy } from '../inventory-sync/stock-window'
import type { OpsBindings } from '../operations/model'
import { remotePerformanceIdentity } from './performance'
import { remoteReadDevice } from './read-queue'
import { remoteWorkflowRead } from './read-workflow'

export const remoteStockDeltaPrefix = 'remote-u4-stock-delta-'
const overlap = 5 * 60000,
  lag = 3 * 60000
const stockPage = z.object({
  rows: z.array(z.record(z.string(), z.unknown())),
  nextToken: z.string().nullable(),
})

async function baseline(db: D1Database) {
  const scope = await remotePerformanceIdentity(db)
  if (!scope) return null
  const row = await db
    .prepare(`SELECT r.id,r.started_at,r.inventory_source_at FROM inventory_source_runs r
    JOIN inventory_source_current c ON c.generation=r.id AND c.seller=r.seller JOIN inventory_delta_settings s ON s.singleton=1 AND s.enabled=1
    WHERE r.seller=? AND r.connection_revision=? AND r.state='COMPLETE'`)
    .bind(scope.seller, scope.revision)
    .first<{ id: string; started_at: number; inventory_source_at: string | null }>()
  return row && { ...row, ...scope }
}

export async function scheduleRemoteStockDelta(env: OpsBindings, now: number) {
  const base = await baseline(env.DB)
  if (!base || (await stockWindowBusy(env.DB, base.seller, now))) return
  const active =
    await env.DB.prepare(`SELECT 1 FROM (${remoteReadDevice}) d JOIN remote_amazon_devices h ON h.id=d.id
    WHERE d.seller=? AND d.protocol_version>=4 AND h.last_seen>?`)
      .bind(base.seller, now - 90000)
      .first()
  if (!active) return
  const id = remoteStockDeltaPrefix + Math.floor(now / overlap)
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
}

export async function remoteStockDeltaWorkflow(env: OpsBindings, id: string, step: WorkflowStep) {
  const slot = Number(id.slice(remoteStockDeltaPrefix.length))
  if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error('SOURCE_DELTA_ID')
  const end = slot * overlap - lag
  const acquired = await step.do('u4-stock-delta-lease', async () => {
    const base = await baseline(env.DB)
    if (!base) return null
    const sourceAt = Date.parse(base.inventory_source_at ?? '')
    const initial = Number.isFinite(sourceAt) ? sourceAt : base.started_at
    const row =
      await env.DB.prepare(`INSERT INTO inventory_delta_cursors(seller,revision,lane,watermark,lease_id,lease_until)
      SELECT ?,?,'stock',?,?,? WHERE ?<? ON CONFLICT(seller,revision,lane) DO UPDATE SET
      lease_id=excluded.lease_id,lease_until=excluded.lease_until,watermark=MAX(inventory_delta_cursors.watermark,excluded.watermark)
      WHERE (inventory_delta_cursors.lease_until<=? OR inventory_delta_cursors.lease_id=excluded.lease_id)
      AND inventory_delta_cursors.watermark<? RETURNING watermark`)
        .bind(
          base.seller,
          base.revision,
          initial,
          id,
          Date.now() + 900000,
          initial,
          end,
          Date.now(),
          end,
        )
        .first<{ watermark: number }>()
    return row && { ...base, from: row.watermark - overlap }
  })
  if (!acquired) return null
  return resumeStockWindow(
    env.DB,
    step,
    acquired.seller,
    acquired.revision,
    acquired.id,
    id,
    acquired.from,
    end,
    null,
    async (items: Record<string, unknown>[], cutoff) => {
      const observations = lowCostStockObservations(items, cutoff)
      for (let offset = 0; offset < observations.length; offset += 100) {
        const slice = observations.slice(offset, offset + 100)
        await env.DB.prepare(`INSERT INTO remote_amazon_stock_observations(seller,revision,sku,sellable,source_at)
          SELECT ?,?,value->>'$.sku',value->>'$.sellable',value->>'$.sourceAt' FROM json_each(?)
          WHERE EXISTS(SELECT 1 FROM inventory_source_current c WHERE c.seller=? AND c.generation=?)
          ON CONFLICT(seller,revision,sku) DO UPDATE SET sellable=excluded.sellable,source_at=excluded.source_at
          WHERE excluded.source_at>remote_amazon_stock_observations.source_at`)
          .bind(acquired.seller, acquired.revision, JSON.stringify(slice), acquired.seller, acquired.id)
          .run()
      }
      return { matches: observations.length, added: 0 }
    },
    undefined,
    async (from, cursor, checkpoint) =>
      stockPage.parse(
        await remoteWorkflowRead(env.DB, step, checkpoint, acquired.seller, {
          kind: 'inventory-delta',
          from: new Date(from).toISOString(),
          cursor,
        }),
      ),
  )
}
