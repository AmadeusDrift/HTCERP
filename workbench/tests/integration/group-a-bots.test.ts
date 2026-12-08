import type { WorkflowStep } from 'cloudflare:workers'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppEnv } from '../../apps/api/src/bindings'
import { AmazonUS } from '../../packages/amazon/adapter'
import { PublicError } from '../../packages/contracts/errors'
import { drainGroupNotifications, wecomTextBytes } from '../../packages/group-notifications/delivery'
import { groupNotificationRoutes } from '../../packages/group-notifications/routes'
import {
  type GroupAFbaSnapshot,
  groupAFbaScheduleSlot,
  groupAFbaSeries,
  groupAFbaSnapshotKey,
  groupAFbaWorkflow,
  matchGroupAFbaSeries,
  scheduleGroupAFbaFees,
  summarizeGroupAFbaFees,
} from '../../packages/store-sales/a-fba-fees'
import { renderGroupAFbaReportPngs } from '../../packages/store-sales/a-fba-fees-image'
import { aTeamSalesMessages } from '../../packages/store-sales/a-team'
import { abProductName } from '../../packages/store-sales/ab-team'
import type { FeeRow } from '../../packages/store-sales/c-shirt-fees'
import {
  aggregateDailySales,
  dailySalesWindow,
  groupASalesWindow,
} from '../../packages/store-sales/daily'
import { rankedProductName, rankingProductName } from '../../packages/store-sales/jit-ranking'
import { dailySalesWorkflow, scheduleGroupASales } from '../../packages/store-sales/jobs'
import { investigationFixture } from './assistant-run-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const encoder = new TextEncoder()

function mockMd5Digest() {
  const realDigest = crypto.subtle.digest.bind(crypto.subtle)
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name
    if (name.toUpperCase() === 'MD5') {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array()
      const hash = createHash('md5').update(view).digest()
      return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength)
    }
    return realDigest(algorithm, data)
  })
}

function createBinaryArchive() {
  const objects = new Map<string, Uint8Array>()
  const archive = {
    objects,
    head: async (key: string) => (objects.has(key) ? { key, size: objects.get(key)!.byteLength } : null),
    put: async (
      key: string,
      value: Uint8Array | string,
      opts?: { onlyIf?: { etagDoesNotMatch?: string } },
    ) => {
      if (opts?.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null
      objects.set(
        key,
        typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value),
      )
      return { key }
    },
    get: async (key: string) => {
      const bytes = objects.get(key)
      if (!bytes) return null
      const copy = bytes.slice()
      return {
        size: copy.byteLength,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(copy)
            controller.close()
          },
        }),
        arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
        json: async () => JSON.parse(new TextDecoder().decode(copy)),
      }
    },
  }
  return archive
}

