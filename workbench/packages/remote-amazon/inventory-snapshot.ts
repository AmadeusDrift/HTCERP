import type { WorkflowStep } from 'cloudflare:workers'
import { inventorySourceSettings, SourceStore } from '../inventory-sync/source'
import { inventoryPatrolWorkflow } from '../inventory-sync/source-jobs'
import type { OpsBindings } from '../operations/model'
import { RemoteInventoryClient } from './inventory-client'
import { remotePerformanceIdentity, remotePerformanceState } from './performance'

export const remotePatrolPrefix = 'remote-u4-inventory-patrol-'
const dayMs = 86400000

export async function scheduleRemoteInventory(env: Pick<OpsBindings, 'DB' | 'RUNNER'>, now: number) {
  const [scope, settings] = await Promise.all([
    remotePerformanceIdentity(env.DB),
    inventorySourceSettings(env.DB),
  ])
  if (!scope || !settings.enabled || settings.mode !== 'READ_ONLY') return null
  const running = await env.DB.prepare(`SELECT id FROM inventory_source_runs
    WHERE seller=? AND state='RUNNING' AND substr(id,1,?)=?`)
    .bind(scope.seller, remotePatrolPrefix.length, remotePatrolPrefix)
    .first<{ id: string }>()
  let id = running?.id
  if (id) {
    const instance = await env.RUNNER.get(id).catch(() => null)
    const status = await instance?.status().catch(() => null)
    if (status && ['errored', 'terminated', 'complete'].includes(status.status)) {
      await new SourceStore(env.DB).fail(id)
      return null
    }
    if (status) return id
  } else {
    const [previous, state, device] = await Promise.all([
      env.DB.prepare(`SELECT started_at,activated_at,order_through,state FROM inventory_source_runs
        WHERE seller=? AND substr(id,1,?)=? ORDER BY started_at DESC LIMIT 1`)
        .bind(scope.seller, remotePatrolPrefix.length, remotePatrolPrefix)
        .first<{ started_at: number; activated_at: number; order_through: number; state: string }>(),
      remotePerformanceState(env.DB, scope.seller),
      env.DB.prepare(`SELECT id FROM remote_amazon_devices WHERE seller=? AND shop='U4'
        AND revoked_at IS NULL AND protocol_version>=2`)
        .bind(scope.seller)
        .first(),
    ])
    if (!state?.coverage_from || !state.through_at || !device) return null
    if (previous && now - previous.started_at < Math.max(1440, settings.intervalMinutes) * 60000)
      return null
    const activation = previous?.activated_at ?? now
    const through = Date.parse(state.through_at)
    const fallback = Math.max(Date.parse(state.coverage_from), activation - 7 * dayMs)
    const from =
      previous?.state === 'COMPLETE' ? Math.max(fallback, previous.order_through - dayMs) : fallback
    if (through <= from) return null
    id = remotePatrolPrefix + Math.floor(now / 60000)
    await new SourceStore(env.DB).begin(id, scope.seller, now, activation, through, from)
    if (
      !(await env.DB.prepare('SELECT id FROM inventory_source_runs WHERE id=? AND seller=?')
        .bind(id, scope.seller)
        .first())
    )
      return null
  }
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
  return id
}

export async function remoteInventoryWorkflow(env: OpsBindings, id: string, step: WorkflowStep) {
  const identity = async () => {
    const scope = await remotePerformanceIdentity(env.DB)
    if (!scope) throw new Error('SOURCE_CONNECTION_CHANGED')
    return scope
  }
  const source = await identity()
  return inventoryPatrolWorkflow(env, id, step, {
    client: new RemoteInventoryClient(env.DB, env.ARCHIVE, source, id),
    remote: {
      scope: identity,
      async evidence(start, end, cursor) {
        const scope = await identity()
        if (scope.seller !== source.seller || scope.revision !== source.revision)
          throw new Error('SOURCE_CONNECTION_CHANGED')
        const state = await remotePerformanceState(env.DB, scope.seller)
        if (
          !state?.coverage_from ||
          !state.through_at ||
          state.coverage_from > start ||
          state.through_at < end
        )
          throw new Error('SOURCE_REMOTE_ORDER_COVERAGE_MISSING')
        const { results } = await env.DB.prepare(`SELECT DISTINCT sku FROM performance_order_lines
          WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? AND quantity>0
            AND sku>? AND (instr(upper(sku),'JIT')>0 OR instr(upper(sku),'J1T')>0)
          ORDER BY sku LIMIT 251`)
          .bind(scope.seller, scope.revision, start, end, cursor ?? '')
          .all<{ sku: string }>()
        const skus = results.slice(0, 250).map((row) => row.sku)
        return { skus, nextToken: results.length > 250 ? skus[249] : null }
      },
    },
  })
}
