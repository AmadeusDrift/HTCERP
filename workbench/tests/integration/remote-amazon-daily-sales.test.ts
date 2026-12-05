import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import type { OpsBindings } from '../../packages/operations/model'
import {
  remoteDailySalesPrefix,
  remoteDailySalesReport,
  remoteDailySalesWorkflow,
  scheduleRemoteDailySales,
} from '../../packages/remote-amazon/daily-sales'
import { remoteU4Revision } from '../../packages/remote-amazon/performance'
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
