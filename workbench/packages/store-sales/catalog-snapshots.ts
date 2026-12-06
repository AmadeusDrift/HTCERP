import { objectKey as remoteJobObjectKey } from '../remote-amazon/archive'
import { rawInventoryRefreshFile } from './inventory-refresh'

export type CatalogSnapshotRow = {
  shop: 'U2' | 'U4'
  seller: string
  sku_key: string
  sku: string
  asin: string | null
  fnsku: string | null
  listing_status: string | null
  open_date: string | null
  first_seen_at: string
  first_listed_at: string
  sellable_qty: number | null
  reserved_qty: number | null
  inbound_qty: number | null
  total_fba_qty: number | null
  price_cents: number | null
  unit_volume_cuft: number | null
  source_run_id: string | null
  inventory_updated_at: string | null
  listings_updated_at: string | null
  updated_at: string
}

type ParsedInventory = {
  sku: string
  asin: string | null
  fnsku: string | null
  sellableQty: number | null
  reservedQty: number | null
  inboundQty: number | null
  totalFbaQty: number | null
  priceCents: number | null
  unitVolumeCuft: number | null
}

type ParsedListing = {
  sku: string
  asin: string | null
  status: string | null
  openDate: string | null
}

function parseNonNegInt(raw: string): number | null {
  const s = raw.trim()
  if (!s || !/^\d+$/.test(s)) return null
  const n = Number(s)
  return Number.isSafeInteger(n) ? n : null
}

function parsePriceCents(raw: string): number | null {
  const s = raw.trim()
  if (!s || !/^\d+(?:\.\d{1,2})?$/.test(s)) return null
  const n = Math.round(Number(s) * 100)
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

function parseVolumeCuft(rawValue: string, rawUnit: string): number | null {
  const s = rawValue.trim()
  if (!s) return null
  const value = Number(s)
  if (!Number.isFinite(value) || value < 0) return null
  const unit = rawUnit.trim().toLowerCase()
  if (!unit || unit.includes('feet') || unit.includes('foot') || unit === 'ft3' || unit === 'cuft') {
    return Number(value.toFixed(6))
  }
  if (unit.includes('inch') || unit === 'in3') {
    return Number((value / 1728).toFixed(6))
  }
  if (unit.includes('cm') || unit.includes('centimeter')) {
    return Number((value / 28316.8466).toFixed(6))
  }
  if (unit.includes('meter') || unit === 'm3') {
    return Number((value * 35.3147).toFixed(6))
  }
  return Number(value.toFixed(6))
}

export function normalizeAmazonOpenDate(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  // Handle common Amazon TSV open-date formats:
  // "2026-10-12 08:12:00 PDT", "2026-10-12 08:12:00 PST", "2026-10-12T08:12:00Z", "2026-10-12 08:12:00 UTC"
  const tzMap: Record<string, string> = {
    PDT: '-07:00',
    PST: '-08:00',
    EDT: '-04:00',
    EST: '-05:00',
    CDT: '-05:00',
    CST: '-06:00',
    MDT: '-06:00',
    MST: '-07:00',
    UTC: 'Z',
    GMT: 'Z',
  }
  const namedTz = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s+([A-Z]{2,4})$/.exec(value)
  if (namedTz && tzMap[namedTz[3]]) {
    const ms = Date.parse(`${namedTz[1]}T${namedTz[2]}${tzMap[namedTz[3]]}`)
    if (Number.isFinite(ms)) return new Date(ms).toISOString()
  }
  const withOffset = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.exec(
    value,
  )
  if (withOffset) {
    const ms = Date.parse(value.replace(' ', 'T'))
    if (Number.isFinite(ms)) return new Date(ms).toISOString()
  }
  // Date-only fallback (treat as UTC noon to avoid off-by-one day drift)
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(`${value}T12:00:00Z`)
    if (Number.isFinite(ms)) return new Date(ms).toISOString()
  }
  return null
}

