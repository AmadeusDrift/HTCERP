import type { WorkflowStep } from 'cloudflare:workers'
import { z } from 'zod'
import type { Bindings } from '../../apps/api/src/bindings'
import { acquireSlot } from '../amazon/request-pacing'
import { PublicError } from '../contracts/errors'
import { connectionDigest, inventoryDeviceScope } from '../inventory-sync/connection'
import { fileKey, PrivateFileCache } from '../product-images/cache'
import { ProductImages } from '../product-images/service'
import { FulfillmentPackages } from './fulfillment-package'
import type { FulfillmentRow } from './fulfillment-rules'
import { beijingPackDate, isPackOrderDate } from './pack-source'

export const dispatchWorkflowPrefix = 'fulfillment-export-'
type Environment = Pick<Bindings, 'DB' | 'ARCHIVE' | 'RUNNER'> & Partial<Bindings>
type OrderState = 'reserved' | 'shipped' | 'skipped'
type ExportState = 'queued' | 'preparing' | 'cooldown' | 'ready' | 'failed'
type ExportRow = {
  id: string
  scope_key: string
  order_date: string
  prepared_date: string
  filename: string
  archive_key: string
  factory_order_date: string | null
  source_batch: string
  rows_json: string
  order_count: number
  state: ExportState
  note: string | null
  created_at: string
}
const idsSchema = z.array(z.string().min(1).max(255)).min(1).max(5000)
const inputSchema = z.object({ ids: idsSchema }).strict()
const displayColumns =
  'id,order_date,prepared_date,factory_order_date,filename,order_count,state,note,created_at'
const missing = () => new PublicError('NOT_FOUND', '找不到这个导出记录。', 404)
const concurrent = () => new PublicError('CONFLICT', '选中订单的状态已更新，请刷新订单清单后核对。', 409)
const invalidSelection = () => new PublicError('INVALID_INPUT', '请核对日期和选中的订单。', 400)
const noDispatch = `NOT EXISTS (SELECT 1 FROM fulfillment_dispatch_orders
  WHERE scope_key=? AND transfer_id IN (SELECT value FROM json_each(?)))`
const summary = (
  row: Pick<
    ExportRow,
    | 'id'
    | 'order_date'
    | 'prepared_date'
    | 'factory_order_date'
    | 'filename'
    | 'order_count'
    | 'state'
    | 'note'
    | 'created_at'
  >,
) => ({
  id: row.id,
  date: row.order_date,
  preparedDate: row.prepared_date,
  filename: row.filename,
  factoryOrderDate: row.factory_order_date ?? undefined,
  count: row.order_count,
  state: row.state,
  note: row.note,
  createdAt: row.created_at,
})

function dispatchFilename(date: string, createdAt: string, id: string) {
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'Asia/Shanghai',
  })
    .format(new Date(createdAt))
    .replaceAll(':', '')
  return `${date}-${time}-${id.slice(0, 8)}-C组原始工作包.zip`
}

export class FulfillmentDispatch {
  constructor(private readonly env: Environment) {}

  private async scope() {
    const scope = await inventoryDeviceScope(this.env.DB)
    const key = await connectionDigest(
      JSON.stringify([scope.sellerAccountId, scope.marketplaceId, scope.warehouseCode]),
    )
    return { scope, key }
  }

  private async selection(date: string, input: unknown) {
    const parsed = inputSchema.safeParse(input)
    if (!isPackOrderDate(date) || !parsed.success) throw invalidSelection()
    const wanted = new Set(parsed.data.ids)
    const { key } = await this.scope()
    const { lines, sourceBatch } = await new FulfillmentPackages(this.env).classifiedDay(date)
    const rows = lines.filter((line) => wanted.has(line.transferId))
    if (!sourceBatch || new Set(rows.map((line) => line.transferId)).size !== wanted.size)
      throw new PublicError('INVALID_INPUT', '所选订单不在这个日期的 C 组清单中，请刷新核对。', 400)
    return { ids: [...wanted], rows, sourceBatch, key }
  }

  async list(date: string) {
    if (!isPackOrderDate(date)) throw new PublicError('INVALID_INPUT', '订单日期无效。', 400)
    const { key } = await this.scope()
    const classified = await new FulfillmentPackages(this.env).classifiedDay(date)
    const ids = [...new Set(classified.lines.map((row) => row.transferId))]
    const orders = await this.env.DB.prepare(`SELECT transfer_id,state FROM fulfillment_dispatch_orders
        WHERE scope_key=? AND transfer_id IN (SELECT value FROM json_each(?))
        ORDER BY CASE state WHEN 'skipped' THEN 1 WHEN 'reserved' THEN 2 ELSE 3 END`)
      .bind(key, JSON.stringify(ids))
      .all<{ transfer_id: string; state: OrderState }>()
    const states = new Map(orders.results.map((row) => [row.transfer_id, row.state]))
    const lines = classified.lines.map(({ attributes, ...line }) => {
      return {
        ...line,
        title: String(attributes[0] ?? line.title),
        state: states.get(line.transferId) ?? ('pending' as const),
      }
    })
    return { date, lines }
  }

