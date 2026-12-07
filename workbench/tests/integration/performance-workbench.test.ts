import { expect, it } from 'vitest'
import { OrderSorting } from '../../packages/order-sorting/service'
import { productWeightColumn } from '../../packages/product-data/measurements'
import {
  preloadSharedProductCatalogContext,
  resolveProductCatalogInfo,
  resolveWorkbenchProductCatalog,
} from '../../packages/product-data/records'
import { deriveSeriesKey } from '../../packages/product-data/sales-gaps'
import { readSalesProductIdentities } from '../../packages/product-data/sales-identities'
import { objectKey as remoteJobObjectKey } from '../../packages/remote-amazon/archive'
import {
  ingestCatalogSnapshotsFromR2,
  normalizeAmazonOpenDate,
  syncLatestCatalogSnapshotFromRuns,
} from '../../packages/store-sales/catalog-snapshots'
import {
  readFallbackSkuTitles,
  readWorkbenchDailyFactsRange,
} from '../../packages/store-sales/daily-facts'
import { savePerformanceFacts } from '../../packages/store-sales/facts'
import {
  currentPerformanceSettings,
  isoWeekWindow,
  saveManualWeeklyFulfillmentFee,
  savePerformanceSettings,
  syncWeeklyFeesFromR2Snapshots,
} from '../../packages/store-sales/performance-settings'
import { buildPerformanceWorkbench } from '../../packages/store-sales/performance-workbench'
import { investigationFixture } from './assistant-run-fixture'

it('supports single-row product save with weightGrams without uploading the full table', async () => {
  const { db, env } = investigationFixture()
  try {
    const now = Date.now()
    const baseRow = [
      'HUC-GL',
      '家宇',
      'HUC.TX-BLACK',
      'HUC.TX-BLACK-L-001',
      'C组纯棉黑色T恤',
      null,
      '纯棉',
      18,
      null,
      null,
      null,
    ]
    await env.DB.prepare(
      "INSERT INTO order_sorting_assets VALUES('attr-1','attrs.xlsx','attributes','h1','h1',?),('tpl-1','tpl.xlsx','template','h2','h2',?)",
    )
      .bind(now, now)
      .run()
    await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
      .bind(JSON.stringify([baseRow]), 'attr-1', 'tpl-1', now)
      .run()

    const sorting = new OrderSorting(env)
    const edited = [...baseRow]
    while (edited.length <= productWeightColumn) edited.push(null)
    edited[productWeightColumn] = 220

    const saved = await sorting.saveItem(
      'operator',
      { revision: 1, index: 0, row: edited },
      'op@example.com',
    )
    expect(saved.revision).toBe(2)
    expect(saved.row?.[productWeightColumn]).toBe(220)

    const addedRow = [
      'HUC-GL',
      '凯歌',
      'HUC.SLNKH-1624',
      'HUC.SLNKH-1624-001',
      '三联帆布内框画',
      null,
      '帆布',
      35,
      null,
      null,
      null,
      null,
      null,
      null,
      400,
      600,
      30,
      '高璐工厂',
      680,
    ]
    const inserted = await sorting.saveItem(
      'admin',
      { revision: 2, index: null, row: addedRow },
      'admin@example.com',
    )
    expect(inserted.revision).toBe(3)
    expect(inserted.totalRows).toBe(2)
    expect(inserted.row?.[productWeightColumn]).toBe(680)

    const deleted = await sorting.saveItem(
      'admin',
      { revision: 3, index: 1, row: null },
      'admin@example.com',
    )
    expect(deleted.revision).toBe(4)
    expect(deleted.totalRows).toBe(1)
  } finally {
    db.close()
  }
})

it('derives shared series keys for variant SKUs in pending sales gaps', () => {
  expect(deriveSeriesKey('HUC.TX-BLACK-L-001')).toBe('HUC.TX')
  expect(deriveSeriesKey('HUC.TX-WHITE-XL-002')).toBe('HUC.TX')
  expect(deriveSeriesKey('HUJM.PD020-BLACK-J1T-001')).toBe('HUJM.PD020')
  expect(deriveSeriesKey('HUJM.PD020-BROWN-J1T-002')).toBe('HUJM.PD020')
  expect(deriveSeriesKey('HUC.MUG-JIT-009', 'HUC.MUG')).toBe('HUC.MUG')
})

it('ingests full Haul inventory & listing open-date from R2 and locks earliest open-date', async () => {
  const { db, env } = investigationFixture()
  try {
    expect(normalizeAmazonOpenDate('2026-10-12 08:12:00 PDT')).toBe('2026-10-12T15:12:00.000Z')
    const invTsv = [
      'sku\tasin\tfnsku\tstore\tafn-fulfillable-quantity\tafn-reserved-quantity\tafn-inbound-working-quantity\tafn-inbound-shipped-quantity\tafn-inbound-receiving-quantity\tafn-total-quantity\tyour-price\tper-unit-volume\tunit-of-volume',
      'HUC.TX-BLACK-L-001\tB0TEST0001\tX001TEST01\tLow-Cost Store\t42\t5\t10\t20\t0\t77\t9.99\t172.8\tcubic inches',
      'OTHER-MAIN-SKU\tB0TEST0002\tX001TEST02\tMAIN\t99\t0\t0\t0\t0\t99\t12.00\t100\tcubic inches',
    ].join('\n')
    const listTsv = [
      'seller-sku\tasin1\tstatus\topen-date',
      'HUC.TX-BLACK-L-001\tB0TEST0001\tActive\t2026-11-28 08:00:00 PST',
      'HUJM.PD020-J1T-001\tB0TEST0003\tActive\t2026-11-30 10:00:00 PST',
    ].join('\n')
    await env.ARCHIVE.put('inventory-source/run-1/inventory/raw.tsv', invTsv)
    await env.ARCHIVE.put('inventory-source/run-1/listings/raw.tsv', listTsv)

    const res = await ingestCatalogSnapshotsFromR2(env.DB, env.ARCHIVE, {
      shop: 'U2',
      seller: 'SELLERA',
      runId: 'run-1',
      inventoryKey: 'inventory-source/run-1/inventory/raw.tsv',
      listingsKey: 'inventory-source/run-1/listings/raw.tsv',
      nowIso: '2026-12-05T00:00:00.000Z',
    })
    expect(res.inventoryRows).toBe(1) // MAIN excluded, Haul included even though non-JIT
    expect(res.listingRows).toBe(2)

    const row = await env.DB.prepare(
      'SELECT * FROM performance_sku_catalog_snapshots WHERE shop=? AND seller=? AND sku_key=?',
    )
      .bind('U2', 'SELLERA', 'HUC.TX-BLACK-L-001')
      .first<Record<string, unknown>>()
    expect(row?.sellable_qty).toBe(42)
    expect(row?.inbound_qty).toBe(30)
    expect(row?.price_cents).toBe(999)
    expect(row?.unit_volume_cuft).toBeCloseTo(0.1, 4)
    expect(row?.open_date).toBe('2026-11-28T16:00:00.000Z')
    expect(row?.first_listed_at).toBe('2026-11-28T16:00:00.000Z')

    // Re-ingest with missing open-date must NOT erase previously locked open_date
    await env.ARCHIVE.put(
      'inventory-source/run-2/listings/raw.tsv',
      'seller-sku\tasin1\tstatus\topen-date\nHUC.TX-BLACK-L-001\tB0TEST0001\tActive\t\n',
    )
    await ingestCatalogSnapshotsFromR2(env.DB, env.ARCHIVE, {
      shop: 'U2',
      seller: 'SELLERA',
      runId: 'run-2',
      listingsKey: 'inventory-source/run-2/listings/raw.tsv',
      nowIso: '2026-12-06T00:00:00.000Z',
    })
    const locked = await env.DB.prepare(
      'SELECT open_date, first_listed_at FROM performance_sku_catalog_snapshots WHERE shop=? AND seller=? AND sku_key=?',
    )
      .bind('U2', 'SELLERA', 'HUC.TX-BLACK-L-001')
      .first<{ open_date: string; first_listed_at: string }>()
    expect(locked?.open_date).toBe('2026-11-28T16:00:00.000Z')
    expect(locked?.first_listed_at).toBe('2026-11-28T16:00:00.000Z')
  } finally {
    db.close()
  }
})

