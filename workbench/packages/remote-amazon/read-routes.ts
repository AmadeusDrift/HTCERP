import type { Context, Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import {
  artifactInput,
  remoteArtifactKey,
  remoteArtifactLimit,
  remoteArtifactMetadata,
} from './read-artifacts'
import { parseReadInput, protocol4Reads, remoteNeedsProtocol4, replayRemoteRead } from './read-catalog'
import {
  enqueueRemoteRead,
  expireRemoteReads,
  prepareRemoteTask,
  type RemoteRead,
  readRemoteResult,
  remoteReadDevice,
} from './read-queue'

type BoundDevice = { id: string; shop: 'U4'; marketplace: string; seller: string }
const notFound = () => new PublicError('NOT_FOUND', '找不到 U4 查询。', 404)
const conflict = () => new PublicError('CONFLICT', 'U4 查询已结束，或本次回传与原记录不同。', 409)
const maxResultBytes = 1024 * 1024

function summary(task: RemoteRead) {
  const input = parseReadInput(JSON.parse(task.input_json))
  return {
    shop: 'U4',
    id: task.id,
    kind: input.kind,
    status: task.status,
    createdAt: new Date(task.created_at).toISOString(),
    finishedAt: task.finished_at === null ? null : new Date(task.finished_at).toISOString(),
    input,
    ...(task.status === 'ready' &&
      input.kind !== 'review-document' && { result: JSON.parse(task.output_json ?? 'null') }),
    ...(task.status === 'failed' && { error: task.error_code }),
  }
}

export function mountRemoteReads(
  admin: Hono<AppEnv>,
  agent: Hono<AppEnv>,
  authenticate: (c: Context<AppEnv>) => Promise<BoundDevice>,
  requestBytes: (request: Request, limit: number) => Promise<ArrayBuffer>,
  hash: (bytes: BufferSource) => Promise<string>,
) {
  admin.post('/reads', async (c) => {
    const task = await enqueueRemoteRead(c.env.DB, await c.req.json())
    return c.json(summary(task), 202)
  })

  admin.get('/reads/:id', async (c) => {
    const id = z.uuid().parse(c.req.param('id'))
    const task = await readRemoteResult(c.env.DB, id)
    if (!task) throw notFound()
    return c.json(summary(task))
  })

  admin.get('/reads/:id/file', async (c) => {
    const id = z.uuid().parse(c.req.param('id'))
    const task = await readRemoteResult(c.env.DB, id)
    if (
      !task ||
      task.status !== 'ready' ||
      !task.receipt_hash ||
      !task.output_json ||
      parseReadInput(JSON.parse(task.input_json)).kind !== 'image-file'
    )
      throw notFound()
    const info = z
      .object({ contentType: z.enum(['image/jpeg', 'image/png']), bytes: z.number().positive().int() })
      .parse(JSON.parse(task.output_json))
    const object = await c.env.ARCHIVE.get(remoteArtifactKey(id, task.receipt_hash))
    if (!object || object.size !== info.bytes) throw notFound()
    return new Response(object.body, {
      headers: {
        'content-type': info.contentType,
        'content-length': String(info.bytes),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  agent.post('/reads/work', async (c) => {
    const device = await authenticate(c)
    const db = c.env.DB,
      now = Date.now()
    await expireRemoteReads(db, device.id, now)
    const task = await db
      .prepare(`SELECT r.* FROM remote_amazon_reads r
      JOIN (${remoteReadDevice}) d ON d.id=r.device_id WHERE r.device_id=? AND r.status='pending' AND r.expires_at>?
      AND (d.protocol_version>=4 OR json_extract(r.input_json,'$.kind') NOT IN (SELECT value FROM json_each(?)))
      ORDER BY r.created_at,r.id LIMIT 1`)
      .bind(device.id, now, JSON.stringify(protocol4Reads))
      .first<RemoteRead>()
    if (!task) return c.json({ job: null })
    const request = await prepareRemoteTask(db, task, device.seller)
    return c.json({ job: { ...request, shop: device.shop, marketplace: device.marketplace } })
  })

  agent.post('/reads/:id/result', async (c) => {
    const device = await authenticate(c)
    const id = z.uuid().parse(c.req.param('id')),
      db = c.env.DB
    const get = () =>
      db
        .prepare(`SELECT r.* FROM remote_amazon_reads r
      JOIN (${remoteReadDevice}) d ON d.id=r.device_id WHERE r.id=? AND r.device_id=?`)
        .bind(id, device.id)
        .first<RemoteRead>()
    const task = await get()
    if (!task) throw notFound()
    const requested = parseReadInput(JSON.parse(task.input_json))
    const file = artifactInput.safeParse(requested)
    const minProtocol = remoteNeedsProtocol4(requested.kind) ? 4 : 3
    const bytesOnly = c.req.header('content-type') === 'application/octet-stream'
    if (bytesOnly && !file.success)
      throw new PublicError('INVALID_INPUT', 'U4 回传文件类型不在任务范围内。', 400)
    const bytes = await requestBytes(
      c.req.raw,
      bytesOnly && file.success ? remoteArtifactLimit(file.data.kind) : maxResultBytes,
    )
    let response: { status: number; body: unknown } | null = null
    if (!file.success) {
      let payload: unknown
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      } catch {
        throw new PublicError('INVALID_INPUT', 'U4 回传内容必须为 UTF-8 JSON。', 400)
      }
      response = z
        .object({ status: z.number().int().min(200).max(599), body: z.unknown() })
        .strict()
        .parse(payload)
    }
    const checksum = await hash(bytes)
    const receipt = (stored: RemoteRead | null) => {
      if (!stored || stored.receipt_hash !== checksum || stored.status === 'pending') throw conflict()
      return c.json({ id, status: stored.status })
    }
    if (task.status !== 'pending') return receipt(task)
    if (task.expires_at <= Date.now()) throw conflict()
    let output: unknown = null,
      errorCode: string | null = null
    let artifact: ReturnType<typeof remoteArtifactMetadata> | null = null
    try {
      if (file.success) {
        if (!bytesOnly) throw new PublicError('DATA_INCOMPLETE', '异地设备未能取得 Amazon 文件。', 502)
        await prepareRemoteTask(db, task, device.seller)
        artifact = remoteArtifactMetadata(file.data.kind, new Uint8Array(bytes))
        output = artifact
      } else if (response) {
        output = await replayRemoteRead(
          requested,
          device.seller,
          task.url,
          response.status,
          response.body,
          task.created_at,
        )
      }
    } catch (error) {
      if (requested.kind === 'inventory-delta' && requested.cursor && response?.status === 400)
        errorCode = 'SOURCE_SP_HTTP_400'
      else errorCode = error instanceof PublicError ? error.code : 'DATA_INCOMPLETE'
    }
    const fileKey = artifact ? remoteArtifactKey(id, checksum) : null
    if (fileKey && artifact)
      await c.env.ARCHIVE.put(fileKey, bytes, { httpMetadata: { contentType: artifact.contentType } })
    const stored = await db
      .prepare(`UPDATE remote_amazon_reads SET status=?,finished_at=?,receipt_hash=?,output_json=?,error_code=?
      WHERE id=? AND device_id=? AND status='pending' AND expires_at>?
        AND EXISTS(SELECT 1 FROM (${remoteReadDevice}) d WHERE d.id=? AND d.protocol_version>=?) RETURNING *`)
      .bind(
        errorCode ? 'failed' : 'ready',
        Date.now(),
        checksum,
        errorCode ? null : JSON.stringify(output ?? null),
        errorCode,
        id,
        device.id,
        Date.now(),
        device.id,
        minProtocol,
      )
      .first<RemoteRead>()
    if (stored) return receipt(stored)
    const previous = await get()
    if (fileKey && previous?.receipt_hash !== checksum) await c.env.ARCHIVE.delete(fileKey)
    return receipt(previous)
  })
}
