import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { sourceConnection } from '../inventory-sync/source'
import { u2InventorySeller } from '../inventory-sync/stock-cache'
import {
  gzipInventoryFile,
  inventoryCsv,
  inventoryFile,
  inventoryGenerations,
  lowCostInventoryFile,
  lowCostStore,
  prepareCachedInventory,
  rawInventoryFile,
} from './cached-files'
import { captainExports } from './captain-exports'
import { dailySalesWindow } from './daily'
import { exportDateRange } from './export-date-range'
import {
  inventoryRefreshFile,
  type MergedInventoryExport,
  rawInventoryRefreshFile,
  readInventoryRefresh,
  readMergedInventoryExport,
} from './inventory-refresh'
import { orderCsv } from './order-csv'

export const exportRoutes = new Hono<AppEnv>()
exportRoutes.use('*', async (c, next) => {
  if (!['operator', 'admin'].includes(c.var.actor.role))
    throw new PublicError('FORBIDDEN', '仅运营和管理员可导出。', 403)
  c.header('Cache-Control', 'private, no-store')
  await next()
})
exportRoutes.route('/captain', captainExports)
function download(filename: string, noTransform = false) {
  return {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + filename + '"',
    'Cache-Control': noTransform ? 'private, no-store, no-transform' : 'private, no-store',
  }
}

function acceptsGzip(header: string | undefined) {
  if (!header) return false
  return /\bgzip\b(?!\s*;\s*q\s*=\s*0(?:\.0*)?\b)/i.test(header)
}

function parseByteRange(header: string | undefined, size: number) {
  if (!header || !size) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return null
  let start: number
  let end: number
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid' as const
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end)
      return 'invalid' as const
  }
  return { offset: start, length: end - start + 1, end }
}

type WorkerResponseInit = ResponseInit & { encodeBody?: 'manual' | 'auto' }

function inventoryFilename(seller: string, lowCost: boolean, timestamp: string) {
  const date = new Date(timestamp).toISOString().replace(/[:.]/g, '-')
  return (
    'spapi-' +
    encodeURIComponent(seller) +
    '-fba-inventory-' +
    (lowCost ? 'low-cost-' : '') +
    date +
    '.csv'
  )
}
exportRoutes.post('/prepare-inventory', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可准备库存缓存。', 403)
  await prepareCachedInventory(c.env)
  return c.json({ ok: true })
})
type InventoryCandidate = {
  key: string
  gzKey: string
  rawKey: string | null
  createdAt: string | null
  timestamp: string
  lowCost: boolean
  mergedThrough: string | null
  mergedSkus: number | null
}