it('computes C-group and Jimei separately with 6.7 FX, weekly FBA fees, and Option A missing cost', async () => {
  const { db, env } = investigationFixture()
  try {
    // Configure U4 remote seller so buildPerformanceWorkbench picks it up cleanly without needing SP-API secrets
    const seller = 'SELLER_U4'
    const revision = 'remote-amazon:U4:ATVPDKIKX0DER'
    await env.DB.prepare(
      "INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fix','fix')",
    ).run()
    await env.DB.prepare(
      `INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
       VALUES('fix',6535,?,1,'U4','US','USD',1,'h','n','c',1)`,
    )
      .bind(seller)
      .run()

    // Seed product catalog
    const rows = [
      [
        'HUC-SS',
        '家宇',
        'HUC.TX-BLACK',
        'HUC.TX-BLACK-L-001',
        '纯棉黑T恤',
        null,
        '纯棉',
        18,
        null,
        null,
        null,
      ],
      ['HUC-WZ', '凯歌', 'HUC.MUG', 'HUC.MUG-JIT-001', '马克杯', null, '陶瓷', 15, null, null, null],
      [
        'HUJM',
        '集美',
        'HUJM.PD020',
        'HUJM.PD020-J1T-001',
        '集美收纳包',
        null,
        '牛津布',
        12,
        null,
        null,
        null,
      ],
    ]
    await env.DB.prepare(
      "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
    )
      .bind(Date.now(), Date.now())
      .run()
    await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
      .bind(JSON.stringify(rows), 'a', 't', Date.now())
      .run()

    // Verify default FX is 6.7 and configurable
    const defaults = await currentPerformanceSettings(env.DB, '2026-12-04')
    expect(defaults.usdToCny).toBe(6.7)
    expect(defaults.referralFeeRate).toBe(0.15)

    // Record weekly FBA fee for T-shirt on week of 2026-12-04 ($1.20)
    const week = isoWeekWindow('2026-12-04')
    await saveManualWeeklyFulfillmentFee(
      env.DB,
      {
        shop: 'U4',
        seriesCode: 'shirt',
        seriesLabel: 'T恤',
        effectiveWeek: week.effectiveWeek,
        avgFeeUsd: 1.2,
        sampleCount: 20,
      },
      'admin@example.com',
    )

    // Record monthly cost ONLY for HUC.TX-BLACK-L-001 and HUJM.PD020-J1T-001 (leave HUC.MUG-JIT-001 missing)
    const nowIso = '2026-12-04T12:00:00.000Z'
    await env.DB.prepare(
      `INSERT INTO product_monthly_cost_revisions
       (seller,marketplace,store,month,sku,revision,product_code,purchase_price_micros,unit_freight_micros,currency,tax_basis,source,updated_by,updated_at)
       VALUES
       (?1,'ATVPDKIKX0DER','U4','2026-12','HUC.TX-BLACK-L-001',1,'HUC.TX-BLACK',15000000,5000000,'CNY','unknown','manual','admin',?2),
       (?1,'ATVPDKIKX0DER','U4','2026-12','HUJM.PD020-J1T-001',1,'HUJM.PD020',10000000,3000000,'CNY','unknown','manual','admin',?2)`,
    )
      .bind(seller, nowIso)
      .run()

    // Save order facts for 2026-12-04 (LA time: 2026-12-04T18:00:00Z is 2026-12-04 10:00 PST)
    await savePerformanceFacts(
      env.DB,
      { seller, revision },
      [
        {
          orderId: 'O-1',
          itemId: 'I-1',
          purchasedAt: '2026-12-04T18:00:00.000Z',
          updatedAt: '2026-12-04T18:05:00.000Z',
          sku: 'HUC.TX-BLACK-L-001',
          asin: 'B01',
          title: 'Shirt',
          quantity: 10,
          status: 'SHIPPED',
          cancelled: false,
          itemCents: 10000,
          shippingCents: 0,
          discountCents: 0,
          taxCents: 0,
          knownCents: 10000, // $100 ($10/unit)
          rawJson: '{}',
        },
        {
          orderId: 'O-2',
          itemId: 'I-2',
          purchasedAt: '2026-12-04T19:00:00.000Z',
          updatedAt: '2026-12-04T19:05:00.000Z',
          sku: 'HUC.MUG-JIT-001',
          asin: 'B02',
          title: 'Mug',
          quantity: 5,
          status: 'SHIPPED',
          cancelled: false,
          itemCents: 4000,
          shippingCents: 0,
          discountCents: 0,
          taxCents: 0,
          knownCents: 4000, // $40 (missing monthly cost -> Option A)
          rawJson: '{}',
        },
        {
          orderId: 'O-3',
          itemId: 'I-3',
          purchasedAt: '2026-12-04T20:00:00.000Z',
          updatedAt: '2026-12-04T20:05:00.000Z',
          sku: 'HUJM.PD020-J1T-001',
          asin: 'B03',
          title: 'Jimei Bag',
          quantity: 4,
          status: 'SHIPPED',
          cancelled: false,
          itemCents: 4000,
          shippingCents: 0,
          discountCents: 0,
          taxCents: 0,
          knownCents: 4000, // $40 ($10/unit, default $0.50 fee)
          rawJson: '{}',
        },
      ],
      nowIso,
    )

    const wb = await buildPerformanceWorkbench(env, {
      shop: 'U4',
      entity: 'all',
      range: 'yesterday',
      now: new Date('2026-12-05T18:00:00.000Z'), // LA date is 2026-12-05 -> yesterday is 2026-12-04
    })

    // C group and Jimei are cleanly split
    expect(wb.entities.c.units).toBe(15)
    expect(wb.entities.c.salesUsd).toBe(140)
    expect(wb.entities.c.missingCostSkuCount).toBe(1) // Mug missing cost
    expect(wb.entities.jimei.units).toBe(4)
    expect(wb.entities.jimei.salesUsd).toBe(40)
    expect(wb.entities.jimei.missingCostSkuCount).toBe(0)

    // Profit math check:
    // T-shirt: ($100 * 0.85 - $1.20 * 10) * 6.7 - (15 + 5) * 10 = (85 - 12) * 6.7 - 200 = 489.1 - 200 = 289.10
    const shirtRow = wb.skuRows.find((r) => r.sku === 'HUC.TX-BLACK-L-001')
    expect(shirtRow?.fulfillmentFeeUsd).toBe(12)
    expect(shirtRow?.fulfillmentFeeSource).toBe('weekly-manual')
    expect(shirtRow?.grossProfitCny).toBeCloseTo(289.1, 2)

    // Mug: missing cost -> excluded from profit totals (Option A)
    const mugRow = wb.skuRows.find((r) => r.sku === 'HUC.MUG-JIT-001')
    expect(mugRow?.costMissing).toBe(true)
    expect(mugRow?.grossProfitCny).toBeNull()
    expect(wb.entities.c.grossProfitCny).toBeCloseTo(289.1, 2)

    // Jimei bag: ($40 * 0.85 - $0.50 * 4) * 6.7 - (10 + 3) * 4 = (34 - 2) * 6.7 - 52 = 214.4 - 52 = 162.40
    const jimeiRow = wb.skuRows.find((r) => r.sku === 'HUJM.PD020-J1T-001')
    expect(jimeiRow?.grossProfitCny).toBeCloseTo(162.4, 2)
    expect(wb.entities.jimei.grossProfitCny).toBeCloseTo(162.4, 2)

    // Update FX to 7.0 via settings and verify recalculated profit changes immediately
    await savePerformanceSettings(
      env.DB,
      {
        effectiveFrom: '2026-12-01',
        usdToCny: 7.0,
        referralFeeRate: 0.15,
        defaultFulfillmentFeeUsd: 0.5,
        storageFeeUsdPerCuft: 0.4,
        newProductDays: 15,
        newProductDailyTarget: 0.2,
        safetyDays: 14,
        urgentDays: 7,
        leadTimeDays: 7,
        overstockDays: 60,
        slowSaleAgeDays: 30,
        feeMonitorSeries: defaults.feeMonitorSeries,
      },
      'admin@example.com',
    )
    const wb2 = await buildPerformanceWorkbench(env, {
      shop: 'U4',
      entity: 'all',
      range: 'yesterday',
      now: new Date('2026-12-05T18:00:00.000Z'),
    })
    // T-shirt at FX 7.0: 73 * 7.0 - 200 = 311.00
    expect(wb2.entities.c.grossProfitCny).toBeCloseTo(311, 2)

    // Also test weekly fee auto-sync from R2 snapshots
    await env.ARCHIVE.put(
      'reports/c-team-shirt-fba/shipped-v2/2026-12-04/snapshot.json',
      JSON.stringify({
        day: '2026-12-04',
        scope: 'S/R',
        observed: nowIso,
        rows: [
          { sku: 'HUC.TX-BLACK-S', asin: null, price: 9.99, cents: 110, at: nowIso, error: null },
          { sku: 'HUC.TX-BLACK-L', asin: null, price: 9.99, cents: 130, at: nowIso, error: null },
        ],
        follow: [],
        text: '',
      }),
    )
    const synced = await syncWeeklyFeesFromR2Snapshots(env.DB, env.ARCHIVE, 'U2', '2026-12-04')
    expect(synced.length).toBe(1)
    expect(synced[0].avgFeeCents).toBe(120)
  } finally {
    db.close()
  }
})

