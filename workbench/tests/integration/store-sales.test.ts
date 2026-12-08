import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { AmazonUS } from '../../packages/amazon/adapter'
import { wecomTextBytes } from '../../packages/group-notifications/delivery'
import { sourceConnection } from '../../packages/inventory-sync/source'
import { pendingSalesProducts, prepareSalesGapWrite } from '../../packages/product-data/sales-gaps'
import {
  readSalesProductIdentities,
  saveProductSkuIdentity,
} from '../../packages/product-data/sales-identities'
import { addSalesSkuTeamPrefix, salesSkuTeamPrefixes } from '../../packages/product-data/team-prefixes'
import { abTeamSalesMessages } from '../../packages/store-sales/ab-team'
import { cTeamSalesMessages, renderCTeamSales } from '../../packages/store-sales/c-team'
import {
  aggregateDailySales,
  dailySalesText,
  dailySalesWindow,
  scheduledSalesWindow,
} from '../../packages/store-sales/daily'
import {
  allProductSalesRankingMessage,
  jitSalesRankingMessage,
} from '../../packages/store-sales/jit-ranking'
import {
  dailySalesWorkflow,
  needsSalesCacheRefresh,
  scheduleAdditionalSales,
  scheduleDailySales,
} from '../../packages/store-sales/jobs'
import { performanceSkuOwner } from '../../packages/store-sales/live'
import { daysBefore, type SaleLine, salesDay, summarize } from '../../packages/store-sales/report'
import { investigationFixture } from './assistant-run-fixture'

it('reads the same centrally maintained product in all sales views while keeping each view’s SKU scope', async () => {
  const { db, env } = investigationFixture()
  try {
    const items = [
      { id: 'a', sku: 'FRAME-JIT-001', units: 1 },
      { id: 'b', sku: 'RECT-JIT-002', units: 2 },
      { id: 'c', sku: 'C.RECT-JIT-003', units: 3 },
    ]
    await saveProductSkuIdentity(env.DB, 'SELLERA', {
      code: 'COASTER-RECT',
      name: '已确认统一品名',
      revision: 0,
      skus: ['RECT-JIT-002'],
      prefixes: ['FRAME', 'C.RECT'],
    })
    const base = aggregateDailySales(
      '2026-11-19',
      [{ id: 'order', items }],
      (sku) => (sku.startsWith('C.') ? 'c' : 'a'),
      { a: ['a'], b: ['b'], c: ['c'] },
      undefined,
      true,
    )
    const report = {
      ...base,
      window: dailySalesWindow(base.date),
      allSkuUnits: items.map(({ sku, units }): [string, number] => [sku, units]),
      salesProductIdentitiesBySku: Object.fromEntries(
        await readSalesProductIdentities(
          env.DB,
          'SELLERA',
          items.map((item) => item.sku),
        ),
      ),
    }
    expect(allProductSalesRankingMessage(report)).toContain('已确认统一品名 | 6 | 100.00%')
    expect(jitSalesRankingMessage(report)).toContain('已确认统一品名｜6 件｜100.00%')
    expect(abTeamSalesMessages(report)?.join('\n')).toContain('已确认统一品名｜3 件｜100.00%')
    expect(cTeamSalesMessages(report)?.join('\n')).toContain('已确认统一品名｜3 件｜100.00%')
  } finally {
    db.close()
  }
})

it('credits Jimei product sales to their maintained owner and labels genuinely unassigned units', () => {
  const assigned = 'HUJM.PD020-BLACK-J1T-001'
  const pending = 'HUJM.PD020-BLACK-J1T-002'
  const report = aggregateDailySales(
    '2026-12-03',
    [
      {
        id: 'order',
        items: [
          { id: 'a', sku: assigned, units: 3 },
          { id: 'b', sku: pending, units: 2 },
        ],
      },
    ],
    () => null,
    { a: [], b: [], c: ['c'] },
  )
  const text = cTeamSalesMessages({ ...report, productOperatorsBySku: { [assigned]: '运营甲' } })?.join(
    '\n',
  )
  expect(text).toContain('运营甲｜3 件｜60.00%')
  expect(text).toContain('集美待分配运营｜2 件｜40.00%')
  expect(text).not.toContain('集美｜5 件')
})

it('uses the selected sales group for the HUWE exception and a reassigned Jimei SKU', () => {
  const report = aggregateDailySales(
    '2026-12-03',
    [
      {
        id: 'order',
        items: [
          { id: 'huwe', sku: 'HUWE-TH1212-JIT-01039', units: 2 },
          { id: 'moved', sku: 'HUJM.PD020-BLACK-J1T-001', units: 3 },
          { id: 'other', sku: 'HUJM.PD020-BROWN-J1T-002', units: 1 },
        ],
      },
    ],
    () => null,
    { a: [], b: [], c: ['c'] },
    undefined,
    true,
    [
      { prefix: 'HUWE-TH1212', team: 'a' },
      { prefix: 'HUJM.PD020-BLACK', team: 'b' },
    ],
  )
  expect(report).toMatchObject({
    a: { units: 2 },
    b: { units: 3 },
    jimei: { units: 1 },
    jit: { units: 6 },
  })
  expect(abTeamSalesMessages(report)?.join('\n')).toContain('皮带｜3 件')
})

it('surfaces unresolved scheduled SKUs once and removes them after the current product data is completed', async () => {
  const { db, env } = investigationFixture()
  try {
    const sku = 'HUC.QA-NEW-JIT-007'
    const now = new Date('2026-12-03T09:00:00Z')
    const add = db.prepare("INSERT INTO daily_sales_runs VALUES (?, '2026-12-03', 'ready', ?, NULL, ?)")
    const report = (seller: string, value: string, units: number) =>
      JSON.stringify({ seller, cSkuUnits: [[value, units]] })
    add.run('daily-sales-slot-1796277600000', report('SELLERA', sku, 2), '2026-12-03T03:00:00Z')
    add.run('daily-sales-slot-1796284800000', report('SELLERA', sku, 5), '2026-12-03T08:00:00Z')
    add.run(
      'daily-sales-slot-ab-1796256000000',
      report('SELLERB', 'OTHER-JIT-001', 8),
      '2026-12-03T00:00:00Z',
    )
    add.run(
      'daily-sales-preview-2026-12-03',
      report('SELLERA', 'PREVIEW-JIT-001', 9),
      '2026-12-03T08:00:00Z',
    )
    await expect(pendingSalesProducts(env.DB, 'SELLERA', now)).resolves.toEqual([
      expect.objectContaining({
        sku,
        code: 'HUC.QA-NEW',
        units: 5,
        missingName: true,
        missingOwner: true,
      }),
    ])
    const latest = '2026-12-03T08:00:00.000Z'
    const older = '2026-12-03T03:00:00.000Z'
    await env.DB.batch(
      await prepareSalesGapWrite(
        env.DB,
        'daily-sales-slot-1796284800000',
        'SELLERA',
        latest,
        JSON.parse(report('SELLERA', sku, 5)),
      ),
    )
    await env.DB.batch(
      await prepareSalesGapWrite(
        env.DB,
        'daily-sales-slot-1796277600000',
        'SELLERA',
        older,
        JSON.parse(report('SELLERA', sku, 2)),
      ),
    )
    const later = new Date('2026-12-20T09:00:00Z')
    await expect(pendingSalesProducts(env.DB, 'SELLERA', later)).resolves.toEqual([
      expect.objectContaining({ sku, units: 5 }),
    ])
    db.exec(
      "INSERT INTO order_sorting_assets VALUES ('attributes','attributes.xlsx','attributes','sha','hash',0), ('template','template.xlsx','template','sha','hash',0)",
    )
    const save = db.prepare(
      "INSERT INTO order_sorting_config VALUES (1, 1, ?, 'attributes', 'template', 0) ON CONFLICT(singleton) DO UPDATE SET rows_json=excluded.rows_json",
    )
    save.run(JSON.stringify([['HUC-GL', null, 'HUC.QA-NEW', sku, '新款挂件']]))
    await expect(pendingSalesProducts(env.DB, 'SELLERA', now)).resolves.toEqual([
      expect.objectContaining({
        sku,
        name: '新款挂件',
        missingName: false,
        missingOwner: true,
      }),
    ])
    save.run(JSON.stringify([['HUC-GL', '运营甲', 'HUC.QA-NEW', sku, '新款挂件']]))
    await expect(pendingSalesProducts(env.DB, 'SELLERA', later)).resolves.toEqual([])
  } finally {
    db.close()
  }
})

