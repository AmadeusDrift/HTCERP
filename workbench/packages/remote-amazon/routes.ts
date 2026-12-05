import { type Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { isLocalDevelopment } from '../../apps/api/src/access'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import {
  archiveReportStream,
  normalizeReportStream,
  type ReportPart,
  reportTypes,
  sourceMarket,
} from '../inventory-sync/source'
import { inventoryCsv, lowCostStore } from '../store-sales/cached-files'
import { dailySalesWindow } from '../store-sales/daily'
import { parsePerformancePage, savePerformanceFacts } from '../store-sales/facts'
import { inventoryCsvKey, objectKey } from './archive'
import { remoteU4Revision } from './performance'
import { mountRemoteReads } from './read-routes'

export const remoteAmazonAdmin = new Hono<AppEnv>()
export const remoteAmazonDevice = new Hono<AppEnv>()
const maxReportBytes = 16 * 1024 * 1024
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const hash = async (value: BufferSource) =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', value)))
const tokenHash = (token: string) => hash(new TextEncoder().encode(token))
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)))
const unauthorized = () => new PublicError('UNAUTHORIZED', '采集设备凭据无效。', 401)
const missing = () => new PublicError('NOT_FOUND', '找不到这台设备的任务。', 404)
const conflict = () => new PublicError('CONFLICT', '采集任务状态或回传内容发生变化。', 409)
const scope = z
  .object({
    shop: z.literal('U4').default('U4'),
    seller: z
      .string()
      .trim()
      .regex(/^[A-Z0-9]{4,32}$/)
      .optional(),
    marketplace: z.literal(sourceMarket).default(sourceMarket),
  })
  .strict()
