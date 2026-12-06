import type { WorkflowStep } from 'cloudflare:workers'
import type { OpsBindings } from '../operations/model'
import { feeDay, readShirtFees, remoteFeeSnapshotKey, type Snapshot } from '../store-sales/c-shirt-fees'
import { syncWeeklyFeesFromR2Snapshots } from '../store-sales/performance-settings'
import { remotePerformanceIdentity, remotePerformanceState } from './performance'
import { remoteReadDevice } from './read-queue'

export const remoteFeePrefix = 'remote-u4-fees-'

export async function scheduleRemoteFeeReports(env: OpsBindings, tick: number) {
  const minute = (Math.floor(tick / 60000) + 480) % 1440
  if (minute !== 540) return
  const source = await env.DB.prepare(
    `SELECT seller FROM (${remoteReadDevice}) d WHERE protocol_version>=4`,
  ).first<{ seller: string }>()
  if (!source) return
  const state = await remotePerformanceState(env.DB, source.seller)
  if (!state?.through_at) return
  const day = feeDay(tick)
  await Promise.all(
    (['shirt', 'frame'] as const).map(async (product) => {
      if (await env.ARCHIVE.head(remoteFeeSnapshotKey(day, product))) return
      const id = `${remoteFeePrefix}${product}-${day}`
      try {
        await env.RUNNER.create({ id, params: { runId: id } })
      } catch (error) {
        if (
          !(await env.RUNNER.get(id)
            .then((run) => run.status())
            .catch(() => null))
        )
          throw error
      }
    }),
  )
}

export async function remoteFeeWorkflow(env: OpsBindings, step: WorkflowStep, id: string) {
  const match = /^(shirt|frame)-(\d{4}-\d{2}-\d{2})$/.exec(id.slice(remoteFeePrefix.length))
  if (!match) throw new Error('INVALID_FEE_REPORT')
  const product = match[1] as 'shirt' | 'frame',
    day = match[2]
  const scope = await step.do('u4-fee-scope', async () => remotePerformanceIdentity(env.DB))
  if (!scope) throw new Error('SOURCE_CONNECTION_CHANGED')
  const history = await step.do('u4-fee-history', async () => {
    const time = Date.parse(day + 'T00:00:00Z')
    return (
      await Promise.all(
        Array.from({ length: 7 }, async (_, index) => {
          const prior = new Date(time - (index + 1) * 86400000).toISOString().slice(0, 10)
          return (await env.ARCHIVE.get(remoteFeeSnapshotKey(prior, product)))?.json<Snapshot>() ?? null
        }),
      )
    ).filter((item): item is Snapshot => !!item)
  })
  const result = await readShirtFees(env, day, history, product, { seller: scope.seller, step })
  if (result.rows.length && !result.rows.some((row) => row.cents !== null))
    throw Error('FEE_NO_VALID_QUOTES')
  await step.do('u4-fee-publish', async () => {
    const active = await remotePerformanceIdentity(env.DB)
    if (active?.seller !== scope.seller || active.revision !== scope.revision)
      throw new Error('SOURCE_CONNECTION_CHANGED')
    await env.ARCHIVE.put(remoteFeeSnapshotKey(day, product), JSON.stringify(result), {
      onlyIf: { etagDoesNotMatch: '*' },
    })
    await syncWeeklyFeesFromR2Snapshots(env.DB, env.ARCHIVE, 'U4', day).catch(() => null)
  })
  return { day, product, rows: result.rows.length }
}