it('routes A and B sales by a saved prefix without requiring product details', async () => {
  const { db, env } = investigationFixture()
  try {
    db.exec("INSERT INTO sku_team_prefixes VALUES('SELLERA','ATVPDKIKX0DER','HUC.','c')")
    await expect(
      addSalesSkuTeamPrefix(env.DB, 'SELLERA', { prefix: ' huab-new- ', team: 'b' }),
    ).resolves.toEqual({ prefix: 'HUAB-NEW-', team: 'b' })
    await expect(
      addSalesSkuTeamPrefix(env.DB, 'SELLERA', { prefix: 'HUAB-NEW-', team: 'a' }),
    ).rejects.toThrow('与已有分组冲突')
    await expect(
      addSalesSkuTeamPrefix(env.DB, 'SELLERA', { prefix: 'HUC.TEST', team: 'a' }),
    ).resolves.toEqual({ prefix: 'HUC.TEST', team: 'a' })
    const rules = await salesSkuTeamPrefixes(env.DB, 'SELLERA')
    const report = aggregateDailySales(
      '2026-11-19',
      [
        {
          id: 'order',
          items: [
            {
              id: 'item',
              sku: 'HUAB-NEW-JIT-001',
              units: 2,
            },
          ],
        },
      ],
      () => null,
      { a: [], b: [], c: [] },
      undefined,
      false,
      rules,
    )
    expect(report.b?.units).toBe(2)
    expect(await salesSkuTeamPrefixes(env.DB, 'SELLERB')).toEqual([])
  } finally {
    db.close()
  }
})

it('uses the existing A and B ownership and renders combined product quantities and percentages', () => {
  const report = aggregateDailySales(
    '2026-11-19',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
          { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
          { id: '2', sku: 'HUAB-YKLBD-JIT-0100', units: 1 },
          { id: '3', sku: 'HUC.YXSJBL-JIT-00243', units: 10 },
          { id: '4', sku: 'HUJM.PD027-Black-J1T-00740', units: 10 },
          { id: '5', sku: 'UNKNOWN.JA-JIT-001', units: 1 },
          { id: '6', sku: 'HUNI-GT70100-002.JA', units: 4 },
        ],
      },
    ],
    (sku) =>
      sku.startsWith('HUC.')
        ? 'c'
        : sku.startsWith('HUAB-BD')
          ? 'a'
          : sku.startsWith('HUAB-YKLBD')
            ? 'b'
            : null,
    { a: ['a'], b: ['b'], c: ['c'] },
  )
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
    ['HUAB-DC-JIT-01', 10],
    ['HUAB-GRD-JIT-01', 9],
    ['HUAB-MKB-JIT-01', 8],
    ['HUXZZMC10.JA-JIT-01', 7],
    ['HUXZZMC14.JA-JIT-01', 6],
    ['HUNI-FLPH1040-JIT-01', 5],
    ['HUNI-FLPH2030-JIT-01', 4],
    ['HUNI-FZLPH2020-JIT-01', 3],
    ['HUNI-GT70100-JIT-01', 2],
    ['HUNI-TLB7575-JIT-01', 1],
    ...[
      'HUNI-HX3060',
      'HUNI-HYQ3045',
      'HUNI-MHZ1313',
      'HUNI-MKH',
      'HUNI-MT150100',
      'HUNI-YLPH2020',
      'HUNI-ZB90140',
      'HUNI-ZBY150',
      'HUVT-FBB3540',
      'HUVT-FBHZB',
    ].map((sku): [string, number] => [sku + '-JIT-01', 2]),
    ['UNKNOWN.JA-JIT-001', 45],
  ]
  const report = aggregateDailySales(
    '2026-11-19',
    [
      {
        id: 'order',
        items: skuUnits.map(([sku, units]) => ({
          id: sku,
          sku,
          units,
        })),
      },
    ],
    () => 'a',
    { a: ['a'], b: ['b'], c: [] },
  )
  const messages = abTeamSalesMessages(report)
  expect(messages).toHaveLength(1)
  expect(messages?.[0]).toContain('AB 组 JIT：220 件')
  expect(messages?.[0]?.match(/^\d+\. /gm)).toHaveLength(20)
  expect(messages?.[0]).toContain('1. 木质杯垫｜100 件｜45.45%')
  expect(messages?.[0]).not.toContain('塔罗布')
  expect(messages?.[0]).not.toContain('待确认品名')
})

it('uses confirmed product-attribute names for missing JIT mappings in both rankings', () => {
  const report = aggregateDailySales(
    '2026-11-24',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUVT-CSJ4060-JIT-00470', units: 6 },
          { id: '2', sku: 'HUVT.YKL-AXBJ10-JIT-00200', units: 2 },
          { id: '3', sku: 'HUVT.YKL-FXBJ10-JIT-00190', units: 1 },
          { id: '4', sku: 'HUNI-YXBXT6-JIT-01486', units: 2 },
          { id: '5', sku: 'HUVT-CSJ40600-JIT-00001', units: 1 },
        ],
      },
    ],
    () => 'a',
    { a: ['a'], b: ['b'], c: [] },
    undefined,
    true,
  )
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
  const report = aggregateDailySales(
    '2026-11-19',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUCYXYKL-JIT-00001', units: 1 },
          { id: '2', sku: 'HUC.YXYKL-JIT-00279', units: 1 },
          { id: '3', sku: 'HUJM.PD027-Black-J1T-00740', units: 1 },
          { id: '4', sku: 'hujm.pd099-Black-J1T-00001', units: 1 },
          { id: '5', sku: 'HUC.YXSJBL-JIT-00243', units: 1 },
        ],
      },
    ],
    (sku) => (sku.startsWith('HUC') ? 'c' : null),
    { a: [], b: [], c: ['c'] },
    undefined,
    true,
  )
  const ranking = jitSalesRankingMessage({ ...report, window: dailySalesWindow(report.date) })
  const specialty = cTeamSalesMessages(report)?.[0]
  expect(specialty).toContain('圆形PET 2件套｜2 件｜40.00%')
  expect(specialty).toContain('集美·皮带｜2 件｜40.00%')
  expect(specialty).toContain('圆形水晶挂件｜1 件｜20.00%')
  expect(ranking).toContain('圆形PET 2件套｜2 件｜40.00%')
  expect(ranking).toContain('皮带｜2 件｜40.00%｜运营：未分配')
  expect(ranking).toContain('圆形水晶挂件｜1 件｜20.00%')
})