async function inventoryCandidates(
  env: AppEnv['Bindings'],
  identity: { seller: string; revision: string },
  latest: Awaited<ReturnType<typeof readInventoryRefresh>>['latest'],
  merged: MergedInventoryExport | null,
): Promise<InventoryCandidate[]> {
  const runs = await inventoryGenerations(env, identity.seller, identity.revision)
  const lowCost = identity.seller === u2InventorySeller
  const baseCandidates: InventoryCandidate[] = runs.map((run) => {
    const key = lowCost ? lowCostInventoryFile(inventoryFile(run.id)) : inventoryFile(run.id)
    return {
      key,
      gzKey: gzipInventoryFile(key),
      rawKey: rawInventoryFile(run.id),
      createdAt: run.inventory_source_at,
      timestamp: new Date(run.inventory_source_at ?? run.started_at).toISOString(),
      lowCost,
      mergedThrough: null,
      mergedSkus: null,
    }
  })
  if (latest) {
    const key = lowCost
      ? lowCostInventoryFile(inventoryRefreshFile(latest.id))
      : inventoryRefreshFile(latest.id)
    baseCandidates.push({
      key,
      gzKey: gzipInventoryFile(key),
      rawKey: rawInventoryRefreshFile(latest.id),
      createdAt: latest.report_created_at,
      timestamp: new Date(latest.report_created_at ?? latest.requested_at).toISOString(),
      lowCost,
      mergedThrough: null,
      mergedSkus: null,
    })
  }
  baseCandidates.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  if (lowCost && merged) {
    const latestBaseMs = baseCandidates[0] ? Date.parse(baseCandidates[0].timestamp) : 0
    const mergedBaseMs = Date.parse(merged.base_report_created_at)
    const mergedThroughMs = Date.parse(merged.delta_through_at)
    if (
      Number.isFinite(mergedBaseMs) &&
      Number.isFinite(mergedThroughMs) &&
      mergedBaseMs >= latestBaseMs &&
      mergedThroughMs > mergedBaseMs
    ) {
      baseCandidates.unshift({
        key: merged.csv_key,
        gzKey: merged.gz_key,
        rawKey: null,
        createdAt: merged.base_report_created_at,
        timestamp: new Date(mergedThroughMs).toISOString(),
        lowCost: true,
        mergedThrough: new Date(mergedThroughMs).toISOString(),
        mergedSkus: merged.applied_skus,
      })
    }
  }
  return baseCandidates
}
exportRoutes.on(['GET', 'HEAD'], '/inventory.csv', async (c) => {
  const { identity } = await sourceConnection(c.env)
  const [inventory, merged] = await Promise.all([
    readInventoryRefresh(c.env.DB, identity.seller, identity.revision),
    readMergedInventoryExport(c.env.DB, identity.seller, identity.revision),
  ])
  const isHead = c.req.method === 'HEAD'
  const wantGzip = acceptsGzip(c.req.header('accept-encoding'))
  const rangeHeader = c.req.header('range')
  const ifRange = c.req.header('if-range')
  for (const candidate of await inventoryCandidates(c.env, identity, inventory.latest, merged)) {
    const filename = inventoryFilename(identity.seller, candidate.lowCost, candidate.timestamp)
    const gzMeta = wantGzip ? await c.env.ARCHIVE.head?.(candidate.gzKey) : null
    const targetKey = gzMeta ? candidate.gzKey : candidate.key
    const encoding = gzMeta ? 'gzip' : null
    const meta = gzMeta ?? (await c.env.ARCHIVE.head?.(candidate.key))
    if (meta && typeof meta.size === 'number') {
      const headers: Record<string, string> = {
        ...download(filename, Boolean(encoding)),
        Vary: 'Accept-Encoding',
        'Accept-Ranges': 'bytes',
        ...(meta.httpEtag ? { ETag: meta.httpEtag } : {}),
        ...(encoding ? { 'Content-Encoding': encoding } : {}),
      }
      const etagMatches = !ifRange || (Boolean(meta.httpEtag) && ifRange.trim() === meta.httpEtag)
      const parsedRange = etagMatches ? parseByteRange(rangeHeader, meta.size) : null
      if (parsedRange === 'invalid') {
        return new Response(null, {
          status: 416,
          headers: { ...headers, 'Content-Range': 'bytes */' + meta.size },
        })
      }
      if (isHead) {
        const init: WorkerResponseInit = {
          status: parsedRange ? 206 : 200,
          headers: {
            ...headers,
            'Content-Length': String(parsedRange ? parsedRange.length : meta.size),
            ...(parsedRange
              ? { 'Content-Range': `bytes ${parsedRange.offset}-${parsedRange.end}/${meta.size}` }
              : {}),
          },
          ...(encoding ? { encodeBody: 'manual' } : {}),
        }
        return new Response(null, init)
      }
      const file = parsedRange
        ? await c.env.ARCHIVE.get(targetKey, {
            range: { offset: parsedRange.offset, length: parsedRange.length },
          })
        : await c.env.ARCHIVE.get(targetKey)
      if (file?.body) {
        const init: WorkerResponseInit = {
          status: parsedRange ? 206 : 200,
          headers: {
            ...headers,
            'Content-Length': String(parsedRange ? parsedRange.length : file.size),
            ...(parsedRange
              ? { 'Content-Range': `bytes ${parsedRange.offset}-${parsedRange.end}/${meta.size}` }
              : {}),
          },
          ...(encoding ? { encodeBody: 'manual' } : {}),
        }
        return new Response(file.body, init)
      }
    }
    const file = !isHead ? await c.env.ARCHIVE.get(candidate.key) : null
    // Published U2 archives from before this filter still have their original TSV.
    if (isHead) {
      const rawHead =
        candidate.lowCost && candidate.rawKey ? await c.env.ARCHIVE.head?.(candidate.rawKey) : null
      if (rawHead) {
        return new Response(null, {
          status: 200,
          headers: { ...download(filename), Vary: 'Accept-Encoding' },
        })
      }
      continue
    }
    const raw =
      !file && candidate.lowCost && candidate.rawKey ? await c.env.ARCHIVE.get(candidate.rawKey) : null
    const body = file?.body ?? (raw ? inventoryCsv(raw.body, lowCostStore) : null)
    if (body) {
      return new Response(body, {
        headers: {
          ...download(filename),
          Vary: 'Accept-Encoding',
          ...(file && typeof file.size === 'number'
            ? { 'Content-Length': String(file.size), 'Accept-Ranges': 'bytes' }
            : {}),
        },
      })
    }
  }
  throw new PublicError('DATA_INCOMPLETE', '首份库存 CSV 正在等待后台准备。', 409)
})
exportRoutes.get('/orders.csv', async (c) => {
  const day = z.iso.date().safeParse(c.req.query('day'))
  if (!day.success) throw new PublicError('INVALID_INPUT', '请选择美西经营日。', 400)
  const { identity } = await sourceConnection(c.env)
  const { start, end } = dailySalesWindow(day.data)
  const state = await c.env.DB.prepare(
    'SELECT coverage_from,through_at FROM performance_sync_state WHERE seller=? AND connection_revision=?',
  )
    .bind(identity.seller, identity.revision)
    .first<{ coverage_from: string; through_at: string | null }>()
  if (!state?.through_at || start < state.coverage_from || start >= state.through_at)
    throw new PublicError('DATA_INCOMPLETE', '该日尚无可导出的订单缓存。', 409)
  const body = await orderCsv(
    c.env.DB,
    c.var.actor,
    identity,
    start,
    end < state.through_at ? end : state.through_at,
  )
  const partial = end > state.through_at ? '-through-' + state.through_at.replace(/[:.]/g, '-') : ''
  return new Response(body, {
    headers: download(
      'spapi-' + encodeURIComponent(identity.seller) + '-haul-orders-' + day.data + partial + '.csv',
    ),
  })
})
exportRoutes.get('/', (c) => c.redirect('/performance', 302))
exportRoutes.get('/status', async (c) => {
  const { identity } = await sourceConnection(c.env)
  const [inventory, merged] = await Promise.all([
    readInventoryRefresh(c.env.DB, identity.seller, identity.revision),
    readMergedInventoryExport(c.env.DB, identity.seller, identity.revision),
  ])
  let snapshot = ''
  let size = 0
  let inventoryGzipSize: number | null = null
  let inventoryReportCreatedAt: string | null = null
  let inventoryCachedAt: string | null = null
  let inventoryMergedThrough: string | null = null
  let inventoryMergedSkus: number | null = null
  const candidates = await inventoryCandidates(c.env, identity, inventory.latest, merged)
  const resolved = await Promise.all(
    candidates.map(async (candidate) => {
      const file =
        (await c.env.ARCHIVE.head(candidate.key)) ??
        (candidate.lowCost && candidate.rawKey ? await c.env.ARCHIVE.head(candidate.rawKey) : null)
      if (!file) return null
      const gz = await c.env.ARCHIVE.head(candidate.gzKey)
      return { candidate, file, gz }
    }),
  )
  const firstFound = resolved.find((item): item is NonNullable<typeof item> => item !== null)
  if (firstFound) {
    snapshot = new Date(firstFound.candidate.timestamp).toISOString()
    inventoryReportCreatedAt = firstFound.candidate.createdAt
      ? new Date(firstFound.candidate.createdAt).toISOString()
      : null
    inventoryCachedAt = firstFound.file.uploaded.toISOString()
    size = firstFound.file.size
    inventoryGzipSize = firstFound.gz?.size ?? null
    inventoryMergedThrough = firstFound.candidate.mergedThrough
    inventoryMergedSkus = firstFound.candidate.mergedSkus
  }
  const state = await c.env.DB.prepare(
    'SELECT through_at,coverage_from FROM performance_sync_state WHERE seller=? AND connection_revision=?',
  )
    .bind(identity.seller, identity.revision)
    .first<{ through_at: string | null; coverage_from: string }>()
  const through = state?.through_at ?? null
  const shop =
    await c.env.DB.prepare(`SELECT s.title FROM captainbi_stores s JOIN captainbi_connection c ON s.revision=c.nonce
    WHERE s.seller=? AND s.active=1 AND s.country='US' AND s.currency='USD' ORDER BY s.id LIMIT 1`)
      .bind(identity.seller)
      .first<string>('title')
  return c.json({
    shop: shop || identity.seller,
    through,
    snapshot: snapshot || null,
    size,
    inventoryGzipSize,
    inventoryReportCreatedAt,
    inventoryCachedAt,
    inventoryRefreshState: inventory.refresh?.state ?? null,
    inventoryStockThrough: inventory.stockThrough,
    inventoryMergedThrough,
    inventoryMergedSkus,
    ...exportDateRange(through, state?.coverage_from ?? null),
  })
})
