import { describe, expect, it } from 'vitest'
import { OrderSorting } from '../../packages/order-sorting/service'
import { productWeightColumn } from '../../packages/product-data/measurements'
import { savePerformanceFacts } from '../../packages/store-sales/facts'
import {
  appendOrderCostAdjustment,
  captureOrderCostSnapshots,
  listOrderCostSnapshots,
  loadSnapshotRollupBySku,
} from '../../packages/store-sales/order-cost-snapshots'
import {
  isoWeekWindow,
  saveManualWeeklyFulfillmentFee,
  savePerformanceSettings,
} from '../../packages/store-sales/performance-settings'
import { buildPerformanceWorkbench } from '../../packages/store-sales/performance-workbench'
import { investigationFixture } from './assistant-run-fixture'

describe('immutable order line cost snapshots', () => {
  it('captures immutable snapshots on order ingest and protects historical profit from later cost, craft, and FX changes', async () => {
    const { db, env } = investigationFixture()
    try {
      const seller = 'SELLER_SNAP_U4'
      const revision = 'remote-amazon:U4:ATVPDKIKX0DER'
      const now = Date.now()
      const nowIso = '2026-12-04T12:00:00.000Z'

      // Configure U4 store
      await env.DB.prepare(
        "INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fix','fix')",
      ).run()
      await env.DB.prepare(
        `INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
         VALUES('fix',6535,?,1,'U4','US','USD',1,'h','n','c',1)`,
      )
        .bind(seller)
        .run()

      // Seed product master & fulfillment rule
      const baseRow = [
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
        null,
        null,
        null,
        null,
        null,
        null,
        '石狮工厂',
        220,
      ]
      await env.DB.prepare(
        "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
      )
        .bind(now, now)
        .run()
      await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
        .bind(JSON.stringify([baseRow]), 'a', 't', now)
        .run()
      await env.DB.prepare(
        "INSERT OR REPLACE INTO order_fulfillment_rules(code,factory,craft,pod,excluded,pieces_per_sale) VALUES('HUC.TX-BLACK','石狮工厂','烫画',0,0,1)",
      ).run()

      const week = isoWeekWindow('2026-12-04')
      await saveManualWeeklyFulfillmentFee(
        env.DB,
        {
          shop: 'U4',
          seriesCode: 'shirt',
          seriesLabel: 'T恤',
          effectiveWeek: week.effectiveWeek,
          avgFeeUsd: 1.2,
          sampleCount: 10,
        },
        'admin@example.com',
      )

      // Initial monthly cost revision 1: purchase ¥15 + freight ¥5 = ¥20/unit
      await env.DB.prepare(
        `INSERT INTO product_monthly_cost_revisions
         (seller,marketplace,store,month,sku,revision,product_code,purchase_price_micros,unit_freight_micros,currency,tax_basis,source,updated_by,updated_at)
         VALUES(?1,'ATVPDKIKX0DER','U4','2026-12','HUC.TX-BLACK-L-001',1,'HUC.TX-BLACK',15000000,5000000,'CNY','inclusive','manual','admin',?2)`,
      )
        .bind(seller, nowIso)
        .run()

      // Save order line -> automatically captures immutable v1 estimated snapshot
      // Expected profit: ($100 * 0.85 - $1.20 * 10) * 6.7 - (15 + 5) * 10 = 73 * 6.7 - 200 = ¥289.10
      await savePerformanceFacts(
        env.DB,
        { seller, revision },
        [
          {
            orderId: 'O-SNAP-1',
            itemId: 'I-SNAP-1',
            purchasedAt: '2026-12-04T18:00:00.000Z',
            updatedAt: '2026-12-04T18:05:00.000Z',
            sku: 'HUC.TX-BLACK-L-001',
            asin: 'B0SNAP01',
            title: 'Black Shirt',
            quantity: 10,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 10000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 10000,
            rawJson: '{}',
          },
        ],
        nowIso,
      )

      const initialSnaps = await listOrderCostSnapshots(env.DB, { orderId: 'O-SNAP-1' })
      expect(initialSnaps.items).toHaveLength(1)
      const snapV1 = initialSnaps.items[0]
      expect(snapV1.snapshotVersion).toBe(1)
      expect(snapV1.snapshotStage).toBe('estimated')
      expect(snapV1.costStatus).toBe('complete')
      expect(snapV1.productId).toBe('prod:HUC.TX-BLACK')
      expect(snapV1.productRevision).toBe(1)
      expect(snapV1.costRevision).toBe(1)
      expect(snapV1.factoryName).toBe('石狮工厂')
      expect(snapV1.craft).toBe('烫画')
      expect(snapV1.weightGrams).toBe(220)
      expect(snapV1.purchasePriceMicros).toBe(15_000_000)
      expect(snapV1.unitFreightMicros).toBe(5_000_000)
      expect(snapV1.fxRateMicros).toBe(6_700_000)
      expect(snapV1.estimatedProfitCny).toBe(289.1)

      // Now mutate monthly cost (revision 2: ¥30 + ¥10), FX rate (7.5), product weight & craft!
      await env.DB.prepare(
        `INSERT INTO product_monthly_cost_revisions
         (seller,marketplace,store,month,sku,revision,product_code,purchase_price_micros,unit_freight_micros,currency,tax_basis,source,updated_by,updated_at)
         VALUES(?1,'ATVPDKIKX0DER','U4','2026-12','HUC.TX-BLACK-L-001',2,'HUC.TX-BLACK',30000000,10000000,'CNY','inclusive','price-hike','admin',?2)`,
      )
        .bind(seller, '2026-12-06T00:00:00.000Z')
        .run()

      await savePerformanceSettings(
        env.DB,
        {
          effectiveFrom: '2026-12-01',
          usdToCny: 7.5,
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
          feeMonitorSeries: [
            { code: 'shirt', label: 'T恤', prefixes: ['HUC.TX-BLACK-'], enabled: true },
          ],
        },
        'admin@example.com',
      )

      const editedProduct = [...baseRow]
      editedProduct[productWeightColumn] = 350
      await new OrderSorting(env).saveItem(
        'admin',
        { revision: 1, index: 0, row: editedProduct },
        'admin@example.com',
      )

      // Re-running capture on same order line must be strictly idempotent and keep v1 intact
      const replay = await captureOrderCostSnapshots(env.DB, {
        seller,
        connectionRevision: revision,
        lines: [
          {
            orderId: 'O-SNAP-1',
            itemId: 'I-SNAP-1',
            purchasedAt: '2026-12-04T18:00:00.000Z',
            sku: 'HUC.TX-BLACK-L-001',
            quantity: 10,
            cancelled: false,
            itemCents: 10000,
            shippingCents: 0,
            discountCents: 0,
            knownCents: 10000,
          },
        ],
      })
      expect(replay.captured).toBe(0)
      expect(replay.skipped).toBe(1)

      // Snapshot-based workbench profit must remain frozen at ¥289.10 despite all mutations!
      const frozenWb = await buildPerformanceWorkbench(env, {
        shop: 'U4',
        entity: 'all',
        range: 'yesterday',
        costBasis: 'snapshot',
        now: new Date('2026-12-05T18:00:00.000Z'),
      })
      expect(frozenWb.costBasis).toBe('snapshot')
      expect(frozenWb.entities.c.grossProfitCny).toBe(289.1)
      expect(frozenWb.skuRows[0]?.grossProfitCny).toBe(289.1)
      expect(frozenWb.skuRows[0]?.purchaseUnitCny).toBe(15)
      expect(frozenWb.skuRows[0]?.freightUnitCny).toBe(5)
      expect(frozenWb.costSnapshotSummary?.completeLines).toBe(1)
      expect(frozenWb.costSnapshotSummary?.frozenGrossProfitCny).toBe(289.1)

      // Direct SQL UPDATE or DELETE on snapshots must be rejected by immutable triggers
      expect(() =>
        db
          .prepare(
            'UPDATE order_line_cost_snapshots SET purchase_price_micros = 0 WHERE snapshot_id = ?',
          )
          .run(snapV1.snapshotId),
      ).toThrow(/immutable/i)
      expect(() =>
        db.prepare('DELETE FROM order_line_cost_snapshots WHERE snapshot_id = ?').run(snapV1.snapshotId),
      ).toThrow(/immutable/i)
    } finally {
      db.close()
    }
  })

  it('keeps missing cost strictly null on initial capture and supports append-only versioned adjustments', async () => {
    const { db, env } = investigationFixture()
    try {
      const seller = 'SELLER_ADJ_U2'
      const revision = 'sp-api:U2:rev1'

      await savePerformanceFacts(
        env.DB,
        { seller, revision },
        [
          {
            orderId: 'O-MISS-1',
            itemId: 'I-MISS-1',
            purchasedAt: '2026-12-04T18:00:00.000Z',
            updatedAt: '2026-12-04T18:05:00.000Z',
            sku: 'HUC.NEWMUG-001',
            asin: 'B0NEW1',
            title: 'New Mug',
            quantity: 5,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 5000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 5000,
            rawJson: '{}',
          },
        ],
        '2026-12-04T19:00:00.000Z',
      )

      const before = await listOrderCostSnapshots(env.DB, { orderId: 'O-MISS-1' })
      expect(before.items).toHaveLength(1)
      expect(before.items[0].costStatus).toBe('missing')
      expect(before.items[0].purchasePriceMicros).toBeNull()
      expect(before.items[0].unitFreightMicros).toBeNull()
      expect(before.items[0].estimatedProfitCnyMicros).toBeNull()
      expect(before.summary.missingLines).toBe(1)
      expect(before.summary.frozenGrossProfitCny).toBeNull()

      // Append actual cost as v2
      const v2 = await appendOrderCostAdjustment(
        env.DB,
        {
          seller,
          connectionRevision: revision,
          orderId: 'O-MISS-1',
          itemId: 'I-MISS-1',
          expectedVersion: 1,
          stage: 'actual',
          purchasePrice: '12.50',
          unitFreight: '3.25',
          costCurrency: 'CNY',
          adjustmentReason: '采购单确认实际含税成本与头程运费',
          idempotencyKey: 'adj-o-miss-1-actual-v2',
        },
        'finance@example.com',
      )
      expect(v2.snapshotVersion).toBe(2)
      expect(v2.snapshotStage).toBe('actual')
      expect(v2.costStatus).toBe('complete')
      expect(v2.supersedesSnapshotId).toBe(before.items[0].snapshotId)
      expect(v2.purchasePriceMicros).toBe(12_500_000)
      expect(v2.unitFreightMicros).toBe(3_250_000)
      // ($50 * 0.85 - $0.50 * 5) * 6.7 - (12.5 + 3.25) * 5 = (42.5 - 2.5) * 6.7 - 78.75 = 268 - 78.75 = 189.25
      expect(v2.estimatedProfitCny).toBe(189.25)

      // Idempotent replay with same idempotencyKey returns identical v2 without creating v3
      const v2Replay = await appendOrderCostAdjustment(
        env.DB,
        {
          seller,
          connectionRevision: revision,
          orderId: 'O-MISS-1',
          itemId: 'I-MISS-1',
          expectedVersion: 1,
          stage: 'actual',
          purchasePrice: '12.50',
          unitFreight: '3.25',
          costCurrency: 'CNY',
          adjustmentReason: '采购单确认实际含税成本与头程运费',
          idempotencyKey: 'adj-o-miss-1-actual-v2',
        },
        'finance@example.com',
      )
      expect(v2Replay.snapshotId).toBe(v2.snapshotId)

      // Stale expectedVersion must be rejected with 409 conflict
      await expect(
        appendOrderCostAdjustment(
          env.DB,
          {
            seller,
            connectionRevision: revision,
            orderId: 'O-MISS-1',
            itemId: 'I-MISS-1',
            expectedVersion: 1,
            stage: 'adjustment',
            purchasePrice: 13,
            adjustmentReason: '过期的修改尝试',
            idempotencyKey: 'adj-stale-v1',
          },
          'finance@example.com',
        ),
      ).rejects.toThrow(/新的成本快照版本/)

      // Full history preserves both v1 (missing) and v2 (actual)
      const history = await listOrderCostSnapshots(env.DB, {
        orderId: 'O-MISS-1',
        includeHistory: true,
      })
      expect(history.items).toHaveLength(2)
      expect(history.items.map((x) => x.snapshotVersion)).toEqual([2, 1])
    } finally {
      db.close()
    }
  })

  it('skips cancelled lines on capture and excludes later-cancelled orders from SKU snapshot rollups', async () => {
    const { db, env } = investigationFixture()
    try {
      const seller = 'SELLER_CANCEL_U2'
      const revision = 'sp-api:U2:rev-cancel'

      await savePerformanceFacts(
        env.DB,
        { seller, revision },
        [
          {
            orderId: 'O-CANCEL-INIT',
            itemId: 'I-1',
            purchasedAt: '2026-12-04T18:00:00.000Z',
            updatedAt: '2026-12-04T18:05:00.000Z',
            sku: 'HUC.CANCEL-01',
            asin: 'B0CAN1',
            title: 'Cancelled At Ingest',
            quantity: 3,
            status: 'CANCELLED',
            cancelled: true,
            itemCents: 3000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 3000,
            rawJson: '{}',
          },
          {
            orderId: 'O-LATER-CANCEL',
            itemId: 'I-2',
            purchasedAt: '2026-12-04T18:10:00.000Z',
            updatedAt: '2026-12-04T18:15:00.000Z',
            sku: 'HUC.CANCEL-02',
            asin: 'B0CAN2',
            title: 'Cancelled Later',
            quantity: 2,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 4000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 4000,
            rawJson: '{}',
          },
        ],
        '2026-12-04T19:00:00.000Z',
      )

      // Initially-cancelled order must not create a cost snapshot at all
      const initialCancelled = await listOrderCostSnapshots(env.DB, { orderId: 'O-CANCEL-INIT' })
      expect(initialCancelled.items).toHaveLength(0)

      // Active order gets captured and appears in rollup
      const beforeLateCancel = await loadSnapshotRollupBySku(
        env.DB,
        { seller, revision },
        '2026-12-04',
        '2026-12-04',
      )
      expect(beforeLateCancel.summary.totalLines).toBe(1)
      expect(beforeLateCancel.bySku.has('HUC.CANCEL-02')).toBe(true)

      // When that order is later updated to cancelled=1 in performance_order_lines,
      // rollup excludes it cleanly without mutating the immutable snapshot table
      await savePerformanceFacts(
        env.DB,
        { seller, revision },
        [
          {
            orderId: 'O-LATER-CANCEL',
            itemId: 'I-2',
            purchasedAt: '2026-12-04T18:10:00.000Z',
            updatedAt: '2026-12-04T20:00:00.000Z',
            sku: 'HUC.CANCEL-02',
            asin: 'B0CAN2',
            title: 'Cancelled Later',
            quantity: 2,
            status: 'CANCELLED',
            cancelled: true,
            itemCents: 4000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 4000,
            rawJson: '{"cancelled":true}',
          },
        ],
        '2026-12-04T20:05:00.000Z',
      )

      const afterLateCancel = await loadSnapshotRollupBySku(
        env.DB,
        { seller, revision },
        '2026-12-04',
        '2026-12-04',
      )
      expect(afterLateCancel.summary.totalLines).toBe(0)
      expect(afterLateCancel.bySku.size).toBe(0)
    } finally {
      db.close()
    }
  })
})
