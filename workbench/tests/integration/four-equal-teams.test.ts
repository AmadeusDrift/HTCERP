import type { WorkflowStep } from 'cloudflare:workers'
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import type { AppEnv } from '../../apps/api/src/bindings'
import app from '../../apps/api/src/index'
import { AmazonUS } from '../../packages/amazon/adapter'
import { sourceConnection } from '../../packages/inventory-sync/source'
import { buildFulfillmentRows } from '../../packages/order-sorting/fulfillment-rules'
import type { AttributeRow, OrderRow } from '../../packages/order-sorting/rules'
import { OrderSorting } from '../../packages/order-sorting/service'
import { PartnerStore } from '../../packages/partner-api/store'
import { isCGroupProduct } from '../../packages/product-data/sku'
import {
  addSalesSkuTeamPrefix,
  productOwnerAccounts,
  productTeamOwners,
  salesSkuTeamPrefixes,
  saveProductOwnerAccount,
} from '../../packages/product-data/team-prefixes'
import { cTeamSalesMessages } from '../../packages/store-sales/c-team'
import { aggregateDailySales, dailySalesText, dailySalesWindow } from '../../packages/store-sales/daily'
import { savePerformanceFacts } from '../../packages/store-sales/facts'
import { dailySalesWorkflow } from '../../packages/store-sales/jobs'
import {
  buildPerformanceWorkbench,
  type PerformanceWorkbenchResponse,
} from '../../packages/store-sales/performance-workbench'
import { storeSalesRoutes } from '../../packages/store-sales/routes'
import { investigationFixture } from './assistant-run-fixture'

