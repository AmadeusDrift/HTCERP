import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { AmazonUS } from '../../packages/amazon/adapter'
import { wecomTextBytes } from '../../packages/group-notifications/delivery'
import { sourceConnection } from '../../packages/inventory-sync/source'
import { daysBefore, type SaleLine, salesDay, summarize } from '../../packages/store-sales/report'
import { aggregateDailySales, dailySalesWindow, dailySalesText, scheduledSalesWindow } from '../../packages/store-sales/daily'
import { cTeamSalesMessages, renderCTeamSales } from '../../packages/store-sales/c-team'
import { abTeamSalesMessages } from '../../packages/store-sales/ab-team'
import { jitSalesRankingMessage } from '../../packages/store-sales/jit-ranking'
import { dailySalesWorkflow, scheduleDailySales } from '../../packages/store-sales/jobs'
import { performanceSkuOwner } from '../../packages/store-sales/live'
import { investigationFixture } from './assistant-run-fixture'

it('uses the existing A and B ownership and renders combined product quantities and percentages', () => {
  const report = aggregateDailySales('2026-11-19', [{ id: 'order', items: [
    { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
    { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
    { id: '2', sku: 'HUAB-YKLBD-JIT-0100', units: 1 },
    { id: '3', sku: 'HUC.YXSJBL-JIT-00243', units: 10 },
    { id: '4', sku: 'HUJM.PD027-Black-J1T-00740', units: 10 },
    { id: '5', sku: 'UNKNOWN.JA-JIT-001', units: 1 },
    { id: '6', sku: 'HUNI-GT70100-002.JA', units: 4 },
  ] }], sku => sku.startsWith('HUC.') ? 'c' : sku.startsWith('HUAB-BD') ? 'a'
    : sku.startsWith('HUAB-YKLBD') ? 'b' : null, { a: ['a'], b: ['b'], c: ['c'] })
  const preview = abTeamSalesMessages(report)?.[0]
  expect(preview).toContain('【AB组专项｜美国站 Haul U2 · JIT TOP 20】')
  expect(preview).toContain('AB 组 JIT：4 件 · 占 AB 组总销量 50.00%')
  expect(preview).toContain('1. 木质杯垫｜2 件｜50.00%｜运营：未分配')
  expect(preview).toContain('2. 亚克力杯垫｜1 件｜25.00%｜运营：未分配')
  expect(preview).not.toContain('餐桌杯垫')
  expect(preview).toContain('榜单合计：3 件 · 占 AB 组 JIT 销量 75.00%')
  expect(preview).not.toContain('待确认品名')
  expect(preview).not.toContain('挂毯')
  expect(abTeamSalesMessages({ ...report, abSkuUnits: undefined })).toBeNull()
})

it('limits the AB report to twenty named products while keeping the full JIT denominator', () => {
  const skuUnits: [string, number][] = [
    ['HUAB-BD-JIT-01', 100],
    ['HUAB-DC-JIT-01', 10], ['HUAB-GRD-JIT-01', 9], ['HUAB-MKB-JIT-01', 8],
    ['HUXZZMC10.JA-JIT-01', 7], ['HUXZZMC14.JA-JIT-01', 6], ['HUNI-FLPH1040-JIT-01', 5],
    ['HUNI-FLPH2030-JIT-01', 4], ['HUNI-FZLPH2020-JIT-01', 3],
    ['HUNI-GT70100-JIT-01', 2], ['HUNI-TLB7575-JIT-01', 1],
    ...[
      'HUNI-HX3060', 'HUNI-HYQ3045', 'HUNI-MHZ1313', 'HUNI-MKH', 'HUNI-MT150100',
      'HUNI-YLPH2020', 'HUNI-ZB90140', 'HUNI-ZBY150', 'HUVT-FBB3540', 'HUVT-FBHZB',
    ].map((sku): [string, number] => [sku + '-JIT-01', 2]),
    ['UNKNOWN.JA-JIT-001', 45],
  ]
  const report = aggregateDailySales('2026-11-19', [{ id: 'order', items: skuUnits.map(([sku, units]) => ({
    id: sku, sku, units,
  })) }], () => 'a', { a: ['a'], b: ['b'], c: [] })
  const messages = abTeamSalesMessages(report)
  expect(messages).toHaveLength(1)
  expect(messages?.[0]).toContain('AB 组 JIT：220 件')
  expect(messages?.[0]?.match(/^\d+\. /gm)).toHaveLength(20)
  expect(messages?.[0]).toContain('1. 木质杯垫｜100 件｜45.45%')
  expect(messages?.[0]).not.toContain('塔罗布')
  expect(messages?.[0]).not.toContain('待确认品名')
})

it('uses confirmed product-attribute names for missing JIT mappings in both rankings', () => {
  const report = aggregateDailySales('2026-11-24', [{ id: 'order', items: [
    { id: '1', sku: 'HUVT-CSJ4060-JIT-00470', units: 6 },
    { id: '2', sku: 'HUVT.YKL-AXBJ10-JIT-00200', units: 2 },
    { id: '3', sku: 'HUVT.YKL-FXBJ10-JIT-00190', units: 1 },
    { id: '4', sku: 'HUNI-YXBXT6-JIT-01486', units: 2 },
    { id: '5', sku: 'HUVT-CSJ40600-JIT-00001', units: 1 },
  ] }], () => 'a', { a: ['a'], b: ['b'], c: [] }, undefined, true)
  const ranking = jitSalesRankingMessage({ ...report, window: dailySalesWindow(report.date) })
  const abRanking = abTeamSalesMessages(report)?.[0]
  for (const message of [ranking, abRanking]) {
    expect(message).toContain('擦手巾4060｜6 件')
    expect(message).toContain('亚克力爱心摆件｜2 件')
    expect(message).toContain('3亚克力方形｜1 件')
    expect(message).toContain('圆形冰箱贴｜2 件')
  }
  expect(ranking).toContain('待确认品名（HUVT-CSJ40600）｜1 件')
})

it('combines both PET SKU formats and all Jimei PD models in both sales reports', () => {
  const report = aggregateDailySales('2026-11-19', [{ id: 'order', items: [
    { id: '1', sku: 'HUCYXYKL-JIT-00001', units: 1 },
    { id: '2', sku: 'HUC.YXYKL-JIT-00279', units: 1 },
    { id: '3', sku: 'HUJM.PD027-Black-J1T-00740', units: 1 },
    { id: '4', sku: 'hujm.pd099-Black-J1T-00001', units: 1 },
    { id: '5', sku: 'HUC.YXSJBL-JIT-00243', units: 1 },
  ] }], sku => sku.startsWith('HUC') ? 'c' : null, { a: [], b: [], c: ['c'] }, undefined, true)
  const ranking = jitSalesRankingMessage({ ...report, window: dailySalesWindow(report.date) })
  const specialty = cTeamSalesMessages(report)?.[0]
  expect(specialty).toContain('圆形PET 2件套｜2 件｜40.00%')
  expect(specialty).toContain('集美·皮带｜2 件｜40.00%')
  expect(specialty).toContain('圆形水晶挂件｜1 件｜20.00%')
  expect(ranking).toContain('圆形PET 2件套｜2 件｜40.00%')
  expect(ranking).toContain('皮带｜2 件｜40.00%｜运营：集美')
  expect(ranking).toContain('圆形水晶挂件｜1 件｜20.00%')
})

it('combines confirmed C specialty prefixes by their reporting name', () => {
  const skuUnits: [string, number][] = [
    ['HUCTCGJ-JIT-00001', 3], ['HUC.TCGJ-JIT-00271', 1],
    ['HUC.YSH-BAI-JIT-00001', 1], ['HUC.YSH-FEN-JIT-00001', 1],
    ['HUC.YSH-HEI-JIT-00001', 2], ['HUC.YSH-JIT-00001', 1],
    ['HUC.DFLYH-LV-JIT-00001', 1], ['HUC.DFLYH-BAI-JIT-00001', 1],
    ['HUC.DFLYH-JIT-00001', 1], ['HUC.SFLYH-LAN-JIT-00001', 1],
    ['HUC.MNZDJ-JIT-WHITE-00001', 1], ['HUC.MNZDJ-JIT-00001', 1],
    ['HUC.SLNKFBH-1624-JIT-00001', 1], ['HUC.SLNKH-1624-JIT-00001', 1],
    ['HUC.YST-JIT-00196', 1], ['HUC.TTL-JIT-00805', 1], ['HUC.SJFCS-JIT-00001', 1],
    ['HUC.EJBHT-JIT-00001', 1], ['HUC.HB-JIT-00001', 1], ['HUC.YXJP-HEI-JIT-00001', 1],
    ['HUJM.PD027-Black-J1T-00740', 1], ['HUJM.LEO001-Blue-J1T-02952-36', 1],
  ]
  const report = aggregateDailySales('2026-11-23', [{ id: 'order', items: skuUnits.map(([sku, units]) => ({
    id: sku, sku, units,
  })) }], () => 'c', { a: [], b: [], c: ['c'] }, undefined, true)
  const ranking = jitSalesRankingMessage({ ...report, window: dailySalesWindow(report.date) })
  expect(ranking).toContain('三联内框画1624｜2 件')
  expect(ranking).not.toContain('HUC.SLNKH-1624')
  const specialty = cTeamSalesMessages(report)?.join('\n')
  for (const line of [
    '圆形陶瓷挂件｜4 件', '牙刷漱口杯｜5 件', '多分离药盒｜3 件', '三格药盒｜1 件',
    '迷你折叠镜｜2 件', '三联帆布内框画1624｜2 件', '牙刷保护套｜1 件', '亚克力弹弹乐｜1 件',
    '手机防尘塞｜1 件', '透明耳机保护套｜1 件', '金属怀表｜1 件', '圆形军牌（黑色）｜1 件',
    '集美·皮带｜1 件', '集美·待确认品名（HUJM.LEO001-Blue-J1T-02952-36）｜1 件',
  ]) expect(specialty).toContain(line)
  expect(specialty?.match(/待确认品名/g)).toHaveLength(1)
})

it('ranks named JIT products using the full-day report totals and excludes non-JIT sales', () => {
  const report = aggregateDailySales('2026-11-19', [{ id: 'order', items: [
    { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
    { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
    { id: '2', sku: 'HUAB-YKLBD-JIT-0100', units: 4 },
    { id: '3', sku: 'HUJM.PD020-Black-J1T-02659', units: 1 },
    { id: '4', sku: 'HUC.TCGJ-JIT-00241', units: 1 },
    { id: '5', sku: 'regular', units: 8 },
  ] }], sku => sku.startsWith('HUC') ? 'c' : null, { a: [], b: [], c: ['c'] }, undefined, true)
  const fullDay = {
    ...report,
    jitSkuUnits: [
      ['HUAB-BD-JIT-0407', 2, 'abby'],
      ['HUAB-YKLBD-JIT-0100', 4, 'vita'],
      ['HUJM.PD020-Black-J1T-02659', 1],
      ['HUC.TCGJ-JIT-00241', 1, 'peter'],
    ] as typeof report.jitSkuUnits,
    window: { start: '2026-11-19T08:00:00.000Z', end: '2026-11-20T08:00:00.000Z' },
  }
  const message = jitSalesRankingMessage(fullDay)
  expect(message).toContain('全店 JIT：8 件 · 占全店总销量 50.00%')
  expect(message).toContain('1. 亚克力杯垫｜4 件｜50.00%｜运营：vita')
  expect(message).toContain('2. 木质杯垫｜2 件｜25.00%｜运营：abby')
  expect(message).not.toContain('餐桌杯垫')
  expect(message).toContain('皮带｜1 件｜12.50%｜运营：集美')
  expect(message).toContain('圆形陶瓷挂件｜1 件｜12.50%｜运营：peter')
  expect(message).toContain('榜单合计：8 件 · 占全部 JIT 销量 100.00%')
  expect(cTeamSalesMessages(fullDay)?.[0]).toContain('圆形陶瓷挂件｜1 件')
  expect(jitSalesRankingMessage({ ...fullDay, jitSkuUnits: undefined })).toBeNull()
})

it('renders the full-store top 30 within the WeCom text limit', () => {
  const items = Array.from({ length: 32 }, (_, index) => ({
    id: String(index), sku: `UNMAPPED-PRODUCT-${index}-${'LONG-NAME-'.repeat(6)}JIT-001`, units: 32 - index,
  }))
  const report = aggregateDailySales('2026-11-19', [{ id: 'order', items }], () => 'a',
    { a: ['a'], b: [], c: [] }, undefined, true)
  const message = jitSalesRankingMessage({
    ...report,
    jitSkuUnits: items.map(({ sku, units }) => [sku, units, '较长的运营人员名称'.repeat(5)]),
    window: dailySalesWindow(report.date),
  }) ?? ''

  expect(message).toContain('美国站 Haul U2 · JIT TOP 30】')
  expect(message.match(/^\d+\. /gm)).toHaveLength(30)
  expect(message).toMatch(/^30\. .*｜3 件｜/m)
  expect(message).toContain('榜单合计：525 件 · 占全部 JIT 销量 99.43%')
  expect(new TextEncoder().encode(message).length).toBeLessThanOrEqual(wecomTextBytes)
})

it('sends the C specialty with the same yesterday window and keeps the daily leaderboard at Beijing 16:00', async () => {
  const { db, env } = investigationFixture()
  db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',0);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('sales','销量日报','fixture',1);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('ab-sales','AB组专项','ab-fixture',1);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('c-sales','C组专项','c-fixture',1);
    INSERT INTO notification_routes VALUES('daily-sales','sales','2026-11-13T00:00:00Z');
    INSERT INTO notification_routes VALUES('daily-sales-ab','ab-sales','2026-11-13T00:00:00Z');
    INSERT INTO notification_routes VALUES('daily-sales-c','c-sales','2026-11-13T00:00:00Z');
    INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('b-owner','b-owner','operator','','');
    INSERT INTO daily_sales_team_members VALUES('a','bob'),('b','b-owner');
    INSERT INTO weekly_feedback_owners VALUES('SELLERA','ATVPDKIKX0DER','HUAB-BD-JIT-0407','bob','manual','bob','now');
    INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES('SELLERA','ATVPDKIKX0DER','HUC.','c');
    INSERT INTO daily_sales_sku_teams(sku,team) VALUES('REVIEWED-C-SKU','c');`)
  const bindings = { ...env, WECOM_GROUP_WEBHOOKS: JSON.stringify({
    fixture: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-ranking',
    'ab-fixture': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-ab-report',
    'c-fixture': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-c-report',
  }) }
  const api = vi.spyOn(AmazonUS.prototype, 'haulSalesPage').mockRejectedValue(new Error('report must not fetch orders'))
  const { identity } = await sourceConnection(bindings)
  db.prepare('INSERT INTO performance_sync_state VALUES(?,?,?,?,?)')
    .run(identity.seller, identity.revision, '2026-11-12T08:00:00.000Z', '2026-11-14T03:29:59.000Z', 'now')
  const orderLine = db.prepare(`INSERT INTO performance_order_lines
    (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,raw_json,observed_at)
    VALUES(?,?,'order',?,?,?,?,?, ?,0,'{}','now')`)
  for (const [id, date, sku, units] of [
    ['line', '2026-11-13T09:00:00.000Z', 'HUAB-BD-JIT-0407', 2],
    ['c-line', '2026-11-13T09:00:00.000Z', 'HUC.TCGJ-JIT-00241', 1],
    ['jimei-line', '2026-11-13T09:00:00.000Z', 'HUJM.PD020-Black-J1T-02659', 3],
    ['yesterday', '2026-11-12T09:00:00.000Z', 'HUAB-BD-JIT-0407', 2],
    ['yesterday-c', '2026-11-12T09:00:00.000Z', 'REVIEWED-C-SKU', 1],
    ['yesterday-jimei', '2026-11-12T09:00:00.000Z', 'HUJM.AMA017-Brown-J1T-02049', 1],
    ['at-yesterday-cutoff', '2026-11-13T03:30:00.000Z', 'HUC.TCGJ-JIT-00241', 1],
    ['after-cutoff', '2026-11-14T08:00:00.000Z', 'HUAB-BD-JIT-0407', 99],
  ] as const) orderLine.run(identity.seller, identity.revision, id, date, date, sku, '', units)
  const step = { do: async (_name: string, ...args: unknown[]) =>
    (args.at(-1) as () => Promise<unknown>)(),
  } as unknown as WorkflowStep
  const send = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ errcode: 0 }))
  vi.stubGlobal('fetch', send)
  try {
    await expect(dailySalesWorkflow(bindings, step, 'waiting', '2026-11-13', true, Date.parse('2026-11-14T03:30:00Z')))
      .rejects.toThrow('订单缓存尚未覆盖')
    expect(send).not.toHaveBeenCalled()
    db.exec("UPDATE performance_sync_state SET through_at='2026-11-14T08:02:00.000Z'")
    await dailySalesWorkflow(bindings, step, 'morning', '2026-11-13', true, Date.parse('2026-11-14T00:00:00Z'))
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text.content)).toEqual([
      expect.stringContaining('【AB组专项｜美国站 Haul U2 · JIT TOP 20】'),
    ])
    send.mockClear()
    await dailySalesWorkflow(bindings, step, 'earlier', '2026-11-13', true, Date.parse('2026-11-14T03:30:00Z'))
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text.content)).toEqual([
      expect.stringContaining('Haul U2 总计｜6 件（比昨天同期增加 50.0%'),
      expect.stringContaining('累计销量：4 件（比昨天同期增加 100.0%）'),
    ])
    send.mockClear()
    await dailySalesWorkflow(bindings, step, 'full-day', '2026-11-13', true, Date.parse('2026-11-14T08:00:00Z'))
    const sent = send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text.content)
    expect(sent).toEqual([
      expect.stringContaining('【美国站 Haul U2 时段销量】'),
      expect.stringContaining('【销量排行榜｜美国站 Haul U2 · JIT TOP 30】'),
      expect.stringContaining('累计销量：4 件（比昨天同期增加 33.3%）'),
      expect.stringContaining('【AB组专项｜美国站 Haul U2 · JIT TOP 20】'),
    ])
    expect(sent[0]).toContain('C 组｜1 件')
    expect(sent[0]).toContain('Haul U2 总计｜6 件（比昨天同期增加 20.0%')
    expect(sent[1]).toContain('木质杯垫｜2 件｜33.33%｜运营：bob')
    expect(sent[1]).toContain('圆形陶瓷挂件｜1 件｜16.67%｜运营：C组')
    expect(sent[2]).toContain('凯歌｜1 件｜25.00%')
    expect(sent[2]).toContain('集美｜3 件｜75.00%')
    expect(sent[3]).toContain('木质杯垫｜2 件｜100.00%｜运营：bob')
    const [abUrl, abRequest] = send.mock.calls[3]
    expect(abUrl.searchParams.get('key')).toBe('test-ab-report')
    expect(JSON.parse(String(abRequest.body)).text.mentioned_list).toEqual(['@all'])
    expect(await performanceSkuOwner(env.DB, 'SELLERA', 'HUC.TCGJ-JIT-00241')).toMatchObject({
      operator: 'C组', source: 'team-rule',
    })
    expect(db.prepare("SELECT count(*) AS n FROM notification_deliveries WHERE id='full-day/jit-ranking' AND status='sent'").get()?.n)
      .toBe(1)
    send.mockClear()
    const preview = await dailySalesWorkflow(bindings, step, 'preview', '2026-11-13', false)
    expect(preview.previousCSpecialtyUnits).toBe(3)
    expect(cTeamSalesMessages(preview)?.[0]).toContain('累计销量：4 件（比昨天同期增加 33.3%）')
    db.exec("UPDATE performance_sync_state SET coverage_from='2026-11-13T08:00:00.000Z'")
    const withoutBaseline = await dailySalesWorkflow(bindings, step, 'preview-no-baseline', '2026-11-13', false)
    expect(withoutBaseline.previousCSpecialtyUnits).toBeNull()
    db.prepare("INSERT INTO daily_sales_runs(id,report_date,status,report_json,updated_at) VALUES(?,'2026-11-12','ready',?,'now')")
      .run('daily-sales-auto-2026-11-12', JSON.stringify({
        seller: identity.seller, window: dailySalesWindow('2026-11-12'),
        haul: { units: 5 }, jit: { units: 4 }, c: { units: 2 }, jimei: { units: 1, includedInJit: true },
      }))
    const fromSnapshot = await dailySalesWorkflow(bindings, step, 'preview-from-snapshot', '2026-11-13', false)
    expect(fromSnapshot.previousCSpecialtyUnits).toBe(3)
    expect(send).not.toHaveBeenCalled()
    expect(api).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    api.mockRestore()
    db.close()
  }
})

it('uses the shared comparison for a covered zero, missing baseline, and zero current sales', () => {
  const report = aggregateDailySales('2026-11-19', [], () => null, { a: [], b: [], c: ['c'] })
  for (const [previousCSpecialtyUnits, comparison] of [
    [0, '昨天同期 0 件'],
    [null, '昨天同期暂无数据'],
    [5, '比昨天同期减少 100.0%'],
  ] as const) {
    expect(cTeamSalesMessages({ ...report, previousCSpecialtyUnits })?.[0]).toContain(`累计销量：0 件（${comparison}）`)
  }
})

it('renders the confirmed gold dog tag and women’s black T-shirt as separate C specialty products', () => {
  const report = aggregateDailySales('2026-11-27', [{ id: 'order', items: [
    { id: '1', sku: 'HUC.FXJP-JIT-GD-02188', units: 1 },
    { id: '2', sku: 'HUC.NVTX-BIACK-JIT-01593-XXXL', units: 1 },
    { id: '3', sku: 'HUC.FXJP-YIN-JIT-01048', units: 1 },
    { id: '4', sku: 'HUC.TX-BLACK-JIT-02246-XL', units: 1 },
  ] }], () => 'c', { a: [], b: [], c: ['c'] })
  const [message] = cTeamSalesMessages(report) ?? []
  for (const name of ['方形军牌（金色）', '女士T恤（黑色）', '方形军牌（银色）', '男士T恤黑色']) {
    expect(message).toContain(`${name}｜1 件｜25.00%`)
  }
})

it('groups regular and duplicated white women’s T-shirt SKU prefixes in one C specialty row', () => {
  const report = aggregateDailySales('2026-11-27', [{ id: 'order', items: [
    { id: '1', sku: 'HUC.NVTX-WhiteHUC.NVTX-White-JIT-00569-XL', units: 1 },
    { id: '2', sku: 'HUC.NVTX-White-JIT-00981-L', units: 1 },
    { id: '3', sku: 'HUC.NVTX-BIACK-JIT-01593-XXXL', units: 1 },
  ] }], () => 'c', { a: [], b: [], c: ['c'] })
  const [message] = cTeamSalesMessages(report) ?? []
  expect(message).toContain('女士T恤（白色）｜2 件｜66.67%')
  expect(message).toContain('女士T恤（黑色）｜1 件｜33.33%')
  expect(message).not.toContain('待确认品名')
})

it('uses the confirmed rose gold dog tag, white men’s T-shirt, and silver Jimei keychain names', () => {
  const report = aggregateDailySales('2026-11-29', [{ id: 'order', items: [
    { id: '1', sku: 'HUC.FXJP-JIT-RG-00736', units: 1 },
    { id: '2', sku: 'HUC.TX-White-JIT-01790-XXXL', units: 1 },
    { id: '3', sku: 'HUJM.XXYSK001-Silver-J1T-02450', units: 1 },
  ] }], () => 'c', { a: [], b: [], c: ['c'] })
  const [message] = cTeamSalesMessages(report) ?? []
  for (const name of ['方形军牌（玫瑰金）', '男士T恤（白色）', '集美·心形钥匙扣（银色）']) {
    expect(message).toContain(`${name}｜1 件｜33.33%`)
  }
  expect(message).not.toContain('待确认品名')
})

it('counts each C sale once by confirmed product owner and keeps Jimei separate', () => {
  const report = aggregateDailySales('2026-11-29', [{ id: 'order', items: [
    { id: '1', sku: 'HUC.YXSJBL-JIT-SD-001', units: 3 },
    { id: '2', sku: 'HUC.YXSJBL-JIT-002', units: 2 },
    { id: '3', sku: 'HUC.UNASSIGNED-001', units: 1 },
    { id: '4', sku: 'HUJM.XXYSK001-Silver-J1T-02450', units: 4 },
  ] }], () => 'c', { a: [], b: [], c: ['c'] })
  const messages = cTeamSalesMessages(report, false, [
    { prefix: 'HUC.YXSJBL', owner: '凯歌' },
    { prefix: 'HUC.YXSJBL-JIT-SD', owner: '家宇' },
  ])
  const [message] = messages ?? []
  expect(message).toContain('负责人销量（按专项合计）')
  expect(message).toContain('家宇｜3 件｜30.00%')
  expect(message).toContain('凯歌｜2 件｜20.00%')
  expect(message).toContain('集美｜4 件｜40.00%')
  expect(message).toContain('待分配负责人｜1 件｜10.00%')
  expect(message).toContain('圆形水晶挂件｜5 件｜50.00%')
})

it('combines wall-hanging wood sign variants and attributes both sales to Jiayu', async () => {
  const { env } = investigationFixture()
  const report = aggregateDailySales('2026-12-01', [{ id: 'order', items: [
    { id: '1', sku: 'HUC.BGMP-JIT-000487', units: 1 },
    { id: '2', sku: 'HUC.BGMP-JIT-000894', units: 1 },
  ] }], () => 'c', { a: [], b: [], c: ['c'] })
  const message = (await renderCTeamSales(env.DB, report))?.join('\n')
  expect(message).toContain('壁挂木牌｜2 件｜100.00%')
  expect(message).toContain('家宇｜2 件｜100.00%')
  expect(message).not.toContain('待确认品名')
})

it('uses the same deduplicated C group quantities to render named products and shares', () => {
  const report = aggregateDailySales('2026-11-19', [{ id: 'order', items: [
    { id: '1', sku: 'HUC.SLNKFBH-1624-JIT-00011-A', units: 2 },
    { id: '1', sku: 'HUC.SLNKFBH-1624-JIT-00011-A', units: 2 },
    { id: '2', sku: 'HUC.SLFBHHX-3040-JIT-00099', units: 1 },
    { id: '3', sku: 'HUC.FXJP-YIN-JIT-02255', units: 1 },
    { id: '4', sku: 'HUNI-JIT-01', units: 50 },
    { id: '5', sku: 'HUC.WKH-JIT-01', units: 2 },
    { id: '6', sku: 'HUCWKH-JIT-02', units: 2 },
    { id: '7', sku: 'HUJM.PD020-Black-J1T-02659', units: 2 },
    { id: '8', sku: 'HUJM.AMA017-Brown-J1T-02049', units: 1 },
    { id: '9', sku: 'HUJM.AMA022-Black-J1T-00158', units: 1 },
    { id: '10', sku: 'HUJM.PD024-Black-J1T-00001', units: 1 },
  ] }], (sku) => sku.startsWith('HUC') ? 'c' : 'a', { a: ['a'], b: [], c: ['c'] })
  const messages = cTeamSalesMessages({ ...report, window: {
    start: '2026-11-19T08:00:00.000Z', end: '2026-11-20T03:30:00.000Z',
  } })
  expect(report.c?.units).toBe(8)
  expect(messages).toHaveLength(1)
  expect(messages?.[0]).toMatch(/^【C组集美专项｜美国站 Haul U2】/)
  expect(report.jimei.units).toBe(5)
  expect(messages?.[0]).toContain('累计销量：13 件 · 6 项销量明细')
  expect(messages?.[0]).toContain('伪框画｜4 件｜30.77%\n\n')
  expect(messages?.[0]).toContain('集美·皮带｜3 件｜23.08%\n\n')
  expect(messages?.[0]).toContain('集美·钱包｜2 件｜15.38%')
  expect(messages?.[0]).toContain('三联帆布内框画1624｜2 件｜15.38%')
  expect(messages?.[0]).toContain('三联帆布画画芯3040｜1 件｜7.69%')
  expect(messages?.[0]).toContain('方形军牌（银色）｜1 件｜7.69%')
})

it('uses reviewed exact SKUs only when ERP ownership is absent', () => {
  const report = aggregateDailySales('2026-11-12', [{ id: 'o', items: [
    { id: '1', sku: 'LAFA-DX-XCAR', units: 1 },
    { id: '2', sku: 'HUCZBD-AB-057', units: 2 },
    { id: '3', sku: 'HUCZBD-AB-OTHER', units: 3 },
  ] }], (sku) => sku === 'HUCZBD-AB-057' ? 'peter' : null,
  { a: ['abby'], b: [], c: ['peter'] },
  (sku) => ['LAFA-DX-XCAR', 'HUCZBD-AB-057'].includes(sku) ? 'a' : undefined)
  expect(report).toMatchObject({ a: { units: 1 }, c: { units: 2 }, unassignedUnits: 3 })
})

it('assigns unclassified SKUs containing JA to B while honoring existing assignments and J1T', () => {
  const report = aggregateDailySales('2026-11-15', [{ id: 'o', items: [
    { id: '1', sku: 'JAHX-0047-3045', units: 10 },
    { id: '2', sku: 'U2-ja-JIT-1', units: 2 },
    { id: '3', sku: 'U2-JA', units: 3 },
    { id: '4', sku: 'C-JA-1', units: 4 },
    { id: '5', sku: 'U2-JA-J1T-JIT-2', units: 5 },
    { id: '6', sku: 'U2-JIT-OTHER', units: 6 },
  ] }], (sku) => sku === 'C-JA-1' ? 'peter' : null,
  { a: ['nick'], b: ['jack'], c: ['peter'] })
  expect(report).toMatchObject({
    haul: { units: 30 }, jit: { units: 13 }, b: { units: 15 }, c: { units: 4 },
    teamJit: { b: { units: 2 } }, jimei: { units: 5 }, unassignedUnits: 6,
  })
})

it('uses a full LA day for manual reports, including both DST transitions', () => {
  expect(dailySalesWindow('2026-11-01')).toEqual({
    start: '2026-11-01T07:00:00.000Z', end: '2026-11-02T08:00:00.000Z',
  })
  expect(dailySalesWindow('2026-03-08')).toEqual({
    start: '2026-03-08T08:00:00.000Z', end: '2026-03-09T07:00:00.000Z',
  })
})

it('starts the four Beijing slots only when a destination is enabled', async () => {
  const { db, env } = investigationFixture()
  const create = vi.fn()
  const bindings = { ...env, RUNNER: { create } as unknown as typeof env.RUNNER }
  const tick = Date.parse('2026-11-14T08:00:00Z')
  try {
    await scheduleDailySales(bindings, tick)
    expect(create).not.toHaveBeenCalled()
    db.exec(`INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('sales','销量日报','fixture',1);
      INSERT INTO notification_routes VALUES('daily-sales','sales','2026-11-14T00:00:00Z')`)
    await scheduleDailySales(bindings, tick - 1800000)
    await scheduleDailySales(bindings, tick + 1800000)
    expect(create).not.toHaveBeenCalled()
    const slots = [tick - 9 * 3600000, tick - 4.5 * 3600000, tick, tick + 7 * 3600000]
    for (const time of slots) await scheduleDailySales(bindings, time + 34564)
    expect(create.mock.calls.map(([argument]) => argument)).toEqual(slots.map((time, index) => {
      const id = index === 2 ? 'daily-sales-auto-2026-11-13' : 'daily-sales-slot-' + time
      return { id, params: { runId: id, salesTick: time } }
    }))
    create.mockClear()
    const morning = tick - 8 * 3600000
    await scheduleDailySales(bindings, morning)
    expect(create).not.toHaveBeenCalled()
    db.exec(`INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('ab','AB组专项','ab-fixture',1);
      DELETE FROM notification_routes WHERE service='daily-sales';
      INSERT INTO notification_routes VALUES('daily-sales-ab','ab','2026-11-13T00:00:00Z')`)
    for (const time of [...slots, morning]) await scheduleDailySales(bindings, time + 34564)
    expect(create.mock.calls.map(([argument]) => argument.params.salesTick)).toEqual([tick, morning])
  } finally {
    db.close()
  }
})

it('uses one Beijing 16:00 start for all four windows and compares exactly 24 hours earlier', () => {
  const slot = (value: string) => scheduledSalesWindow(Date.parse(value))
  for (const [end, yesterdayEnd, includeDaily] of [
    ['2026-11-13T15:00:00.000Z', '2026-11-12T15:00:00.000Z', false],
    ['2026-11-13T23:00:00.000Z', '2026-11-12T23:00:00.000Z', false],
    ['2026-11-14T03:30:00.000Z', '2026-11-13T03:30:00.000Z', false],
    ['2026-11-14T08:00:00.000Z', '2026-11-13T08:00:00.000Z', true],
  ] as const) {
    expect(slot(end)).toEqual({
      start: '2026-11-13T08:00:00.000Z', end, includeDaily,
      previous: { start: '2026-11-12T08:00:00.000Z', end: yesterdayEnd },
    })
  }
  expect(slot('2026-11-14T00:00:00Z')).toMatchObject({
    start: '2026-11-13T08:00:00.000Z', end: '2026-11-14T00:00:00.000Z', abOnly: true,
  })
  expect(slot('2026-11-14T04:00:00Z')).toBeNull()
  expect(slot('2026-11-14T09:00:00Z')).toBeNull()
  expect(slot('2026-11-13T23:30:00Z')).toBeNull()
})

it('adds yesterday comparison only to the Haul total and handles a zero baseline', () => {
  const report = aggregateDailySales('2026-11-13', [{ id: '1', items: [{ id: '1', sku: null, units: 1182 }] }],
    () => null, { a: [], b: [], c: [] })
  const window = { start: '2026-11-13T08:00:00.000Z', end: '2026-11-13T15:00:00.000Z' }
  for (const [previousUnits, suffix] of [
    [1124, '比昨天同期增加 5.2%'], [1250, '比昨天同期减少 5.4%'],
    [1182, '与昨天同期持平'], [0, '昨天同期 0 件'],
  ] as const) {
    const lines = dailySalesText({ ...report, window, previousUnits }).split('\n')
    expect(lines[1]).toBe('2026-11-13 16:00 至 2026-11-13 23:00（北京时间）')
    expect(lines[2]).toBe(`Haul U2 总计｜1,182 件（${suffix}）`)
    expect(lines.filter((line) => line.includes('昨天同期'))).toHaveLength(1)
  }
})

it('compares the JIT line with its own previous JIT units and keeps the Haul share', () => {
  const report = aggregateDailySales('2026-11-15', [{ id: '1', items: [
    { id: '1', sku: 'STOCK-01', units: 2487 },
    { id: '2', sku: 'ABC-JIT-01', units: 199 },
    { id: '3', sku: 'COLLECTION-J1T-01', units: 5 },
  ] }], () => null, { a: [], b: [], c: [] })
  const text = dailySalesText({ ...report, previousUnits: 2567, previousJitUnits: 229 })
  expect(text).toContain('Haul U2 总计｜2,691 件（比昨天同期增加 4.8%）')
  expect(dailySalesText({ ...report, previousUnits: 2567, previousYearUnits: 2143 }))
    .toContain('Haul U2 总计｜2,691 件（比昨天同期增加 4.8%，比去年同期增加 25.6%）')
  expect(dailySalesText({ ...report, previousYearUnits: 0 })).toContain('2,691 件（去年同期 0 件）')
  expect(dailySalesText({ ...report, previousYearUnits: null })).toContain('2,691 件（去年同期暂无数据）')
  expect(text).toContain('　└ 其中 JIT｜204 件（7.6%）（比昨天同期减少 10.9%）')
  expect(text).toContain('　　集美｜5 件（0.2%）｜占总 JIT 2.5%')
  expect(dailySalesText({ ...report, previousJitUnits: 0 })).toContain('其中 JIT｜204 件（7.6%）（昨天同期 0 件）')
})

it('includes J1T in total JIT while keeping Jimei separate from A/B/C', () => {
  const first = { id: 'a', items: [
    { id: 'i1', sku: 'C-jit-1', units: 4 },
    { id: 'i2', sku: 'A-2', units: 1 },
    { id: 'i3', sku: 'A-jit-3', units: 2 },
    { id: 'i4', sku: 'OTHER-j1t-1', units: 3 },
    { id: 'i5', sku: 'B-2', units: 1 },
  ] }
  const owners = { C: 'peter', A: 'nick', B: 'jack', HUJM: 'jack' }
  const report = aggregateDailySales(
    '2026-11-13',
    [first, first, { id: 'b', items: [
      { id: 'i1', sku: 'HUJM.01', units: 4 },
      { id: 'i2', sku: null, units: 5 },
    ] }],
    (sku) => owners[sku.split(/[.-]/)[0] as keyof typeof owners] ?? null,
    { a: ['nick', 'abby', 'vita', 'wesker', 'miya'], b: ['jack'], c: ['peter'] },
  )
  expect(report).toEqual({
    date: '2026-11-13', haul: { units: 20 }, cSkuUnits: [['C-jit-1', 4]],
    abSkuUnits: [['A-2', 1], ['A-jit-3', 2], ['B-2', 1], ['HUJM.01', 4]],
    jimeiSkuUnits: [['OTHER-j1t-1', 3]],
    jit: { units: 9 },
    a: { units: 3 }, b: { units: 5 }, c: { units: 4 },
    teamJit: { a: { units: 2 }, b: { units: 0 }, c: { units: 4 } },
    jimei: { units: 3, marker: 'J1T', includedInJit: true }, unassignedUnits: 5,
  })
  expect(dailySalesText(report)).toBe([
    '【美国站 Haul U2 销量日报】2026-11-13（美西）',
    'Haul U2 总计｜20 件',
    '　└ 其中 JIT｜9 件（45.0%）',
    '',
    '　按运营组',
    '　　A 组｜3 件（15.0%）｜含 JIT 2 件（组内 66.7%，占总 JIT 22.2%）',
    '　　B 组｜5 件（25.0%）｜含 JIT 0 件（组内 0.0%，占总 JIT 0.0%）',
    '　　C 组｜4 件（20.0%）｜含 JIT 4 件（组内 100.0%，占总 JIT 44.4%）',
    '　　集美｜3 件（15.0%）｜占总 JIT 33.3%',
    '　　未归类｜5 件（25.0%）',
    '',
    '占比按件数计算，分母分别为 Haul U2 总件数、各组总件数、JIT 总件数。',
  ].join('\n'))
})

it('uses the previous LA calendar date across DST and year boundaries', () => {
  expect(salesDay(new Date('2026-11-02T07:59:59Z'))).toBe('2026-11-01')
  expect(daysBefore(salesDay(new Date('2026-11-02T08:00:00Z')), 1)).toBe('2026-11-01')
  expect(daysBefore(salesDay(new Date('2026-03-09T07:00:00Z')), 1)).toBe('2026-03-08')
  expect(daysBefore('2026-01-01', 1)).toBe('2025-12-31')
})

it('preserves issued units, includes shipping once, and excludes incomplete lines from both ratio bases', () => {
  const line: SaleLine = {
    title: 'Sample',
    sku: 'one-JiT',
    operator: null,
    units: 2,
    unitCents: 199,
    shippingCents: 91,
  }
  const summary = summarize(
    [
      line,
      { ...line, sku: 'two', unitCents: 0, shippingCents: 0 },
      { ...line, sku: 'third', shippingCents: null },
      { ...line, sku: ' ' },
    ],
    [
      { sku: 'one', relation: 'child', operator: null },
      { sku: 'one', relation: 'child', operator: null },
      { sku: 'two', relation: 'standalone', operator: null },
      { sku: 'three', relation: 'parent', operator: null },
      { sku: 'four', relation: 'unknown', operator: null },
    ],
  )
  expect(summary).toEqual({
    units: 8,
    cents: 978,
    jit: { units: 2, cents: 489 },
    standard: { units: 2, cents: 0 },
    review: { lines: 2, units: 4, cents: 489, missingAmount: 1 },
    newListings: 2,
    unknownListings: 1,
  })
})