it('combines confirmed C specialty prefixes by their reporting name', () => {
  const skuUnits: [string, number][] = [
    ['HUCTCGJ-JIT-00001', 3],
    ['HUC.TCGJ-JIT-00271', 1],
    ['HUC.YSH-BAI-JIT-00001', 1],
    ['HUC.YSH-FEN-JIT-00001', 1],
    ['HUC.YSH-HEI-JIT-00001', 2],
    ['HUC.YSH-JIT-00001', 1],
    ['HUC.DFLYH-LV-JIT-00001', 1],
    ['HUC.DFLYH-BAI-JIT-00001', 1],
    ['HUC.DFLYH-JIT-00001', 1],
    ['HUC.SFLYH-LAN-JIT-00001', 1],
    ['HUC.MNZDJ-JIT-WHITE-00001', 1],
    ['HUC.MNZDJ-JIT-00001', 1],
    ['HUC.SLNKFBH-1624-JIT-00001', 1],
    ['HUC.SLNKH-1624-JIT-00001', 1],
    ['HUC.YST-JIT-00196', 1],
    ['HUC.TTL-JIT-00805', 1],
    ['HUC.SJFCS-JIT-00001', 1],
    ['HUC.EJBHT-JIT-00001', 1],
    ['HUC.HB-JIT-00001', 1],
    ['HUC.YXJP-HEI-JIT-00001', 1],
    ['HUJM.PD027-Black-J1T-00740', 1],
    ['HUJM.LEO001-Blue-J1T-02952-36', 1],
  ]
  const report = aggregateDailySales(
    '2026-11-23',
    [
      {
        id: 'order',
        items: skuUnits.map(([sku, units]) => ({
          id: sku,
          sku,
          units,
        })),
      },
    ],
    () => 'c',
    { a: [], b: [], c: ['c'] },
    undefined,
    true,
  )
  const ranking = jitSalesRankingMessage({ ...report, window: dailySalesWindow(report.date) })
  expect(ranking).toContain('三联内框画1624｜2 件')
  expect(ranking).not.toContain('HUC.SLNKH-1624')
  const specialty = cTeamSalesMessages(report)?.join('\n')
  for (const line of [
    '圆形陶瓷挂件｜4 件',
    '牙刷漱口杯｜5 件',
    '多分离药盒｜3 件',
    '三格药盒｜1 件',
    '迷你折叠镜｜2 件',
    '三联帆布内框画1624｜2 件',
    '牙刷保护套｜1 件',
    '亚克力弹弹乐｜1 件',
    '手机防尘塞｜1 件',
    '透明耳机保护套｜1 件',
    '金属怀表｜1 件',
    '圆形军牌（黑色）｜1 件',
    '集美·皮带｜1 件',
    '集美·待确认品名（HUJM.LEO001-Blue-J1T-02952-36）｜1 件',
  ])
    expect(specialty).toContain(line)
  expect(specialty?.match(/待确认品名/g)).toHaveLength(1)
})

it('ranks named JIT products using the full-day report totals and excludes non-JIT sales', () => {
  const report = aggregateDailySales(
    '2026-11-19',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
          { id: '1', sku: 'HUAB-BD-JIT-0407', units: 2 },
          { id: '2', sku: 'HUAB-YKLBD-JIT-0100', units: 4 },
          { id: '3', sku: 'HUJM.PD020-Black-J1T-02659', units: 1 },
          { id: '4', sku: 'HUC.TCGJ-JIT-00241', units: 1 },
          { id: '5', sku: 'regular', units: 8 },
        ],
      },
    ],
    (sku) => (sku.startsWith('HUC') ? 'c' : null),
    { a: [], b: [], c: ['c'] },
    undefined,
    true,
  )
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
  expect(message).toContain('皮带｜1 件｜12.50%｜运营：未分配')
  expect(message).toContain('圆形陶瓷挂件｜1 件｜12.50%｜运营：peter')
  expect(message).toContain('榜单合计：8 件 · 占全部 JIT 销量 100.00%')
  expect(cTeamSalesMessages(fullDay)?.[0]).toContain('圆形陶瓷挂件｜1 件')
  expect(jitSalesRankingMessage({ ...fullDay, jitSkuUnits: undefined })).toBeNull()
})

it('renders the full-store top 30 within the WeCom text limit', () => {
  const items = Array.from({ length: 32 }, (_, index) => ({
    id: String(index),
    sku: `UNMAPPED-PRODUCT-${index}-${'LONG-NAME-'.repeat(6)}JIT-001`,
    units: 32 - index,
  }))
  const report = aggregateDailySales(
    '2026-11-19',
    [{ id: 'order', items }],
    () => 'a',
    { a: ['a'], b: [], c: [] },
    undefined,
    true,
  )
  const message =
    jitSalesRankingMessage({
      ...report,
      jitSkuUnits: items.map(({ sku, units }) => [sku, units, '较长的运营人员名称'.repeat(5)]),
      window: dailySalesWindow(report.date),
    }) ?? ''

  expect(message).toContain('美国站 Haul U2 · JIT TOP 30】')
  expect(message.match(/^\d+\. /gm)).toHaveLength(30)
  expect(message).toMatch(/^30\. .*｜3 件｜/m)
  expect(message).toContain('榜单合计：525 件 · 占全部 JIT 销量 99.43%')
  expect(new TextEncoder().encode(message).length).toBeLessThanOrEqual(wecomTextBytes)

  const allProducts =
    allProductSalesRankingMessage({
      ...report,
      haul: { units: report.haul.units + 33 },
      allSkuUnits: [
        ['HUAB-BD-REGULAR', 33, 'abby'],
        ...items.map(({ sku, units }): [string, number, string] => [
          sku,
          units,
          '较长的运营人员名称'.repeat(5),
        ]),
      ],
      window: dailySalesWindow(report.date),
    }) ?? ''
  expect(allProducts.match(/^\d+\. /gm)).toHaveLength(30)
  expect(allProducts).toContain('1. 木质杯垫｜33 件｜5.88%')
  expect(allProducts).toMatch(/^30\. .*｜4 件｜/m)
  expect(allProducts).toContain('榜单合计：555 件 · 占全店销量 98.93%')
  expect(new TextEncoder().encode(allProducts).length).toBeLessThanOrEqual(wecomTextBytes)
})