  async history(date: string) {
    if (!isPackOrderDate(date)) throw new PublicError('INVALID_INPUT', '订单日期无效。', 400)
    const { key } = await this.scope()
    const { results } = await this.env.DB.prepare(`SELECT ${displayColumns} FROM fulfillment_exports
      WHERE scope_key=? AND order_date=? ORDER BY created_at DESC`)
      .bind(key, date)
      .all<ExportRow>()
    return results.map(summary)
  }

  async skip(date: string, input: unknown) {
    const { key, ids } = await this.selection(date, input)
    const encoded = JSON.stringify(ids)
    const result =
      await this.env.DB.prepare(`INSERT INTO fulfillment_dispatch_orders(scope_key,order_date,transfer_id,state)
      SELECT ?,?,j.value,'skipped' FROM json_each(?) j
      WHERE ${noDispatch}`)
        .bind(key, date, encoded, key, encoded)
        .run()
    if (result.meta.changes !== ids.length) throw concurrent()
    return { count: ids.length }
  }

  async start(date: string, input: unknown, actor: string, now = new Date()) {
    const { key, ids, rows, sourceBatch } = await this.selection(date, input)
    const id = crypto.randomUUID()
    const createdAt = now.toISOString()
    const preparedDate = beijingPackDate(now)
    const filename = dispatchFilename(date, createdAt, id)
    const archiveKey = `order-sorting/fulfillment/dispatch/${key}/${id}.zip`
    const encoded = JSON.stringify(ids)
    const [inserted] = await this.env.DB.batch([
      this.env.DB.prepare(`INSERT INTO fulfillment_exports(id,scope_key,order_date,prepared_date,filename,archive_key,
        source_batch,rows_json,order_count,state,created_by,created_at)
        SELECT ?,?,?,?,?,?,?,?,?,'queued',?,? WHERE ${noDispatch}`).bind(
        id,
        key,
        date,
        preparedDate,
        filename,
        archiveKey,
        sourceBatch,
        JSON.stringify(rows),
        ids.length,
        actor,
        createdAt,
        key,
        encoded,
      ),
      this.env.DB.prepare(`INSERT INTO fulfillment_dispatch_orders(scope_key,order_date,transfer_id,state,export_id)
        SELECT ?,?,j.value,'reserved',? FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM fulfillment_exports WHERE id=?)`).bind(
        key,
        date,
        id,
        encoded,
        id,
      ),
    ])
    if (inserted.meta.changes !== 1) throw concurrent()
    const runId = dispatchWorkflowPrefix + id
    try {
      await this.env.RUNNER.create({ id: runId, params: { runId } })
    } catch (error) {
      // A successful creation may have lost its response. Keep a reservation for a visible job.
      const existing = await this.env.RUNNER.get(runId)
        .then((job) => job.status())
        .catch(() => null)
      if (!existing || ['errored', 'terminated', 'unknown'].includes(existing.status)) {
        console.error('fulfillment.dispatch.start', id, error instanceof Error ? error.name : 'unknown')
        await this.fail(id, '工作包未能开始生成，订单已恢复待发。')
        throw new PublicError('UNAVAILABLE', '暂时无法开始生成，订单仍在待发清单。', 503)
      }
    }
    return summary({
      id,
      order_date: date,
      prepared_date: preparedDate,
      factory_order_date: null,
      filename,
      order_count: ids.length,
      state: 'queued',
      note: null,
      created_at: createdAt,
    })
  }