const deviceInput = z.object({ deviceId: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const reportIdFormat = z.string().regex(/^[A-Za-z0-9-]{1,128}$/)
type Job = {
  id: string
  kind: ReportPart | 'orders'
  status: string
  report_id: string | null
  report_hash: string | null
  compressed: number
  bytes: number
  window_start: string
  window_end: string
  order_page: number
  order_cursor: string | null
  created_at: number
  order_basis: 'created' | 'updated'
}
async function requestBytes(request: Request, limit: number) {
  const tooLarge = () => new PublicError('INVALID_INPUT', '回传内容超过上限。', 413)
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw new PublicError('INVALID_INPUT', '报表为空。', 400)
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw tooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!size) throw new PublicError('INVALID_INPUT', '报表为空。', 400)
  return new Blob(chunks).arrayBuffer()
}

export function remoteAmazonFailure(error: Error, c: Context<AppEnv>) {
  const status =
    error instanceof PublicError
      ? error.status
      : error instanceof z.ZodError || error instanceof SyntaxError
        ? 400
        : 500
  return c.json(
    { message: error instanceof PublicError ? error.message : '采集请求未完成。' },
    status as ContentfulStatusCode,
  )
}
remoteAmazonAdmin.onError(remoteAmazonFailure)
remoteAmazonDevice.onError(remoteAmazonFailure)

// The admin router is mounted behind the existing /api/connections session and CSRF checks.
remoteAmazonAdmin.post('/pair', async (c) => {
  const input = scope.parse(await c.req.json())
  const code = newToken(),
    expiresAt = Date.now() + 10 * 60_000
  const row =
    await c.env.DB.prepare(`INSERT INTO remote_amazon_pairs(code_hash,seller,marketplace,expires_at)
    SELECT ?,u.seller,?,? FROM remote_amazon_u4 u WHERE (? IS NULL OR u.seller=?)
      AND NOT EXISTS(SELECT 1 FROM title_audit_store WHERE singleton=1 AND seller=u.seller)
      AND NOT EXISTS(SELECT 1 FROM remote_amazon_devices WHERE seller<>u.seller) RETURNING code_hash`)
      .bind(
        await tokenHash(code),
        input.marketplace,
        expiresAt,
        input.seller ?? null,
        input.seller ?? null,
      )
      .first()
  if (!row) throw new PublicError('CONFLICT', '异地采集只支持目录中已核对的 U4。', 409)
  return c.json({ shop: 'U4', code, expiresAt })
})

remoteAmazonAdmin.get('/devices', async (c) =>
  c.json(
    await c.env.DB.prepare(`SELECT id,shop,seller,marketplace,name,last_seen,last_ip,revoked_at,protocol_version
  FROM remote_amazon_devices ORDER BY last_seen DESC LIMIT 100`).all(),
  ),
)

remoteAmazonAdmin.post('/revoke', async (c) => {
  const { deviceId } = deviceInput.parse(await c.req.json())
  await c.env.DB.prepare(
    'UPDATE remote_amazon_devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL',
  )
    .bind(Date.now(), deviceId)
    .run()
  return c.json({ revoked: true })
})

remoteAmazonAdmin.post('/jobs', async (c) => {
  const { deviceId, kind, from, through, basis, day } = deviceInput
    .extend({
      kind: z.enum(['inventory', 'listings', 'orders']).default('inventory'),
      from: z.iso.datetime().optional(),
      through: z.iso.datetime().optional(),
      basis: z.enum(['created', 'updated']).optional(),
      day: z.iso.date().optional(),
    })
    .parse(await c.req.json())
  const orders = kind === 'orders'
  if (day && (!orders || from || through || basis === 'updated'))
    throw new PublicError('INVALID_INPUT', '请选择有效的美西订单日期。', 400)
  const window = day ? dailySalesWindow(day) : { start: from, end: through }
  const orderBasis = day ? 'created' : (basis ?? 'updated')
  const start = Date.parse(window.start ?? ''),
    end = Date.parse(window.end ?? '')
  if (
    orders
      ? !(end > start && end - start <= 7 * 86_400_000 && end <= Date.now() - 180_000)
      : from !== undefined || through !== undefined || basis !== undefined
  )
    throw new PublicError('INVALID_INPUT', '订单同步时间范围无效。', 400)
  const windowStart = orders ? new Date(start).toISOString() : null
  const windowEnd = orders ? new Date(end).toISOString() : null
  const db = c.env.DB
  await db
    .prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,created_at,window_start,window_end,order_basis)
    SELECT ?,id,?,?,?,?,? FROM remote_amazon_devices d WHERE id=? AND revoked_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM title_audit_store WHERE singleton=1 AND seller=d.seller)
    ON CONFLICT DO NOTHING`)
    .bind(crypto.randomUUID(), kind, Date.now(), windowStart, windowEnd, orderBasis, deviceId)
    .run()
  const job = await db
    .prepare(`SELECT j.id,j.status,j.window_start,j.window_end,j.order_basis FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON j.device_id=d.id
    WHERE d.id=? AND j.kind=? AND d.revoked_at IS NULL AND j.status='pending'
      AND NOT EXISTS(SELECT 1 FROM title_audit_store WHERE singleton=1 AND seller=d.seller)`)
    .bind(deviceId, kind)
    .first<Job>()
  if (!job) throw missing()
  if (
    orders &&
    (job.window_start !== windowStart || job.window_end !== windowEnd || job.order_basis !== orderBasis)
  )
    throw conflict()
  return c.json(job)
})

remoteAmazonAdmin.get('/jobs/:id', async (c) => {
  const job = await c.env.DB.prepare(`SELECT j.*,d.shop,d.seller,d.marketplace FROM remote_amazon_jobs j
    JOIN remote_amazon_devices d ON j.device_id=d.id WHERE j.id=?`)
    .bind(z.uuid().parse(c.req.param('id')))
    .first()
  if (!job) throw missing()
  return c.json(job)
})

remoteAmazonAdmin.get('/jobs/:id/report', async (c) => {
  const id = z.uuid().parse(c.req.param('id'))
  const job = await c.env.DB.prepare(
    "SELECT kind,report_hash,compressed FROM remote_amazon_jobs WHERE id=? AND status='ready'",
  )
    .bind(id)
    .first<Job>()
  if (!job?.report_hash) throw missing()
  const object = await c.env.ARCHIVE.get(objectKey(id, job.report_hash))
  if (!object) throw missing()
  const extension = job.compressed ? 'tsv.gz' : 'tsv'
  return new Response(object.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="amazon-${job.kind}-${id}.${extension}"`,
    },
  })
})

remoteAmazonDevice.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  if ((url.protocol !== 'https:' && !isLocalDevelopment(url, c.env)) || c.req.header('origin'))
    throw unauthorized()
  await next()
})

remoteAmazonDevice.post('/pair', async (c) => {
  const { code, name } = z
    .object({ code: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().trim().min(1).max(80) })
    .strict()
    .parse(await c.req.json())
  const token = newToken(),
    id = await tokenHash(code),
    now = Date.now()
  const device =
    await c.env.DB.prepare(`INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen)
    SELECT code_hash,?,p.seller,marketplace,?,? FROM remote_amazon_pairs p JOIN remote_amazon_u4 u ON u.seller=p.seller WHERE code_hash=? AND expires_at>?
      AND NOT EXISTS(SELECT 1 FROM title_audit_store WHERE singleton=1 AND seller=p.seller)
      AND NOT EXISTS(SELECT 1 FROM remote_amazon_devices WHERE seller<>p.seller)
    ON CONFLICT DO NOTHING RETURNING id,shop,seller,marketplace`)
      .bind(await tokenHash(token), name, now, id, now)
      .first()
  if (!device) throw unauthorized()
  return c.json({ ...device, token })
})