it('sends the C specialty with the same yesterday window and keeps the daily leaderboard at Beijing 16:00', async () => {
  const { db, env } = investigationFixture()
  db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',0);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('sales','销量日报','fixture',1);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('ab-sales','AB组专项','ab-fixture',1);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('c-sales','C组专项','c-fixture',1);
    INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('extra-sales','额外销量','extra-fixture',1);
    INSERT INTO notification_routes VALUES('daily-sales','sales','2026-11-13T00:00:00Z');
    INSERT INTO notification_routes VALUES('daily-sales-ab','ab-sales','2026-11-13T00:00:00Z');
    INSERT INTO notification_routes VALUES('daily-sales-c','c-sales','2026-11-13T00:00:00Z');
    INSERT INTO notification_routes VALUES('daily-sales-extra','extra-sales','2026-11-13T00:00:00Z');
    INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('b-owner','b-owner','operator','','');
    INSERT INTO daily_sales_team_members VALUES('a','bob'),('b','b-owner');
    INSERT INTO weekly_feedback_owners VALUES('SELLERA','ATVPDKIKX0DER','HUAB-BD-JIT-0407','bob','manual','bob','now');
    INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES('SELLERA','ATVPDKIKX0DER','HUC.','c');
    INSERT INTO order_sorting_assets VALUES('attrs','attributes.xlsx','attributes','hash','hash',0);
    INSERT INTO order_sorting_assets VALUES('template','template.xlsx','template','hash','hash',0);
    INSERT INTO order_sorting_config VALUES(1,1,'[["HUAB","AB","HUAB-BD",null,"统一木质杯垫",null,null,null,null,null,null]]','attrs','template',0);
    INSERT INTO product_sales_products(seller,marketplace,code,name) VALUES('SELLERA','ATVPDKIKX0DER','BAMBOO-COASTER','统一木质杯垫');
    INSERT INTO product_sales_products(seller,marketplace,code,name) VALUES('SELLERA','ATVPDKIKX0DER','OTHER-COASTER','统一木质杯垫');
    INSERT INTO product_sales_sku_links VALUES('SELLERA','ATVPDKIKX0DER','prefix','HUAB-BD','BAMBOO-COASTER');
    INSERT INTO product_sales_sku_links VALUES('SELLERA','ATVPDKIKX0DER','sku','ALIAS-BD-REGULAR','BAMBOO-COASTER');
    INSERT INTO product_sales_sku_links VALUES('SELLERA','ATVPDKIKX0DER','sku','HUAB-BD-OTHER','OTHER-COASTER');
    INSERT INTO product_sales_products(seller,marketplace,code,name) VALUES('SELLERB','ATVPDKIKX0DER','UNRELATED','另一店铺商品');
    INSERT INTO product_sales_sku_links VALUES('SELLERB','ATVPDKIKX0DER','sku','HUAB-BD-JIT-0407','UNRELATED');
    INSERT INTO daily_sales_sku_teams(sku,team) VALUES('REVIEWED-C-SKU','c');`)
  const archiveGet = vi.fn(async (key: string) =>
    key === 'haul-sales-history/v1/SELLERA/2025-11-13/manifest.json'
      ? {
          json: async () => ({
            version: 1,
            seller: 'SELLERA',
            from: '2025-11-13T08:00:00.000Z',
            windows: [{ to: '2025-11-14T08:00:00.000Z', units: 8 }],
          }),
        }
      : null,
  )
  const bindings = {
    ...env,
    ARCHIVE: { ...env.ARCHIVE, get: archiveGet } as R2Bucket,
    WECOM_GROUP_WEBHOOKS: JSON.stringify({
      fixture: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-ranking',
      'ab-fixture': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-ab-report',
      'c-fixture': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-c-report',
      'extra-fixture': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-extra-report',
    }),
  }
  const api = vi
    .spyOn(AmazonUS.prototype, 'haulSalesPage')
    .mockRejectedValue(new Error('report must not fetch orders'))
  const { identity } = await sourceConnection(bindings)
  db.prepare('INSERT INTO performance_sync_state VALUES(?,?,?,?,?)').run(
    identity.seller,
    identity.revision,
    '2026-11-12T08:00:00.000Z',
    '2026-11-14T03:29:59.000Z',
    'now',
  )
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
    ['regular-line', '2026-11-14T05:00:00.000Z', 'ALIAS-BD-REGULAR', 4],
    ['unassigned-line', '2026-11-14T05:00:00.000Z', 'HUAB-BD-OTHER', 1],
    ['missing-sku', '2026-11-14T05:00:00.000Z', null, 1],
    ['after-cutoff', '2026-11-14T08:00:00.000Z', 'HUAB-BD-JIT-0407', 99],
  ] as const)
    orderLine.run(identity.seller, identity.revision, id, date, date, sku, '', units)
  const step = {
    do: async (_name: string, ...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
  } as unknown as WorkflowStep
  const send = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ errcode: 0 }))
  vi.stubGlobal('fetch', send)
  try {
    await expect(
      dailySalesWorkflow(
        bindings,
        step,
        'waiting',
        '2026-11-13',
        true,
        Date.parse('2026-11-14T03:30:00Z'),
      ),
    ).rejects.toThrow('订单缓存尚未覆盖')
    expect(send).not.toHaveBeenCalled()
    db.exec("UPDATE performance_sync_state SET through_at='2026-11-14T08:02:00.000Z'")
    await dailySalesWorkflow(
      bindings,
      step,
      'morning',
      '2026-11-13',
      true,
      Date.parse('2026-11-14T00:00:00Z'),
    )
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text.content)).toEqual([
      expect.stringContaining('【AB组专项｜美国站 Haul U2 · JIT TOP 20】'),
    ])
    send.mockClear()
    await dailySalesWorkflow(
      bindings,
      step,
      'earlier',
      '2026-11-13',
      true,
      Date.parse('2026-11-14T03:30:00Z'),
    )
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text.content)).toEqual([
      expect.stringContaining('Haul U2 总计｜6 件（比昨天同期增加 50.0%'),
      expect.stringContaining('累计销量：4 件（比昨天同期增加 100.0%）'),
    ])
    send.mockClear()
    const closingTick = Date.parse('2026-11-14T08:00:00Z')
    await dailySalesWorkflow(
      bindings,
      step,
      `daily-sales-slot-extra-${closingTick}`,
      '2026-11-13',
      true,
      closingTick,
    )
    expect(
      send.mock.calls.map(([url, init]) => [
        url.searchParams.get('key'),
        JSON.parse(String(init.body)).text.content,
      ]),
    ).toEqual([
      ['test-extra-report', expect.stringContaining('比去年同期增加 50.0%')],
      ['test-extra-report', expect.stringContaining('累计销量：4 件（比昨天同期增加 33.3%）')],
    ])
    db.prepare(`INSERT INTO daily_sales_year_baselines
      (sale_date,hours,source,source_ref,quantity,start_at,end_at,imported_at)
      VALUES('2025-11-13',24,'amazon','fixture',6,'2025-11-13T08:00:00.000Z','2025-11-14T08:00:00.000Z','now')`).run()
    send.mockClear()
    const fullDay = await dailySalesWorkflow(
      bindings,
      step,
      'full-day',
      '2026-11-13',
      true,
      Date.parse('2026-11-14T08:00:00Z'),
    )
    const sent = send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).text.content)
    expect(sent).toEqual([
      expect.stringContaining('【美国站 Haul U2 时段销量】'),
      expect.stringContaining('【销量排行榜｜美国站 Haul U2 · JIT TOP 30】'),
      expect.stringContaining('【销量排行榜｜美国站 Haul U2 · 全商品 TOP 30】'),
      expect.stringContaining('累计销量：4 件（比昨天同期增加 33.3%）'),
      expect.stringContaining('【AB组专项｜美国站 Haul U2 · JIT TOP 20】'),
    ])
    expect(sent[0]).toContain('C 组｜1 件')
    expect(sent[0]).toContain('Haul U2 总计｜12 件（比昨天同期增加 140.0%')
    expect(sent[0]).toContain('比去年同期增加 100.0%')
    expect(sent[1]).toContain('统一木质杯垫｜2 件｜33.33%｜运营：bob')
    expect(sent[1]).toContain('圆形陶瓷挂件｜1 件｜16.67%｜运营：凯歌')
    expect(sent[2]).toContain('1. 统一木质杯垫 (BAMBOO-COASTER) | 6 | 50.00% | 未分配 4、bob 2')
    expect(sent[2]).toContain('统一木质杯垫 (OTHER-COASTER) | 1 | 8.33%')
    expect(fullDay.salesProductIdentitiesBySku).toMatchObject({
      'HUAB-BD-JIT-0407': { code: 'BAMBOO-COASTER', name: '统一木质杯垫' },
      'ALIAS-BD-REGULAR': { code: 'BAMBOO-COASTER', name: '统一木质杯垫' },
      'HUAB-BD-OTHER': { code: 'OTHER-COASTER', name: '统一木质杯垫' },
    })
    expect(sent[2]).toContain('缺少 SKU：1 件')
    expect(send.mock.calls[2][0].searchParams.get('key')).toBe('test-ranking')
    expect(sent[3]).toContain('凯歌｜1 件｜25.00%')
    expect(sent[3]).toContain('集美待分配运营｜3 件｜75.00%')
    expect(sent[4]).toContain('统一木质杯垫｜2 件｜100.00%｜运营：bob')
    const [abUrl, abRequest] = send.mock.calls[4]
    expect(abUrl.searchParams.get('key')).toBe('test-ab-report')
    expect(JSON.parse(String(abRequest.body)).text.mentioned_list).toEqual(['@all'])
    expect(await performanceSkuOwner(env.DB, 'SELLERA', 'HUC.TCGJ-JIT-00241')).toMatchObject({
      operator: 'C组',
      source: 'team-rule',
    })
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM notification_deliveries WHERE id='full-day/jit-ranking' AND status='sent'",
        )
        .get()?.n,
    ).toBe(1)
    send.mockClear()
    await dailySalesWorkflow(bindings, step, 'full-day', '2026-11-13', true, closingTick)
    expect(send).not.toHaveBeenCalled()
    const preview = await dailySalesWorkflow(bindings, step, 'preview', '2026-11-13', false)
    expect(preview.previousCSpecialtyUnits).toBe(3)
    expect(cTeamSalesMessages(preview)?.[0]).toContain('累计销量：4 件（比昨天同期增加 33.3%）')
    db.exec("UPDATE performance_sync_state SET coverage_from='2026-11-13T08:00:00.000Z'")
    const withoutBaseline = await dailySalesWorkflow(
      bindings,
      step,
      'preview-no-baseline',
      '2026-11-13',
      false,
    )
    expect(withoutBaseline.previousCSpecialtyUnits).toBeNull()
    db.prepare(
      "INSERT INTO daily_sales_runs(id,report_date,status,report_json,updated_at) VALUES(?,'2026-11-12','ready',?,'now')",
    ).run(
      'daily-sales-auto-2026-11-12',
      JSON.stringify({
        seller: identity.seller,
        window: dailySalesWindow('2026-11-12'),
        haul: { units: 5 },
        jit: { units: 4 },
        c: { units: 2 },
        jimei: { units: 1, includedInJit: true },
      }),
    )
    const fromSnapshot = await dailySalesWorkflow(
      bindings,
      step,
      'preview-from-snapshot',
      '2026-11-13',
      false,
    )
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
    expect(cTeamSalesMessages({ ...report, previousCSpecialtyUnits })?.[0]).toContain(
      `累计销量：0 件（${comparison}）`,
    )
  }
})

it('renders the confirmed gold dog tag and women’s black T-shirt as separate C specialty products', () => {
  const report = aggregateDailySales(
    '2026-11-27',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUC.FXJP-JIT-GD-02188', units: 1 },
          { id: '2', sku: 'HUC.NVTX-BIACK-JIT-01593-XXXL', units: 1 },
          { id: '3', sku: 'HUC.FXJP-YIN-JIT-01048', units: 1 },
          { id: '4', sku: 'HUC.TX-BLACK-JIT-02246-XL', units: 1 },
        ],
      },
    ],
    () => 'c',
    { a: [], b: [], c: ['c'] },
  )
  const [message] = cTeamSalesMessages(report) ?? []
  for (const name of ['方形军牌（金色）', '女士T恤（黑色）', '方形军牌（银色）', '男士T恤黑色']) {
    expect(message).toContain(`${name}｜1 件｜25.00%`)
  }
})

it('groups regular and duplicated white women’s T-shirt SKU prefixes in one C specialty row', () => {
  const report = aggregateDailySales(
    '2026-11-27',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUC.NVTX-WhiteHUC.NVTX-White-JIT-00569-XL', units: 1 },
          { id: '2', sku: 'HUC.NVTX-White-JIT-00981-L', units: 1 },
          { id: '3', sku: 'HUC.NVTX-BIACK-JIT-01593-XXXL', units: 1 },
        ],
      },
    ],
    () => 'c',
    { a: [], b: [], c: ['c'] },
  )
  const [message] = cTeamSalesMessages(report) ?? []
  expect(message).toContain('女士T恤（白色）｜2 件｜66.67%')
  expect(message).toContain('女士T恤（黑色）｜1 件｜33.33%')
  expect(message).not.toContain('待确认品名')
})

it('uses the confirmed rose gold dog tag, white men’s T-shirt, and silver Jimei keychain names', () => {
  const report = aggregateDailySales(
    '2026-11-29',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUC.FXJP-JIT-RG-00736', units: 1 },
          { id: '2', sku: 'HUC.TX-White-JIT-01790-XXXL', units: 1 },
          { id: '3', sku: 'HUJM.XXYSK001-Silver-J1T-02450', units: 1 },
        ],
      },
    ],
    () => 'c',
    { a: [], b: [], c: ['c'] },
  )
  const [message] = cTeamSalesMessages(report) ?? []
  for (const name of ['方形军牌（玫瑰金）', '男士T恤（白色）', '集美·心形钥匙扣（银色）']) {
    expect(message).toContain(`${name}｜1 件｜33.33%`)
  }
  expect(message).not.toContain('待确认品名')
})

it('counts each C sale once by confirmed product owner and keeps Jimei separate', () => {
  const report = aggregateDailySales(
    '2026-11-29',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUC.YXSJBL-JIT-SD-001', units: 3 },
          { id: '2', sku: 'HUC.YXSJBL-JIT-002', units: 2 },
          { id: '3', sku: 'HUC.UNASSIGNED-001', units: 1 },
          { id: '4', sku: 'HUJM.XXYSK001-Silver-J1T-02450', units: 4 },
        ],
      },
    ],
    () => 'c',
    { a: [], b: [], c: ['c'] },
  )
  const messages = cTeamSalesMessages(report, false, [
    { prefix: 'HUC.YXSJBL', owner: '凯歌' },
    { prefix: 'HUC.YXSJBL-JIT-SD', owner: '家宇' },
  ])
  const [message] = messages ?? []
  expect(message).toContain('负责人销量（按专项合计）')
  expect(message).toContain('家宇｜3 件｜30.00%')
  expect(message).toContain('凯歌｜2 件｜20.00%')
  expect(message).toContain('集美待分配运营｜4 件｜40.00%')
  expect(message).toContain('待分配负责人｜1 件｜10.00%')
  expect(message).toContain('圆形水晶挂件｜5 件｜50.00%')
})

it('combines wall-hanging wood sign variants and attributes both sales to Jiayu', async () => {
  const { env } = investigationFixture()
  const report = aggregateDailySales(
    '2026-12-01',
    [
      {
        id: 'order',
        items: [
          { id: '1', sku: 'HUC.BGMP-JIT-000487', units: 1 },
          { id: '2', sku: 'HUC.BGMP-JIT-000894', units: 1 },
        ],
      },
    ],
    () => 'c',
    { a: [], b: [], c: ['c'] },
  )
  const message = (await renderCTeamSales(env.DB, report))?.join('\n')
  expect(message).toContain('壁挂木牌｜2 件｜100.00%')
  expect(message).toContain('家宇｜2 件｜100.00%')
  expect(message).not.toContain('待确认品名')
})

it('names both multi-frame SKUs in sales pushes and attributes C sales to Kaige', async () => {
  const { db, env } = investigationFixture()
  const orders = [
    {
      id: 'order',
      items: [
        { id: '1', sku: 'HUC.DKH', units: 1 },
        { id: '2', sku: 'HUC.DKH-JIT-2020', units: 2 },
        { id: '3', sku: 'HUC.DKH-JIT-2020-001', units: 3 },
      ],
    },
  ]
  const date = '2026-12-02'
  const product = '多框画（20cm×20cm）'
  try {
    const report = aggregateDailySales(
      date,
      orders,
      () => null,
      { a: [], b: [], c: [] },
      undefined,
      true,
      [{ prefix: 'HUC.', team: 'c' }],
    )
    const specialty = (await renderCTeamSales(env.DB, report))?.join('\n')
    expect(specialty).toContain(`${product}｜6 件｜100.00%`)
    expect(specialty).toContain('凯歌｜6 件｜100.00%')
    expect(jitSalesRankingMessage({ ...report, window: dailySalesWindow(date) })).toContain(
      `${product}｜5 件｜100.00%`,
    )

    const abReport = aggregateDailySales(date, orders, () => 'a', { a: ['a'], b: ['b'], c: [] })
    expect(abTeamSalesMessages(abReport)?.[0]).toContain(`${product}｜5 件｜100.00%`)
  } finally {
    db.close()
  }
})

it('uses the same deduplicated C group quantities to render named products and shares', () => {
  const report = aggregateDailySales(
    '2026-11-19',
    [
      {
        id: 'order',
        items: [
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
        ],
      },
    ],
    (sku) => (sku.startsWith('HUC') ? 'c' : 'a'),
    { a: ['a'], b: [], c: ['c'] },
  )
  const messages = cTeamSalesMessages({
    ...report,
    window: {
      start: '2026-11-19T08:00:00.000Z',
      end: '2026-11-20T03:30:00.000Z',
    },
  })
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
  const report = aggregateDailySales(
    '2026-11-12',
    [
      {
        id: 'o',
        items: [
          { id: '1', sku: 'LAFA-DX-XCAR', units: 1 },
          { id: '2', sku: 'HUCZBD-AB-057', units: 2 },
          { id: '3', sku: 'HUCZBD-AB-OTHER', units: 3 },
        ],
      },
    ],
    (sku) => (sku === 'HUCZBD-AB-057' ? 'peter' : null),
    { a: ['abby'], b: [], c: ['peter'] },
    (sku) => (['LAFA-DX-XCAR', 'HUCZBD-AB-057'].includes(sku) ? 'a' : undefined),
  )
  expect(report).toMatchObject({ a: { units: 1 }, c: { units: 2 }, unassignedUnits: 3 })
})

it('assigns unclassified SKUs containing JA to B while honoring existing assignments and J1T', () => {
  const report = aggregateDailySales(
    '2026-11-15',
    [
      {
        id: 'o',
        items: [
          { id: '1', sku: 'JAHX-0047-3045', units: 10 },
          { id: '2', sku: 'U2-ja-JIT-1', units: 2 },
          { id: '3', sku: 'U2-JA', units: 3 },
          { id: '4', sku: 'C-JA-1', units: 4 },
          { id: '5', sku: 'U2-JA-J1T-JIT-2', units: 5 },
          { id: '6', sku: 'U2-JIT-OTHER', units: 6 },
        ],
      },
    ],
    (sku) => (sku === 'C-JA-1' ? 'peter' : null),
    { a: ['nick'], b: ['jack'], c: ['peter'] },
  )
  expect(report).toMatchObject({
    haul: { units: 30 },
    jit: { units: 13 },
    b: { units: 15 },
    c: { units: 4 },
    teamJit: { b: { units: 2 } },
    jimei: { units: 5 },
    unassignedUnits: 6,
  })
})

it('uses a full LA day for manual reports, including both DST transitions', () => {
  expect(dailySalesWindow('2026-11-01')).toEqual({
    start: '2026-11-01T07:00:00.000Z',
    end: '2026-11-02T08:00:00.000Z',
  })
  expect(dailySalesWindow('2026-03-08')).toEqual({
    start: '2026-03-08T08:00:00.000Z',
    end: '2026-03-09T07:00:00.000Z',
  })
})

it('starts only active Beijing slots (07:00, 08:00 AB, 11:30) and skips retired 16:10 and 23:00 slots', async () => {
  const { db, env } = investigationFixture()
  const create = vi.fn()
  const bindings = { ...env, RUNNER: { create } as unknown as typeof env.RUNNER }
  const tick = Date.parse('2026-11-14T08:00:00Z')
  const dailyTrigger = tick + 10 * 60000
  const retiredEvening = tick + 7 * 3600000 // Beijing 23:00
  try {
    await scheduleDailySales(bindings, dailyTrigger)
    expect(create).not.toHaveBeenCalled()
    db.exec(`INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('sales','销量日报','fixture',1);
      INSERT INTO notification_routes VALUES('daily-sales','sales','2026-11-14T00:00:00Z')`)
    await scheduleDailySales(bindings, tick - 1800000)
    await scheduleDailySales(bindings, tick)
    await scheduleDailySales(bindings, dailyTrigger)
    await scheduleDailySales(bindings, retiredEvening)
    await scheduleDailySales(bindings, tick + 5 * 60000)
    await scheduleDailySales(bindings, tick + 1800000)
    expect(create).not.toHaveBeenCalled()
    const activeSlots = [tick - 9 * 3600000, tick - 4.5 * 3600000]
    for (const time of [...activeSlots, dailyTrigger, retiredEvening])
      await scheduleDailySales(bindings, time + 34564)
    expect(create.mock.calls.map(([argument]) => argument)).toEqual(
      activeSlots.map((time) => {
        const id = 'daily-sales-slot-' + time
        return { id, params: { runId: id, salesTick: time } }
      }),
    )
    create.mockClear()
    const morning = tick - 8 * 3600000
    await scheduleDailySales(bindings, morning)
    expect(create).not.toHaveBeenCalled()
    db.exec(`INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES('ab','AB组专项','ab-fixture',1);
      DELETE FROM notification_routes WHERE service='daily-sales';
      INSERT INTO notification_routes VALUES('daily-sales-ab','ab','2026-11-13T00:00:00Z')`)
    for (const time of [...activeSlots, dailyTrigger, retiredEvening, morning])
      await scheduleDailySales(bindings, time + 34564)
    expect(create.mock.calls.map(([argument]) => argument.params.salesTick)).toEqual([morning])
  } finally {
    db.close()
  }
})

it('uses four active additional cutoffs (05:00, 08:00, 14:00, 20:00) and skips retired 11:00, 16:00 and 23:00', async () => {
  const { db, env } = investigationFixture()
  const create = vi.fn()
  const bindings = { ...env, RUNNER: { create } as unknown as typeof env.RUNNER }
  const closing = Date.parse('2026-11-14T08:00:00Z')
  const cutoffs = [-11, -8, -2, 4].map((hours) => closing + hours * 3600000)
  const retiredEvening = closing + 7 * 3600000 // Beijing 23:00
  const fiveMinutes = 5 * 60000
  try {
    db.exec(`INSERT INTO notification_groups(id,name,webhook_key,enabled) VALUES
      ('legacy','原 C 组机器人','c-fixture',1),('extra','全公司与 C 组销量','extra-fixture',0);
      INSERT INTO notification_routes VALUES('daily-sales-c','legacy','now'),('daily-sales-extra','extra','now');`)
    await scheduleAdditionalSales(bindings, cutoffs[0])
    expect(create).not.toHaveBeenCalled()
    expect(await needsSalesCacheRefresh(bindings, cutoffs[0])).toBe(false)
    db.exec("UPDATE notification_groups SET enabled=1 WHERE id='extra'")
    for (const cutoff of cutoffs) {
      await scheduleAdditionalSales(bindings, cutoff + fiveMinutes)
      await scheduleAdditionalSales(bindings, cutoff + 34564)
      expect(await needsSalesCacheRefresh(bindings, cutoff)).toBe(true)
    }
    const removedMorning = closing - 5 * 3600000
    for (const cutoff of [
      closing - 9 * 3600000,
      removedMorning,
      closing - 4.5 * 3600000,
      closing,
      closing + 10 * 60000,
      retiredEvening,
    ]) {
      await scheduleAdditionalSales(bindings, cutoff)
    }
    expect(create.mock.calls.map(([argument]) => argument)).toEqual(
      cutoffs.map((salesTick) => {
        const id = `daily-sales-slot-extra-${salesTick}`
        return { id, params: { runId: id, salesTick } }
      }),
    )
    expect(await needsSalesCacheRefresh(bindings, removedMorning)).toBe(false)
    expect(await needsSalesCacheRefresh(bindings, closing)).toBe(false)
    expect(await needsSalesCacheRefresh(bindings, retiredEvening)).toBe(false)
  } finally {
    db.close()
  }
})

it('uses one Beijing 16:00 start for active windows, retires 16:10/23:00, and still resolves retired cutoffs for resume', () => {
  const slot = (value: string, includeRetired = false) =>
    scheduledSalesWindow(Date.parse(value), includeRetired)
  for (const [end, yesterdayEnd, includeDaily] of [
    ['2026-11-13T23:00:00.000Z', '2026-11-12T23:00:00.000Z', false],
    ['2026-11-14T03:30:00.000Z', '2026-11-13T03:30:00.000Z', false],
  ] as const) {
    expect(slot(end)).toEqual({
      start: '2026-11-13T08:00:00.000Z',
      end,
      includeDaily,
      previous: { start: '2026-11-12T08:00:00.000Z', end: yesterdayEnd },
    })
  }
  expect(slot('2026-11-13T15:00:00.000Z')).toBeNull()
  expect(slot('2026-11-14T08:00:00.000Z')).toBeNull()
  expect(slot('2026-11-13T15:00:00.000Z', true)).toMatchObject({
    start: '2026-11-13T08:00:00.000Z',
    end: '2026-11-13T15:00:00.000Z',
    includeDaily: false,
  })
  expect(slot('2026-11-14T08:00:00.000Z', true)).toMatchObject({
    start: '2026-11-13T08:00:00.000Z',
    end: '2026-11-14T08:00:00.000Z',
    includeDaily: true,
  })
  expect(slot('2026-11-14T00:00:00Z')).toMatchObject({
    start: '2026-11-13T08:00:00.000Z',
    end: '2026-11-14T00:00:00.000Z',
    abOnly: true,
  })
  expect(slot('2026-11-14T04:00:00Z')).toBeNull()
  expect(slot('2026-11-14T09:00:00Z')).toBeNull()
  expect(slot('2026-11-13T23:30:00Z')).toBeNull()
})

it('adds yesterday comparison only to the Haul total and handles a zero baseline', () => {
  const report = aggregateDailySales(
    '2026-11-13',
    [{ id: '1', items: [{ id: '1', sku: null, units: 1182 }] }],
    () => null,
    { a: [], b: [], c: [] },
  )
  const window = { start: '2026-11-13T08:00:00.000Z', end: '2026-11-13T15:00:00.000Z' }
  for (const [previousUnits, suffix] of [
    [1124, '比昨天同期增加 5.2%'],
    [1250, '比昨天同期减少 5.4%'],
    [1182, '与昨天同期持平'],
    [0, '昨天同期 0 件'],
  ] as const) {
    const lines = dailySalesText({ ...report, window, previousUnits }).split('\n')
    expect(lines[1]).toBe('2026-11-13 16:00 至 2026-11-13 23:00（北京时间）')
    expect(lines[2]).toBe(`Haul U2 总计｜1,182 件（${suffix}）`)
    expect(lines.filter((line) => line.includes('昨天同期'))).toHaveLength(1)
  }
})

it('compares the JIT line with its own previous JIT units and keeps the Haul share', () => {
  const report = aggregateDailySales(
    '2026-11-15',
    [
      {
        id: '1',
        items: [
          { id: '1', sku: 'STOCK-01', units: 2487 },
          { id: '2', sku: 'ABC-JIT-01', units: 199 },
          { id: '3', sku: 'COLLECTION-J1T-01', units: 5 },
        ],
      },
    ],
    () => null,
    { a: [], b: [], c: [] },
  )
  const text = dailySalesText({ ...report, previousUnits: 2567, previousJitUnits: 229 })
  expect(text).toContain('Haul U2 总计｜2,691 件（比昨天同期增加 4.8%）')
  expect(dailySalesText({ ...report, previousUnits: 2567, previousYearUnits: 2143 })).toContain(
    'Haul U2 总计｜2,691 件（比昨天同期增加 4.8%，比去年同期增加 25.6%）',
  )
  expect(dailySalesText({ ...report, previousYearUnits: 0 })).toContain('2,691 件（去年同期 0 件）')
  expect(dailySalesText({ ...report, previousYearUnits: null })).toContain(
    '2,691 件（去年同期暂无数据）',
  )
  expect(text).toContain('　└ 其中 JIT｜204 件（7.6%）（比昨天同期减少 10.9%）')
  expect(text).toContain('　　集美｜5 件（0.2%）｜占总 JIT 2.5%')
  expect(dailySalesText({ ...report, previousJitUnits: 0 })).toContain(
    '其中 JIT｜204 件（7.6%）（昨天同期 0 件）',
  )
})

it('includes J1T in total JIT while keeping Jimei separate from A/B/C', () => {
  const first = {
    id: 'a',
    items: [
      { id: 'i1', sku: 'C-jit-1', units: 4 },
      { id: 'i2', sku: 'A-2', units: 1 },
      { id: 'i3', sku: 'A-jit-3', units: 2 },
      { id: 'i4', sku: 'OTHER-j1t-1', units: 3 },
      { id: 'i5', sku: 'B-2', units: 1 },
    ],
  }
  const owners = { C: 'peter', A: 'nick', B: 'jack', HUJM: 'jack' }
  const report = aggregateDailySales(
    '2026-11-13',
    [
      first,
      first,
      {
        id: 'b',
        items: [
          { id: 'i1', sku: 'HUJM.01', units: 4 },
          { id: 'i2', sku: null, units: 5 },
        ],
      },
    ],
    (sku) => owners[sku.split(/[.-]/)[0] as keyof typeof owners] ?? null,
    { a: ['nick', 'abby', 'vita', 'wesker', 'miya'], b: ['jack'], c: ['peter'] },
  )
  expect(report).toEqual({
    date: '2026-11-13',
    haul: { units: 20 },
    cSkuUnits: [['C-jit-1', 4]],
    aSkuUnits: [
      ['A-2', 1],
      ['A-jit-3', 2],
    ],
    abSkuUnits: [
      ['A-2', 1],
      ['A-jit-3', 2],
      ['B-2', 1],
      ['HUJM.01', 4],
    ],
    jimeiSkuUnits: [['OTHER-j1t-1', 3]],
    jit: { units: 9 },
    a: { units: 3 },
    b: { units: 5 },
    c: { units: 4 },
    teamJit: { a: { units: 2 }, b: { units: 0 }, c: { units: 4 } },
    jimei: { units: 3, marker: 'J1T', includedInJit: true },
    unassignedUnits: 5,
  })
  expect(dailySalesText(report)).toBe(
    [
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
    ].join('\n'),
  )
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

it('merges ERP-fallback product aliases and exact-SKU rows sharing one product name across sales reports', async () => {
  const { db, env } = investigationFixture()
  try {
    const items = [
      { id: 'c1', sku: 'HUC.SLNKFBH-1624-JIT-00055-B', units: 2 },
      { id: 'c2', sku: 'HUC.SLNKH-1624-JIT-00421-A', units: 4 },
      { id: 'c3', sku: 'HUC.SLNKH-1624-JIT-00278-A', units: 1 },
      { id: 'c4', sku: 'HUCTCGJ-JIT-00001', units: 11 },
      { id: 'c5', sku: 'HUC.TCGJ-JIT-00280', units: 3 },
      { id: 'c6', sku: 'HUC.DKH-JIT-2020-03241', units: 9 },
      { id: 'c7', sku: 'HUC.DKH-JIT-3030-00673', units: 1 },
      { id: 'a1', sku: 'HUHX3045-JIT-001', units: 5 },
      { id: 'a2', sku: 'JAHX-0085-JIT-001', units: 2 },
    ]
    const attributes = new Map([
      ['HUC.SLNKFBH-1624-JIT-00055-B', { code: 'HUC.SLNKFBH-1624', name: '三联内框帆布画1624' }],
      ['HUC.SLNKH-1624-JIT-00421-A', { code: 'HUC.SLNKH-1624', name: '三联内框帆布画1624' }],
      ['HUC.SLNKH-1624-JIT-00278-A', { code: 'HUC.SLNKH-1624-JIT-00278', name: '三联内框帆布画1624' }],
      ['HUCTCGJ-JIT-00001', { code: 'HUCTCGJ', name: '7.3cm圆形陶瓷挂件' }],
      ['HUC.TCGJ-JIT-00280', { code: 'HUC.TCGJ', name: '7.3cm圆形陶瓷挂件' }],
      ['HUC.DKH-JIT-2020-03241', { code: 'HUC.DKH-JIT-2020', name: '多框画' }],
      ['HUC.DKH-JIT-3030-00673', { code: 'HUC.DKH', name: '多框画' }],
      ['HUHX3045-JIT-001', { code: 'HUHX3045', name: '3045画芯' }],
      ['JAHX-0085-JIT-001', { code: 'JAHX-0085', name: '3045画芯' }],
    ])
    const identities = await readSalesProductIdentities(
      env.DB,
      'SELLERA',
      items.map((item) => item.sku),
      attributes,
    )
    expect(identities.get('HUC.SLNKFBH-1624-JIT-00055-B')).toEqual(
      identities.get('HUC.SLNKH-1624-JIT-00421-A'),
    )
    expect(identities.get('HUC.SLNKH-1624-JIT-00278-A')).toEqual(
      identities.get('HUC.SLNKH-1624-JIT-00421-A'),
    )

    const base = aggregateDailySales(
      '2026-12-07',
      [{ id: 'order', items }],
      (sku) => (sku.startsWith('HUC') ? 'c' : 'a'),
      { a: ['a'], b: ['b'], c: ['c'] },
      undefined,
      true,
    )
    const report = {
      ...base,
      window: dailySalesWindow(base.date),
      allSkuUnits: items.map(({ sku, units }): [string, number] => [sku, units]),
      salesProductIdentitiesBySku: Object.fromEntries(identities),
    }

    const cText = cTeamSalesMessages(report)?.join('\n') ?? ''
    expect(cText).toContain('三联内框帆布画1624｜7 件')
    expect(cText.match(/三联内框帆布画1624/g)).toHaveLength(1)
    expect(cText).toContain('7.3cm圆形陶瓷挂件｜14 件')
    expect(cText.match(/7\.3cm圆形陶瓷挂件/g)).toHaveLength(1)
    expect(cText).toContain('多框画｜10 件')
    expect(cText.match(/多框画/g)).toHaveLength(1)

    const jitText = jitSalesRankingMessage(report) ?? ''
    expect(jitText).toContain('三联内框帆布画1624｜7 件')
    expect(jitText.match(/三联内框帆布画1624/g)).toHaveLength(1)
    expect(jitText).toContain('3045画芯｜7 件')
    expect(jitText.match(/3045画芯/g)).toHaveLength(1)

    const abText = abTeamSalesMessages(report)?.join('\n') ?? ''
    expect(abText).toContain('3045画芯｜7 件')
    expect(abText.match(/3045画芯/g)).toHaveLength(1)

    const allText = allProductSalesRankingMessage(report) ?? ''
    expect(allText).toContain('三联内框帆布画1624 | 7 |')
    expect(allText.match(/三联内框帆布画1624/g)).toHaveLength(1)
    expect(allText).toContain('3045画芯 | 7 |')
    expect(allText.match(/3045画芯/g)).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('merges legacy stored ERP identity keys and mixed ERP/fallback rows sharing the same name', () => {
  const items = [
    { id: 'c1', sku: 'HUC.SLNKFBH-1624-JIT-00055-B', units: 2 },
    { id: 'c2', sku: 'HUC.SLNKH-1624-JIT-00421-A', units: 5 },
    { id: 'c3', sku: 'HUC.FXJP-HEI-JIT-00001', units: 1 },
    { id: 'c4', sku: 'HUC.FXJP-HEI-JIT-00002', units: 2 },
  ]
  const base = aggregateDailySales(
    '2026-12-07',
    [{ id: 'order', items }],
    () => 'c',
    { a: [], b: [], c: ['c'] },
    undefined,
    true,
  )
  const report = {
    ...base,
    window: dailySalesWindow(base.date),
    allSkuUnits: items.map(({ sku, units }): [string, number] => [sku, units]),
    salesProductIdentitiesBySku: {
      'HUC.SLNKFBH-1624-JIT-00055-B': {
        code: 'ERP:HUC.SLNKFBH-1624:三联内框帆布画1624',
        name: '三联内框帆布画1624',
      },
      'HUC.SLNKH-1624-JIT-00421-A': {
        code: 'ERP:HUC.SLNKH-1624:三联内框帆布画1624',
        name: '三联内框帆布画1624',
      },
      'HUC.FXJP-HEI-JIT-00001': {
        code: 'ERP:HUC.FXJP-HEI:方形军牌（黑色）',
        name: '方形军牌（黑色）',
      },
    },
  }

  const cText = cTeamSalesMessages(report)?.join('\n') ?? ''
  expect(cText).toContain('三联内框帆布画1624｜7 件')
  expect(cText.match(/三联内框帆布画1624/g)).toHaveLength(1)
  expect(cText).toContain('方形军牌（黑色）｜3 件')
  expect(cText.match(/方形军牌（黑色）/g)).toHaveLength(1)

  const jitText = jitSalesRankingMessage(report) ?? ''
  expect(jitText).toContain('三联内框帆布画1624｜7 件')
  expect(jitText.match(/三联内框帆布画1624/g)).toHaveLength(1)
  expect(jitText).toContain('方形军牌（黑色）｜3 件')
  expect(jitText.match(/方形军牌（黑色）/g)).toHaveLength(1)
})
