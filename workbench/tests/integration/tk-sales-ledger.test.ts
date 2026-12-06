import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import app from '../../apps/api/src'
import type { AppEnv } from '../../apps/api/src/bindings'
import { buildTkWorkbook } from '../../packages/tk-orders/ledger'
import { scheduleTkSalesTick } from '../../packages/tk-orders/notifications'
import { renderTkTablePng } from '../../packages/tk-orders/table-image'
import { buildTkWorkbookXlsx, parseTkWorkbookXlsx } from '../../packages/tk-orders/workbook-xlsx'
import { investigationFixture } from './assistant-run-fixture'

afterEach(() => {
  vi.restoreAllMocks()
})

it('loads seeded Excel history, merges synced multi-category orders, renders 4 PNGs, and pushes 4 images to WeCom', async () => {
  const { db, env } = investigationFixture()
  const webhookUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=tktestkey123456'
  const binaryArchive = new Map<string, Uint8Array>()
  const bindings = {
    ...env,
    WECOM_GROUP_WEBHOOKS: JSON.stringify({ tk_test_group: webhookUrl }),
    ARCHIVE: {
      put: async (key: string, value: Uint8Array | string) => {
        binaryArchive.set(
          key,
          typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value),
        )
        return { key }
      },
      get: async (key: string) => {
        const bytes = binaryArchive.get(key)
        if (!bytes) return null
        return {
          size: bytes.byteLength,
          arrayBuffer: async () =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        }
      },
    },
  } as unknown as AppEnv['Bindings']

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

  const adminToken = 'c'.repeat(64)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-04T09:02:00.000Z'))
  const sessionCookie = `__Host-workbench_session=${adminToken}`
  const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(`https://htcerp.app${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
      bindings,
    )

  try {
    db.exec(
      "INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('tk-admin2','tk-admin2','admin','','')",
    )
    db.prepare('INSERT INTO account_sessions VALUES(?,?,1,?)').run(
      createHash('sha256').update(adminToken).digest('hex'),
      'tk-admin2',
      Math.floor(Date.now() / 1000) + 300,
    )

    // 1. Verify seeded historical Excel totals (2026-09-29 .. 2026-12-02)
    const seeded = await buildTkWorkbook(bindings.DB, { windowDays: 14 })
    expect(seeded.startDay).toBe('2026-09-29')
    expect(seeded.endDay).toBe('2026-12-02')
    expect(seeded.windowStart).toBe('2026-11-19')
    expect(seeded.windowEnd).toBe('2026-12-02')
    expect(seeded.summary.rows).toHaveLength(14)
    expect(seeded.shops.xizu.allTotals.orders).toBe(513)
    expect(seeded.shops.xizu.allTotals.tinQty).toBe(494)
    expect(seeded.shops.xizu.allTotals.secQty).toBe(19)
    expect(seeded.shops.zhiwe.allTotals.orders).toBe(17)
    expect(seeded.shops.hufa.allTotals.orders).toBe(48)
    expect(seeded.summary.allTotals.orders).toBe(578)
    expect(seeded.summary.allTotals.tinQty).toBe(554)
    expect(seeded.summary.allTotals.brassQty).toBe(24)

    // 2. Pair device & report diagnostic failure status
    const pairCodeRes = await postJson('/api/tk-sales/pair', {}, { cookie: sessionCookie })
    expect(pairCodeRes.status).toBe(201)
    const { code } = (await pairCodeRes.json()) as { code: string }
    const devicePairRes = await postJson('/api/tk-order-device/pair', { code })
    expect(devicePairRes.status).toBe(201)
    const { token } = (await devicePairRes.json()) as { token: string }

    const statusRes = await postJson(
      '/api/tk-order-device/status',
      {
        state: 'failed',
        code: 'shop-unavailable',
        detail: 'v=0.2.0 | shop=Xizu Home | state=orders',
        extensionVersion: '0.2.0',
      },
      { authorization: `Bearer ${token}` },
    )
    expect(statusRes.status).toBe(200)

    // 3. Configure WeCom target group for tk-sales & mock WeCom webhook
    const groupId = '11111111-1111-4111-8111-111111111111'
    db.prepare('INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES(?,?,?,1)').run(
      groupId,
      'TK 测试群',
      'tk_test_group',
    )

    const cfgRes = await postJson(
      '/api/tk-sales/push/config',
      { groupId, autoPush: true, windowDays: 14 },
      { cookie: sessionCookie },
    )
    expect(cfgRes.status).toBe(200)

    const sentPayloads: { msgtype?: string; image?: { base64?: string; md5?: string } }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === webhookUrl) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          msgtype?: string
          image?: { base64?: string; md5?: string }
        }
        sentPayloads.push(body)
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    // 4. Sync new orders on 2026-12-03 & 2026-12-04 (tin + brass + clock) -> triggers auto push of 4 PNGs!
    const syncRes = await postJson(
      '/api/tk-order-device/orders',
      {
        extensionVersion: '0.2.0',
        shops: [
          {
            name: 'Xizu Home',
            orders: [
              {
                id: '577730792925469001',
                day: '2026-12-03',
                items: [
                  { sku: 'TIN-1', name: '铝板画横版20*30CM', specification: '20x30cm', quantity: 5 },
                  { sku: 'BRASS-1', name: '复古黄铜小摆件', specification: '黄铜', quantity: 2 },
                  { sku: 'OTHER-1', name: '水晶挂饰（测试新品）', specification: '10cm', quantity: 3 },
                ],
              },
            ],
          },
          {
            name: 'Zhiwe HOME',
            orders: [
              {
                id: '577730792925469002',
                day: '2026-12-03',
                items: [{ sku: 'CLK-1', name: '复古静音挂钟', specification: '12寸', quantity: 1 }],
              },
            ],
          },
          {
            name: 'Hufa Home',
            orders: [
              {
                id: '577730792925469003',
                day: '2026-12-04',
                items: [{ sku: 'TIN-2', name: '复古铁皮画', specification: '20x30cm', quantity: 3 }],
              },
            ],
          },
        ],
      },
      { authorization: `Bearer ${token}` },
    )
    expect(syncRes.status).toBe(200)

    // Verify WeCom received exact 4 image messages with valid PNG + MD5!
    expect(sentPayloads).toHaveLength(4)
    for (const msg of sentPayloads) {
      expect(msg.msgtype).toBe('image')
      expect(msg.image?.base64).toBeTruthy()
      const raw = Buffer.from(msg.image?.base64 ?? '', 'base64')
      // PNG magic header: 89 50 4E 47
      expect([...raw.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
      expect(createHash('md5').update(raw).digest('hex')).toBe(msg.image?.md5)
    }

    // Verify synced day inherited Xizu tin unit profit (8 yuan) automatically and recorded other products in column + remark!
    const updated = await buildTkWorkbook(bindings.DB, { windowDays: 14, endDay: '2026-12-04' })
    const xizuDec3 = updated.shops.xizu.rows.find((r) => r.day === '2026-12-03')
    expect(xizuDec3).toMatchObject({
      source: 'synced',
      orders: 1,
      tinQty: 5,
      tinUnitProfit: 8,
      tinProfitInherited: true,
      tinProfit: 40,
      secQty: 2,
      otherQty: 3,
      totalUnits: 10,
      autoOtherRemark: '其他：水晶挂饰（测试新品）×3',
      remark: '其他：水晶挂饰（测试新品）×3',
    })
    const summaryDec3 = updated.summary.rows.find((r) => r.day === '2026-12-03')
    expect(summaryDec3).toMatchObject({
      otherQty: 3,
      totalUnits: 11,
      autoOtherRemark: '其他：水晶挂饰（测试新品）×3',
      remark: '其他：水晶挂饰（测试新品）×3',
    })
    const zhiweDec3 = updated.shops.zhiwe.rows.find((r) => r.day === '2026-12-03')
    expect(zhiweDec3).toMatchObject({
      source: 'synced',
      orders: 1,
      secQty: 1,
      otherQty: 0,
      totalUnits: 1,
    })

    // 5. Verify PNG endpoint & Excel round-trip
    for (const sheet of ['summary', 'xizu', 'zhiwe', 'hufa'] as const) {
      const imgRes = await app.request(
        `https://htcerp.app/api/tk-sales/images/${sheet}?days=14&endDay=2026-12-04`,
        { headers: { cookie: sessionCookie } },
        bindings,
      )
      expect(imgRes.status).toBe(200)
      expect(imgRes.headers.get('content-type')).toBe('image/png')
      const bytes = new Uint8Array(await imgRes.arrayBuffer())
      expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    }

    const xlsxBytes = await buildTkWorkbookXlsx(updated)
    const copy = new Uint8Array(xlsxBytes.byteLength)
    copy.set(xlsxBytes)
    const parsed = await parseTkWorkbookXlsx(copy.buffer)
    expect(parsed.ledgerRows.length).toBeGreaterThan(100)
    expect(parsed.summaryRemarks.length).toBe(6)

    // 6. Verify direct renderTkTablePng works cleanly
    const directPng = await renderTkTablePng(updated, 'summary')
    expect(directPng.byteLength).toBeGreaterThan(20_000)
    expect(directPng.byteLength).toBeLessThan(2 * 1024 * 1024)
  } finally {
    db.close()
  }
})