it('syncs catalog snapshots from COMPLETE runs and U4 remote jobs, and fills unpriced pending orders with SKU price', async () => {
  const { db, env } = investigationFixture()
  try {
    const seller = 'SELLER_U4_ALIGN'
    const revision = 'remote-amazon:U4:ATVPDKIKX0DER'
    const now = Date.now()
    const nowIso = '2026-12-04T12:00:00.000Z'

    await env.DB.prepare(
      "INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fix','fix')",
    ).run()
    await env.DB.prepare(
      `INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
       VALUES('fix',6535,?,1,'U4','US','USD',1,'h','n','c',1)`,
    )
      .bind(seller)
      .run()
    await env.DB.prepare(
      `INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
       VALUES('dev-u4','tok-hash',?,'ATVPDKIKX0DER','U4-PC',?,4)`,
    )
      .bind(seller, now)
      .run()

    const invTsv = [
      'sku\tasin\tfnsku\tstore\tafn-fulfillable-quantity\tafn-reserved-quantity\tafn-inbound-working-quantity\tafn-inbound-shipped-quantity\tafn-inbound-receiving-quantity\tafn-total-quantity\tyour-price',
      'HUC.TX-BLACK-L-001\tB0TEST0001\tX001TEST01\tLow-Cost Store\t18\t2\t5\t5\t0\t30\t9.99',
    ].join('\n')
    const listTsv = [
      'seller-sku\tasin1\tstatus\topen-date',
      'HUC.TX-BLACK-L-001\tB0TEST0001\tActive\t2026-11-29 08:00:00 PST',
    ].join('\n')
    await env.ARCHIVE.put(remoteJobObjectKey('job-inv-1', 'hash-inv'), invTsv)
    await env.ARCHIVE.put(remoteJobObjectKey('job-list-1', 'hash-list'), listTsv)
    await env.DB.prepare(
      `INSERT INTO remote_amazon_jobs(id,device_id,kind,status,report_hash,compressed,created_at,finished_at)
       VALUES('job-inv-1','dev-u4','inventory','ready','hash-inv',0,?,?),
             ('job-list-1','dev-u4','listings','ready','hash-list',0,?,?)`,
    )
      .bind(now - 2000, now - 1000, now - 2000, now - 1000)
      .run()

    const catSync = await syncLatestCatalogSnapshotFromRuns(env.DB, env.ARCHIVE, 'U4', seller)
    expect(catSync.synced).toBe(true)
    expect(catSync.upserted).toBe(1)

    await env.DB.prepare(
      "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
    )
      .bind(now, now)
      .run()
    await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
      .bind(
        JSON.stringify([
          [
            'HUC-SS',
            '家宇',
            'HUC.TX-BLACK',
            'HUC.TX-BLACK-L-001',
            '纯棉黑T恤',
            null,
            '纯棉',
            18,
            null,
            null,
            null,
          ],
        ]),
        'a',
        't',
        now,
      )
      .run()
    await env.DB.prepare(
      `INSERT INTO product_monthly_cost_revisions
       (seller,marketplace,store,month,sku,revision,product_code,purchase_price_micros,unit_freight_micros,currency,tax_basis,source,updated_by,updated_at)
       VALUES(?1,'ATVPDKIKX0DER','U4','2026-12','HUC.TX-BLACK-L-001',1,'HUC.TX-BLACK',10000000,2000000,'CNY','unknown','manual','admin',?2)`,
    )
      .bind(seller, nowIso)
      .run()

    // 2 units shipped with free shipping (itemCents=2000, knownCents=null) + 2 units pending (no price yet)
    await savePerformanceFacts(
      env.DB,
      { seller, revision },
      [
        {
          orderId: 'O-FREE-SHIP',
          itemId: 'I-1',
          purchasedAt: '2026-12-04T18:00:00.000Z',
          updatedAt: '2026-12-04T18:05:00.000Z',
          sku: 'HUC.TX-BLACK-L-001',
          asin: 'B0TEST0001',
          title: 'Shirt',
          quantity: 2,
          status: 'SHIPPED',
          cancelled: false,
          itemCents: 2000,
          shippingCents: null,
          discountCents: 0,
          taxCents: null,
          knownCents: null,
          rawJson: '{}',
        },
        {
          orderId: 'O-PENDING',
          itemId: 'I-2',
          purchasedAt: '2026-12-04T19:00:00.000Z',
          updatedAt: '2026-12-04T19:05:00.000Z',
          sku: 'HUC.TX-BLACK-L-001',
          asin: 'B0TEST0001',
          title: 'Shirt',
          quantity: 2,
          status: 'PENDING',
          cancelled: false,
          itemCents: null,
          shippingCents: null,
          discountCents: null,
          taxCents: null,
          knownCents: null,
          rawJson: '{}',
        },
      ],
      nowIso,
    )

    const wb = await buildPerformanceWorkbench(env, {
      shop: 'U4',
      entity: 'all',
      range: 'yesterday',
      now: new Date('2026-12-05T18:00:00.000Z'),
    })
    // Free-shipping SHIPPED $20 recovered; 2 pending units filled in at the SKU's $10 settled price -> $40 total.
    expect(wb.totals.units).toBe(4)
    expect(wb.totals.salesUsd).toBe(40)
    expect(wb.totals.avgPriceUsd).toBe(10)
    expect(wb.entities.c.avgPriceUsd).toBe(10)
    expect(wb.productGroups[0]?.avgPriceUsd).toBe(10)
    // dailyTrend must match totals.salesUsd strictly
    expect(wb.dailyTrend.reduce((sum, d) => sum + d.totalSalesUsd, 0)).toBe(40)
    // Profit calculated on all 4 priced units: ($40 * 0.85 - $0.50 * 4) * 6.7 - (10 + 2) * 4 = 32 * 6.7 - 48 = 166.40
    expect(wb.skuRows[0]?.grossProfitCny).toBeCloseTo(166.4, 2)
    expect(wb.skuRows[0]?.sellableQty).toBe(18)
    expect(wb.skuRows[0]?.firstListedAt).toBe('2026-11-29T16:00:00.000Z')
  } finally {
    db.close()
  }
})