describe('Group A sales ranking bot & prefix names', () => {
  it('resolves all six newly registered prefix names for both JIT and FBA SKUs without prefix collisions', () => {
    const samples: [sku: string, expected: string][] = [
      ['HUVT-MBGJ-1520-001', '木板门牌1520'],
      ['HUVT-MBGJ-1520-JIT-009', '木板门牌1520'],
      ['HUVT-MBGJ-1520H-JIT-00037', '木板门牌1520'],
      ['HUVT-MBGJ-1520S-JIT-00422', '木板门牌1520'],
      ['HUVT-SBD-2025H-002', '鼠标垫2025横'],
      ['HUVT-SBD-2025H-JIT-012', '鼠标垫2025横'],
      ['HUVT-SBD-2025S-003', '鼠标垫2025竖'],
      ['HUVT-SBD-2025Y-001', ''],
      ['HUVT-SBD-20Y-004', '圆形鼠标垫20'],
      ['HUNI-ML90180-005', '门帘90180'],
      ['HUNI-ML90180SD-JIT-00375', '门帘90180'],
      ['HUNI-MT10070-JIT-006', '法兰绒毯100*70'],
    ]
    for (const [sku, expected] of samples) {
      if (!expected) {
        expect(rankedProductName(sku)).toBeUndefined()
        continue
      }
      expect(abProductName(sku)).toBe(expected)
      expect(rankedProductName(sku)).toBe(expected)
    }
    expect(rankingProductName('HUVT-CSJ40600-JIT-00001')).toBeUndefined()
  })

  it('splits Group A into separate JIT TOP 20 and FBA TOP 20 rankings without affecting AB team totals', () => {
    const items = [
      { id: '1', sku: 'HUVT-ZT-4545-JIT-001', units: 25 },
      { id: '2', sku: 'HUNI-GT70100-JIT-002', units: 15 },
      { id: '3', sku: 'HUVT-SBD-2025H-001', units: 30 },
      { id: '4', sku: 'HUNI-ML90180-002', units: 10 },
      { id: '5', sku: 'HUVT-MBGJ-1520-003', units: 20 },
      // Group B & C SKUs should be excluded from Group A
      { id: '6', sku: 'HUAB-YKLBD-JIT-001', units: 50 },
      { id: '7', sku: 'HUC.FXTC-JIT-001', units: 40 },
    ]
    const report = aggregateDailySales(
      '2026-12-07',
      [{ id: 'o1', items }],
      (sku) => (sku.startsWith('HUAB-YKLBD') ? 'b' : sku.startsWith('HUC.') ? 'c' : 'a'),
      { a: ['a'], b: ['b'], c: ['c'] },
    )
    expect(report.a?.units).toBe(100)
    expect(report.b?.units).toBe(50)
    expect(report.aSkuUnits?.reduce((s, [, u]) => s + u, 0)).toBe(100)
    expect(report.abSkuUnits?.reduce((s, [, u]) => s + u, 0)).toBe(150)

    const messages = aTeamSalesMessages({ ...report, window: dailySalesWindow('2026-12-07') })
    expect(messages).toHaveLength(2)
    const [jitMsg, fbaMsg] = messages!
    expect(jitMsg).toContain('【A组销量排行｜美国站 Haul U2 · JIT TOP 20】')
    expect(jitMsg).toContain('A 组 JIT：40 件 · 占 A 组总销量 40.00%（A 组总计 100 件）')
    expect(jitMsg).toContain('1. 抱枕套｜25 件｜62.50%')
    expect(jitMsg).toContain('2. 挂毯70*100｜15 件｜37.50%')
    expect(jitMsg).not.toContain('鼠标垫2025横')
    expect(jitMsg).not.toContain('亚克力杯垫')

    expect(fbaMsg).toContain('【A组销量排行｜美国站 Haul U2 · FBA TOP 20】')
    expect(fbaMsg).toContain('A 组 FBA：60 件 · 占 A 组总销量 60.00%（A 组总计 100 件）')
    expect(fbaMsg).toContain('1. 鼠标垫2025横｜30 件｜50.00%')
    expect(fbaMsg).toContain('2. 木板门牌1520｜20 件｜33.33%')
    expect(fbaMsg).toContain('3. 门帘90180｜10 件｜16.67%')
    expect(fbaMsg).not.toContain('抱枕套')
    expect(encoder.encode(jitMsg).length).toBeLessThanOrEqual(wecomTextBytes)
    expect(encoder.encode(fbaMsg).length).toBeLessThanOrEqual(wecomTextBytes)
  })

  it('triggers Group A sales only at Beijing 08:00 and 16:10 when enabled', async () => {
    expect(groupASalesWindow(Date.parse('2026-12-07T00:00:00Z'))).toMatchObject({
      start: '2026-12-06T08:00:00.000Z',
      end: '2026-12-07T00:00:00.000Z',
      includeDaily: false,
    })
    expect(groupASalesWindow(Date.parse('2026-12-07T08:00:00Z'))).toMatchObject({
      start: '2026-12-06T08:00:00.000Z',
      end: '2026-12-07T08:00:00.000Z',
      includeDaily: true,
    })
    expect(groupASalesWindow(Date.parse('2026-12-07T08:10:00Z'))).toBeNull()

    const { db, env } = investigationFixture()
    const create = vi.fn().mockResolvedValue({ id: 'ok' })
    const runnerEnv = {
      ...env,
      RUNNER: { create, get: vi.fn() },
    } as unknown as Parameters<typeof scheduleGroupASales>[0]
    try {
      // Disabled route -> never schedules
      await scheduleGroupASales(runnerEnv, Date.parse('2026-12-07T00:00:00Z'))
      await scheduleGroupASales(runnerEnv, Date.parse('2026-12-07T08:10:00Z'))
      expect(create).not.toHaveBeenCalled()

      // Enable daily-sales-a
      db.prepare(
        "INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('grp-a','A 组销量群','key-a',1)",
      ).run()
      db.prepare("INSERT INTO notification_routes VALUES('daily-sales-a','grp-a','now')").run()

      // Beijing 16:00 (UTC 08:00) must wait until 16:10
      await scheduleGroupASales(runnerEnv, Date.parse('2026-12-07T08:00:00Z'))
      expect(create).not.toHaveBeenCalled()

      // Beijing 08:00 (UTC 00:00) -> 16h window
      await scheduleGroupASales(runnerEnv, Date.parse('2026-12-07T00:00:00Z'))
      expect(create).toHaveBeenCalledWith({
        id: `daily-sales-slot-a-${Date.parse('2026-12-07T00:00:00Z')}`,
        params: {
          runId: `daily-sales-slot-a-${Date.parse('2026-12-07T00:00:00Z')}`,
          salesTick: Date.parse('2026-12-07T00:00:00Z'),
        },
      })

      // Beijing 16:10 (UTC 08:10) -> 24h window cut off at 16:00 Beijing (08:00 UTC)
      await scheduleGroupASales(runnerEnv, Date.parse('2026-12-07T08:10:00Z'))
      expect(create).toHaveBeenCalledWith({
        id: `daily-sales-slot-a-${Date.parse('2026-12-07T08:00:00Z')}`,
        params: {
          runId: `daily-sales-slot-a-${Date.parse('2026-12-07T08:00:00Z')}`,
          salesTick: Date.parse('2026-12-07T08:00:00Z'),
        },
      })
    } finally {
      db.close()
    }
  })

  it('keeps daily-sales-a and fba-fees-a webhooks isolated and supports preview, trial, and activation', async () => {
    mockMd5Digest()
    const { db, env } = investigationFixture()
    const archive = createBinaryArchive()
    const bindings = {
      ...env,
      ARCHIVE: archive as unknown as R2Bucket,
      CONNECTIONS_KEY: '34'.repeat(32),
      RUNNER: { create: vi.fn() } as unknown as AppEnv['Bindings']['RUNNER'],
    }
    const app = new Hono<AppEnv>()
    app.onError((error, c) => {
      if (error instanceof PublicError) return c.text(error.message, error.status as 400 | 404 | 409)
      throw error
    })
    app.route('/', groupNotificationRoutes)
    const post = (path: string, body: unknown) =>
      app.request(
        path,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
        bindings,
      )
    try {
      const salesHook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=group-a-sales-hook'
      const fbaHook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=group-a-fba-hook'
      const salesGroupRes = await post('/groups', {
        name: 'A 组销量排行群',
        webhookUrl: salesHook,
        aTeamSales: true,
      })
      expect(salesGroupRes.status).toBe(201)
      const { id: salesGroupId } = (await salesGroupRes.json()) as { id: string }

      const fbaGroupRes = await post('/groups', {
        name: 'A 组 FBA 监控群',
        webhookUrl: fbaHook,
        aTeamFba: true,
      })
      expect(fbaGroupRes.status).toBe(201)
      const { id: fbaGroupId } = (await fbaGroupRes.json()) as { id: string }

      // Cannot enable before trial
      expect((await post('/services/daily-sales-a', { groupId: salesGroupId })).status).toBe(409)
      expect((await post('/services/fba-fees-a', { groupId: fbaGroupId })).status).toBe(409)

      // Seed sales run with aSkuUnits
      db.prepare(
        "INSERT INTO daily_sales_runs(id,report_date,status,report_json,updated_at) VALUES('run-a','2026-12-07','ready',?,'2026-12-07T00:05:00Z')",
      ).run(
        JSON.stringify({
          date: '2026-12-07',
          window: { start: '2026-12-06T08:00:00.000Z', end: '2026-12-07T00:00:00.000Z' },
          haul: { units: 20 },
          jit: { units: 12 },
          a: { units: 20 },
          b: { units: 0 },
          c: { units: 0 },
          jimei: { units: 0 },
          teamJit: { a: { units: 12 }, b: { units: 0 }, c: { units: 0 } },
          unassignedUnits: 0,
          aSkuUnits: [
            ['HUVT-ZT-4545-JIT-001', 12, 'Vita'],
            ['HUVT-SBD-2025H-001', 8, 'Vita'],
          ],
        }),
      )

      const salesStatus = await app.request('/daily-sales-a', {}, bindings)
      expect(salesStatus.status).toBe(200)
      const salesPayload = (await salesStatus.json()) as { preview: string }
      expect(salesPayload.preview).toContain('A组销量排行｜美国站 Haul U2 · JIT TOP 20')
      expect(salesPayload.preview).toContain('A组销量排行｜美国站 Haul U2 · FBA TOP 20')
      expect(salesPayload.preview).toContain('鼠标垫2025横｜8 件')

      const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ errcode: 0 }),
      )
      vi.stubGlobal('fetch', send)

      // Trial daily-sales-a -> sends 2 text messages to salesHook
      expect((await post(`/groups/${salesGroupId}/trial`, { service: 'daily-sales-a' })).status).toBe(
        202,
      )
      await drainGroupNotifications(bindings)
      expect(send).toHaveBeenCalledTimes(2)
      expect(String(send.mock.calls[0][0])).toBe(salesHook)
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text.content).toContain(
        '【测试】【A组销量排行',
      )

      // Enable daily-sales-a
      expect((await post('/services/daily-sales-a', { groupId: salesGroupId })).ok).toBe(true)

      // Seed ready FBA preview run with rendered PNGs
      const summary = summarizeGroupAFbaFees({
        day: '2026-12-07',
        scope: 'SELLER/1',
        observed: '2026-12-07T01:00:00Z',
        coverageFrom: '2026-11-01T00:00:00Z',
        throughAt: '2026-12-07T00:50:00Z',
        rows: [
          {
            sku: 'HUVT-ZT-4545-001',
            asin: 'B000000001',
            price: 6.99,
            cents: 177,
            at: '2026-12-07T01:00:00Z',
            error: null,
          },
          {
            sku: 'HUVT-ZT-4545-002',
            asin: 'B000000002',
            price: 6.99,
            cents: 177,
            at: '2026-12-07T01:00:00Z',
            error: null,
          },
          {
            sku: 'HUVT-ZT-4545-003',
            asin: 'B000000003',
            price: 6.99,
            cents: 177,
            at: '2026-12-07T01:00:00Z',
            error: null,
          },
          {
            sku: 'HUVT-ZT-4545-004',
            asin: 'B000000004',
            price: 6.99,
            cents: 177,
            at: '2026-12-07T01:00:00Z',
            error: null,
          },
          {
            sku: 'HUVT-ZT-4545-005',
            asin: 'B000000005',
            price: 6.99,
            cents: 177,
            at: '2026-12-07T01:00:00Z',
            error: null,
          },
          {
            sku: 'HUVT-ZT-4545-006',
            asin: 'B000000006',
            price: 6.99,
            cents: 348,
            at: '2026-12-07T01:00:00Z',
            error: null,
          },
        ],
      })
      const pngs = await renderGroupAFbaReportPngs(summary)
      expect(pngs).toHaveLength(2)
      const fbaRunId = 'group-a-fba-fees-preview-2026-12-07-00000000-0000-4000-8000-000000000099'
      const keys: string[] = []
      for (const img of pngs) {
        const key = `reports/a-team-fba/v1/2026-12-07/test/${img.name}.png`
        await archive.put(key, img.png)
        keys.push(key)
      }
      db.prepare(
        `INSERT INTO group_a_fba_fee_runs(id,report_date,status,snapshot_key,summary_text,image_keys_json,updated_at)
         VALUES(?,'2026-12-07','ready','snap',?,?,'2026-12-07T01:00:00Z')`,
      ).run(fbaRunId, summary.summaryText, JSON.stringify(keys))

      // Preview endpoint returns text + 2 image URLs, and image endpoint serves valid PNGs
      const fbaStatusRes = await app.request('/fba-fees-a', {}, bindings)
      expect(fbaStatusRes.status).toBe(200)
      const fbaStatus = (await fbaStatusRes.json()) as {
        preview: { summaryText: string; images: { index: number; title: string; url: string }[] }
      }
      expect(fbaStatus.preview.summaryText).toContain('HUVT-ZT-4545-006')
      expect(fbaStatus.preview.images).toHaveLength(2)

      const imgRes = await app.request(`/fba-fees-a/runs/${fbaRunId}/images/0`, {}, bindings)
      expect(imgRes.status).toBe(200)
      expect(imgRes.headers.get('content-type')).toBe('image/png')
      const pngBytes = new Uint8Array(await imgRes.arrayBuffer())
      expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])

      // Cannot share salesGroupId with fba-fees-a
      expect((await post('/services/fba-fees-a', { groupId: salesGroupId })).status).toBe(409)

      // Trial fba-fees-a -> sends 1 text + 2 images to fbaHook
      send.mockClear()
      expect((await post(`/groups/${fbaGroupId}/trial`, { service: 'fba-fees-a' })).status).toBe(202)
      await drainGroupNotifications(bindings)
      expect(send).toHaveBeenCalledTimes(3)
      expect(send.mock.calls.every(([url]) => String(url) === fbaHook)).toBe(true)
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).msgtype).toBe('text')
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text.content).toContain(
        '【测试】【A组 FBA 配送费异常日报】',
      )
      expect(JSON.parse(String(send.mock.calls[1][1]?.body)).msgtype).toBe('image')
      expect(JSON.parse(String(send.mock.calls[2][1]?.body)).msgtype).toBe('image')

      // Enable fba-fees-a after trial succeeds
      expect((await post('/services/fba-fees-a', { groupId: fbaGroupId })).ok).toBe(true)
    } finally {
      db.close()
    }
  })
})