describe('four equal teams (A / B / C / Jimei)', () => {
  it('migrates pre-0111 legacy Jimei rows from team c to jimei while preserving a/b/c losslessly', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('PRAGMA foreign_keys = ON')
      const files = readdirSync('migrations')
        .filter((file) => file.endsWith('.sql'))
        .sort()
      const pre0111 = files.filter((file) => file < '0111_')
      const migration0111 = files.find((file) => file.startsWith('0111_'))
      expect(migration0111).toBe('0111_four_equal_teams.sql')

      for (const file of pre0111) {
        db.exec(readFileSync(`migrations/${file}`, 'utf8'))
      }

      db.exec(`
        INSERT INTO accounts(id,username,role,salt,password_hash) VALUES
          ('op-a','op_a','operator','',''),
          ('op-b','op_b','operator','',''),
          ('op-c','op_c','operator','',''),
          ('op-jm','op_jm','operator','','');
        INSERT INTO daily_sales_team_members(team,account_id) VALUES
          ('a','op-a'),
          ('b','op-b'),
          ('c','op-c');
        INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES
          ('SELLERA','ATVPDKIKX0DER','HUA.','a'),
          ('SELLERA','ATVPDKIKX0DER','HUB.','b'),
          ('SELLERA','ATVPDKIKX0DER','HUC.','c'),
          ('SELLERA','ATVPDKIKX0DER','HUJM.','c'),
          ('SELLERA','ATVPDKIKX0DER','H4JM.','c'),
          ('SELLERA','ATVPDKIKX0DER','LEGACY-J1T-','c'),
          ('SELLERA','ATVPDKIKX0DER','HUJM.REASSIGNED','b');
        INSERT INTO daily_sales_sku_teams(sku,team) VALUES
          ('HUA.ITEM-01','a'),
          ('HUB.ITEM-01','b'),
          ('HUC.SHIRT-01','c'),
          ('HUJM.PD020-001','c'),
          ('H4JM.BAG-001','c'),
          ('MISC-J1T-01','c'),
          ('HUJM.MOVED-B','b');
      `)

      // Pre-0111 constraint must reject team='jimei'
      expect(() =>
        db.exec("INSERT INTO daily_sales_team_members(team,account_id) VALUES('jimei','op-jm')"),
      ).toThrow()

      if (!migration0111) throw new Error('missing 0111 migration')
      db.exec(readFileSync(`migrations/${migration0111}`, 'utf8'))
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

      expect(db.prepare('SELECT prefix, team FROM sku_team_prefixes ORDER BY prefix').all()).toEqual([
        { prefix: 'H4JM.', team: 'jimei' },
        { prefix: 'HUA.', team: 'a' },
        { prefix: 'HUB.', team: 'b' },
        { prefix: 'HUC.', team: 'c' },
        { prefix: 'HUJM.', team: 'jimei' },
        { prefix: 'HUJM.REASSIGNED', team: 'b' },
        { prefix: 'LEGACY-J1T-', team: 'jimei' },
      ])

      expect(db.prepare('SELECT sku, team FROM daily_sales_sku_teams ORDER BY sku').all()).toEqual([
        { sku: 'H4JM.BAG-001', team: 'jimei' },
        { sku: 'HUA.ITEM-01', team: 'a' },
        { sku: 'HUB.ITEM-01', team: 'b' },
        { sku: 'HUC.SHIRT-01', team: 'c' },
        { sku: 'HUJM.MOVED-B', team: 'b' },
        { sku: 'HUJM.PD020-001', team: 'jimei' },
        { sku: 'MISC-J1T-01', team: 'jimei' },
      ])

      expect(
        db.prepare('SELECT team, account_id FROM daily_sales_team_members ORDER BY account_id').all(),
      ).toEqual([
        { team: 'a', account_id: 'op-a' },
        { team: 'b', account_id: 'op-b' },
        { team: 'c', account_id: 'op-c' },
      ])

      // Post-0111 accepts 'jimei' across all 3 tables and still rejects unknown teams
      db.exec("INSERT INTO daily_sales_team_members(team,account_id) VALUES('jimei','op-jm')")
      db.exec(
        "INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES('SELLERA','ATVPDKIKX0DER','JM-DIRECT-','jimei')",
      )
      db.exec("INSERT INTO daily_sales_sku_teams(sku,team) VALUES('JM-DIRECT-001','jimei')")
      expect(() =>
        db.exec("INSERT INTO daily_sales_sku_teams(sku,team) VALUES('BAD-TEAM','d')"),
      ).toThrow()
    } finally {
      db.close()
    }
  })

  it('reads/writes 4-team owner accounts and SKU prefixes and maps jimei to 集美 in partner-api', async () => {
    const { db, env } = investigationFixture()
    const bindings = {
      ...env,
      SP_CLIENT_ID: 'app',
      SP_CLIENT_SECRET: 'secret',
      SP_REFRESH_TOKEN: 'refresh',
    }
    try {
      db.exec(`
        INSERT INTO title_audit_store(singleton,seller) VALUES(1,'SELLERTEST');
        UPDATE accounts SET role='operator' WHERE id='alice';
        INSERT INTO accounts(id,username,role,salt,password_hash) VALUES
          ('carol','carol','operator','',''),
          ('jimei-op','小美','operator','','');
        INSERT INTO weekly_feedback_owner_rules VALUES
          ('SELLERTEST','ATVPDKIKX0DER','prefix','JM-BRAND-',0,'bob','bob'),
          ('SELLERTEST','ATVPDKIKX0DER','prefix','HUA-RULE-',0,'alice','alice');
      `)

      await saveProductOwnerAccount(env.DB, { accountId: 'alice', team: 'a' })
      await saveProductOwnerAccount(env.DB, { accountId: 'bob', team: 'b' })
      await saveProductOwnerAccount(env.DB, { accountId: 'carol', team: 'c' })
      const accounts = await saveProductOwnerAccount(env.DB, {
        accountId: 'jimei-op',
        team: 'jimei',
      })

      expect(accounts.find((account) => account.id === 'jimei-op')).toEqual({
        id: 'jimei-op',
        username: '小美',
        team: 'jimei',
      })
      expect(await productOwnerAccounts(env.DB)).toEqual(accounts)
      expect(await productTeamOwners(env.DB)).toMatchObject({
        a: ['alice'],
        b: ['bob'],
        c: expect.arrayContaining(['carol']),
        jimei: ['小美'],
      })

      await expect(
        addSalesSkuTeamPrefix(env.DB, 'SELLERTEST', { prefix: ' hua- ', team: 'a' }),
      ).resolves.toEqual({ prefix: 'HUA-', team: 'a' })
      await expect(
        addSalesSkuTeamPrefix(env.DB, 'SELLERTEST', { prefix: ' hub- ', team: 'b' }),
      ).resolves.toEqual({ prefix: 'HUB-', team: 'b' })
      await expect(
        addSalesSkuTeamPrefix(env.DB, 'SELLERTEST', { prefix: ' huc- ', team: 'c' }),
      ).resolves.toEqual({ prefix: 'HUC-', team: 'c' })
      await expect(
        addSalesSkuTeamPrefix(env.DB, 'SELLERTEST', { prefix: ' jm-brand- ', team: 'jimei' }),
      ).resolves.toEqual({ prefix: 'JM-BRAND-', team: 'jimei' })

      expect(await salesSkuTeamPrefixes(env.DB, 'SELLERTEST')).toContainEqual({
        prefix: 'JM-BRAND-',
        team: 'jimei',
      })

      const store = new PartnerStore(env.DB)
      const client = await store.create(
        'four-teams-test',
        7,
        (await sourceConnection(bindings)).identity,
      )
      const request = (path: string) =>
        app.request(
          `https://htcerp.app/api/partner/v1/erp/rules/${path}`,
          { headers: { authorization: `Bearer ${client.token}` } },
          bindings,
        )

      const matchesRes = await request('operator-matches')
      expect(matchesRes.status).toBe(200)
      const matchesBody = (await matchesRes.json()) as {
        items: Array<{ match_type: string; pattern: string; operator: string }>
      }
      expect(matchesBody.items).toContainEqual(
        expect.objectContaining({ match_type: 'prefix', pattern: 'HUA-', operator: 'A组' }),
      )
      expect(matchesBody.items).toContainEqual(
        expect.objectContaining({ match_type: 'prefix', pattern: 'HUB-', operator: 'B组' }),
      )
      expect(matchesBody.items).toContainEqual(
        expect.objectContaining({ match_type: 'prefix', pattern: 'HUC-', operator: 'C组' }),
      )
      expect(matchesBody.items).toContainEqual(
        expect.objectContaining({ match_type: 'prefix', pattern: 'JM-BRAND-', operator: '集美' }),
      )
      // Must never emit 'JIMEI组', and colliding weekly_feedback_owner_rules prefix for jimei must be suppressed
      expect(matchesBody.items.some((item) => item.operator === 'JIMEI组')).toBe(false)
      expect(
        matchesBody.items.filter((item) => item.pattern === 'JM-BRAND-').map((item) => item.operator),
      ).toEqual(['集美'])

      const teamMembersRes = await request('operator-teams')
      expect(teamMembersRes.status).toBe(200)
      expect((await teamMembersRes.json()) as { items: unknown[] }).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ operator: 'alice', team: 'a' }),
          expect.objectContaining({ operator: 'bob', team: 'b' }),
          expect.objectContaining({ operator: 'carol', team: 'c' }),
          expect.objectContaining({ operator: '小美', team: 'jimei' }),
        ]),
      })
    } finally {
      db.close()
    }
  })

  it('computes all 4 peer teams independently in performance workbench with Option A null costs and all entity filters', async () => {
    const { db, env } = investigationFixture()
    try {
      const seller = 'SELLER_4TEAMS_U4'
      const revision = 'remote-amazon:U4:ATVPDKIKX0DER'
      const now = Date.now()
      const nowIso = '2026-12-04T12:00:00.000Z'

      db.exec(`
        INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fix','fix');
        INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
          VALUES('fix',6535,'${seller}',1,'U4','US','USD',1,'h','n','c',1);
        UPDATE accounts SET role='operator',username='林晨' WHERE id='alice';
        UPDATE accounts SET role='operator',username='周明' WHERE id='bob';
        INSERT INTO accounts(id,username,role,salt,password_hash) VALUES
          ('op-c','家宇','operator','',''),
          ('op-jm','小美','operator','','');
        INSERT INTO daily_sales_team_members(team,account_id) VALUES
          ('a','alice'),
          ('b','bob'),
          ('c','op-c'),
          ('jimei','op-jm');
        INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES
          ('${seller}','ATVPDKIKX0DER','HUB.','b'),
          ('${seller}','ATVPDKIKX0DER','HUC.','c');
        INSERT INTO weekly_feedback_owners(seller,marketplace,sku,account_id,source,updated_by,updated_at) VALUES
          ('${seller}','ATVPDKIKX0DER','HUA.BOX-001','alice','manual','admin','${nowIso}'),
          ('${seller}','ATVPDKIKX0DER','HUA.MISSING-JIT-002','alice','manual','admin','${nowIso}'),
          ('${seller}','ATVPDKIKX0DER','HUB.BAG-001','bob','manual','admin','${nowIso}'),
          ('${seller}','ATVPDKIKX0DER','JM-DIRECT-001','op-jm','manual','admin','${nowIso}');
      `)

      const catalogRows: AttributeRow[] = [
        ['HUA', '林晨', 'HUA.BOX', 'HUA.BOX-001', 'A组桌面收纳盒', null, 'PP', 12, null, null, null],
        [
          'HUA',
          '林晨',
          'HUA.MISSING',
          'HUA.MISSING-JIT-002',
          'A组缺成本硅胶垫',
          null,
          '硅胶',
          null,
          null,
          null,
          null,
        ],
        [
          'HUB',
          '周明',
          'HUB.BAG',
          'HUB.BAG-001',
          'B组缺成本洗漱包',
          null,
          '尼龙',
          null,
          null,
          null,
          null,
        ],
        [
          'HUC-SS',
          '家宇',
          'HUC.TX-BLACK',
          'HUC.TX-BLACK-L-001',
          'C组纯棉黑T恤',
          null,
          '纯棉',
          15,
          null,
          null,
          null,
        ],
        [
          'JM',
          '小美',
          'JM-DIRECT',
          'JM-DIRECT-001',
          '集美直属定制包',
          null,
          '帆布',
          10,
          null,
          null,
          null,
        ],
        [
          'HUJM',
          '集美',
          'HUJM.PD020',
          'HUJM.PD020-J1T-001',
          '集美皮带',
          null,
          'PU',
          8,
          null,
          null,
          null,
        ],
      ]
      await env.DB.prepare(
        "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
      )
        .bind(now, now)
        .run()
      await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
        .bind(JSON.stringify(catalogRows), 'a', 't', now)
        .run()

      // Monthly costs ONLY for HUA.BOX-001, HUC.TX-BLACK-L-001, JM-DIRECT-001, HUJM.PD020-J1T-001.
      // Intentionally omit HUA.MISSING-JIT-002 (A partial missing) and HUB.BAG-001 (B all missing).
      await env.DB.prepare(
        `INSERT INTO product_monthly_cost_revisions
         (seller,marketplace,store,month,sku,revision,product_code,purchase_price_micros,unit_freight_micros,currency,tax_basis,source,updated_by,updated_at)
         VALUES
         (?1,'ATVPDKIKX0DER','U4','2026-12','HUA.BOX-001',1,'HUA.BOX',12340000,2160000,'CNY','unknown','manual','admin',?2),
         (?1,'ATVPDKIKX0DER','U4','2026-12','HUC.TX-BLACK-L-001',1,'HUC.TX-BLACK',15000000,5000000,'CNY','unknown','manual','admin',?2),
         (?1,'ATVPDKIKX0DER','U4','2026-12','JM-DIRECT-001',1,'JM-DIRECT',10000000,2000000,'CNY','unknown','manual','admin',?2),
         (?1,'ATVPDKIKX0DER','U4','2026-12','HUJM.PD020-J1T-001',1,'HUJM.PD020',8000000,2000000,'CNY','unknown','manual','admin',?2)`,
      )
        .bind(seller, nowIso)
        .run()

      await savePerformanceFacts(
        env.DB,
        { seller, revision },
        [
          {
            orderId: 'O-A1',
            itemId: 'I-A1',
            purchasedAt: '2026-12-04T18:00:00.000Z',
            updatedAt: '2026-12-04T18:05:00.000Z',
            sku: 'HUA.BOX-001',
            asin: 'B0A1',
            title: 'A Box',
            quantity: 3,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 2997, // $9.99 * 3 = $29.97 (fixed-point fractional check)
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 2997,
            rawJson: '{}',
          },
          {
            orderId: 'O-A2',
            itemId: 'I-A2',
            purchasedAt: '2026-12-04T18:30:00.000Z',
            updatedAt: '2026-12-04T18:35:00.000Z',
            sku: 'HUA.MISSING-JIT-002',
            asin: 'B0A2',
            title: 'A Missing Cost',
            quantity: 2,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 2000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 2000,
            rawJson: '{}',
          },
          {
            orderId: 'O-B1',
            itemId: 'I-B1',
            purchasedAt: '2026-12-04T19:00:00.000Z',
            updatedAt: '2026-12-04T19:05:00.000Z',
            sku: 'HUB.BAG-001',
            asin: 'B0B1',
            title: 'B Missing Cost',
            quantity: 4,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 4800,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 4800,
            rawJson: '{}',
          },
          {
            orderId: 'O-C1',
            itemId: 'I-C1',
            purchasedAt: '2026-12-04T19:30:00.000Z',
            updatedAt: '2026-12-04T19:35:00.000Z',
            sku: 'HUC.TX-BLACK-L-001',
            asin: 'B0C1',
            title: 'C Shirt',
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
          {
            orderId: 'O-JM1',
            itemId: 'I-JM1',
            purchasedAt: '2026-12-04T20:00:00.000Z',
            updatedAt: '2026-12-04T20:05:00.000Z',
            sku: 'JM-DIRECT-001',
            asin: 'B0JM1',
            title: 'Jimei Direct Bag',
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
          {
            orderId: 'O-JM2',
            itemId: 'I-JM2',
            purchasedAt: '2026-12-04T20:30:00.000Z',
            updatedAt: '2026-12-04T20:35:00.000Z',
            sku: 'HUJM.PD020-J1T-001',
            asin: 'B0JM2',
            title: 'Jimei Belt',
            quantity: 2,
            status: 'SHIPPED',
            cancelled: false,
            itemCents: 2000,
            shippingCents: 0,
            discountCents: 0,
            taxCents: 0,
            knownCents: 2000,
            rawJson: '{}',
          },
        ],
        nowIso,
      )

      const run = (entity: 'all' | 'c_jimei' | 'a' | 'b' | 'c' | 'jimei') =>
        buildPerformanceWorkbench(env, {
          shop: 'U4',
          entity,
          range: 'yesterday',
          now: new Date('2026-12-05T18:00:00.000Z'),
        })

      // 1. entity='all' -> all 4 peer teams computed independently
      const all = await run('all')
      expect(all.entities.a).toMatchObject({
        entity: 'a',
        label: 'A 组',
        units: 5,
        salesUsd: 49.97,
        jitUnits: 2,
        missingCostSkuCount: 1,
        missingCostUnits: 2,
        costCoveredSalesUsd: 29.97,
        grossProfitCny: 117.13,
      })
      expect(all.entities.b).toMatchObject({
        entity: 'b',
        label: 'B 组',
        units: 4,
        salesUsd: 48,
        missingCostSkuCount: 1,
        missingCostUnits: 4,
        costCoveredSalesUsd: 0,
        grossProfitCny: 0,
        grossMarginRate: null,
      })
      expect(all.entities.c).toMatchObject({
        entity: 'c',
        label: 'C 组',
        units: 10,
        salesUsd: 100,
        missingCostSkuCount: 0,
        grossProfitCny: 336,
      })
      expect(all.entities.jimei).toMatchObject({
        entity: 'jimei',
        label: '集美',
        units: 7,
        salesUsd: 70,
        jitUnits: 2,
        missingCostSkuCount: 0,
        grossProfitCny: 295.2,
      })
      expect(all.totals).toMatchObject({
        units: 26,
        salesUsd: 267.97,
        grossProfitCny: 748.33,
        costCoveredSalesUsd: 199.97,
        missingCostSkuCount: 2,
        missingCostUnits: 6,
        missingCostSalesUsd: 68,
      })

      // Option A strict null check for A & B missing-cost SKU rows
      const aMissing = all.skuRows.find((row) => row.sku === 'HUA.MISSING-JIT-002')
      expect(aMissing).toMatchObject({
        entity: 'a',
        costMissing: true,
        purchaseUnitCny: null,
        freightUnitCny: null,
        purchaseCostCny: null,
        firstLegFreightCny: null,
        grossProfitCny: null,
        unitProfitCny: null,
        grossMarginRate: null,
      })
      const bMissing = all.skuRows.find((row) => row.sku === 'HUB.BAG-001')
      expect(bMissing).toMatchObject({
        entity: 'b',
        costMissing: true,
        grossProfitCny: null,
        unitProfitCny: null,
        grossMarginRate: null,
      })

      // Fixed-point precision check on fractional $9.99 * 3 A-group row
      const aCosted = all.skuRows.find((row) => row.sku === 'HUA.BOX-001')
      expect(aCosted).toMatchObject({
        entity: 'a',
        costMissing: false,
        grossProfitCny: 117.13,
      })

      // Daily trend & monthly review carry all 4 peer teams
      expect(all.dailyTrend).toEqual([
        expect.objectContaining({
          date: '2026-12-04',
          aUnits: 5,
          aSalesUsd: 49.97,
          aProfitCny: 117.13,
          bUnits: 4,
          bSalesUsd: 48,
          bProfitCny: 0,
          cUnits: 10,
          cSalesUsd: 100,
          cProfitCny: 336,
          jimeiUnits: 7,
          jimeiSalesUsd: 70,
          jimeiProfitCny: 295.2,
          totalUnits: 26,
          totalSalesUsd: 267.97,
          totalProfitCny: 748.33,
        }),
      ])
      expect(all.monthlyReview).toEqual([
        expect.objectContaining({
          month: '2026-12',
          aUnits: 5,
          aSalesUsd: 49.97,
          bUnits: 4,
          bSalesUsd: 48,
          cUnits: 10,
          cSalesUsd: 100,
          jimeiUnits: 7,
          jimeiSalesUsd: 70,
          totalUnits: 26,
          totalSalesUsd: 267.97,
        }),
      ])

      // 2. entity='c_jimei' -> only C + Jimei included
      const cJimei = await run('c_jimei')
      expect(cJimei.totals).toMatchObject({ units: 17, salesUsd: 170, grossProfitCny: 631.2 })
      expect(cJimei.entities.a.units).toBe(0)
      expect(cJimei.entities.b.units).toBe(0)
      expect(cJimei.entities.c.units).toBe(10)
      expect(cJimei.entities.jimei.units).toBe(7)
      expect(new Set(cJimei.skuRows.map((row) => row.entity))).toEqual(new Set(['c', 'jimei']))

      // 3. Single-entity filters ('a' / 'b' / 'c' / 'jimei')
      for (const [filter, expectedUnits, expectedSales, expectedProfit] of [
        ['a', 5, 49.97, 117.13],
        ['b', 4, 48, 0],
        ['c', 10, 100, 336],
        ['jimei', 7, 70, 295.2],
      ] as const) {
        const single = await run(filter)
        expect(single.totals).toMatchObject({
          units: expectedUnits,
          salesUsd: expectedSales,
          grossProfitCny: expectedProfit,
        })
        expect(single.skuRows.every((row) => row.entity === filter)).toBe(true)
        for (const other of (['a', 'b', 'c', 'jimei'] as const).filter((k) => k !== filter)) {
          expect(single.entities[other].units).toBe(0)
        }
      }

      // 4. Route query parsing accepts all 6 entity values (including preview mode)
      const router = new Hono<AppEnv>()
        .use('*', async (c, next) => {
          c.set('actor', {
            id: 'admin',
            email: 'admin@test',
            username: 'admin',
            role: 'admin',
            local: false,
            position: null,
          })
          await next()
        })
        .route('/', storeSalesRoutes)
      const previewRes = await router.request(
        '/performance/workbench?view=preview&entity=c_jimei',
        {},
        env,
      )
      expect(previewRes.status).toBe(200)
      const previewBody = (await previewRes.json()) as PerformanceWorkbenchResponse
      expect(previewBody.filters.entity).toBe('c_jimei')
      expect(previewBody.entities.a.units).toBe(0)
      expect(previewBody.entities.b.units).toBe(0)
      expect(previewBody.entities.c.units).toBeGreaterThan(0)
      expect(previewBody.entities.jimei.units).toBeGreaterThan(0)
    } finally {
      db.close()
    }
  })

  it('aggregates 4 independent teams for daily sales while keeping C + Jimei merged in cTeamSalesMessages', async () => {
    // 1. Direct unit/aggregation check with 4 peer groups + J1T fallback
    const owners: Record<string, string> = {
      'HUA-ITEM-01': 'op-a',
      'HUA-ITEM-JIT-02': 'op-a',
      'HUB-ITEM-01': 'op-b',
      'HUC.TCGJ-JIT-001': 'op-c',
      'JM-DIRECT-001': 'op-jm', // No J1T, no HUJM -> enters jimei strictly via jimei account membership
    }
    const report = aggregateDailySales(
      '2026-12-04',
      [
        {
          id: 'order-4teams',
          items: [
            { id: '1', sku: 'HUA-ITEM-01', units: 2 },
            { id: '2', sku: 'HUA-ITEM-JIT-02', units: 1 },
            { id: '3', sku: 'HUB-ITEM-01', units: 4 },
            { id: '4', sku: 'HUC.TCGJ-JIT-001', units: 6 },
            { id: '5', sku: 'JM-DIRECT-001', units: 3 },
            { id: '6', sku: 'HUJM.PD020-Black-J1T-001', units: 2 }, // Legacy J1T fallback without owner
            { id: '7', sku: 'HUJM.OVERRIDE-J1T-009', units: 1 }, // Explicitly overridden to B
          ],
        },
      ],
      (sku) => owners[sku] ?? null,
      { a: ['op-a'], b: ['op-b'], c: ['op-c'], jimei: ['op-jm'] },
      undefined,
      true,
      [{ prefix: 'HUJM.OVERRIDE', team: 'b' }],
    )

    expect(report).toMatchObject({
      haul: { units: 19 },
      jit: { units: 10 }, // HUA JIT(1) + HUC JIT(6) + HUJM J1T(2) + OVERRIDE J1T(1)
      a: { units: 3 },
      b: { units: 5 }, // HUB(4) + overridden HUJM(1)
      c: { units: 6 },
      jimei: { units: 5 }, // JM-DIRECT(3) + HUJM J1T(2)
      teamJit: {
        a: { units: 1 },
        b: { units: 1 },
        c: { units: 6 },
        jimei: { units: 2 }, // Only J1T item is JIT; JM-DIRECT-001 is non-JIT
      },
      unassignedUnits: 0,
    })
    expect(report.cSkuUnits).toEqual([['HUC.TCGJ-JIT-001', 6]])
    expect(report.jimeiSkuUnits).toEqual([
      ['JM-DIRECT-001', 3],
      ['HUJM.PD020-Black-J1T-001', 2],
    ])
    expect(report.abSkuUnits?.some(([sku]) => sku === 'JM-DIRECT-001')).toBe(false)

    // dailySalesText renders all 4 peer teams clearly
    const dailyText = dailySalesText(report)
    expect(dailyText).toContain('A 组｜3 件')
    expect(dailyText).toContain('B 组｜5 件')
    expect(dailyText).toContain('C 组｜6 件')
    expect(dailyText).toContain('集美｜5 件（26.3%）｜含 JIT 2 件（组内 40.0%，占总 JIT 20.0%）')

    // cTeamSalesMessages merges C group (6) + Jimei (5) = 11 into ONE specialty report
    const cSpecialty = cTeamSalesMessages(
      {
        ...report,
        window: dailySalesWindow(report.date),
        productNamesBySku: { 'JM-DIRECT-001': '定制托特包' },
        productOperatorsBySku: { 'JM-DIRECT-001': '小美' },
      },
      false,
      [{ prefix: 'HUC.TCGJ', owner: '凯歌' }],
    )
    expect(cSpecialty).toHaveLength(1)
    expect(cSpecialty?.[0]).toContain('【C组集美专项｜美国站 Haul U2】')
    expect(cSpecialty?.[0]).toContain('累计销量：11 件')
    expect(cSpecialty?.[0]).toContain('凯歌｜6 件｜54.55%')
    expect(cSpecialty?.[0]).toContain('小美｜3 件｜27.27%')
    expect(cSpecialty?.[0]).toContain('集美待分配运营｜2 件｜18.18%')
    expect(cSpecialty?.[0]).toContain('圆形陶瓷挂件｜6 件｜54.55%')
    expect(cSpecialty?.[0]).toContain('集美·定制托特包｜3 件｜27.27%')
    expect(cSpecialty?.[0]).toContain('集美·皮带｜2 件｜18.18%')

    // 2. End-to-end dailySalesWorkflow credits jimei account operator automatically without product row
    const { db, env } = investigationFixture()
    const api = vi
      .spyOn(AmazonUS.prototype, 'haulSalesPage')
      .mockRejectedValue(new Error('must read from cached order lines'))
    try {
      db.exec(`
        INSERT INTO title_audit_store VALUES(1,'SELLERA',0);
        INSERT INTO accounts(id,username,role,salt,password_hash) VALUES
          ('op-jm','小美','operator','','');
        INSERT INTO daily_sales_team_members(team,account_id) VALUES('jimei','op-jm');
        INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES
          ('SELLERA','ATVPDKIKX0DER','HUC.','c');
        INSERT INTO weekly_feedback_owners(seller,marketplace,sku,account_id,source,updated_by,updated_at) VALUES
          ('SELLERA','ATVPDKIKX0DER','JM-DIRECT-001','op-jm','manual','admin','now');
      `)
      const { identity } = await sourceConnection(env)
      db.prepare('INSERT INTO performance_sync_state VALUES(?,?,?,?,?)').run(
        identity.seller,
        identity.revision,
        '2026-12-03T08:00:00.000Z',
        '2026-12-05T09:00:00.000Z',
        'now',
      )
      const insertLine = db.prepare(`INSERT INTO performance_order_lines
        (seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,raw_json,observed_at)
        VALUES(?,?,'order-wf',?,?,?,?,?,?,0,'{}','now')`)
      insertLine.run(
        identity.seller,
        identity.revision,
        'i1',
        '2026-12-04T18:00:00.000Z',
        '2026-12-04T18:00:00.000Z',
        'HUC.TCGJ-JIT-001',
        'C Pendant',
        4,
      )
      insertLine.run(
        identity.seller,
        identity.revision,
        'i2',
        '2026-12-04T19:00:00.000Z',
        '2026-12-04T19:00:00.000Z',
        'JM-DIRECT-001',
        'Jimei Direct',
        3,
      )
      insertLine.run(
        identity.seller,
        identity.revision,
        'i3',
        '2026-12-04T20:00:00.000Z',
        '2026-12-04T20:00:00.000Z',
        'HUJM.PD020-Black-J1T-001',
        'Jimei Legacy',
        2,
      )
      const step = {
        do: async (_name: string, ...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
      } as unknown as WorkflowStep
      const wfReport = await dailySalesWorkflow(env, step, 'wf-4teams', '2026-12-04', false)
      expect(wfReport.c?.units).toBe(4)
      expect(wfReport.jimei.units).toBe(5)
      expect(wfReport.productOperatorsBySku?.['JM-DIRECT-001']).toBe('小美')
      const wfMessage = cTeamSalesMessages(wfReport, false, [{ prefix: 'HUC.TCGJ', owner: '凯歌' }])?.[0]
      expect(wfMessage).toContain('【C组集美专项｜美国站 Haul U2】')
      expect(wfMessage).toContain('累计销量：9 件')
      expect(wfMessage).toContain('凯歌｜4 件｜44.44%')
      expect(wfMessage).toContain('小美｜3 件｜33.33%')
      expect(wfMessage).toContain('集美待分配运营｜2 件｜22.22%')
    } finally {
      api.mockRestore()
      db.close()
    }
  })

  it('isolates team=jimei SKUs from C-group sorting packs and C-group fulfillment rule writes', async () => {
    // 1. Direct isCGroupProduct checks
    expect(isCGroupProduct('JM-DIRECT-001', '', 'jimei')).toBe(false)
    expect(isCGroupProduct('HUC.JIMEI-001', 'HUC-GL', 'jimei')).toBe(false)
    expect(isCGroupProduct('HUJM.PD020', '', undefined)).toBe(false)
    expect(isCGroupProduct('H4JM.PD020', '', undefined)).toBe(false)
    expect(isCGroupProduct('HUC.TX-BLACK', 'HUC-SS', 'c')).toBe(true)

    // 2. buildFulfillmentRows excludes all Jimei SKUs (explicit jimei prefix, HUJM, H4JM) from C-group pack
    const orders: OrderRow[] = [
      ['C Shirt', 'HUC.TX-BLACK-L-001', 'FN-C', 'TR-C-ONLY', 2],
      ['Legacy Jimei', 'HUJM.PD020-J1T-001', 'FN-JM1', 'TR-JM-1', 3],
      ['U4 Jimei', 'H4JM.PD020-J1T-001', 'FN-JM2', 'TR-JM-2', 1],
      ['Explicit Jimei under HUC', 'HUC.JIMEI-BAG-001', 'FN-JM3', 'TR-JM-3', 2],
      ['Explicit Jimei mixed with C', 'JM-DIRECT-001', 'FN-JM4', 'TR-MIXED', 1],
      ['C item in mixed transfer', 'HUC.TX-BLACK-M-002', 'FN-C2', 'TR-MIXED', 1],
    ]
    const attributes: AttributeRow[] = [
      [
        'HUC-SS',
        '家宇',
        'HUC.TX-BLACK',
        'HUC.TX-BLACK-L-001',
        'C组黑T恤',
        null,
        '纯棉',
        15,
        null,
        null,
        null,
      ],
      [
        'HUC-GL',
        '小美',
        'HUC.JIMEI-BAG',
        'HUC.JIMEI-BAG-001',
        '集美专款包',
        null,
        '帆布',
        12,
        null,
        null,
        null,
      ],
    ]
    const teams = [
      { prefix: 'HUC.JIMEI-BAG', team: 'jimei' as const },
      { prefix: 'JM-DIRECT', team: 'jimei' as const },
      { prefix: 'HUC.', team: 'c' as const },
    ]
    const rules = [
      {
        code: 'HUC.TX-BLACK',
        factory: '石狮工厂' as const,
        craft: '烫画' as const,
        pod: false,
        excluded: false,
      },
    ]

    const fulfillmentRows = buildFulfillmentRows(orders, orders, attributes, teams, rules)
    expect(fulfillmentRows.map((row) => row.sku)).toEqual(['HUC.TX-BLACK-L-001', 'HUC.TX-BLACK-M-002'])
    // Mixed C + Jimei transfer must be flagged as 混组订单 since Jimei is not C-group
    expect(fulfillmentRows.find((row) => row.transferId === 'TR-MIXED')?.pending).toContain('混组订单')
    expect(fulfillmentRows.find((row) => row.transferId === 'TR-C-ONLY')?.pending).toEqual([])

    // 3. OrderSorting.saveItem rejects creating C-group fulfillment rules for jimei SKUs
    const { db, env } = investigationFixture()
    try {
      const now = Date.now()
      db.exec(`
        INSERT INTO title_audit_store(singleton,seller) VALUES(1,'SELLERA');
        INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES
          ('SELLERA','ATVPDKIKX0DER','HUC.JIMEI-BAG','jimei');
      `)
      await env.DB.prepare(
        "INSERT INTO order_sorting_assets VALUES('a','attrs.xlsx','attributes','h1','h1',?),('t','tpl.xlsx','template','h2','h2',?)",
      )
        .bind(now, now)
        .run()
      await env.DB.prepare('INSERT INTO order_sorting_config VALUES(1,1,?,?,?,?)')
        .bind(
          JSON.stringify([
            [
              'HUC-GL',
              '小美',
              'HUC.JIMEI-BAG',
              'HUC.JIMEI-BAG-001',
              '集美专款包',
              null,
              '帆布',
              12,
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

      const sorting = new OrderSorting(env)
      const row: AttributeRow = [
        'HUC-GL',
        '小美',
        'HUC.JIMEI-BAG',
        'HUC.JIMEI-BAG-001',
        '集美专款包',
        null,
        '帆布',
        12,
        null,
        null,
        null,
      ]
      // Reject when salesPrefix explicitly sets team='jimei'
      await expect(
        sorting.saveItem(
          'admin',
          {
            revision: 1,
            index: 0,
            row,
            salesPrefix: { prefix: 'HUC.JIMEI-BAG', team: 'jimei', previousTeam: 'jimei' },
            fulfillmentRule: {
              code: 'HUC.JIMEI-BAG',
              factory: '高璐工厂',
              craft: '烫画',
              pod: false,
              excluded: false,
            },
          },
          'admin@example.com',
        ),
      ).rejects.toThrow('C 组产品')

      // Also reject when salesPrefix is omitted because sku_team_prefixes already marks it team='jimei'
      await expect(
        sorting.saveItem(
          'admin',
          {
            revision: 1,
            index: 0,
            row,
            fulfillmentRule: {
              code: 'HUC.JIMEI-BAG',
              factory: '高璐工厂',
              craft: '烫画',
              pod: false,
              excluded: false,
            },
          },
          'admin@example.com',
        ),
      ).rejects.toThrow('C 组产品')
    } finally {
      db.close()
    }
  })
})