async function* iterateTsvLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string[]> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      for (;;) {
        const nl = buffer.indexOf('\n')
        if (nl < 0) break
        const line = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        if (line.trim()) yield line.split('\t')
      }
      if (done) {
        const tail = buffer.replace(/\r$/, '')
        if (tail.trim()) yield tail.split('\t')
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export async function parseAllInventoryTsv(
  body: ReadableStream<Uint8Array>,
): Promise<Map<string, ParsedInventory>> {
  const out = new Map<string, ParsedInventory>()
  let header: string[] | null = null
  const idx = new Map<string, number>()
  for await (const fields of iterateTsvLines(body)) {
    if (!header) {
      header = fields.map((s) =>
        s
          .replace(/^\ufeff/, '')
          .trim()
          .toLowerCase(),
      )
      header.forEach((col, i) => {
        idx.set(col, i)
      })
      continue
    }
    const get = (name: string) => {
      const i = idx.get(name)
      return i === undefined ? '' : (fields[i] ?? '')
    }
    const store = get('store').trim()
    // If store column exists, restrict to Haul ('Low-Cost Store')
    if (idx.has('store') && store !== 'Low-Cost Store') continue
    const sku = get('sku').trim()
    if (!sku || sku.length > 512) continue
    const working = parseNonNegInt(get('afn-inbound-working-quantity')) ?? 0
    const shipped = parseNonNegInt(get('afn-inbound-shipped-quantity')) ?? 0
    const receiving = parseNonNegInt(get('afn-inbound-receiving-quantity')) ?? 0
    const hasInboundCols =
      idx.has('afn-inbound-working-quantity') ||
      idx.has('afn-inbound-shipped-quantity') ||
      idx.has('afn-inbound-receiving-quantity')
    const fnsku = get('fnsku').trim()
    const asin = get('asin').trim()
    out.set(sku.toUpperCase(), {
      sku,
      asin: /^[A-Z0-9]{10}$/.test(asin) ? asin : null,
      fnsku: /^[A-Z0-9]{10}$/.test(fnsku) ? fnsku : null,
      sellableQty: parseNonNegInt(get('afn-fulfillable-quantity')),
      reservedQty: parseNonNegInt(get('afn-reserved-quantity')),
      inboundQty: hasInboundCols ? working + shipped + receiving : null,
      totalFbaQty: parseNonNegInt(get('afn-total-quantity')),
      priceCents: parsePriceCents(get('your-price')),
      unitVolumeCuft: parseVolumeCuft(get('per-unit-volume'), get('unit-of-volume')),
    })
  }
  return out
}

export async function parseAllListingsTsv(
  body: ReadableStream<Uint8Array>,
): Promise<Map<string, ParsedListing>> {
  const out = new Map<string, ParsedListing>()
  let header: string[] | null = null
  const idx = new Map<string, number>()
  for await (const fields of iterateTsvLines(body)) {
    if (!header) {
      header = fields.map((s) =>
        s
          .replace(/^\ufeff/, '')
          .trim()
          .toLowerCase(),
      )
      header.forEach((col, i) => {
        idx.set(col, i)
      })
      continue
    }
    const get = (name: string) => {
      const i = idx.get(name)
      return i === undefined ? '' : (fields[i] ?? '')
    }
    const sku = get('seller-sku').trim()
    if (!sku || sku.length > 512) continue
    const rawStatus = get('status').trim().toLowerCase()
    const status = ['active', 'inactive', 'suppressed', 'closed', 'banned', 'stopped'].includes(
      rawStatus,
    )
      ? rawStatus
      : rawStatus
        ? 'unknown'
        : null
    const asin = (get('asin1') || get('asin')).trim()
    out.set(sku.toUpperCase(), {
      sku,
      asin: /^[A-Z0-9]{10}$/.test(asin) ? asin : null,
      status,
      openDate: normalizeAmazonOpenDate(get('open-date')),
    })
  }
  return out
}

/**
 * Ingests full Haul inventory & merchant listings snapshots from R2 into
 * `performance_sku_catalog_snapshots` without requiring extra Amazon SP-API calls.
 * Locks `open_date` / `first_listed_at` monotonically (earliest known date wins).
 */
async function toStream(obj: R2ObjectBody, compressed = false): Promise<ReadableStream<Uint8Array>> {
  let stream: ReadableStream<Uint8Array>
  if (obj.body && typeof obj.body.getReader === 'function') {
    stream = obj.body
  } else {
    const bytes =
      typeof obj.arrayBuffer === 'function'
        ? new Uint8Array(await obj.arrayBuffer())
        : new TextEncoder().encode(await obj.text())
    stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    })
  }
  return compressed
    ? (stream as unknown as ReadableStream<BufferSource>).pipeThrough(new DecompressionStream('gzip'))
    : stream
}

