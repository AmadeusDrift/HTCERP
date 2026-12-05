import type { WorkflowStep } from 'cloudflare:workers'
import { PublicError } from '../contracts/errors'
import type { RemoteReadInput } from './read-catalog'
import { enqueueRemoteRead, readRemoteResult } from './read-queue'

export async function remoteWorkflowReceipt(
  db: D1Database,
  step: WorkflowStep,
  checkpoint: string,
  seller: string,
  input: RemoteReadInput,
) {
  const taskId = await step.do(checkpoint + '-id', async () => crypto.randomUUID())
  const queued = await step.do(checkpoint + '-queued', async () => {
    const row = await enqueueRemoteRead(db, input, { id: taskId, seller })
    return row.id
  })
  for (let i = 0; i < 46; i++) {
    const result = await step.do(checkpoint + '-poll-' + i, async () => {
      const row = await readRemoteResult(db, queued, seller)
      if (!row) return null
      const output = input.kind === 'review-document' ? null : row.output_json
      return { status: row.status, output, error: row.error_code, digest: row.receipt_hash }
    })
    if (result?.status === 'ready')
      return {
        id: queued,
        digest: result.digest,
        result: JSON.parse(result.output ?? 'null') as unknown,
      }
    if (input.kind === 'inventory-delta' && result?.error === 'SOURCE_SP_HTTP_400')
      throw new Error(result.error)
    if (result?.error === 'FEEDBACK_FORBIDDEN' || result?.error === 'SOURCE_AUTH')
      throw new PublicError(result.error, 'Amazon 拒绝了 U4 查询，请核对店铺授权。', 403, 'amazon')
    if (!result || result.status === 'failed')
      throw new PublicError('DATA_INCOMPLETE', 'U4 采集任务中断或回传失败。', 502)
    await step.sleep(checkpoint + '-wait-' + i, '20 seconds')
  }
  throw new PublicError('DATA_INCOMPLETE', '等待 U4 采集端回传超时。', 502)
}

export async function remoteWorkflowRead(
  db: D1Database,
  step: WorkflowStep,
  checkpoint: string,
  seller: string,
  input: RemoteReadInput,
) {
  return (await remoteWorkflowReceipt(db, step, checkpoint, seller, input)).result
}