it('defers pre-17:00 manual syncs, alerts @peter at 17:15 when missing, and pushes 4 PNGs once synced', async () => {
  const { db, env } = investigationFixture()
  const webhookUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=tkwatchkey123456'
  const binaryArchive = new Map<string, Uint8Array>()
  const bindings = {
    ...env,
    WECOM_GROUP_WEBHOOKS: JSON.stringify({ tk_watch_group: webhookUrl }),
    ARCHIVE: {
      put: async (key: string, value: Uint8Array | string) => {
        binaryArchive.set(
          key,
          typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value),
        )
        return { key }
      },
      get: async (key: string) => {
        const bytes = binaryArchive.get(key)
        if (!bytes) return null
        return {
          size: bytes.byteLength,
          arrayBuffer: async () =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        }
      },
    },
  } as unknown as AppEnv['Bindings']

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

  const sentPayloads: {
    msgtype?: string
    text?: { content?: string; mentioned_list?: string[] }
    image?: { base64?: string; md5?: string }
  }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === webhookUrl) {
      sentPayloads.push(JSON.parse(String(init?.body ?? '{}')))
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })

  try {
    const groupId = '22222222-2222-4222-8222-222222222222'
    db.exec(`
      INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('acc-peter','peter','admin','','');
      INSERT INTO weekly_feedback_members(account_id,userid,updated_by,updated_at) VALUES('acc-peter','wecom-peter-uid','acc-peter','2026-12-01T00:00:00Z');
    `)
    db.prepare('INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES(?,?,?,1)').run(
      groupId,
      'TK销量汇总',
      'tk_watch_group',
    )
    db.prepare(
      "INSERT INTO notification_routes(service,group_id,activated_at) VALUES('tk-sales',?,?)",
    ).run(groupId, '2026-12-01T00:00:00.000Z')
    db.prepare(
      'UPDATE tk_sales_push_settings SET auto_push=1, last_pushed_day=NULL, last_pushed_at=NULL WHERE singleton=1',
    ).run()

    // Pair device and simulate a daytime manual sync at 14:00 HK (06:00 UTC) -> should NOT satisfy 17:00 run
    const daytimeSync = Date.parse('2026-12-07T06:00:00.000Z')
    db.prepare(
      `UPDATE tk_order_collector SET paired_at=?, synced_at=?, last_attempt_at=?, last_state='synced' WHERE singleton=1`,
    ).run(daytimeSync - 1000, daytimeSync, daytimeSync)

    // 1. Before 17:00 (16:55 HK) -> no push, no alert
    expect(await scheduleTkSalesTick(bindings, Date.parse('2026-12-07T08:55:00.000Z'))).toMatchObject({
      action: 'before-window',
    })
    // 2. At 17:10 HK (09:10 UTC) -> still inside 15m grace window, waits silently
    expect(await scheduleTkSalesTick(bindings, Date.parse('2026-12-07T09:10:00.000Z'))).toMatchObject({
      action: 'waiting-for-sync',
    })
    expect(sentPayloads).toHaveLength(0)

    // 3. Plugin reports a 17:02 failure; at 17:15 HK (09:15 UTC) ERP alerts @peter in WeCom group
    const failedAt = Date.parse('2026-12-07T09:02:00.000Z')
    db.prepare(
      `UPDATE tk_order_collector SET last_attempt_at=?, last_state='failed', last_error_code='login-required', last_error_detail='auto-login retry exhausted' WHERE singleton=1`,
    ).run(failedAt)
    const alertRes = await scheduleTkSalesTick(bindings, Date.parse('2026-12-07T09:15:00.000Z'))
    expect(alertRes).toMatchObject({
      action: 'alert-sent',
      deliveryId: 'tk-sales-missing-alert-2026-12-07',
    })
    expect(sentPayloads).toHaveLength(1)
    expect(sentPayloads[0]).toMatchObject({
      msgtype: 'text',
      text: {
        mentioned_list: ['wecom-peter-uid'],
      },
    })
    expect(sentPayloads[0].text?.content).toContain('TK 自动采集失败提醒')
    expect(sentPayloads[0].text?.content).toContain('login-required')

    // 4. Repeat tick at 17:20 HK -> deduplicated (no duplicate @peter spam)
    expect(await scheduleTkSalesTick(bindings, Date.parse('2026-12-07T09:20:00.000Z'))).toMatchObject({
      action: 'alert-already-sent',
    })
    expect(sentPayloads).toHaveLength(1)

    // 5. Peter fixes and syncs at 17:25 HK (09:25 UTC); next cron tick pushes 4 PNGs automatically
    const recoveredAt = Date.parse('2026-12-07T09:25:00.000Z')
    db.prepare(
      `UPDATE tk_order_collector SET synced_at=?, last_attempt_at=?, last_state='synced', last_error_code=NULL, last_error_detail=NULL WHERE singleton=1`,
    ).run(recoveredAt, recoveredAt)
    const pushRes = await scheduleTkSalesTick(bindings, Date.parse('2026-12-07T09:25:30.000Z'))
    expect(pushRes.action).toBe('pushed')
    expect(sentPayloads).toHaveLength(5) // 1 alert + 4 PNG images
    expect(sentPayloads.slice(1).every((msg) => msg.msgtype === 'image')).toBe(true)

    // 6. Repeat tick at 17:30 HK -> already pushed today
    expect(await scheduleTkSalesTick(bindings, Date.parse('2026-12-07T09:30:00.000Z'))).toMatchObject({
      action: 'already-pushed',
    })
    expect(sentPayloads).toHaveLength(5)
  } finally {
    db.close()
  }
})
