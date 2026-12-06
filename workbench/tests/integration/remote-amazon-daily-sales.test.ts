import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import type { OpsBindings } from '../../packages/operations/model'
import { resolveProductCatalogInfo } from '../../packages/product-data/records'
import {
  remoteDailySalesPrefix,
  remoteDailySalesReport,
  remoteDailySalesWorkflow,
  scheduleRemoteDailySales,
} from '../../packages/remote-amazon/daily-sales'
import { remoteU4Revision } from '../../packages/remote-amazon/performance'
import { salesSkuOwners } from '../../packages/store-sales/assignments'
import { investigationFixture } from './assistant-run-fixture'

it('archives a complete Pacific business day using only U4 order facts', async () => {
  const { db, env } = investigationFixture()
  const day = '2026-12-03'
  const start = '2026-12-03T08:00:00.000Z'
  const end = '2026-12-04T08:00:00.000Z'
  const now = Date.parse(end) + 1800000
  const id = remoteDailySalesPrefix + day + '-' + Math.floor(now / 10800000)
  const archive = new Map<string, string>()
  const create = vi.fn()
  const scopedEnv = {
    ...env,
    RUNNER: { create },
    ARCHIVE: {
      put: async (key: string, data: string) => {
        archive.set(key, data)
      },
      get: async (key: string) =>
        archive.has(key) ? { json: async () => JSON.parse(archive.get(key)!) } : null,
      head: async (key: string) => (archive.has(key) ? { uploaded: new Date(now) } : null),
    },
  } as unknown as OpsBindings
  const step = {
    do: async (_name: string, run: () => Promise<unknown>) => run(),
  } as unknown as WorkflowStep
  try {
    db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',1);
      INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture');
      INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
      VALUES('fixture',6535,'REMOTESELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1);
      INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
      VALUES('u4-device','device-hash','REMOTESELLER','ATVPDKIKX0DER','Win10',1,4);`)
    db.prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,status,created_at,window_start,window_end,order_basis,performance_sync)
      VALUES('uhauls','u4-device','orders','pending',1,?,?,'created',1)`).run(start, end)
    const order =
      db.prepare(`INSERT INTO performance_order_lines(seller,connection_revision,order_id,item_id,purchased_at,
      updated_at,sku,title,quantity,cancelled,raw_json,observed_at) VALUES(?,?,'purchase','line',?,?,'SHARED-J1T','Fixture',?,0,'{}',?)`)
    order.run('REMOTESELLER', remoteU4Revision, start, start, 3, start)
    order.run('SELLERA', 'u2', start, start, 12, start)
    order.run('REMOTESELLER', 'historical-revision', start, start, 10, start)
    await scheduleRemoteDailySales(scopedEnv, now)
    expect(create).not.toHaveBeenCalled()
    expect(await remoteDailySalesWorkflow(scopedEnv, step, id)).toBeNull()
    db.exec("UPDATE remote_amazon_jobs SET status='ready' WHERE id='uhauls'")
    await scheduleRemoteDailySales(scopedEnv, now)
    expect(create).toHaveBeenCalledWith({ id, params: { runId: id } })
    expect(await remoteDailySalesWorkflow(scopedEnv, step, id)).toEqual({ day, skuCount: 1 })
    expect(await remoteDailySalesReport(scopedEnv, day)).toMatchObject({
      seller: 'REMOTESELLER',
      date: day,
      window: { start, end },
      haul: { units: 3 },
      jit: { units: 3 },
      jimei: { units: 3, includedInJit: true },
      allSkuUnits: [['SHARED-J1T', 3]],
    })
    create.mockClear()
    await scheduleRemoteDailySales(scopedEnv, now)
    expect(create).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

it('inherits U2 operator and team prefix rules onto U4 H4 SKUs', async () => {
  const { db, env } = investigationFixture()
  const day = '2026-12-04'
  const start = '2026-12-04T08:00:00.000Z'
  const end = '2026-12-05T08:00:00.000Z'
  const now = Date.parse(end) + 1800000
  const id = remoteDailySalesPrefix + day + '-' + Math.floor(now / 10800000)
  const archive = new Map<string, string>()
  const scopedEnv = {
    ...env,
    ARCHIVE: {
      put: async (key: string, data: string) => {
        archive.set(key, data)
      },
      get: async (key: string) => {
        const value = archive.get(key)
        return value !== undefined ? { json: async () => JSON.parse(value) } : null
      },
      head: async (key: string) => (archive.has(key) ? { uploaded: new Date(now) } : null),
    },
  } as unknown as OpsBindings
  const step = {
    do: async (_name: string, run: () => Promise<unknown>) => run(),
  } as unknown as WorkflowStep

  try {
    db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',1);
      INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture');
      INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
      VALUES('fixture',6535,'REMOTESELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1);
      INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
      VALUES('u4-device','device-hash','REMOTESELLER','ATVPDKIKX0DER','Win10',1,4);
      INSERT INTO accounts(id,username,role,salt,password_hash) VALUES
        ('admin','admin','admin','',''),
        ('op-nick','nick','operator','',''),
        ('op-vita','vita','operator','',''),
        ('op-jack','jack','operator','',''),
        ('op-peter','peter','operator','','');
      INSERT INTO daily_sales_team_members(team,account_id) VALUES
        ('a','op-nick'),('a','op-vita'),('b','op-jack'),('c','op-peter');
      INSERT INTO weekly_feedback_owner_rules(seller,marketplace,match_type,pattern,account_id,priority,configured_by) VALUES
        ('SELLERA','ATVPDKIKX0DER','prefix','HUNI','op-nick',10,'admin'),
        ('SELLERA','ATVPDKIKX0DER','prefix','HUVT','op-vita',10,'admin'),
        ('SELLERA','ATVPDKIKX0DER','contains_suffix','.JA-','op-jack',10,'admin'),
        ('SELLERA','ATVPDKIKX0DER','prefix','HUC.','op-peter',10,'admin');
      INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES
        ('SELLERA','ATVPDKIKX0DER','HUC.','c');`)
    db.prepare(`INSERT INTO remote_amazon_jobs(id,device_id,kind,status,created_at,window_start,window_end,order_basis,performance_sync)
      VALUES('u4-rules-day','u4-device','orders','ready',1,?,?,'created',1)`).run(start, end)
    const insertLine = db.prepare(`INSERT INTO performance_order_lines(
      seller,connection_revision,order_id,item_id,purchased_at,updated_at,sku,title,quantity,cancelled,raw_json,observed_at)
      VALUES('REMOTESELLER',?,?,?, ?,?,?,?, ?,0,'{}',?)`)
    insertLine.run(remoteU4Revision, 'o1', 'l1', start, start, 'H4NILPH-2020-054', 'Nick Tin', 10, start)
    insertLine.run(remoteU4Revision, 'o2', 'l2', start, start, 'H4VT.YXYKL-01', 'Vita Acrylic', 4, start)
    insertLine.run(
      remoteU4Revision,
      'o3',
      'l3',
      start,
      start,
      'H4YKLYX1818.JA-100',
      'Jack Stand',
      7,
      start,
    )
    insertLine.run(remoteU4Revision, 'o4', 'l4', start, start, 'H4C.TX-001', 'C Tee', 2, start)

    // 1. Direct operator owner resolution on U4 SKUs
    const ownerOf = await salesSkuOwners(env.DB, 'REMOTESELLER', [
      'H4NILPH-2020-054',
      'H4VT.YXYKL-01',
      'H4YKLYX1818.JA-100',
      'H4C.TX-001',
    ])
    expect(ownerOf('H4NILPH-2020-054')).toBe('op-nick')
    expect(ownerOf('H4VT.YXYKL-01')).toBe('op-vita')
    expect(ownerOf('H4YKLYX1818.JA-100')).toBe('op-jack')
    expect(ownerOf('H4C.TX-001')).toBeNull() // C-team prefix belongs to team c, not single operator rule

    // 2. Daily sales aggregation assigns A/B/C teams accurately on U4
    expect(await remoteDailySalesWorkflow(scopedEnv, step, id)).toEqual({ day, skuCount: 4 })
    expect(await remoteDailySalesReport(scopedEnv, day)).toMatchObject({
      seller: 'REMOTESELLER',
      date: day,
      haul: { units: 23 },
      a: { units: 14 },
      b: { units: 7 },
      c: { units: 2 },
      unassignedUnits: 0,
    })

    // 3. Product catalog resolver assigns entity/team/operator for U4 H4 SKUs
    const resolved = await resolveProductCatalogInfo(env.DB, 'REMOTESELLER', [
      'H4NILPH-2020-054',
      'H4VT.YXYKL-01',
      'H4YKLYX1818.JA-100',
      'H4C.TX-001',
    ])
    expect(resolved.get('H4NILPH-2020-054')).toMatchObject({
      entity: 'a',
      team: 'a',
      operator: 'nick',
    })
    expect(resolved.get('H4VT.YXYKL-01')).toMatchObject({
      entity: 'a',
      team: 'a',
      operator: 'vita',
    })
    expect(resolved.get('H4YKLYX1818.JA-100')).toMatchObject({
      entity: 'b',
      team: 'b',
      operator: 'jack',
    })
    expect(resolved.get('H4C.TX-001')).toMatchObject({
      entity: 'c',
      team: 'c',
    })
  } finally {
    db.close()
  }
})
