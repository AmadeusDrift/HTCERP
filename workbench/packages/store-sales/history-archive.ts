import type { WorkflowStep } from 'cloudflare:workers'
import { AmazonUS } from '../amazon/adapter'
import { PublicError } from '../contracts/errors'
import { type SourceIdentity, sourceConnection } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import { parsePerformancePage } from './facts'

export const haulHistoryArchivePrefix = 'haul-history-archive-'
const runPattern = /^haul-history-archive-(\d{4}-\d{2}-\d{2})-to-(\d{4}-\d{2}-\d{2})-(s[a-z0-9]{1,16})$/
const dayMs = 86400000
const hourMs = 3600000
const salesCutoffs = [4, 7, 13, 16, 19, 22, 24]
const atCutoff = (date: string) => Date.parse(date + 'T08:00:00.000Z')
const iso = (time: number) => new Date(time).toISOString()
const dateOf = (time: number) => iso(time).slice(0, 10)
const retry = { retries: { limit: 4, delay: '30 seconds' as const, backoff: 'exponential' as const } }
const archiveDay = (seller: string, date: string) => `haul-sales-history/v1/${seller}/${date}`

export async function archivedHaulWindowUnits(
  bucket: Pick<R2Bucket, 'get'>,
  seller: string,
  from: string,
  through: string,
) {
  const object = await bucket.get(archiveDay(seller, from.slice(0, 10)) + '/manifest.json')
  if (!object) return null
  const manifest = await object.json<{
    version?: number
    seller?: string
    from?: string
    windows?: { to: string; units: number }[]
  }>()
  if (
    manifest?.version !== 1 ||
    manifest.seller !== seller ||
    manifest.from !== from ||
    !Array.isArray(manifest.windows)
  )
    return null
  const units = manifest.windows.find((window) => window.to === through)?.units
  return typeof units === 'number' && Number.isSafeInteger(units) && units >= 0 ? units : null
}