export async function ingestCatalogSnapshotsFromR2(
  db: D1Database,
  archive: R2Bucket,
  options: {
    shop: 'U2' | 'U4'
    seller: string
    runId: string
    inventoryKey?: string | null
    listingsKey?: string | null
    inventoryCompressed?: boolean
    listingsCompressed?: boolean
    nowIso?: string
  },
): Promise<{ upserted: number; inventoryRows: number; listingRows: number }> {
  const nowIso = options.nowIso ?? new Date().toISOString()
  const [invObj, listObj] = await Promise.all([
    options.inventoryKey ? archive.get(options.inventoryKey) : Promise.resolve(null),
    options.listingsKey ? archive.get(options.listingsKey) : Promise.resolve(null),
  ])
  const inventoryMap = invObj
    ? await parseAllInventoryTsv(await toStream(invObj, options.inventoryCompressed))
    : new Map<string, ParsedInventory>()
  const listingsMap = listObj
    ? await parseAllListingsTsv(await toStream(listObj, options.listingsCompressed))
    : new Map<string, ParsedListing>()
  const keys = new Set<string>([...inventoryMap.keys(), ...listingsMap.keys()])
  if (!keys.size) {
    return { upserted: 0, inventoryRows: inventoryMap.size, listingRows: listingsMap.size }
  }
  const statements: D1PreparedStatement[] = []
  const invAt = invObj ? nowIso : null
  const listAt = listObj ? nowIso : null
  for (const skuKey of keys) {
    const inv = inventoryMap.get(skuKey)
    const list = listingsMap.get(skuKey)
    const sku = inv?.sku ?? list?.sku ?? skuKey
    const asin = inv?.asin ?? list?.asin ?? null
    const openDate = list?.openDate ?? null
    const firstListedAt = openDate ?? nowIso
    statements.push(
      db
        .prepare(`INSERT INTO performance_sku_catalog_snapshots(
          shop,seller,sku_key,sku,asin,fnsku,listing_status,
          open_date,first_seen_at,first_listed_at,
          sellable_qty,reserved_qty,inbound_qty,total_fba_qty,
          price_cents,unit_volume_cuft,source_run_id,
          inventory_updated_at,listings_updated_at,updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(shop,seller,sku_key) DO UPDATE SET
          sku=excluded.sku,
          asin=COALESCE(excluded.asin, performance_sku_catalog_snapshots.asin),
          fnsku=COALESCE(excluded.fnsku, performance_sku_catalog_snapshots.fnsku),
          listing_status=COALESCE(excluded.listing_status, performance_sku_catalog_snapshots.listing_status),
          open_date=CASE
            WHEN performance_sku_catalog_snapshots.open_date IS NULL THEN excluded.open_date
            WHEN excluded.open_date IS NULL THEN performance_sku_catalog_snapshots.open_date
            WHEN excluded.open_date < performance_sku_catalog_snapshots.open_date THEN excluded.open_date
            ELSE performance_sku_catalog_snapshots.open_date
          END,
          first_seen_at=MIN(performance_sku_catalog_snapshots.first_seen_at, excluded.first_seen_at),
          first_listed_at=COALESCE(
            CASE
              WHEN performance_sku_catalog_snapshots.open_date IS NULL THEN excluded.open_date
              WHEN excluded.open_date IS NULL THEN performance_sku_catalog_snapshots.open_date
              WHEN excluded.open_date < performance_sku_catalog_snapshots.open_date THEN excluded.open_date
              ELSE performance_sku_catalog_snapshots.open_date
            END,
            MIN(performance_sku_catalog_snapshots.first_seen_at, excluded.first_seen_at)
          ),
          sellable_qty=CASE WHEN excluded.inventory_updated_at IS NOT NULL THEN excluded.sellable_qty ELSE performance_sku_catalog_snapshots.sellable_qty END,
          reserved_qty=CASE WHEN excluded.inventory_updated_at IS NOT NULL THEN excluded.reserved_qty ELSE performance_sku_catalog_snapshots.reserved_qty END,
          inbound_qty=CASE WHEN excluded.inventory_updated_at IS NOT NULL THEN excluded.inbound_qty ELSE performance_sku_catalog_snapshots.inbound_qty END,
          total_fba_qty=CASE WHEN excluded.inventory_updated_at IS NOT NULL THEN excluded.total_fba_qty ELSE performance_sku_catalog_snapshots.total_fba_qty END,
          price_cents=CASE WHEN excluded.inventory_updated_at IS NOT NULL THEN COALESCE(excluded.price_cents, performance_sku_catalog_snapshots.price_cents) ELSE performance_sku_catalog_snapshots.price_cents END,
          unit_volume_cuft=CASE WHEN excluded.inventory_updated_at IS NOT NULL THEN COALESCE(excluded.unit_volume_cuft, performance_sku_catalog_snapshots.unit_volume_cuft) ELSE performance_sku_catalog_snapshots.unit_volume_cuft END,
          source_run_id=excluded.source_run_id,
          inventory_updated_at=COALESCE(excluded.inventory_updated_at, performance_sku_catalog_snapshots.inventory_updated_at),
          listings_updated_at=COALESCE(excluded.listings_updated_at, performance_sku_catalog_snapshots.listings_updated_at),
          updated_at=excluded.updated_at`)
        .bind(
          options.shop,
          options.seller,
          skuKey,
          sku,
          asin,
          inv?.fnsku ?? null,
          list?.status ?? null,
          openDate,
          nowIso,
          firstListedAt,
          inv?.sellableQty ?? null,
          inv?.reservedQty ?? null,
          inv?.inboundQty ?? null,
          inv?.totalFbaQty ?? null,
          inv?.priceCents ?? null,
          inv?.unitVolumeCuft ?? null,
          options.runId,
          invAt,
          listAt,
          nowIso,
        ),
    )
  }
  for (let offset = 0; offset < statements.length; offset += 80) {
    await db.batch(statements.slice(offset, offset + 80))
  }
  return {
    upserted: keys.size,
    inventoryRows: inventoryMap.size,
    listingRows: listingsMap.size,
  }
}