describe('Group A FBA fee monitor & table image renderer', () => {
  it('matches all 19 configured prefixes cleanly while excluding J1T and non-boundary collisions', () => {
    expect(groupAFbaSeries).toHaveLength(19)
    for (const item of groupAFbaSeries) {
      expect(matchGroupAFbaSeries(`${item.prefix}-001`)?.prefix).toBe(item.prefix)
      expect(matchGroupAFbaSeries(`${item.prefix}-JIT-009`)?.prefix).toBe(item.prefix)
      expect(matchGroupAFbaSeries(`${item.prefix}-J1T-009`)).toBeNull()
    }
    expect(matchGroupAFbaSeries('HUVT-MBGJ-1520H-JIT-00037')?.prefix).toBe('HUVT-MBGJ-1520')
    expect(matchGroupAFbaSeries('HUVT-MBGJ-1520S-JIT-00422')?.prefix).toBe('HUVT-MBGJ-1520')
    expect(matchGroupAFbaSeries('HUNI-ML90180SD-JIT-00375')?.prefix).toBe('HUNI-ML90180')
    expect(matchGroupAFbaSeries('HUVT-CSJ40600-001')).toBeNull()
    expect(matchGroupAFbaSeries('HUVT-SBD-2025HY-001')).toBeNull()
    expect(matchGroupAFbaSeries('HUC.TX-BLACK-001')).toBeNull()
  })

  it('detects per-series high outliers and 7-day fee changes and renders crisp PNG tables under 2MB', async () => {
    const nowIso = '2026-12-07T01:00:00Z'
    const mk = (sku: string, asin: string, cents: number, price = 6.99): FeeRow => ({
      sku,
      asin,
      price,
      cents,
      at: nowIso,
      error: null,
    })
    const priorRows = [
      mk('HUVT-ZT-4545-001', 'B000000101', 177),
      mk('HUNI-MT150100-001', 'B000000201', 177, 8.99),
      mk('HUVT.DD-3860-001', 'B000000301', 295, 9.99),
    ]
    const priorSnap: GroupAFbaSnapshot = {
      ...summarizeGroupAFbaFees({
        day: '2026-12-06',
        scope: 'SELLER/1',
        observed: '2026-12-06T01:00:00Z',
        coverageFrom: '2026-11-01T00:00:00Z',
        throughAt: '2026-12-06T00:50:00Z',
        rows: priorRows,
      }),
      imageKeys: [],
    }
    const todayRows = [
      // HUVT-ZT: 5 normal @ $1.77 + 1 high outlier @ $3.48 (< 20%)
      mk('HUVT-ZT-4545-001', 'B000000101', 177),
      mk('HUVT-ZT-4545-002', 'B000000102', 177),
      mk('HUVT-ZT-4545-003', 'B000000103', 177),
      mk('HUVT-ZT-4545-004', 'B000000104', 177),
      mk('HUVT-ZT-4545-005', 'B000000105', 177),
      mk('HUVT-ZT-4545-006', 'B000000106', 348),
      // HUNI-MT150100: price unchanged, fee jumped $1.77 -> $2.95
      mk('HUNI-MT150100-001', 'B000000201', 295, 8.99),
      // HUVT.DD-3860: fee dropped $2.95 -> $1.77, price changed
      mk('HUVT.DD-3860-001', 'B000000301', 177, 7.99),
    ]
    const report = summarizeGroupAFbaFees({
      day: '2026-12-07',
      scope: 'SELLER/1',
      observed: nowIso,
      coverageFrom: '2026-11-01T00:00:00Z',
      throughAt: '2026-12-07T00:50:00Z',
      rows: todayRows,
      pendingByPrefix: { 'HUVT-SBD-2025H': 3 },
      history: [priorSnap],
    })

    expect(report.highs.map((h) => h.sku)).toEqual(['HUVT-ZT-4545-006'])
    expect(report.changes.map((c) => [c.sku, c.diff])).toEqual([
      ['HUNI-MT150100-001', 118],
      ['HUVT.DD-3860-001', -118],
    ])
    expect(report.pendingTotal).toBe(3)
    expect(report.summaryText).toContain('费用偏高 1 款，运费涨跌 2 款')
    expect(report.summaryText).toContain('HUVT-ZT-4545-006')
    expect(report.summaryText).toContain('HUNI-MT150100-001')
    expect(encoder.encode(report.summaryText).length).toBeLessThanOrEqual(wecomTextBytes)

    const pngs = await renderGroupAFbaReportPngs(report)
    expect(pngs.map((p) => p.name)).toEqual(['overview', 'anomalies'])
    for (const img of pngs) {
      expect(Array.from(img.png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
      expect(img.png.byteLength).toBeGreaterThan(10_000)
      expect(img.png.byteLength).toBeLessThan(2 * 1024 * 1024)
    }

    // No anomalies -> renders only the overview image
    const cleanReport = summarizeGroupAFbaFees({
      day: '2026-12-07',
      scope: 'SELLER/1',
      observed: nowIso,
      coverageFrom: '2026-11-01T00:00:00Z',
      throughAt: '2026-12-07T00:50:00Z',
      rows: todayRows.slice(0, 5),
      history: [],
    })
    const cleanPngs = await renderGroupAFbaReportPngs(cleanReport)
    expect(cleanPngs.map((p) => p.name)).toEqual(['overview'])
    expect(cleanReport.summaryText).toContain('全部 19 个系列今日均无费用偏高或运费涨跌')
  })

  it('warms up at 07:30/15:40 Beijing and delivers once at 08:00/16:10 Beijing via scheduleGroupAFbaFees', async () => {
    mockMd5Digest()
    const { db, env } = investigationFixture()
    const archive = createBinaryArchive()
    const create = vi.fn().mockResolvedValue({ id: 'ok' })
    const hook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=group-a-fba-sched'
    const runnerEnv = {
      ...env,
      ARCHIVE: archive as unknown as R2Bucket,
      GROUP_A_FBA_WEBHOOK: hook,
      RUNNER: { create, get: vi.fn() },
    } as unknown as Parameters<typeof scheduleGroupAFbaFees>[0]

    const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ errcode: 0 }),
    )
    vi.stubGlobal('fetch', send)

    try {
      expect(groupAFbaScheduleSlot(Date.parse('2026-12-07T23:25:00Z'))).toBeNull() // 07:25 BJ
      expect(groupAFbaScheduleSlot(Date.parse('2026-12-07T23:30:00Z'))).toEqual({
        slot: 'morning',
        inSendWindow: false,
      }) // 07:30 BJ
      expect(groupAFbaScheduleSlot(Date.parse('2026-12-08T00:00:00Z'))).toEqual({
        slot: 'morning',
        inSendWindow: true,
      }) // 08:00 BJ
      expect(groupAFbaScheduleSlot(Date.parse('2026-12-08T07:40:00Z'))).toEqual({
        slot: 'afternoon',
        inSendWindow: false,
      }) // 15:40 BJ
      expect(groupAFbaScheduleSlot(Date.parse('2026-12-08T08:10:00Z'))).toEqual({
        slot: 'afternoon',
        inSendWindow: true,
      }) // 16:10 BJ

      // Disabled route -> no workflow & no send
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-07T23:30:00Z'))
      expect(create).not.toHaveBeenCalled()

      db.prepare(
        "INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('grp-fba-a','A 组 FBA','group_a_fba',1)",
      ).run()
      db.prepare("INSERT INTO notification_routes VALUES('fba-fees-a','grp-fba-a','now')").run()

      // 07:30 Beijing (previous UTC 23:30): no morning snapshot yet -> launches morning workflow, does not post
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-07T23:30:00Z'))
      expect(create).toHaveBeenCalledWith({
        id: 'group-a-fba-fees-auto-2026-12-08-morning',
        params: { runId: 'group-a-fba-fees-auto-2026-12-08-morning' },
      })
      expect(send).not.toHaveBeenCalled()

      // Populate ready morning snapshot + image in R2 as if workflow finished
      const summary = summarizeGroupAFbaFees({
        day: '2026-12-08',
        scope: 'SELLER/1',
        observed: '2026-12-07T23:35:00Z',
        coverageFrom: '2026-11-01T00:00:00Z',
        throughAt: '2026-12-07T23:30:00Z',
        rows: [
          {
            sku: 'HUVT-ZT-4545-001',
            asin: 'B000000001',
            price: 6.99,
            cents: 177,
            at: '2026-12-07T23:35:00Z',
            error: null,
          },
        ],
      })
      const pngs = await renderGroupAFbaReportPngs(summary)
      const imgKey = 'reports/a-team-fba/v1/2026-12-08/morning/overview.png'
      await archive.put(imgKey, pngs[0].png)
      const snap: GroupAFbaSnapshot = { ...summary, imageKeys: [imgKey] }
      await archive.put(groupAFbaSnapshotKey('2026-12-08', 'morning'), JSON.stringify(snap))

      // 07:55 Beijing (UTC 23:55): snapshot ready, still before 08:00 -> no send yet
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-07T23:55:00Z'))
      expect(send).not.toHaveBeenCalled()

      // 08:00 & 08:05 Beijing (UTC 00:00 & 00:05): sends once (1 text + 1 image), second tick is idempotent
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-08T00:00:00Z'))
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-08T00:05:00Z'))
      expect(send).toHaveBeenCalledTimes(2)
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).msgtype).toBe('text')
      expect(JSON.parse(String(send.mock.calls[1][1]?.body)).msgtype).toBe('image')

      // 15:40 Beijing (UTC 07:40): launches independent afternoon workflow
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-08T07:40:00Z'))
      expect(create).toHaveBeenCalledWith({
        id: 'group-a-fba-fees-auto-2026-12-08-afternoon',
        params: { runId: 'group-a-fba-fees-auto-2026-12-08-afternoon' },
      })

      await archive.put(groupAFbaSnapshotKey('2026-12-08', 'afternoon'), JSON.stringify(snap))
      // 16:05 Beijing (UTC 08:05): before 16:10 -> no afternoon send yet
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-08T08:05:00Z'))
      expect(send).toHaveBeenCalledTimes(2)

      // 16:10 & 16:15 Beijing (UTC 08:10 & 08:15): delivers afternoon slot once
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-08T08:10:00Z'))
      await scheduleGroupAFbaFees(runnerEnv, Date.parse('2026-12-08T08:15:00Z'))
      expect(send).toHaveBeenCalledTimes(4)
    } finally {
      db.close()
    }
  })

  it('runs groupAFbaWorkflow end-to-end from performance_order_lines and saves preview without sending', async () => {
    const { db, env } = investigationFixture()
    const archive = createBinaryArchive()
    const workEnv = {
      ...env,
      ARCHIVE: archive as unknown as R2Bucket,
      SP_CLIENT_ID: 'cid',
      SP_CLIENT_SECRET: 'csec',
      SP_REFRESH_TOKEN: 'rtok',
    } as unknown as Parameters<typeof groupAFbaWorkflow>[0]
    try {
      db.prepare("INSERT INTO title_audit_store(singleton,seller,enabled) VALUES(1,'SELLERA',1)").run()
      const { sourceConnection } = await import('../../packages/inventory-sync/source')
      const { identity } = await sourceConnection(workEnv)
      db.prepare(
        `INSERT INTO performance_sync_state(seller,connection_revision,coverage_from,through_at,updated_at)
         VALUES(?,?,'2026-11-01T00:00:00Z','2026-12-07T00:45:00Z','2026-12-07T00:45:00Z')`,
      ).run(identity.seller, identity.revision)
      const insertOrder = db.prepare(
        `INSERT INTO performance_order_lines(
           seller,connection_revision,order_id,item_id,purchased_at,updated_at,observed_at,sku,title,quantity,status,cancelled,raw_json
         ) VALUES(?,?,?,?,'2026-12-06T12:00:00Z','2026-12-06T12:00:00Z','2026-12-06T12:00:00Z',?,'Test Item',?,?,0,?)`,
      )
      insertOrder.run(
        identity.seller,
        identity.revision,
        'ord-1',
        'line-1',
        'HUVT-SBD-2025H-001',
        2,
        'SHIPPED',
        JSON.stringify({ fulfillment: { fulfilledBy: 'AMAZON' } }),
      )
      insertOrder.run(
        identity.seller,
        identity.revision,
        'ord-2',
        'line-2',
        'HUNI-ML90180-001',
        1,
        'PENDING',
        JSON.stringify({ fulfillment: { fulfilledBy: 'AMAZON' } }),
      )
      insertOrder.run(
        identity.seller,
        identity.revision,
        'ord-3',
        'line-3',
        'HUVT-CSJ40600-001',
        5,
        'SHIPPED',
        JSON.stringify({ fulfillment: { fulfilledBy: 'AMAZON' } }),
      )

      vi.spyOn(AmazonUS.prototype, 'haulPricesForFees').mockResolvedValue([
        { sku: 'HUVT-SBD-2025H-001', asin: 'B000001111', price: 5.99 },
      ])
      vi.spyOn(AmazonUS.prototype, 'fbaFeesForSkus').mockResolvedValue([
        { sku: 'HUVT-SBD-2025H-001', price: 5.99, cents: 142, at: '2026-12-07T00:50:00Z', error: null },
      ])

      const step = {
        do: async (_name: string, optsOrFn: unknown, maybeFn?: () => Promise<unknown>) =>
          typeof optsOrFn === 'function' ? optsOrFn() : maybeFn!(),
      } as unknown as WorkflowStep

      const runId = 'group-a-fba-fees-preview-2026-12-07-00000000-0000-4000-8000-000000000111'
      const result = await groupAFbaWorkflow(workEnv, step, runId, '2026-12-07', 'preview', 'morning')
      expect(result).toEqual({
        day: '2026-12-07',
        slot: 'morning',
        skus: 1,
        highs: 0,
        changes: 0,
        images: 1,
      })
      const savedRun = db
        .prepare('SELECT status,summary_text,image_keys_json FROM group_a_fba_fee_runs WHERE id=?')
        .get(runId) as { status: string; summary_text: string; image_keys_json: string }
      expect(savedRun.status).toBe('ready')
      expect(savedRun.summary_text).toContain('已发货应查 1 个 SKU（有效报价 1，待核实 1）')
      expect(JSON.parse(savedRun.image_keys_json)).toHaveLength(1)
      // Preview mode must not enqueue any WeCom deliveries
      expect(db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get()).toEqual({ n: 0 })

      // Mode 'send' persists the official slot snapshot and delivers immediately even outside the cron window
      mockMd5Digest()
      const hook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=group-a-fba-send-now'
      const sendEnv = { ...workEnv, GROUP_A_FBA_WEBHOOK: hook }
      const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ errcode: 0 }),
      )
      vi.stubGlobal('fetch', send)
      db.prepare(
        "INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('grp-fba-send','A 组 FBA 正式群','group_a_fba',1)",
      ).run()
      db.prepare("INSERT INTO notification_routes VALUES('fba-fees-a','grp-fba-send','now')").run()

      const sendRunId = 'group-a-fba-fees-send-2026-12-07-morning'
      const sendResult = await groupAFbaWorkflow(
        sendEnv,
        step,
        sendRunId,
        '2026-12-07',
        'send',
        'morning',
      )
      expect(sendResult).toEqual({
        day: '2026-12-07',
        slot: 'morning',
        skus: 1,
        highs: 0,
        changes: 0,
        images: 1,
      })
      expect(archive.objects.has(groupAFbaSnapshotKey('2026-12-07', 'morning'))).toBe(true)
      expect(send).toHaveBeenCalledTimes(2)
      expect(String(send.mock.calls[0][0])).toBe(hook)
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text.mentioned_list).toEqual(['@all'])
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text.content).not.toContain('【测试】')
      expect(JSON.parse(String(send.mock.calls[1][1]?.body)).msgtype).toBe('image')
    } finally {
      db.close()
    }
  })

  it('sends Group A sales via dailySalesWorkflow for daily-sales-slot-a-* without touching other services', async () => {
    const { db, env } = investigationFixture()
    const hook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=group-a-slot-wf'
    const workEnv = {
      ...env,
      SP_CLIENT_ID: 'cid',
      SP_CLIENT_SECRET: 'csec',
      SP_REFRESH_TOKEN: 'rtok',
      GROUP_A_SALES_WEBHOOK: hook,
    } as unknown as Parameters<typeof dailySalesWorkflow>[0]
    const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ errcode: 0 }),
    )
    vi.stubGlobal('fetch', send)
    try {
      db.prepare("INSERT INTO title_audit_store(singleton,seller,enabled) VALUES(1,'SELLERA',1)").run()
      const { sourceConnection } = await import('../../packages/inventory-sync/source')
      const { identity } = await sourceConnection(workEnv)
      db.prepare(
        `INSERT INTO performance_sync_state(seller,connection_revision,coverage_from,through_at,updated_at)
         VALUES(?,?,'2026-12-06T00:00:00Z','2026-12-07T10:00:00Z','2026-12-07T10:00:00Z')`,
      ).run(identity.seller, identity.revision)
      db.prepare(
        "INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES('SELLERA','ATVPDKIKX0DER','HUVT-','a')",
      ).run()
      db.prepare(
        `INSERT INTO performance_order_lines(
           seller,connection_revision,order_id,item_id,purchased_at,updated_at,observed_at,sku,title,quantity,status,cancelled,raw_json
         ) VALUES(?,?,'o1','l1','2026-12-06T12:00:00Z','2026-12-06T12:00:00Z','2026-12-06T12:00:00Z','HUVT-ZT-4545-JIT-001','Item 1',7,'SHIPPED',0,'{}'),
                 (?,?,'o2','l2','2026-12-06T14:00:00Z','2026-12-06T14:00:00Z','2026-12-06T14:00:00Z','HUVT-MBGJ-1520-001','Item 2',5,'SHIPPED',0,'{}')`,
      ).run(identity.seller, identity.revision, identity.seller, identity.revision)
      db.prepare(
        "INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('grp-a-wf','A 组销量','group_a_sales',1)",
      ).run()
      db.prepare("INSERT INTO notification_routes VALUES('daily-sales-a','grp-a-wf','now')").run()

      const tick = Date.parse('2026-12-07T08:00:00Z')
      const step = {
        do: async (_name: string, optsOrFn: unknown, maybeFn?: () => Promise<unknown>) =>
          typeof optsOrFn === 'function' ? optsOrFn() : maybeFn!(),
      } as unknown as WorkflowStep
      await dailySalesWorkflow(workEnv, step, `daily-sales-slot-a-${tick}`, '2026-12-06', true, tick)
      expect(send).toHaveBeenCalledTimes(2)
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text.content).toContain('JIT TOP 20')
      expect(JSON.parse(String(send.mock.calls[0][1]?.body)).text.content).toContain('抱枕套｜7 件')
      expect(JSON.parse(String(send.mock.calls[1][1]?.body)).text.content).toContain('FBA TOP 20')
      expect(JSON.parse(String(send.mock.calls[1][1]?.body)).text.content).toContain(
        '木板门牌1520｜5 件',
      )
    } finally {
      db.close()
    }
  })
})