export async function haulHistoryArchiveWorkflow(env: OpsBindings, step: WorkflowStep, id: string) {
  const [, date, throughDate, series] = runPattern.exec(id) ?? []
  if (!date || !throughDate) throw new Error('Invalid Haul history archive ID')
  const fromMs = atCutoff(date)
  const limit = atCutoff(throughDate)
  if (
    !Number.isFinite(fromMs) ||
    !Number.isFinite(limit) ||
    dateOf(fromMs) !== date ||
    dateOf(limit) !== throughDate ||
    fromMs >= limit ||
    limit > Date.now() ||
    limit - fromMs > 732 * dayMs
  ) {
    throw new Error('Invalid Haul history archive range')
  }
  const from = iso(fromMs)
  const through = iso(fromMs + dayMs)
  const identity = await step.do('resolve-seller', retry, async () => {
    const { identity: resolved } = await sourceConnection(env)
    const seriesKey = `haul-sales-history/v1/series/${series}.json`
    await env.ARCHIVE.put(seriesKey, JSON.stringify({ identity: resolved, throughDate }), {
      onlyIf: { etagDoesNotMatch: '*' },
    })
    const record = await (await env.ARCHIVE.get(seriesKey))?.json<{
      identity: SourceIdentity
      throughDate: string
    }>()
    if (
      record?.throughDate !== throughDate ||
      record.identity.seller !== resolved.seller ||
      record.identity.revision !== resolved.revision
    )
      throw new Error('Haul history series connection changed')
    return resolved
  })
  const prefix = archiveDay(identity.seller, date)
  const manifestKey = prefix + '/manifest.json'
  const exists = await step.do(
    'check-completed-day',
    retry,
    async () => !!(await env.ARCHIVE.head(manifestKey)),
  )
  if (!exists) {
    let rows = 0,
      units = 0,
      missingSku = 0,
      cancelledUnits = 0,
      excludedOrders = 0
    const windowUnits = salesCutoffs.map(() => 0)
    let pageToken: string | null = null
    const seen = new Set<string>()
    const seenLines = new Set<string>()
    const pages: string[] = []
    for (let page = 1; ; page++) {
      if (page > 1000) throw new Error('Haul history pagination limit exceeded')
      const token = pageToken
      const key = `${prefix}/${series}/page-${String(page).padStart(4, '0')}.ndjson.gz`
      for (let attempt = 0; ; attempt++) {
        const result = await step.do(`archive-page-${page}-attempt-${attempt}`, retry, async () => {
          const { credentials } = await sourceConnection(env, identity)
          const client = new AmazonUS(credentials, undefined, env.DB, { owner: 'haul-history:' + id })
          let raw: unknown
          try {
            raw = await client.performanceOrders(from, through, 'created', token ?? undefined)
          } catch (error) {
            if (
              error instanceof PublicError &&
              ['SOURCE_THROTTLED', 'SOURCE_RATE_LIMIT'].includes(error.code)
            )
              return { wait: Math.max(30, Math.ceil(error.retryAfterSeconds ?? 60) + 1) }
            throw error
          }
          const parsed = parsePerformancePage(raw, from, through, 'created')
          await sourceConnection(env, identity)
          const unique = new Map<string, Omit<(typeof parsed.lines)[number], 'rawJson'>>()
          for (const { rawJson: _raw, ...line } of parsed.lines) {
            const lineId = JSON.stringify([line.orderId, line.itemId])
            if (!seenLines.has(lineId)) unique.set(lineId, line)
          }
          const lines = [...unique.values()]
          if (lines.length) {
            const text = lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
            const blob = new Blob([text])
            const compressed = await new Response(
              blob.stream().pipeThrough(new CompressionStream('gzip')),
            ).arrayBuffer()
            await env.ARCHIVE.put(key, compressed, {
              httpMetadata: { contentType: 'application/x-ndjson', contentEncoding: 'gzip' },
            })
          }
          return {
            nextToken: parsed.nextToken,
            lineIds: [...unique.keys()],
            rows: lines.length,
            excludedOrders: parsed.excludedOrders,
            units: lines.reduce((sum, line) => sum + line.quantity, 0),
            missingSku: lines.filter((line) => !line.sku).length,
            cancelledUnits: lines.reduce((sum, line) => sum + (line.cancelled ? line.quantity : 0), 0),
            windowUnits: salesCutoffs.map((hours) => {
              const cutoff = iso(fromMs + hours * hourMs)
              return lines.reduce(
                (sum, line) => sum + (line.purchasedAt < cutoff ? line.quantity : 0),
                0,
              )
            }),
          }
        })
        if (result.wait !== undefined) {
          if (attempt >= 120) throw new Error('Haul history is waiting for Amazon quota')
          await step.sleep(`wait-for-history-quota-${page}-${attempt}`, result.wait * 1000)
          continue
        }
        pageToken = result.nextToken
        for (const lineId of result.lineIds) seenLines.add(lineId)
        rows += result.rows
        units += result.units
        missingSku += result.missingSku
        cancelledUnits += result.cancelledUnits
        excludedOrders += result.excludedOrders
        windowUnits.forEach((_, index) => {
          windowUnits[index] += result.windowUnits[index]
        })
        if (result.rows) pages.push(key)
        break
      }
      if (!pageToken) break
      if (seen.has(pageToken)) throw new Error('Amazon returned a repeated Haul history cursor')
      seen.add(pageToken)
      // Keep one lower-priority request every 30s at most, in addition to the shared budget.
      await step.sleep(`space-history-pages-${page}`, '30 seconds')
    }
    await step.do('publish-day-manifest', retry, async () => {
      await sourceConnection(env, identity)
      await env.ARCHIVE.put(
        manifestKey,
        JSON.stringify({
          version: 1,
          seller: identity.seller,
          marketplace: 'ATVPDKIKX0DER',
          program: 'AMAZON_HAUL',
          source: 'amazon-orders-v2026-01-01',
          from,
          through,
          rows,
          units,
          missingSku,
          cancelledUnits,
          excludedOrders,
          pages,
          windows: salesCutoffs.map((hours, index) => ({
            to: iso(fromMs + hours * hourMs),
            units: windowUnits[index],
          })),
          archivedAt: new Date().toISOString(),
        }),
        { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' } },
      )
    })
  }
  if (fromMs + dayMs < limit) {
    const next = `${haulHistoryArchivePrefix}${dateOf(fromMs + dayMs)}-to-${throughDate}-${series}`
    await step.do('start-next-archive-day', retry, async () => {
      try {
        await env.RUNNER.create({ id: next, params: { runId: next } })
      } catch (error) {
        const existing = await env.RUNNER.get(next)
          .then((instance) => instance.status())
          .catch(() => null)
        if (!existing) throw error
      }
    })
  }
  return { from, through, manifestKey, alreadyArchived: exists }
}