async function safeFirst<T>(run: () => Promise<T | null> | T | null): Promise<T | null> {
  try {
    return await run()
  } catch {
    return null
  }
}

export async function syncLatestCatalogSnapshotFromRuns(
  db: D1Database,
  archive: R2Bucket,
  shop: 'U2' | 'U4',
  seller: string,
): Promise<{ synced: boolean; runId: string | null; upserted: number }> {
  const [patrolInv, patrolList] = await Promise.all([
    safeFirst(() =>
      db
        .prepare(
          `SELECT id, COALESCE(finished_at, started_at) AS ts FROM inventory_source_runs
           WHERE seller=? AND inventory_status='COMPLETE'
           ORDER BY COALESCE(finished_at, started_at) DESC, started_at DESC LIMIT 1`,
        )
        .bind(seller)
        .first<{ id: string; ts: number }>(),
    ),
    safeFirst(() =>
      db
        .prepare(
          `SELECT id, COALESCE(finished_at, started_at) AS ts FROM inventory_source_runs
           WHERE seller=? AND listings_status='COMPLETE'
           ORDER BY COALESCE(finished_at, started_at) DESC, started_at DESC LIMIT 1`,
        )
        .bind(seller)
        .first<{ id: string; ts: number }>(),
    ),
  ])

  let invSource: { id: string; key: string; ts: number; compressed: boolean } | null = patrolInv
    ? {
        id: patrolInv.id,
        key: `inventory-source/${patrolInv.id}/inventory/raw.tsv`,
        ts: patrolInv.ts,
        compressed: false,
      }
    : null
  let listSource: { id: string; key: string; ts: number; compressed: boolean } | null = patrolList
    ? {
        id: patrolList.id,
        key: `inventory-source/${patrolList.id}/listings/raw.tsv`,
        ts: patrolList.ts,
        compressed: false,
      }
    : null

  if (shop === 'U2') {
    const rollingInv = await safeFirst(() =>
      db
        .prepare(
          `SELECT id, report_created_at, requested_at FROM u2_inventory_refresh_runs
           WHERE seller=? AND state='complete'
           ORDER BY COALESCE(report_created_at, requested_at) DESC LIMIT 1`,
        )
        .bind(seller)
        .first<{ id: string; report_created_at: string | null; requested_at: string }>(),
    )
    if (rollingInv) {
      const ts = Date.parse(rollingInv.report_created_at ?? rollingInv.requested_at) || 0
      if (!invSource || ts >= invSource.ts) {
        invSource = {
          id: rollingInv.id,
          key: rawInventoryRefreshFile(rollingInv.id),
          ts,
          compressed: false,
        }
      }
    }
  } else if (shop === 'U4') {
    const [remoteInv, remoteList] = await Promise.all([
      safeFirst(() =>
        db
          .prepare(
            `SELECT j.id, j.report_hash, j.compressed, j.finished_at, j.report_source_at
             FROM remote_amazon_jobs j
             JOIN remote_amazon_devices d ON d.id=j.device_id AND d.shop='U4'
             WHERE d.seller=? AND j.kind='inventory' AND j.status='ready' AND j.report_hash IS NOT NULL
             ORDER BY COALESCE(j.finished_at, j.created_at) DESC LIMIT 1`,
          )
          .bind(seller)
          .first<{
            id: string
            report_hash: string
            compressed: number
            finished_at: number | null
            report_source_at: string | null
          }>(),
      ),
      safeFirst(() =>
        db
          .prepare(
            `SELECT j.id, j.report_hash, j.compressed, j.finished_at, j.report_source_at
             FROM remote_amazon_jobs j
             JOIN remote_amazon_devices d ON d.id=j.device_id AND d.shop='U4'
             WHERE d.seller=? AND j.kind='listings' AND j.status='ready' AND j.report_hash IS NOT NULL
             ORDER BY COALESCE(j.finished_at, j.created_at) DESC LIMIT 1`,
          )
          .bind(seller)
          .first<{
            id: string
            report_hash: string
            compressed: number
            finished_at: number | null
            report_source_at: string | null
          }>(),
      ),
    ])
    if (remoteInv) {
      const ts =
        remoteInv.finished_at ??
        (remoteInv.report_source_at ? Date.parse(remoteInv.report_source_at) : 0)
      if (!invSource || ts >= invSource.ts) {
        invSource = {
          id: remoteInv.id,
          key: remoteJobObjectKey(remoteInv.id, remoteInv.report_hash),
          ts,
          compressed: Boolean(remoteInv.compressed),
        }
      }
    }
    if (remoteList) {
      const ts =
        remoteList.finished_at ??
        (remoteList.report_source_at ? Date.parse(remoteList.report_source_at) : 0)
      if (!listSource || ts >= listSource.ts) {
        listSource = {
          id: remoteList.id,
          key: remoteJobObjectKey(remoteList.id, remoteList.report_hash),
          ts,
          compressed: Boolean(remoteList.compressed),
        }
      }
    }
  }

  if (!invSource && !listSource) return { synced: false, runId: null, upserted: 0 }
  const compositeRunId = `inv:${invSource?.id ?? 'none'}|list:${listSource?.id ?? 'none'}`
  const already = await db
    .prepare(
      `SELECT 1 FROM performance_sku_catalog_snapshots
       WHERE shop=? AND seller=? AND source_run_id=? LIMIT 1`,
    )
    .bind(shop, seller, compositeRunId)
    .first()
  if (already) return { synced: false, runId: compositeRunId, upserted: 0 }
  const result = await ingestCatalogSnapshotsFromR2(db, archive, {
    shop,
    seller,
    runId: compositeRunId,
    inventoryKey: invSource?.key ?? null,
    listingsKey: listSource?.key ?? null,
    inventoryCompressed: invSource?.compressed ?? false,
    listingsCompressed: listSource?.compressed ?? false,
  })
  return { synced: result.upserted > 0, runId: compositeRunId, upserted: result.upserted }
}

export async function readCatalogSnapshots(
  db: D1Database,
  shop: 'U2' | 'U4',
  seller: string,
): Promise<Map<string, CatalogSnapshotRow>> {
  const { results } = await db
    .prepare('SELECT * FROM performance_sku_catalog_snapshots WHERE shop=? AND seller=?')
    .bind(shop, seller)
    .all<CatalogSnapshotRow>()
  return new Map(results.map((row) => [row.sku_key, row]))
}
