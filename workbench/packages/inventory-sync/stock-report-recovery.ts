import type { WorkflowStep } from 'cloudflare:workers'

type Window = {
  seller: string
  revision: string
  generation: string
  owner: string
  market: string
  watermark: number
  end: number
  maxTarget: number
}
type Report = { run_id: string; report_id: string; source_at: number }
type Progress = Report & {
  etag: string
  bytes: number
  header_json: string
  expected_rows: number
  next_offset: number
  processed_rows: number
}
type Row = { sku: string; sellable: number }
const retry = {
  retries: { limit: 2, delay: '5 seconds', backoff: 'exponential' },
} as const
const maxLine = 1024 * 1024
const owned = `seller=? AND revision=? AND lane='stock' AND lease_id=? AND watermark=?
  AND EXISTS(SELECT 1 FROM inventory_source_current c JOIN inventory_source_runs r ON r.id=c.generation
    WHERE c.seller=inventory_delta_cursors.seller AND c.generation=? AND r.connection_revision=inventory_delta_cursors.revision AND r.state='COMPLETE')
  AND EXISTS(SELECT 1 FROM inventory_delta_settings WHERE singleton=1 AND enabled=1)
  AND EXISTS(SELECT 1 FROM inventory_automatic_settings WHERE singleton=1 AND enabled=1)`
const pathOf = (r: Report) => 'inventory-daily-export/' + r.run_id + '/raw.tsv'

function latestReport(db: D1Database, seller: string, revision: string, floor: number, end: number) {
  return db.prepare(`SELECT id run_id,report_id,ROUND((julianday(report_created_at)-2440587.5)*86400000) source_at
    FROM u2_inventory_refresh_runs WHERE seller=? AND revision=? AND state='complete' AND report_id IS NOT NULL
    AND julianday(report_created_at)>julianday(?/1000.0,'unixepoch') AND julianday(report_created_at)<=julianday(?/1000.0,'unixepoch')
    ORDER BY report_created_at DESC LIMIT 1`).bind(seller, revision, floor, end).first<Report>()
}

export async function stockReportReady(db: D1Database, bucket: R2Bucket, seller: string,
  revision: string, watermark: number, eligibleThrough: number) {
  if (eligibleThrough - watermark < 3600_000) return false
  const report = await latestReport(db, seller, revision,
    Math.max(watermark + 30 * 60_000, eligibleThrough - 24 * 3600_000), eligibleThrough)
  return !!report && ((await bucket.head(pathOf(report)))?.size ?? 0) > 0
}
const fields = ['sku', 'store', 'condition', 'afn-fulfillable-quantity']
function headerOf(line: string) {
  const names = line
    .replace(/^\ufeff/, '')
    .replace(/\r$/, '')
    .split('\t')
  const index = fields.map((k) => names.indexOf(k))
  if (index.includes(-1) || new Set(names).size !== names.length)
    throw Error('STOCK_REPORT_HEADER')
  return { width: names.length, index }
}
type Header = ReturnType<typeof headerOf>
function stockRow(
  line: string,
  h: Header,
  accept: (sku: string) => unknown,
): Row | null {
  if (!line.trim()) return null
  const cols = line.replace(/\r$/, '').split('\t')
  if (cols.length !== h.width) throw Error('STOCK_REPORT_SHAPE')
  const [s, m, c, q] = h.index
  if (cols[m] !== 'Low-Cost Store' || !['New', 'NewItem'].includes(cols[c]))
    return null
  const sku = cols[s]
  if (!sku || sku.length > 512 || sku.trim() !== sku)
    throw Error('STOCK_REPORT_SKU')
  if (!accept(sku) || sku.includes(',')) return null
  if (!/^\d+$/.test(cols[q]) || !Number.isSafeInteger(Number(cols[q])))
    throw Error('STOCK_REPORT_QUANTITY')
  return { sku, sellable: Number(cols[q]) }
}

