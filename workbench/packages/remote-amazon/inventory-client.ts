import {
  archiveReportStream,
  normalizeReportStream,
  type ReportPart,
  type SourceIdentity,
} from '../inventory-sync/source'
import { objectKey } from './archive'
import { remotePerformanceIdentity } from './performance'

type Report = {
  id: string
  status: 'pending' | 'ready' | 'failed'
  report_id: string | null
  report_hash: string | null
  compressed: number | null
  report_source_at: string | null
}

const fingerprint = async (generation: string, checkpoint: string) => {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${generation}/${checkpoint}`)),
  )
  digest[6] = (digest[6] & 15) | 64
  digest[8] = (digest[8] & 63) | 128
  const id = Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-')
}

export class RemoteInventoryClient {
  constructor(
    readonly db: D1Database,
    readonly archive: R2Bucket,
    private readonly scope: SourceIdentity,
    private readonly generation: string,
  ) {}

  private async checkScope() {
    const scope = await remotePerformanceIdentity(this.db)
    if (!scope || scope.seller !== this.scope.seller || scope.revision !== this.scope.revision)
      throw new Error('SOURCE_CONNECTION_CHANGED')
  }

  private async report(id: string) {
    await this.checkScope()
    const report = await this.db
      .prepare(`SELECT j.id,j.status,j.report_id,j.report_hash,j.compressed,j.report_source_at
      FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON j.device_id=d.id
      WHERE d.shop='U4' AND d.seller=? AND j.id=? AND j.kind IN ('inventory','listings')
        AND (j.status='ready' OR d.revoked_at IS NULL)`)
      .bind(this.scope.seller, id)
      .first<Report>()
    if (!report) throw new Error('SOURCE_REPORT_JOB_MISSING')
    return report
  }

  async create(kind: ReportPart, checkpoint: string = kind) {
    await this.checkScope()
    const id = await fingerprint(this.generation, checkpoint)
    const claim = await this.db
      .prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,created_at)
      SELECT ?,d.id,?,? FROM remote_amazon_devices d JOIN remote_amazon_u4 u ON u.seller=d.seller
      WHERE d.seller=? AND d.shop='U4' AND d.revoked_at IS NULL AND d.protocol_version>=2
      ON CONFLICT DO NOTHING RETURNING id`)
      .bind(id, kind, Date.now(), this.scope.seller)
      .first<{ id: string }>()
    if (claim) return claim.id
    const existing = await this.db
      .prepare(`SELECT j.id FROM remote_amazon_jobs j JOIN remote_amazon_devices d ON j.device_id=d.id
      WHERE d.shop='U4' AND d.seller=? AND j.kind=? AND (j.id=? OR (j.status='pending' AND d.revoked_at IS NULL))
      ORDER BY (j.id=?) DESC LIMIT 1`)
      .bind(this.scope.seller, kind, id, id)
      .first<{ id: string }>()
    if (existing) return existing.id
    throw new Error('SOURCE_REMOTE_DEVICE_UNAVAILABLE')
  }

  async poll(id: string) {
    const report = await this.report(id)
    return {
      status: report.status === 'pending' ? 'IN_PROGRESS' : report.status === 'ready' ? 'DONE' : 'FATAL',
      documentId: report.report_hash ? report.id : null,
      sourceAt: report.report_source_at,
      sourceReportId: report.report_id,
    }
  }

  async download(documentId: string, archive: R2Bucket, destination: string) {
    const report = await this.report(documentId)
    if (report.status !== 'ready' || !report.report_hash)
      throw new Error('SOURCE_REPORT_DOCUMENT_MISSING')
    const item = await this.archive.get(objectKey(report.id, report.report_hash))
    if (!item) throw new Error('SOURCE_REPORT_DOCUMENT_MISSING')
    const raw = report.compressed ? item.body.pipeThrough(new DecompressionStream('gzip')) : item.body
    const charset = item.customMetadata?.sourceCharset
    const normalized = normalizeReportStream(raw, charset ? 'text/plain; charset=' + charset : null)
    return archiveReportStream(archive, destination, normalized.stream, normalized.sourceCharset)
  }
}
