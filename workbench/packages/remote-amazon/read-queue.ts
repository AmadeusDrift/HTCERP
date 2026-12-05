import { PublicError } from '../contracts/errors'
import { artifactInput, remoteArtifactUrl } from './read-artifacts'
import {
  parseReadInput,
  planRemoteRead,
  planRemoteRequest,
  type RemoteReadInput,
  remoteNeedsProtocol4,
  validateReadWindow,
} from './read-catalog'

export type RemoteRead = {
  id: string
  kind: string
  input_json: string
  url: string
  status: 'pending' | 'ready' | 'failed'
  created_at: number
  expires_at: number
  finished_at: number | null
  receipt_hash: string | null
  output_json: string | null
  error_code: string | null
}

export const remoteReadDevice = `SELECT d.id,d.seller,d.protocol_version FROM remote_amazon_devices d JOIN remote_amazon_u4 u ON u.seller=d.seller
  WHERE d.shop='U4' AND d.revoked_at IS NULL AND d.protocol_version>=3
    AND NOT EXISTS(SELECT 1 FROM title_audit_store a WHERE a.singleton=1 AND a.seller=d.seller)`

export async function expireRemoteReads(db: D1Database, deviceId: string, now: number) {
  await db
    .prepare(`UPDATE remote_amazon_reads SET status='failed',error_code='DEVICE_READ_EXPIRED',finished_at=?
    WHERE device_id=? AND status='pending' AND expires_at<=?`)
    .bind(now, deviceId, now)
    .run()
}

export async function readRemoteResult(db: D1Database, id: string, seller?: string, now = Date.now()) {
  const row = await db
    .prepare(`SELECT r.* FROM remote_amazon_reads r
    JOIN remote_amazon_devices d ON d.id=r.device_id AND d.shop='U4' JOIN remote_amazon_u4 u ON u.seller=d.seller
    WHERE r.id=? AND (? IS NULL OR d.seller=?)
    AND NOT EXISTS(SELECT 1 FROM title_audit_store a WHERE a.singleton=1 AND a.seller=d.seller)`)
    .bind(id, seller ?? null, seller ?? null)
    .first<RemoteRead>()
  if (row?.status === 'pending' && row.expires_at <= now)
    return {
      ...row,
      status: 'failed' as const,
      error_code: 'DEVICE_READ_EXPIRED',
      finished_at: row.expires_at,
    }
  return row
}

async function fileUrl(db: D1Database, input: RemoteReadInput, seller: string) {
  const file = artifactInput.safeParse(input)
  if (!file.success) return null
  const source = await readRemoteResult(db, file.data.sourceRead, seller)
  if (!source || source.status !== 'ready')
    throw new PublicError('DATA_INCOMPLETE', 'Amazon 文件尚未准备好。', 409)
  return remoteArtifactUrl(
    file.data,
    JSON.parse(source.input_json),
    JSON.parse(source.output_json ?? 'null'),
  )
}

export async function prepareRemoteTask(db: D1Database, row: RemoteRead, seller: string) {
  const input = parseReadInput(JSON.parse(row.input_json))
  const file = await fileUrl(db, input, seller)
  if (file) {
    if (file !== row.url) throw new PublicError('DATA_INCOMPLETE', 'U4 文件地址已变化。', 502)
    return { id: row.id, kind: input.kind, url: file, method: 'GET' as const }
  }
  const request = await planRemoteRequest(input, seller, row.created_at)
  if (request.url !== row.url) throw new PublicError('DATA_INCOMPLETE', 'U4 请求地址已变化。', 502)
  return { id: row.id, kind: remoteNeedsProtocol4(input.kind) ? input.kind : row.kind, ...request }
}

function queueKind(input: RemoteReadInput) {
  if (input.kind === 'image-file') return 'image'
  if (input.kind === 'weekly-skus' && input.skus[0].includes(',')) return 'listing'
  if (
    ['audit', 'fee-prices', 'weekly-skus', 'weekly-asins', 'weekly-listings'].includes(input.kind) ||
    remoteNeedsProtocol4(input.kind)
  )
    return 'listings'
  return input.kind
}

export async function enqueueRemoteRead(
  db: D1Database,
  value: unknown,
  options: { now?: number; id?: string; seller?: string } = {},
) {
  const now = options.now ?? Date.now()
  const input = validateReadWindow(parseReadInput(value), now)
  const inputJson = JSON.stringify(input)
  if (options.id) {
    const existing = await readRemoteResult(db, options.id, options.seller, now)
    if (existing?.input_json === inputJson) return existing
    if (existing) throw new PublicError('CONFLICT', 'U4 任务内容已变化。', 409)
  }
  const minProtocol = remoteNeedsProtocol4(input.kind) ? 4 : 3
  const device = await db
    .prepare(
      `SELECT * FROM (${remoteReadDevice}) d WHERE (? IS NULL OR d.seller=?) AND d.protocol_version>=?`,
    )
    .bind(options.seller ?? null, options.seller ?? null, minProtocol)
    .first<{ id: string; seller: string }>()
  if (!device)
    throw new PublicError(
      'NOT_CONFIGURED',
      minProtocol === 4
        ? '此查询需要支持文件与评价报告的 U4 采集端。'
        : '请启动支持扩展读取的 U4 采集端（0.4.0 或更新版本）。',
      409,
    )
  const url =
    (await fileUrl(db, input, device.seller)) ?? (await planRemoteRead(input, device.seller, now))
  await expireRemoteReads(db, device.id, now)
  const created = await db
    .prepare(`INSERT INTO remote_amazon_reads(id,device_id,kind,input_json,url,created_at,expires_at)
    SELECT ?,d.id,?,?,?,?,? FROM (${remoteReadDevice}) d WHERE d.id=? AND d.protocol_version>=?
    AND (SELECT COUNT(*) FROM remote_amazon_reads WHERE device_id=d.id AND status='pending')<16
    ON CONFLICT DO NOTHING RETURNING *`)
    .bind(
      options.id ?? crypto.randomUUID(),
      queueKind(input),
      inputJson,
      url,
      now,
      now + 15 * 60000,
      device.id,
      minProtocol,
    )
    .first<RemoteRead>()
  const task =
    created ??
    (await db
      .prepare(`SELECT r.* FROM remote_amazon_reads r JOIN (${remoteReadDevice}) d ON d.id=r.device_id
    WHERE r.device_id=? AND r.input_json=? AND (r.status='pending' OR r.finished_at>=?)
    ORDER BY (r.status='pending') DESC,r.created_at DESC LIMIT 1`)
      .bind(device.id, inputJson, now)
      .first<RemoteRead>())
  if (!task) throw new PublicError('RATE_LIMIT', 'U4 查询队列已满，请稍后再试。', 429)
  return task
}