async function validate(
  bucket: R2Bucket,
  report: Report,
  accept: (sku: string) => unknown,
) {
  const key = pathOf(report),
    head = await bucket.head(key)
  if (!head || head.size <= 0 || head.size > 512 * 1024 * 1024)
    throw Error('STOCK_REPORT_SIZE')
  const obj = await bucket.get(key, { onlyIf: { etagMatches: head.etag } })
  if (!obj || !('body' in obj)) throw Error('STOCK_REPORT_REPLACED')
  const keys = new Set<string>(),
    decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0,
    memory = 0,
    tail = '',
    header: Header | undefined
  const line = (v: string) => {
    if (v.length > maxLine) throw Error('STOCK_REPORT_LINE')
    if (!header) {
      header = headerOf(v)
      return
    }
    const row = stockRow(v, header, accept)
    if (!row) return
    if (keys.has(row.sku)) throw Error('STOCK_REPORT_DUPLICATE')
    memory += 96 + 2 * row.sku.length
    if (memory > 64 * 1024 * 1024) throw Error('STOCK_REPORT_VALIDATION_LIMIT')
    keys.add(row.sku)
  }
  const reader = obj.body.getReader()
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      const lines = (
        tail + decoder.decode(chunk.value, { stream: true })
      ).split('\n')
      tail = lines.pop()!
      if (tail.length > maxLine) throw Error('STOCK_REPORT_LINE')
      for (const v of lines) line(v)
    }
    tail += decoder.decode()
    if (tail) line(tail)
  } finally {
    reader.releaseLock()
  }
  if (!header || !keys.size || bytes !== head.size)
    throw Error('STOCK_REPORT_COVERAGE')
  return {
    etag: head.etag,
    bytes,
    header_json: JSON.stringify(header),
    expected_rows: keys.size,
  }
}

async function readPart(
  bucket: R2Bucket,
  p: Progress,
  offset: number,
  block: number,
  accept: (sku: string) => unknown,
) {
  let size = Math.min(block, p.bytes - offset)
  for (;;) {
    const object = await bucket.get(pathOf(p), {
      range: { offset, length: size },
      onlyIf: { etagMatches: p.etag },
    })
    if (
      !object ||
      !('body' in object) ||
      object.size !== p.bytes ||
      object.etag !== p.etag
    )
      throw Error('STOCK_REPORT_REPLACED')
    const data = new Uint8Array(await object.arrayBuffer())
    if (data.length !== size) throw Error('STOCK_REPORT_SHORT_READ')
    const used = offset + size === p.bytes ? size : data.lastIndexOf(10) + 1
    if (used) {
      const lines = new TextDecoder('utf-8', { fatal: true })
        .decode(data.subarray(0, used))
        .split('\n')
      if (!offset) lines.shift()
      const header: Header = JSON.parse(p.header_json)
      const rows: Row[] = []
      for (const line of lines) {
        const row = stockRow(line, header, accept)
        if (row) rows.push(row)
      }
      return { rows, next: offset + used }
    }
    if (size >= maxLine) throw Error('STOCK_REPORT_LINE')
    size = Math.min(p.bytes - offset, maxLine)
  }
}