  async file(id: string) {
    const { key } = await this.scope()
    const row = await this.env.DB.prepare(`SELECT archive_key,filename FROM fulfillment_exports
      WHERE id=? AND scope_key=? AND state='ready'`)
      .bind(id, key)
      .first<ExportRow>()
    if (!row) throw missing()
    const file = await this.env.ARCHIVE.get(row.archive_key)
    if (!file) throw missing()
    return new Response(file.body, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(file.size),
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="fulfillment.zip"; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      },
    })
  }

  async thumbnail(sku: string, defer: (task: Promise<void>) => void) {
    if (!sku || sku.length > 255) return new Response(null, { status: 404 })
    const { scope, key: scopeKey } = await this.scope()
    const key = await fileKey('original', [scope.sellerAccountId, scope.marketplaceId, sku])
    const file = await new PrivateFileCache(this.env).read(key)
    if (!file) {
      const ordered = await this.env.DB.prepare(
        'SELECT 1 FROM pack_order_observed_rows WHERE scope_key=? AND sku=? LIMIT 1',
      )
        .bind(scopeKey, sku)
        .first()
      if (ordered)
        defer(
          (async () => {
            try {
              await acquireSlot(this.env.DB, 'pack-preview', 0)
              await new ProductImages(this.env, undefined, undefined, 8000).get(scope, sku)
            } catch {
              /* The order stays visible with a placeholder while the image is unavailable. */
            }
          })(),
        )
      return new Response(null, { status: 404 })
    }
    if (typeof file.metadata.type !== 'string' || !/^image\/(png|jpeg|webp)$/.test(file.metadata.type))
      return new Response(null, { status: 404 })
    return new Response(file.bytes.slice().buffer, {
      headers: {
        'Content-Type': file.metadata.type,
        'Cache-Control': 'private, max-age=300',
      },
    })
  }

  async build(id: string) {
    const row = await this.env.DB.prepare('SELECT * FROM fulfillment_exports WHERE id=?')
      .bind(id)
      .first<ExportRow>()
    if (!row || row.state === 'ready' || row.state === 'failed') return
    const { scope, key } = await this.scope()
    if (row.scope_key !== key) throw new PublicError('FORBIDDEN', '工作包所属的店铺已切换。', 403)
    await this.env.DB.prepare(`UPDATE fulfillment_exports SET state='preparing', note=NULL
      WHERE id=? AND state IN ('queued','preparing','cooldown')`)
      .bind(id)
      .run()
    await new FulfillmentPackages(this.env).buildDispatch(
      {
        id,
        date: row.order_date,
        preparedDate: row.prepared_date,
        factoryOrderDate: row.factory_order_date ?? undefined,
        archiveKey: row.archive_key,
        createdAt: row.created_at,
      },
      row.source_batch,
      JSON.parse(row.rows_json) as FulfillmentRow[],
      scope,
    )
    // In a single transaction, publish the history record and advance only its reserved orders.
    await this.env.DB.batch([
      this.env.DB.prepare(
        "UPDATE fulfillment_dispatch_orders SET state='shipped' WHERE export_id=? AND state='reserved'",
      ).bind(id),
      this.env.DB.prepare(
        "UPDATE fulfillment_exports SET state='ready',note=NULL WHERE id=? AND state='preparing'",
      ).bind(id),
    ])
  }

  async cooldown(id: string, note: string) {
    await this.env.DB.prepare(
      "UPDATE fulfillment_exports SET state='cooldown',note=? WHERE id=? AND state='preparing'",
    )
      .bind(note, id)
      .run()
  }

  async fail(id: string, note: string) {
    await this.env.DB.batch([
      this.env.DB.prepare(
        "DELETE FROM fulfillment_dispatch_orders WHERE export_id=? AND state='reserved'",
      ).bind(id),
      this.env.DB.prepare(
        "UPDATE fulfillment_exports SET state='failed',note=? WHERE id=? AND state IN ('queued','preparing','cooldown')",
      ).bind(note, id),
    ])
  }
}

export function upstreamRetrySeconds(error: unknown, attempt: number) {
  if (
    !(error instanceof PublicError) ||
    !(
      error.retryable ||
      error.status === 429 ||
      error.code === 'IMAGE_CACHE_BUSY' ||
      error.code === 'LABELS_UNAVAILABLE'
    )
  )
    return null
  if (error.code === 'SOURCE_THROTTLED' || error.code === 'PRODUCT_IMAGE_CDN_TEMPORARY')
    return Math.max(error.retryAfterSeconds ?? 1, Math.min(30, 2 ** (attempt + 1)))
  return Math.max(error.retryAfterSeconds ?? 1, Math.min(900, 30 * 2 ** attempt))
}

export async function fulfillmentDispatchWorkflow(env: Environment, step: WorkflowStep, id: string) {
  const service = new FulfillmentDispatch(env)
  try {
    for (let attempt = 0; attempt < 10; attempt++) {
      const result = await step.do(
        'build-work-package-' + attempt,
        { timeout: '30 minutes', retries: { limit: 0, delay: '1 second' } },
        async () => {
          try {
            await service.build(id)
            return { done: true as const }
          } catch (error) {
            const seconds = upstreamRetrySeconds(error, attempt)
            console.error(
              'fulfillment.dispatch.build',
              id,
              attempt,
              error instanceof PublicError ? error.code : 'INTERNAL',
            )
            if (seconds === null || seconds > 86400 || attempt === 9) {
              const note =
                error instanceof PublicError && error.source === 'workbench' && seconds === null
                  ? error.message
                  : '这次工作包未能生成，订单仍在待发清单。'
              await service.fail(id, note)
              return { done: true as const }
            }
            const reason =
              error instanceof PublicError && error.code === 'SOURCE_THROTTLED'
                ? '等待 Amazon 请求配额'
                : error instanceof PublicError && error.code === 'PRODUCT_IMAGE_CDN_TEMPORARY'
                  ? 'Amazon 主图暂时下载失败'
                  : '上游素材暂未就绪'
            await service.cooldown(id, `${reason}，后台将在 ${seconds} 秒后重试。`)
            return { done: false as const, seconds }
          }
        },
      )
      if (result.done) return
      await step.sleep('upstream-cooldown-' + attempt, `${result.seconds} seconds`)
    }
  } catch (error) {
    console.error('fulfillment.dispatch.workflow', id, error instanceof Error ? error.name : 'unknown')
    await step.do('release-orders-after-failure', () =>
      service.fail(id, '这次工作包未能生成，订单仍在待发清单。'),
    )
  }
}