async function authenticate(c: Context<AppEnv>) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('authorization') ?? '')?.[1]
  if (!token) throw unauthorized()
  const device = await c.env.DB.prepare(`UPDATE remote_amazon_devices SET last_seen=?,last_ip=?
    WHERE token_hash=? AND revoked_at IS NULL AND NOT EXISTS(SELECT 1 FROM title_audit_store WHERE singleton=1 AND seller=remote_amazon_devices.seller)
    RETURNING id,shop,marketplace,seller`)
    .bind(Date.now(), c.req.header('CF-Connecting-IP') ?? null, await tokenHash(token))
    .first<{ id: string; shop: 'U4'; marketplace: string; seller: string }>()
  if (!device) throw unauthorized()
  return device
}

remoteAmazonDevice.post('/work', async (c) => {
  const device = await authenticate(c)
  const { version } = z
    .object({ version: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional() })
    .parse(await c.req.json())
  const db = c.env.DB
  await db
    .prepare('UPDATE remote_amazon_devices SET protocol_version=? WHERE id=?')
    .bind(version ?? 1, device.id)
    .run()
  const row = await db
    .prepare(
      "SELECT id,kind,window_start,window_end,order_page,order_cursor,order_basis FROM remote_amazon_jobs WHERE device_id=? AND status='pending' AND (?>=2 OR order_basis='updated') ORDER BY created_at,id LIMIT 1",
    )
    .bind(device.id, version ?? 1)
    .first<Job>()
  if (!row) return c.json({ job: null })
  const spec =
    row.kind === 'orders'
      ? {
          kind: row.kind,
          from: row.window_start,
          through: row.window_end,
          page: row.order_page,
          cursor: row.order_cursor,
          basis: row.order_basis,
        }
      : { reportType: reportTypes[row.kind] }
  return c.json({ job: { id: row.id, shop: device.shop, marketplace: device.marketplace, ...spec } })
})

remoteAmazonDevice.post('/jobs/:id/orders', async (c) => {
  const device = await authenticate(c)
  const id = z.uuid().parse(c.req.param('id'))
  const db = c.env.DB
  const job = await db
    .prepare("SELECT * FROM remote_amazon_jobs WHERE id=? AND device_id=? AND kind='orders'")
    .bind(id, device.id)
    .first<Job>()
  if (!job) throw missing()
  const bytes = await requestBytes(c.req.raw, 4 * 1024 * 1024)
  const input = z
    .object({
      page: z.number().int().min(1).max(10_000),
      cursor: z.string().max(4096).nullable(),
      data: z.unknown(),
    })
    .strict()
    .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  const digest = await hash(bytes)
  const receipt = (cursor: string | null) =>
    c.json({ page: input.page, status: cursor ? 'pending' : 'ready' })
  const readPage = () =>
    db
      .prepare('SELECT body_hash,next_cursor FROM remote_amazon_order_pages WHERE job_id=? AND page=?')
      .bind(id, input.page)
      .first<{ body_hash: string; next_cursor: string | null }>()
  if (input.page < job.order_page) {
    const saved = await readPage()
    if (!saved || saved.body_hash !== digest) throw conflict()
    return receipt(saved.next_cursor)
  }
  if (job.status !== 'pending' || job.order_page !== input.page || job.order_cursor !== input.cursor)
    throw conflict()
  const parsed = parsePerformancePage(input.data, job.window_start, job.window_end, job.order_basis)
  const next = parsed.nextToken
  if (
    next &&
    (next.length > 4096 ||
      input.page === 10_000 ||
      (await db
        .prepare('SELECT 1 FROM remote_amazon_order_pages WHERE job_id=? AND page<? AND next_cursor=?')
        .bind(id, input.page, next)
        .first()))
  )
    throw conflict()
  await db
    .prepare(`INSERT INTO remote_amazon_order_pages(job_id,page,body_hash,next_cursor,line_count)
    VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`)
    .bind(id, input.page, digest, next, parsed.lines.length)
    .run()
  if ((await readPage())?.body_hash !== digest) throw conflict()
  await savePerformanceFacts(
    db,
    { seller: device.seller, revision: remoteU4Revision },
    parsed.lines,
    new Date(job.created_at).toISOString(),
  )
  await db
    .prepare(`UPDATE remote_amazon_jobs SET order_cursor=?,order_page=order_page+1,status=?,finished_at=?
    WHERE id=? AND order_page=? AND status='pending'`)
    .bind(next, next ? 'pending' : 'ready', next ? null : Date.now(), id, input.page)
    .run()
  return receipt(next)
})