export async function recoverStockReport(
  db: D1Database,
  bucket: R2Bucket,
  step: WorkflowStep,
  w: Window,
  accept: (sku: string) => unknown,
  apply: (rows: Row[], sourceAt: number) => Promise<number>,
  verifyConnection: () => Promise<unknown>,
  block = 256 * 1024,
) {
  if (w.end - w.watermark < 60 * 60_000) return null
  const key = [w.seller, w.revision],
    guard = [...key, w.owner, w.watermark, w.generation]
  const progressWhere = 'seller=? AND revision=? AND generation=?'
  const scope = [...key, w.generation]
  const release = () =>
    db
      .prepare(
        `UPDATE inventory_delta_cursors SET lease_until=0 WHERE ${owned}`,
      )
      .bind(...guard)
      .run()
  try {
    const pinned = await step.do('stock-report-select', retry, async () => {
      if (
        !(await db
          .prepare(`SELECT 1 FROM inventory_delta_cursors WHERE ${owned}`)
          .bind(...guard)
          .first())
      )
        return { stop: true } as const
      const prior = await db
        .prepare(`SELECT * FROM inventory_stock_report_recovery WHERE ${progressWhere}
        AND source_at>? AND source_at<=?`)
        .bind(...scope, w.watermark, w.end)
        .first<Progress>()
      let floor = Math.max(w.watermark + 30 * 60_000, w.end - 24 * 3600_000)
      if (prior) {
        const head = await bucket.head(pathOf(prior))
        if (head?.etag === prior.etag && head.size === prior.bytes) return prior
        floor = Math.max(floor, prior.source_at)
      }
      const report = await latestReport(db, w.seller, w.revision, floor, w.end)
      if (!report && prior) throw Error('STOCK_REPORT_REPLACED')
      if (!report) {
        // A lost Amazon page token leaves this window at page zero. Give a known,
        // newer report time to finish before paying to traverse the same pages.
        const pending = await db.prepare(`SELECT 1 FROM u2_inventory_refresh_runs u
            WHERE u.seller=? AND u.revision=? AND u.state='running' AND u.report_id IS NOT NULL
              AND u.upstream_requested_at>? AND u.upstream_requested_at<=?
              AND EXISTS (SELECT 1 FROM inventory_delta_cursors c WHERE c.seller=u.seller AND c.revision=u.revision
                AND c.lane='stock' AND c.page_generation=? AND c.page_through>=?
                AND c.page_count=0 AND c.page_token IS NULL) LIMIT 1`)
            .bind(...key, Math.max(floor, w.end - 2 * 3600_000), w.end, w.generation, w.end - 2 * 3600_000).first()
        if (pending) {
          await release()
          return { waiting: true } as const
        }
        return null
      }
      await verifyConnection()
      const checked = await validate(bucket, report, accept)
      const entry = { ...report, ...checked, next_offset: 0, processed_rows: 0 }
      const save = await db
        .prepare(`INSERT INTO inventory_stock_report_recovery
        (seller,revision,generation,run_id,report_id,source_at,etag,bytes,header_json,expected_rows,next_offset,processed_rows)
        SELECT ?,?,?,?,?,?,?,?,?,?,0,0 WHERE EXISTS(SELECT 1 FROM inventory_delta_cursors WHERE ${owned})
        ON CONFLICT(seller,revision) DO UPDATE SET generation=excluded.generation,run_id=excluded.run_id,
        report_id=excluded.report_id,source_at=excluded.source_at,etag=excluded.etag,bytes=excluded.bytes,
        header_json=excluded.header_json,expected_rows=excluded.expected_rows,next_offset=0,processed_rows=0`)
        .bind(
          ...scope,
          report.run_id,
          report.report_id,
          report.source_at,
          checked.etag,
          checked.bytes,
          checked.header_json,
          checked.expected_rows,
          ...guard,
        )
        .run()
      return save.meta.changes ? entry : ({ stop: true } as const)
    })
    if (!pinned) return null
    if ('waiting' in pinned) return { lane: 'stock', waitingForReport: true }
    if ('stop' in pinned) return { lane: 'stock', superseded: true }
    let offset = pinned.next_offset
    for (let i = 0; offset < pinned.bytes && i < 600; i++) {
      const at = offset
      const next = await step.do(
        'stock-report-bytes-' + at,
        { ...retry, timeout: '10 minutes' },
        async () => {
          const renewed = await db
            .prepare(
              `UPDATE inventory_delta_cursors SET lease_until=? WHERE ${owned}`,
            )
            .bind(Date.now() + 900_000, ...guard)
            .run()
          if (!renewed.meta.changes) return -1
          const current = await db
            .prepare(
              `SELECT next_offset FROM inventory_stock_report_recovery WHERE ${progressWhere} AND run_id=? AND etag=?`,
            )
            .bind(...scope, pinned.run_id, pinned.etag)
            .first<{ next_offset: number }>()
          if (!current || current.next_offset < at) return -1
          if (current.next_offset > at) return current.next_offset
          const part = await readPart(bucket, pinned, at, block, accept)
          // A report is an as-of snapshot. Preserve newer live readings. Existing identical
          // candidates need no new stock event. Never manufacture zero for an absent offer.
          for (let i = 0; i < part.rows.length; i += 1200) {
            const batch = part.rows.slice(i, i + 1200)
            // Screen large reports using indexed lookups. A match here only forwards the
            // SKU to the ordinary business rules, which make the final decision.
            const changed = await db
              .prepare(`WITH incoming AS (
                SELECT value->>'$.sku' sku,value->>'$.sellable' qty FROM json_each(?1)
              )
              SELECT p.sku,p.qty sellable FROM incoming p
              JOIN inventory_automatic_settings settings ON settings.singleton=1
              LEFT JOIN inventory_replenishment_demands d ON d.inventory_key=json_array(?2,?3,'A1C5','Default','GOOD',p.sku)
              LEFT JOIN inventory_automatic_candidates c ON c.generation=?4 AND c.inventory_key=d.inventory_key
              WHERE ((d.inventory_key IS NULL AND p.qty<?5) OR
                (d.observed_at<?6 AND (d.observation_json->>'$.sellable' IS NOT p.qty OR (c.inventory_key IS NULL AND p.qty<?5))))
              AND (d.inventory_key IS NOT NULL
                OR EXISTS(SELECT 1 FROM inventory_source_qualifications q WHERE q.seller=?2 AND q.sku=p.sku
                  AND (q.ordered_generation IS NOT NULL OR (settings.new_listings_enabled=1 AND q.new_generation IS NOT NULL)))
                OR EXISTS(SELECT 1 FROM inventory_high_sales_skus h WHERE h.seller=?2 AND h.sku=p.sku)
                OR EXISTS(SELECT 1 FROM inventory_order_history_qualifications h WHERE h.seller=?2 AND h.sku=p.sku)
                OR EXISTS(SELECT 1 FROM inventory_replenishment_eligibility e WHERE e.sku_key=json_array(?2,?3,'A1C5',p.sku) AND e.ordered_scan_id IS NOT NULL)
                OR EXISTS(SELECT 1 FROM inventory_source_rows r WHERE r.generation=?4 AND r.sku=p.sku
                  AND (r.ordered=1 OR (settings.new_listings_enabled=1 AND r.new_listing=1)))
                OR EXISTS(SELECT 1 FROM inventory_catalog_runs snap JOIN inventory_source_rows r ON r.catalog_scope=snap.scope
                  AND r.sku=p.sku AND r.catalog_seq<=snap.seq WHERE snap.generation=?4
                  AND (r.ordered=1 OR (settings.new_listings_enabled=1 AND r.new_listing=1)))
                OR (settings.rolling_sales_enabled=1 AND (
                  EXISTS(SELECT 1 FROM performance_order_lines f WHERE f.seller=?2 AND f.connection_revision=?7 AND f.sku=p.sku)
                  OR p.sku IN (SELECT target.key FROM inventory_rolling_sales_cache sc,json_each(sc.targets_json) target
                    WHERE sc.seller=?2 AND sc.connection_revision=?7))))`)
              .bind(
                JSON.stringify(batch),
                w.seller,
                w.market,
                w.generation,
                w.maxTarget,
                pinned.source_at,
                w.revision,
              )
              .all<Row>()
            for (let j = 0; j < changed.results.length; j += 250)
              await apply(changed.results.slice(j, j + 250), pinned.source_at)
          }
          const saved = await db
            .prepare(`UPDATE inventory_stock_report_recovery SET next_offset=?,processed_rows=processed_rows+?
          WHERE ${progressWhere} AND run_id=? AND etag=? AND next_offset=? AND EXISTS(SELECT 1 FROM inventory_delta_cursors WHERE ${owned})`)
            .bind(
              part.next,
              part.rows.length,
              ...scope,
              pinned.run_id,
              pinned.etag,
              at,
              ...guard,
            )
            .run()
          return saved.meta.changes ? part.next : -1
        },
      )
      if (next < 0) return { lane: 'stock', superseded: true }
      offset = next
    }
    if (offset < pinned.bytes) {
      await release()
      return { lane: 'stock', partial: true, offset }
    }
    return await step.do('stock-report-complete', retry, async () => {
      await verifyConnection()
      const current = await bucket.head(pathOf(pinned))
      if (current?.etag !== pinned.etag || current.size !== pinned.bytes)
        throw Error('STOCK_REPORT_REPLACED')
      const saved = await db
        .prepare(`UPDATE inventory_delta_cursors SET watermark=?,last_success_at=?,
        tracked_rows=tracked_rows+?,page_generation=NULL,page_through=NULL,page_token=NULL,page_count=0,lease_id='',lease_until=0
        WHERE ${owned} AND EXISTS(SELECT 1 FROM inventory_stock_report_recovery s JOIN u2_inventory_refresh_runs u
        ON u.id=s.run_id AND u.seller=s.seller AND u.revision=s.revision AND u.report_id=s.report_id AND u.state='complete'
        WHERE s.seller=? AND s.revision=? AND s.generation=? AND s.run_id=? AND s.etag=? AND s.source_at=?
        AND s.next_offset=s.bytes AND s.processed_rows=s.expected_rows AND s.expected_rows>0)`)
        .bind(
          pinned.source_at,
          Date.now(),
          pinned.expected_rows,
          ...guard,
          ...scope,
          pinned.run_id,
          pinned.etag,
          pinned.source_at,
        )
        .run()
      if (!saved.meta.changes) {
        if (
          await db
            .prepare(`SELECT 1 FROM inventory_delta_cursors WHERE ${owned}`)
            .bind(...guard)
            .first()
        )
          throw Error('STOCK_REPORT_INCOMPLETE')
        return { lane: 'stock', superseded: true }
      }
      return {
        lane: 'stock',
        report: pinned.report_id,
        matched: pinned.expected_rows,
        through: pinned.source_at,
      }
    })
  } catch (error) {
    if (!(error instanceof Error && error.name === 'WorkflowInternalError'))
      await release()
    throw error
  }
}
