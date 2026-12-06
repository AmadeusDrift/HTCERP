import { expect, it } from 'vitest'
import { OrderSorting } from '../../packages/order-sorting/service'
import { productWeightColumn } from '../../packages/product-data/measurements'
import { deriveSeriesKey } from '../../packages/product-data/sales-gaps'
import { objectKey as remoteJobObjectKey } from '../../packages/remote-amazon/archive'
import {
  ingestCatalogSnapshotsFromR2,
  normalizeAmazonOpenDate,
  syncLatestCatalogSnapshotFromRuns,
} from '../../packages/store-sales/catalog-snapshots'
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

it('syncs catalog snapshots from COMPLETE runs and U4 remote jobs, and computes avgPrice/profit over settled units only', async () => {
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
    // Free-shipping SHIPPED $20 recovered; avgPrice is $20 / 2 settled units = $10 (not $20 / 4 = $5!)
    expect(wb.totals.units).toBe(4)
    expect(wb.totals.salesUsd).toBe(20)
    expect(wb.totals.avgPriceUsd).toBe(10)
    expect(wb.entities.c.avgPriceUsd).toBe(10)
    expect(wb.productGroups[0]?.avgPriceUsd).toBe(10)
    // Profit calculated on 2 settled units: ($20 * 0.85 - $0.50 * 2) * 6.7 - (10 + 2) * 2 = 16 * 6.7 - 24 = 83.20
    expect(wb.skuRows[0]?.grossProfitCny).toBeCloseTo(83.2, 2)
    expect(wb.skuRows[0]?.sellableQty).toBe(18)
    expect(wb.skuRows[0]?.firstListedAt).toBe('2026-11-29T16:00:00.000Z')
  } finally {
    db.close()
  }
})