remoteAmazonDevice.post('/jobs/:id/failed', async (c) => {
  const device = await authenticate(c)
  const { reason } = z
    .object({ reason: z.enum(['FATAL', 'CANCELLED', 'REPORT_TOO_LARGE']) })
    .strict()
    .parse(await c.req.json())
  const row =
    await c.env.DB.prepare(`UPDATE remote_amazon_jobs SET status='failed',failure=?,finished_at=?
    WHERE id=? AND device_id=? AND status='pending' RETURNING id`)
      .bind(reason, Date.now(), z.uuid().parse(c.req.param('id')), device.id)
      .first()
  if (!row) throw missing()
  return c.json({ status: 'failed' })
})

remoteAmazonDevice.post('/jobs/:id/report', async (c) => {
  const device = await authenticate(c)
  const id = z.uuid().parse(c.req.param('id'))
  const db = c.env.DB
  const getJob = () =>
    db
      .prepare(
        "SELECT id,kind,status,report_id,report_hash,compressed,bytes FROM remote_amazon_jobs WHERE id=? AND device_id=? AND kind!='orders'",
      )
      .bind(id, device.id)
      .first<Job>()
  const job = await getJob()
  if (!job) throw missing()
  if (c.req.header('content-type') !== 'application/octet-stream')
    throw new PublicError('INVALID_INPUT', '文件传输格式无效。', 400)
  const reportId = reportIdFormat.parse(c.req.header('x-report-id'))
  const sourceAt = z.iso.datetime({ offset: true }).optional().parse(c.req.header('x-report-source-at'))
  const charset = z
    .enum(['utf-8', 'windows-1252', 'iso-8859-1'])
    .optional()
    .parse(c.req.header('x-report-charset'))
  const contents = await requestBytes(c.req.raw, maxReportBytes)
  const checksum = await hash(contents)
  const receipt = (saved: Job | null) => {
    if (saved?.status !== 'ready' || saved.report_hash !== checksum || saved.report_id !== reportId)
      throw conflict()
    return c.json({ status: 'ready', id, bytes: saved.bytes })
  }
  if (job.status !== 'pending') return receipt(job)
  const bytes = new Uint8Array(contents)
  const compressed = Number(bytes[0] === 0x1f && bytes[1] === 0x8b)
  const key = objectKey(id, checksum)
  await c.env.ARCHIVE.put(key, contents, {
    httpMetadata: { contentType: 'application/octet-stream' },
    ...(charset && { customMetadata: { sourceCharset: charset } }),
  })
  if (job.kind === 'inventory' && c.req.header('x-collector-protocol') === '2') {
    const body = new Blob([contents]).stream()
    const raw = compressed ? body.pipeThrough(new DecompressionStream('gzip')) : body
    const normalized = normalizeReportStream(raw, charset ? 'text/plain; charset=' + charset : null)
    await archiveReportStream(
      c.env.ARCHIVE,
      inventoryCsvKey(id, checksum),
      inventoryCsv(normalized.stream, lowCostStore),
      normalized.sourceCharset,
      'text/csv; charset=utf-8',
    )
  }
  const saved = await db
    .prepare(`UPDATE remote_amazon_jobs SET status='ready',report_id=?,report_hash=?,compressed=?,bytes=?,finished_at=?,report_source_at=?
    WHERE id=? AND device_id=? AND status='pending' AND EXISTS(SELECT 1 FROM remote_amazon_devices d WHERE d.id=? AND d.revoked_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM title_audit_store WHERE singleton=1 AND seller=d.seller))
    RETURNING id,status,report_id,report_hash,compressed,bytes`)
    .bind(
      reportId,
      checksum,
      compressed,
      contents.byteLength,
      Date.now(),
      sourceAt ? new Date(sourceAt).toISOString() : null,
      id,
      device.id,
      device.id,
    )
    .first<Job>()
  if (saved) return receipt(saved)
  const current = await getJob()
  if (current?.report_hash !== checksum) await c.env.ARCHIVE.delete([key, inventoryCsvKey(id, checksum)])
  return receipt(current)
})

mountRemoteReads(remoteAmazonAdmin, remoteAmazonDevice, authenticate, requestBytes, hash)