it('handles 12,000+ SKUs and 38,000+ daily fact rows with bounded D1 queries and fast latency', async () => {
  const { db, env } = investigationFixture()
  try {
    const sellerU4 = 'SELLER_SCALE_U4'
    const revU4 = 'remote-amazon:U4:ATVPDKIKX0DER'
    const now = Date.now()
    const nowIso = '2026-12-04T12:00:00.000Z'

    db.prepare(
      "INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fix','fix')",
    ).run()
    db.prepare(
      `INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
       VALUES('fix',6535,?,1,'U4','US','USD',1,'h','n','c',1)`,
    ).run(sellerU4)

    // Seed 350 ERP attribute rows (matching production ~326+ rows)
    const attrRows: unknown[][] = []
    for (let i = 0; i < 350; i++) {
      const code =
        i % 5 === 0
          ? `HUJM.PD${String(i).padStart(3, '0')}`
          : i % 3 === 0
            ? `HUC.P${String(i).padStart(3, '0')}`
            : `HUA.P${String(i).padStart(3, '0')}`
      const grp = i % 5 === 0 ? 'HUJM' : i % 3 === 0 ? 'HUC-GL' : 'HUA'
      attrRows.push([
        grp,
        i % 5 === 0 ? '' : '家宇',
        code,
        `${code}-001`,
        `商品${i}`,
        null,
        '纯棉',
        15,
        null,
        null,
        null,
      ])
    }
    db.prepare(
      "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
    ).run(now, now)
    db.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)').run(
      JSON.stringify(attrRows),
      'a',
      't',
      now,
    )

    db.prepare(
      "INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('op-a','opA','operator','',''),('op-b','opB','operator','','')",
    ).run()
    db.prepare(
      "INSERT INTO daily_sales_team_members(team,account_id) VALUES('a','op-a'),('b','op-b')",
    ).run()
    db.prepare(
      "INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES(?,'ATVPDKIKX0DER','H4C.','c'),(?,'ATVPDKIKX0DER','H4JM.','jimei')",
    ).run(sellerU4, sellerU4)
    db.prepare(
      "INSERT INTO weekly_feedback_owner_rules(seller,marketplace,match_type,pattern,priority,account_id,configured_by) VALUES(?,'ATVPDKIKX0DER','prefix','H4A.',1,'op-a','op-a'),(?,'ATVPDKIKX0DER','prefix','H4B.',2,'op-b','op-b')",
    ).run(sellerU4, sellerU4)

    db.exec('BEGIN')
    const insertFact = db.prepare(
      `INSERT INTO performance_daily_sku_facts(
        seller,connection_revision,sale_date,sku_key,sku,asin,title,
        units,cancelled_units,line_count,item_cents,shipping_cents,discount_cents,tax_cents,
        known_cents_sum,known_cents_units,known_cents_lines,unknown_cents_units,unknown_cents_lines,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    const insertRollup = db.prepare(
      `INSERT OR REPLACE INTO performance_daily_rollup_dates(seller,connection_revision,sale_date,line_count,updated_at) VALUES(?,?,?,?,?)`,
    )
    const recentDates: string[] = []
    for (let d = 21; d <= 30; d++) recentDates.push(`2026-11-${String(d).padStart(2, '0')}`)
    for (let d = 1; d <= 4; d++) recentDates.push(`2026-12-${String(d).padStart(2, '0')}`)
    for (const d of recentDates) insertRollup.run(sellerU4, revU4, d, 500, nowIso)

    const prefixes = ['H4A.', 'H4B.', 'H4C.', 'H4JM.', 'H4MISC.']
    for (let i = 0; i < 1500; i++) {
      const p = prefixes[i % prefixes.length]
      const sku = `${p}P${String(i % 350).padStart(3, '0')}-V${i}`
      for (let k = 0; k < 3; k++) {
        const day = recentDates[(i + k * 4) % recentDates.length]
        insertFact.run(
          sellerU4,
          revU4,
          day,
          sku,
          sku,
          'B000000001',
          'Item',
          2,
          0,
          1,
          2000,
          0,
          0,
          0,
          2000,
          2,
          1,
          0,
          0,
          nowIso,
        )
      }
    }
    const histDates = [
      '2026-07-05',
      '2026-07-18',
      '2026-08-03',
      '2026-08-21',
      '2026-09-09',
      '2026-09-25',
      '2026-10-08',
      '2026-10-22',
    ]
    for (let i = 0; i < 10881; i++) {
      const p = prefixes[i % prefixes.length]
      const sku = `${p}HIST${String(i % 350).padStart(3, '0')}-S${i}`
      const reps = i < 1572 ? 4 : 3
      for (let k = 0; k < reps; k++) {
        const day = histDates[(i + k) % histDates.length]
        insertFact.run(
          sellerU4,
          revU4,
          day,
          sku,
          sku,
          'B000000002',
          'Hist',
          1,
          0,
          1,
          1000,
          0,
          0,
          0,
          1000,
          1,
          1,
          0,
          0,
          nowIso,
        )
      }
    }
    const insertSnap = db.prepare(
      `INSERT INTO performance_sku_catalog_snapshots(
        shop,seller,sku_key,sku,asin,first_seen_at,first_listed_at,sellable_qty,reserved_qty,inbound_qty,total_fba_qty,price_cents,updated_at
      ) VALUES('U4',?,?,?,?,?,?,20,2,5,27,999,?)`,
    )
    for (let i = 0; i < 720; i++) {
      const p = prefixes[i % prefixes.length]
      const sku = `${p}P${String(i % 350).padStart(3, '0')}-V${i}`
      insertSnap.run(
        sellerU4,
        sku.toUpperCase(),
        sku,
        'B000000001',
        nowIso,
        '2026-10-01T00:00:00.000Z',
        nowIso,
      )
    }
    // Add two trailing-14d-only SKUs (sold on 2026-11-22, outside 7d window, no catalog snapshot):
    // one FBA (should NOT bloat skuRows) and one JIT (must STILL appear in jitMonitor).
    insertFact.run(
      sellerU4,
      revU4,
      '2026-11-22',
      'H4C.P003-TRAIL-FBA',
      'H4C.P003-TRAIL-FBA',
      'B000000003',
      'Trail FBA',
      3,
      0,
      1,
      3000,
      0,
      0,
      0,
      3000,
      3,
      1,
      0,
      0,
      nowIso,
    )
    insertFact.run(
      sellerU4,
      revU4,
      '2026-11-22',
      'H4C.P003-JIT-TRAIL',
      'H4C.P003-JIT-TRAIL',
      'B000000004',
      'Trail JIT',
      6,
      0,
      1,
      6000,
      0,
      0,
      0,
      6000,
      6,
      1,
      0,
      0,
      nowIso,
    )
    // Add an uningested remote_amazon_jobs entry to verify GET workbench never blocks on R2 TSV parsing
    db.prepare(
      `INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
       VALUES('dev-scale','tok-scale',?,'ATVPDKIKX0DER','U4-SCALE',?,4)`,
    ).run(sellerU4, now)
    db.prepare(
      `INSERT INTO remote_amazon_jobs(id,device_id,kind,status,report_hash,compressed,created_at,finished_at)
       VALUES('job-unprocessed','dev-scale','inventory','ready','hash-big',0,?,?)`,
    ).run(now - 2000, now - 1000)
    db.exec('COMMIT')

    let queryCount = 0
    let inFlight = 0
    let peakConcurrency = 0
    let maxBindLen = 0
    const origPrepare = env.DB.prepare.bind(env.DB)
    const wrapStmt = (
      stmt: ReturnType<typeof origPrepare>,
      bindArgs: unknown[] = [],
    ): ReturnType<typeof origPrepare> => {
      for (const a of bindArgs) {
        if (typeof a === 'string' && a.length > maxBindLen) maxBindLen = a.length
      }
      return {
        bind: (...args: unknown[]) => wrapStmt(stmt.bind(...args), args),
        first: async (col?: string) => {
          queryCount++
          inFlight++
          if (inFlight > peakConcurrency) peakConcurrency = inFlight
          await Promise.resolve()
          try {
            return await (col ? stmt.first(col) : stmt.first())
          } finally {
            inFlight--
          }
        },
        all: async () => {
          queryCount++
          inFlight++
          if (inFlight > peakConcurrency) peakConcurrency = inFlight
          await Promise.resolve()
          try {
            return await stmt.all()
          } finally {
            inFlight--
          }
        },
        run: async () => {
          queryCount++
          inFlight++
          if (inFlight > peakConcurrency) peakConcurrency = inFlight
          await Promise.resolve()
          try {
            return await stmt.run()
          } finally {
            inFlight--
          }
        },
      } as unknown as ReturnType<typeof origPrepare>
    }
    ;(env as unknown as { DB: D1Database }).DB = {
      ...env.DB,
      prepare: (sql: string) => wrapStmt(origPrepare(sql)),
    } as unknown as D1Database

    const t0 = performance.now()
    const wb = await buildPerformanceWorkbench(env, {
      shop: 'U4',
      entity: 'all',
      range: '7d',
      now: new Date('2026-12-05T18:00:00.000Z'),
    })
    const elapsedMs = performance.now() - t0

    expect(elapsedMs).toBeLessThan(1500)
    expect(peakConcurrency).toBeLessThanOrEqual(6)
    expect(maxBindLen).toBeLessThanOrEqual(25_000)
    expect(queryCount).toBeLessThanOrEqual(40)
    // Must not touch R2 archive during read-only workbench load
    expect(env.ARCHIVE.get).not.toHaveBeenCalled()

    // Exact totals & 6-month four-team review parity
    expect(wb.totals.units).toBe(3598)
    expect(wb.monthlyReview).toEqual([
      {
        month: '2026-07',
        aUnits: 1713,
        aSalesUsd: 17130,
        bUnits: 1711,
        bSalesUsd: 17110,
        cUnits: 1710,
        cSalesUsd: 17100,
        jimeiUnits: 1710,
        jimeiSalesUsd: 17100,
        totalUnits: 6844,
        totalSalesUsd: 68440,
      },
      {
        month: '2026-08',
        aUnits: 1712,
        aSalesUsd: 17120,
        bUnits: 1710,
        bSalesUsd: 17100,
        cUnits: 1711,
        cSalesUsd: 17110,
        jimeiUnits: 1711,
        jimeiSalesUsd: 17110,
        totalUnits: 6844,
        totalSalesUsd: 68440,
      },
      {
        month: '2026-09',
        aUnits: 1711,
        aSalesUsd: 17110,
        bUnits: 1711,
        bSalesUsd: 17110,
        cUnits: 1711,
        cSalesUsd: 17110,
        jimeiUnits: 1710,
        jimeiSalesUsd: 17100,
        totalUnits: 6843,
        totalSalesUsd: 68430,
      },
      {
        month: '2026-10',
        aUnits: 1710,
        aSalesUsd: 17100,
        bUnits: 1711,
        bSalesUsd: 17110,
        cUnits: 1710,
        cSalesUsd: 17100,
        jimeiUnits: 1711,
        jimeiSalesUsd: 17110,
        totalUnits: 6842,
        totalSalesUsd: 68420,
      },
      {
        month: '2026-11',
        aUnits: 1288,
        aSalesUsd: 12880,
        bUnits: 1286,
        bSalesUsd: 12860,
        cUnits: 1293,
        cSalesUsd: 12930,
        jimeiUnits: 1286,
        jimeiSalesUsd: 12860,
        totalUnits: 5153,
        totalSalesUsd: 51530,
      },
      {
        month: '2026-12',
        aUnits: 512,
        aSalesUsd: 5120,
        bUnits: 514,
        bSalesUsd: 5140,
        cUnits: 516,
        cSalesUsd: 5160,
        jimeiUnits: 514,
        jimeiSalesUsd: 5140,
        totalUnits: 2056,
        totalSalesUsd: 20560,
      },
    ])

    // Pure historical & trailing-14d-only non-snapshot FBA SKUs stay out of skuRows,
    // while trailing-14d-only JIT SKUs still show in jitMonitor
    expect(wb.skuRows.length).toBe(1200)
    expect(wb.skuRows.some((r) => r.sku.includes('HIST'))).toBe(false)
    expect(wb.skuRows.some((r) => r.sku === 'H4C.P003-TRAIL-FBA')).toBe(false)
    expect(wb.jitMonitor.some((j) => j.sku === 'H4C.P003-JIT-TRAIL' && j.units14d === 6)).toBe(true)
  } finally {
    db.close()
  }
})

it('batches D1 lookups safely above 2,000 rows and keeps split entity resolution 100% identical to full catalog resolution', async () => {
  const { db, env } = investigationFixture()
  try {
    const seller = 'SELLER_BATCH_PARITY'
    const now = Date.now()
    const nowIso = '2026-12-04T12:00:00.000Z'

    db.prepare(
      "INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('op-a','aliceOp','operator','',''),('op-c','charlieOp','operator','','')",
    ).run()
    db.prepare(
      "INSERT INTO daily_sales_team_members(team,account_id) VALUES('a','op-a'),('c','op-c')",
    ).run()

    // Seed product attributes including exact sample SKU, .JA- suffix, U4 fallback, and conflicting group
    const attrRows = [
      ['HUC-GL', '家宇', 'HUC.TX', 'HUC.TX-EXACT-01', '基础T恤', null, '纯棉', 18, null, null, null],
      ['HUC-GL', '家宇', 'HUC.TX-BLACK', 'HUC.TX-BLACK-L', '黑T恤', null, '纯棉', 20, null, null, null],
      ['HUA', 'aliceOp', 'HUA.CUP', 'HUA.CUP-01', 'A组杯子', null, '陶瓷', 12, null, null, null],
      ['HUC-SS', '凯歌', 'HUC.CONFLICT', 'HUC.CONFLICT-01', '冲突1', null, null, null, null, null, null],
      ['HUC-GL', '家宇', 'HUC.CONFLICT', 'HUC.CONFLICT-02', '冲突2', null, null, null, null, null, null],
    ]
    db.prepare(
      "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
    ).run(now, now)
    db.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)').run(
      JSON.stringify(attrRows),
      'a',
      't',
      now,
    )

    // Seed > 2,000 rows in weekly_feedback_owners AND product_sales_sku_links to force batched json_each fallback
    db.exec('BEGIN')
    const insertOwner = db.prepare(
      `INSERT INTO weekly_feedback_owners(seller,marketplace,sku,account_id,source,updated_by,updated_at)
       VALUES(?,'ATVPDKIKX0DER',?,'op-a','manual','admin',?)`,
    )
    const insertProduct = db.prepare(
      `INSERT INTO product_sales_products(seller,marketplace,code,name,revision,edit_token)
       VALUES(?,'ATVPDKIKX0DER',?,?,1,'tok')`,
    )
    const insertLink = db.prepare(
      `INSERT INTO product_sales_sku_links(seller,marketplace,match_kind,pattern,product_code)
       VALUES(?,'ATVPDKIKX0DER',?,?,?)`,
    )
    insertProduct.run(seller, 'HUJM.LINKED', '关联集美款')
    insertProduct.run(seller, 'HUC.LINKED', '关联C组款')
    insertLink.run(seller, 'prefix', 'CUSTOM-JM-PFX', 'HUJM.LINKED')
    for (let i = 0; i < 2100; i++) {
      const sku = `BULK-SKU-${String(i).padStart(4, '0')}`
      insertOwner.run(seller, sku, nowIso)
      insertLink.run(seller, 'sku', sku, i % 2 === 0 ? 'HUJM.LINKED' : 'HUC.LINKED')
    }
    // Special case: C-team owner whose SKU links to a HUJM product code -> must classify as jimei
    db.prepare(
      `INSERT INTO weekly_feedback_owners(seller,marketplace,sku,account_id,source,updated_by,updated_at)
       VALUES(?,'ATVPDKIKX0DER','SPECIAL-C-TO-JM','op-c','manual','admin',?)`,
    ).run(seller, nowIso)
    insertLink.run(seller, 'sku', 'SPECIAL-C-TO-JM', 'HUJM.LINKED')
    db.exec('COMMIT')

    const testSkus: string[] = [
      'HUC.TX-EXACT-01',
      'HUC.TX-BLACK-XL-999',
      'H4C.TX-BLACK-M-001',
      'HUA.CUP.JA-007',
      'HUC.CONFLICT-999',
      'CUSTOM-JM-PFX-001',
      'SPECIAL-C-TO-JM',
      'UNKNOWN-JA-SKU',
      'TOTALLY-UNKNOWN-SKU',
    ]
    for (let i = 0; i < 1200; i++) {
      testSkus.push(`BULK-SKU-${String(i).padStart(4, '0')}`)
    }

    let maxBatchArrayLen = 0
    let inFlight = 0
    let peakConcurrency = 0
    const origPrepare = env.DB.prepare.bind(env.DB)
    const wrapStmt = (
      stmt: ReturnType<typeof origPrepare>,
      bindArgs: unknown[] = [],
    ): ReturnType<typeof origPrepare> => {
      for (const a of bindArgs) {
        if (typeof a === 'string' && a.startsWith('[')) {
          try {
            const arr = JSON.parse(a) as unknown[]
            if (Array.isArray(arr) && arr.length > maxBatchArrayLen) maxBatchArrayLen = arr.length
          } catch {
            // ignore non-array JSON
          }
        }
      }
      return {
        bind: (...args: unknown[]) => wrapStmt(stmt.bind(...args), args),
        first: async (col?: string) => {
          inFlight++
          if (inFlight > peakConcurrency) peakConcurrency = inFlight
          await Promise.resolve()
          try {
            return await (col ? stmt.first(col) : stmt.first())
          } finally {
            inFlight--
          }
        },
        all: async () => {
          inFlight++
          if (inFlight > peakConcurrency) peakConcurrency = inFlight
          await Promise.resolve()
          try {
            return await stmt.all()
          } finally {
            inFlight--
          }
        },
        run: async () => {
          inFlight++
          if (inFlight > peakConcurrency) peakConcurrency = inFlight
          await Promise.resolve()
          try {
            return await stmt.run()
          } finally {
            inFlight--
          }
        },
      } as unknown as ReturnType<typeof origPrepare>
    }
    const instrumentedDb = {
      ...env.DB,
      prepare: (sql: string) => wrapStmt(origPrepare(sql)),
    } as unknown as D1Database

    const full = await resolveProductCatalogInfo(instrumentedDb, seller, testSkus)
    expect(maxBatchArrayLen).toBeLessThanOrEqual(500)
    expect(peakConcurrency).toBeLessThanOrEqual(6)

    // Verify tricky attribute / identity / fallback resolutions
    expect(full.get('HUC.TX-EXACT-01')?.code).toBe('HUC.TX')
    expect(full.get('HUC.TX-BLACK-XL-999')?.code).toBe('HUC.TX-BLACK')
    expect(full.get('H4C.TX-BLACK-M-001')?.code).toBe('HUC.TX-BLACK')
    expect(full.get('H4C.TX-BLACK-M-001')?.craft).toBe('烫画')
    expect(full.get('HUA.CUP.JA-007')?.code).toBe('HUA.CUP')
    expect(full.get('HUC.CONFLICT-999')?.entity).toBe('c')
    expect(full.get('CUSTOM-JM-PFX-001')?.entity).toBe('jimei')
    expect(full.get('SPECIAL-C-TO-JM')?.entity).toBe('jimei')
    expect(full.get('UNKNOWN-JA-SKU')?.entity).toBe('b')
    expect(full.get('TOTALLY-UNKNOWN-SKU')?.entity).toBe('unassigned')
    expect(full.get('BULK-SKU-0000')?.entity).toBe('a')
    expect(full.get('BULK-SKU-0000')?.name).toBe('关联集美款')

    // Split workbench resolver must produce 100% identical entity for every single SKU!
    const split = await resolveWorkbenchProductCatalog(env.DB, seller, {
      detailSkus: testSkus.slice(0, 5),
      entityOnlySkus: testSkus.slice(5),
    })
    for (const sku of testSkus) {
      expect(split.entities.get(sku)).toBe(full.get(sku)?.entity)
    }
  } finally {
    db.close()
  }
})

it('uses indexed IN-subquery plans (no json_each cartesian scan), reuses U2 link cache on U4, and resolves latest fallback titles cleanly', async () => {
  const { db, env } = investigationFixture()
  try {
    const u2Seller = 'SELLER_U2_PERF'
    const u4Seller = 'SELLER_U4_PERF'
    const nowIso = '2026-12-06T12:00:00.000Z'

    // Configure U2 and U4 registrations so U4 inherits U2 sales identities
    db.prepare('INSERT INTO title_audit_store(singleton,seller,enabled) VALUES(1,?,1)').run(u2Seller)
    db.prepare(
      `INSERT INTO remote_amazon_devices(id,shop,token_hash,seller,marketplace,name,last_seen)
       VALUES('dev-u4','U4','tok-hash',?,'ATVPDKIKX0DER','U4-PC',1)`,
    ).run(u4Seller)
    db.prepare(
      `INSERT INTO product_sales_products(seller,marketplace,code,name,revision,edit_token)
       VALUES(?,'ATVPDKIKX0DER','HUC.CANVAS','三联内框帆布画1624',1,'tok')`,
    ).run(u2Seller)
    db.exec('BEGIN')
    const insLink = db.prepare(
      `INSERT INTO product_sales_sku_links(seller,marketplace,match_kind,pattern,product_code)
       VALUES(?,'ATVPDKIKX0DER','sku',?,'HUC.CANVAS')`,
    )
    for (let i = 0; i < 600; i++) {
      insLink.run(u2Seller, `HUC.CANVAS-${String(i).padStart(4, '0')}`)
    }
    db.exec('COMMIT')

    // 1. Verify SQLite query plans use PK/index + LIST SUBQUERY instead of scanning json_each in an inner loop
    const checkPlan = (sql: string, params: Array<string | number>) => {
      const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>
      const joined = rows.map((r) => r.detail).join(' | ')
      expect(joined).toContain('LIST SUBQUERY')
      expect(joined).not.toContain('SCAN k VIRTUAL TABLE')
      return joined
    }
    const skuJson = JSON.stringify(['HUC.CANVAS-0001', 'HUC.CANVAS-0002'])
    const linkPlan = checkPlan(
      `SELECT l.match_kind AS kind,l.pattern,p.code,p.name
       FROM product_sales_sku_links l
       JOIN product_sales_products p
         ON p.seller=l.seller AND p.marketplace=l.marketplace AND p.code=l.product_code
       WHERE l.seller=?1 AND l.marketplace=?2 AND l.match_kind='sku'
         AND l.pattern IN (SELECT value FROM json_each(?3))`,
      [u2Seller, 'ATVPDKIKX0DER', skuJson],
    )
    expect(linkPlan).toContain('product_sales_sku_links')

    const ownerPlan = checkPlan(
      `SELECT o.sku,o.account_id,o.source FROM weekly_feedback_owners o
       WHERE o.seller=?1 AND o.marketplace=?2 AND o.sku IN (SELECT value FROM json_each(?3))`,
      [u2Seller, 'ATVPDKIKX0DER', skuJson],
    )
    expect(ownerPlan).toContain('weekly_feedback_owners')

    const titlePlan = checkPlan(
      `SELECT sku, substr(MAX(sale_date || char(31) || title), 12) AS title
       FROM performance_daily_sku_facts
       WHERE seller=?1 AND connection_revision=?2
         AND sku_key IN (SELECT value FROM json_each(?3))
         AND sale_date>=?4 AND sale_date<=?5
         AND sku IS NOT NULL AND title <> ''
       GROUP BY sku`,
      [u2Seller, 'rev-1', skuJson, '2026-12-01', '2026-12-06'],
    )
    expect(titlePlan).toContain('performance_daily_sku_facts_sku')

    // 2. Verify SharedProductCatalogContext reuses loaded U2 links when U4 inherits U2
    const sharedCtx = await preloadSharedProductCatalogContext(env.DB)
    let u2LinkQueries = 0
    const origPrepare = env.DB.prepare.bind(env.DB)
    const countingDb = {
      ...env.DB,
      prepare: (sql: string) => {
        const stmt = origPrepare(sql)
        const wrap = (
          s: ReturnType<typeof origPrepare>,
          args: unknown[] = [],
        ): ReturnType<typeof origPrepare> =>
          ({
            ...s,
            bind: (...nextArgs: unknown[]) => wrap(s.bind(...nextArgs), nextArgs),
            all: async () => {
              if (sql.includes('product_sales_sku_links') && args[0] === u2Seller) u2LinkQueries++
              return s.all()
            },
            first: async (col?: string) => (col ? s.first(col) : s.first()),
            run: async () => s.run(),
          }) as unknown as ReturnType<typeof origPrepare>
        return wrap(stmt)
      },
    } as unknown as D1Database

    const u2Skus = Array.from({ length: 550 }, (_, i) => `HUC.CANVAS-${String(i).padStart(4, '0')}`)
    const u2Ids = await readSalesProductIdentities(
      countingDb,
      u2Seller,
      u2Skus,
      new Map(),
      sharedCtx.sellerLinksCache,
    )
    expect(u2Ids.get('HUC.CANVAS-0001')?.name).toBe('三联内框帆布画1624')
    const queriesAfterU2 = u2LinkQueries
    expect(queriesAfterU2).toBe(2) // 1 prefix scan + 1 full exact scan

    const u4Ids = await readSalesProductIdentities(
      countingDb,
      u4Seller,
      ['H4C.CANVAS-0001', 'H4C.CANVAS-0002'],
      new Map(),
      sharedCtx.sellerLinksCache,
    )
    expect(u4Ids.get('H4C.CANVAS-0001')?.name).toBe('三联内框帆布画1624')
    // U4 inherited lookup must reuse the cached U2 links with 0 extra U2 queries
    expect(u2LinkQueries).toBe(queriesAfterU2)

    // 3. Verify slim daily facts + fallback title lookup returns the latest non-empty UTF-8 title
    db.prepare(
      `INSERT INTO performance_daily_rollup_dates(seller,connection_revision,sale_date,line_count,updated_at)
       VALUES(?,'rev-1','2026-12-05',2,?),(?,'rev-1','2026-12-06',2,?)`,
    ).run(u2Seller, nowIso, u2Seller, nowIso)
    db.prepare(
      `INSERT INTO performance_daily_sku_facts(
        seller,connection_revision,sale_date,sku_key,sku,asin,title,
        units,cancelled_units,line_count,item_cents,shipping_cents,discount_cents,tax_cents,
        known_cents_sum,known_cents_units,known_cents_lines,unknown_cents_units,unknown_cents_lines,updated_at
       ) VALUES
       (?,'rev-1','2026-12-05','HUC.RAW-01','HUC.RAW-01','B0RAW1','旧标题 Old Title',2,0,1,1000,0,0,0,1000,2,1,0,0,?),
       (?,'rev-1','2026-12-06','HUC.RAW-01','HUC.RAW-01','B0RAW1','最新中文标题 New Title',3,0,1,1500,0,0,0,1500,3,1,0,0,?),
       (?,'rev-1','2026-12-06','HUC.RAW-02','HUC.RAW-02','B0RAW2','',1,0,1,500,0,0,0,500,1,1,0,0,?)`,
    ).run(u2Seller, nowIso, u2Seller, nowIso, u2Seller, nowIso)

    const slim = await readWorkbenchDailyFactsRange(env.DB, { seller: u2Seller, revision: 'rev-1' }, [
      '2026-12-05',
      '2026-12-06',
    ])
    expect(slim.facts.length).toBe(3)
    expect(slim.facts[0].sale_date).toBe('2026-12-06')
    const fallbackTitles = await readFallbackSkuTitles(
      env.DB,
      { seller: u2Seller, revision: 'rev-1' },
      ['HUC.RAW-01', 'HUC.RAW-02'],
      '2026-12-05',
      '2026-12-06',
    )
    expect(fallbackTitles.get('HUC.RAW-01')).toBe('最新中文标题 New Title')
    expect(fallbackTitles.has('HUC.RAW-02')).toBe(false)
  } finally {
    db.close()
  }
})

it('fills pure-PENDING orders from catalog price or historical settled avg, skips cancelled units, and filters U2 streaming catalog ingest', async () => {
  const { db, env } = investigationFixture()
  try {
    const seller = 'SELLER_PENDING_PRICE'
    const revision = 'remote-amazon:U4:ATVPDKIKX0DER'
    const now = Date.now()
    const nowIso = '2026-12-06T12:00:00.000Z'

    await env.DB.prepare(
      "INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fix','fix')",
    ).run()
    await env.DB.prepare(
      `INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
       VALUES('fix',6535,?,1,'U4','US','USD',1,'h','n','c',1)`,
    )
      .bind(seller)
      .run()

    // 3 SKUs:
    // 1. HUC.CAT-001: has catalog snapshot price ($2.50), all orders yesterday are PENDING + 1 CANCELLED
    // 2. HUC.HIST-001: NO catalog snapshot, has mature free-shipping order 10 days ago ($4.00/unit), yesterday is PENDING
    // 3. HUC.DEAD-001: zero stock and not in relevantSkuKeys -> filtered out by streaming ingest
    await env.DB.prepare(
      "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
    )
      .bind(now, now)
      .run()
    await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
      .bind(
        JSON.stringify([
          ['HUC-SS', '家宇', 'HUC.CAT', 'HUC.CAT-001', '目录价商品', null, '纯棉', 18, null, null, null],
          [
            'HUC-SS',
            '家宇',
            'HUC.HIST',
            'HUC.HIST-001',
            '历史价商品',
            null,
            '纯棉',
            18,
            null,
            null,
            null,
          ],
        ]),
        'a',
        't',
        now,
      )
      .run()

    const invTsv = [
      'sku\tasin\tfnsku\tstore\tafn-fulfillable-quantity\tafn-reserved-quantity\tafn-inbound-working-quantity\tafn-inbound-shipped-quantity\tafn-inbound-receiving-quantity\tafn-total-quantity\tyour-price',
      'HUC.CAT-001\tB0CAT001\tX001CAT\tLow-Cost Store\t12\t1\t0\t0\t0\t13\t2.50',
      'HUC.LIVE-001\tB0LIVE01\tX001LIVE\tLow-Cost Store\t5\t0\t0\t0\t0\t5\t3.00',
      'HUC.DEAD-001\tB0DEAD01\tX001DEAD\tLow-Cost Store\t0\t0\t0\t0\t0\t0\t9.99',
    ].join('\n')
    const listTsv = [
      'seller-sku\tasin1\tstatus\topen-date',
      'HUC.CAT-001\tB0CAT001\tActive\t2026-11-20 08:00:00 PST',
      'HUC.DEAD-001\tB0DEAD01\tInactive\t2026-10-01 08:00:00 PST',
    ].join('\n')
    await env.ARCHIVE.put('test/inv-stream.tsv', invTsv)
    await env.ARCHIVE.put('test/list-stream.tsv', listTsv)

    const ingest = await ingestCatalogSnapshotsFromR2(env.DB, env.ARCHIVE, {
      shop: 'U4',
      seller,
      runId: 'run-stream-1',
      inventoryKey: 'test/inv-stream.tsv',
      listingsKey: 'test/list-stream.tsv',
      nowIso,
      relevantSkuKeys: new Set(['HUC.CAT-001']),
    })
    // Keeps HUC.CAT-001 (relevant) and HUC.LIVE-001 (in-stock), skips HUC.DEAD-001 (irrelevant + zero stock)
    expect(ingest.upserted).toBe(2)
    const snapRows = await env.DB.prepare(
      'SELECT sku_key, price_cents, first_listed_at FROM performance_sku_catalog_snapshots WHERE shop=? AND seller=? ORDER BY sku_key',
    )
      .bind('U4', seller)
      .all<{ sku_key: string; price_cents: number | null; first_listed_at: string | null }>()
    expect(snapRows.results.map((r) => r.sku_key)).toEqual(['HUC.CAT-001', 'HUC.LIVE-001'])
    expect(snapRows.results[0]?.price_cents).toBe(250)
    expect(snapRows.results[0]?.first_listed_at).toBe('2026-11-20T16:00:00.000Z')

    await savePerformanceFacts(
      env.DB,
      { seller, revision },
      [
        // Mature free-shipping shipped order 10 days ago for HUC.HIST-001: 3 units @ $4.00 = $12.00 (knownCents=null)
        {
          orderId: 'O-HIST-1',
          itemId: 'I-HIST-1',
          purchasedAt: '2026-11-25T18:00:00.000Z',
          updatedAt: '2026-11-26T18:00:00.000Z',
          sku: 'HUC.HIST-001',
          asin: 'B0HIST01',
          title: 'Hist Item',
          quantity: 3,
          status: 'SHIPPED',
          cancelled: false,
          itemCents: 1200,
          shippingCents: null,
          discountCents: 0,
          taxCents: null,
          knownCents: null,
          rawJson: '{}',
        },
        // Yesterday (2026-12-06): 4 PENDING + 1 CANCELLED for HUC.CAT-001 (catalog price $2.50 -> $10.00, cancelled excluded)
        {
          orderId: 'O-CAT-PEND',
          itemId: 'I-CAT-1',
          purchasedAt: '2026-12-06T18:00:00.000Z',
          updatedAt: '2026-12-06T18:05:00.000Z',
          sku: 'HUC.CAT-001',
          asin: 'B0CAT001',
          title: 'Cat Item',
          quantity: 4,
          status: 'PENDING',
          cancelled: false,
          itemCents: null,
          shippingCents: null,
          discountCents: null,
          taxCents: null,
          knownCents: null,
          rawJson: '{}',
        },
        {
          orderId: 'O-CAT-CANC',
          itemId: 'I-CAT-2',
          purchasedAt: '2026-12-06T19:00:00.000Z',
          updatedAt: '2026-12-06T19:05:00.000Z',
          sku: 'HUC.CAT-001',
          asin: 'B0CAT001',
          title: 'Cat Item',
          quantity: 1,
          status: 'CANCELLED',
          cancelled: true,
          itemCents: null,
          shippingCents: null,
          discountCents: null,
          taxCents: null,
          knownCents: null,
          rawJson: '{}',
        },
        // Yesterday (2026-12-06): 2 PENDING for HUC.HIST-001 (no snapshot -> falls back to mature $4.00/unit -> $8.00)
        {
          orderId: 'O-HIST-PEND',
          itemId: 'I-HIST-2',
          purchasedAt: '2026-12-06T20:00:00.000Z',
          updatedAt: '2026-12-06T20:05:00.000Z',
          sku: 'HUC.HIST-001',
          asin: 'B0HIST01',
          title: 'Hist Item',
          quantity: 2,
          status: 'PENDING',
          cancelled: false,
          itemCents: null,
          shippingCents: null,
          discountCents: null,
          taxCents: null,
          knownCents: null,
          rawJson: '{}',
        },
        // 2026-12-05: 2 SHIPPED @ $2.50 for HUC.CAT-001 (for multi-day trend reconciliation check)
        {
          orderId: 'O-CAT-SHIP',
          itemId: 'I-CAT-3',
          purchasedAt: '2026-12-05T18:00:00.000Z',
          updatedAt: '2026-12-05T20:00:00.000Z',
          sku: 'HUC.CAT-001',
          asin: 'B0CAT001',
          title: 'Cat Item',
          quantity: 2,
          status: 'SHIPPED',
          cancelled: false,
          itemCents: 500,
          shippingCents: 0,
          discountCents: 0,
          taxCents: 0,
          knownCents: 500,
          rawJson: '{}',
        },
      ],
      nowIso,
    )

    // Yesterday (2026-12-06) only: HUC.CAT-001 = 4 * $2.50 = $10, HUC.HIST-001 = 2 * $4.00 = $8 => $18 total
    const wbYesterday = await buildPerformanceWorkbench(env, {
      shop: 'U4',
      entity: 'all',
      range: 'yesterday',
      now: new Date('2026-12-07T18:00:00.000Z'),
    })
    expect(wbYesterday.totals.salesUsd).toBe(18)
    expect(wbYesterday.dailyTrend.reduce((sum, d) => sum + d.totalSalesUsd, 0)).toBe(18)
    const catRow = wbYesterday.skuRows.find((r) => r.sku === 'HUC.CAT-001')
    const histRow = wbYesterday.skuRows.find((r) => r.sku === 'HUC.HIST-001')
    expect(catRow?.salesUsd).toBe(10)
    expect(catRow?.avgPriceUsd).toBe(2.5)
    expect(histRow?.salesUsd).toBe(8)
    expect(histRow?.avgPriceUsd).toBe(4)

    // 7d window (2026-11-30..2026-12-06): adds $5 shipped on 12-05 => $23 total, dailyTrend must match strictly
    const wb7d = await buildPerformanceWorkbench(env, {
      shop: 'U4',
      entity: 'all',
      range: '7d',
      now: new Date('2026-12-07T18:00:00.000Z'),
    })
    expect(wb7d.totals.salesUsd).toBe(23)
    expect(wb7d.dailyTrend.reduce((sum, d) => sum + d.totalSalesUsd, 0)).toBe(23)
  } finally {
    db.close()
  }
})
