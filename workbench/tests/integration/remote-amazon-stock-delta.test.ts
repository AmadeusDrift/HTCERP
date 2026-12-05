import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { remoteU4Revision } from '../../packages/remote-amazon/performance'
import { remoteAmazonDevice } from '../../packages/remote-amazon/routes'
import {
  remoteStockDeltaPrefix,
  remoteStockDeltaWorkflow,
} from '../../packages/remote-amazon/stock-delta'
import { investigationFixture } from './assistant-run-fixture'

it('advances only the U4 stock cursor after complete, scoped pages returned by its collector', async () => {
  const { db, env } = investigationFixture()
  const seller = 'REMOTESELLER'
  const token = 'c'.repeat(64)
  const hash = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
  ).toString('hex')
  const workflow = (offset = 0) => remoteStockDeltaPrefix + (Math.floor(Date.now() / 300000) + offset)
  const end = Number(workflow().slice(remoteStockDeltaPrefix.length)) * 300000 - 180000
  const baseline = end - 600000
  const noNetwork = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('U4 must go through Windows'))
  const request = (path: string, body: unknown) =>
    remoteAmazonDevice.request(
      'https://erp.test' + path,
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      env as unknown as Parameters<typeof remoteAmazonDevice.request>[2],
    )
  const observation = (sellerSku: string, quantity: number, time: number, store = 'Low-Cost Store') => ({
    sellerSku,
    condition: 'NewItem',
    stores: [store],
    lastUpdatedTime: new Date(time).toISOString(),
    inventoryDetails: { fulfillableQuantity: quantity },
  })
  const readCursor = () =>
    db
      .prepare(`SELECT watermark,page_count,page_token,tracked_rows FROM inventory_delta_cursors
    WHERE seller=? AND revision=?`)
      .get(seller, remoteU4Revision)
  const pages: Array<string | null> = []
  let invalidPage = false
  try {
    db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',1);
      INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture');
      INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
      VALUES('fixture',6535,'REMOTESELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1);
      UPDATE inventory_delta_settings SET enabled=1 WHERE singleton=1;`)
    db.prepare(`INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
      VALUES('u4-device',?,?,'ATVPDKIKX0DER','Win10',?,4)`).run(hash, seller, Date.now())
    db.prepare(`INSERT INTO inventory_source_runs(id,seller,started_at,activated_at,order_from,order_through,state,
      connection_revision,inventory_source_at) VALUES('u4-baseline',?,?,?,?,?,'COMPLETE',?,?)`).run(
      seller,
      baseline,
      0,
      baseline,
      baseline,
      remoteU4Revision,
      new Date(baseline).toISOString(),
    )
    db.prepare('INSERT INTO inventory_source_current VALUES(?,?,?)').run(seller, 'u4-baseline', baseline)
    db.prepare(`INSERT INTO inventory_delta_cursors(seller,revision,lane,watermark,lease_id,lease_until)
      VALUES('SELLERA','u2','stock',?,'',0)`).run(baseline)
    const step = {
      do: async (_name: string, ...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
      sleep: async () => {
        const { job } = await (await request('/reads/work', {})).json<{
          job: { id: string; url: string; kind: string; method: string }
        }>()
        expect(job).toMatchObject({ kind: 'inventory-delta', method: 'GET' })
        const url = new URL(job.url)
        expect(url.pathname).toBe('/fba/inventory/v1/summaries')
        expect(url.searchParams.get('startDateTime')).toBe(
          new Date((invalidPage ? end : baseline) - 300000).toISOString(),
        )
        const token = url.searchParams.get('nextToken')
        pages.push(token)
        if (token)
          expect(readCursor()).toMatchObject({
            watermark: invalidPage ? end : baseline,
            page_count: 1,
            page_token: 'page-two',
          })
        const rows = token
          ? [observation('U4-JIT', 7, end - 1000)]
          : [
              observation('U4-JIT', 4, end - 2000),
              observation('U4-JIT-MAIN', 3, end - 1000, 'Amazon.com'),
              observation('U4-JIT-FUTURE', 1, end + 600000),
              observation('U4-JIT-DUP', 2, end - 1000),
              observation('U4-JIT-DUP', 9, end - 1000),
            ]
        const response =
          !invalidPage || !token
            ? {
                status: 200,
                body: {
                  payload: { inventorySummaries: rows },
                  ...(token ? {} : { pagination: { nextToken: 'page-two' } }),
                },
              }
            : { status: 400, body: { errors: [{ code: 'InvalidInput' }] } }
        const result = await request('/reads/' + job.id + '/result', response)
        expect(await result.json()).toMatchObject({
          status: response.status === 400 ? 'failed' : 'ready',
        })
      },
    } as unknown as WorkflowStep
    await expect(remoteStockDeltaWorkflow(env, workflow(), step)).resolves.toEqual({
      lane: 'stock',
      matches: 2,
      queued: 0,
    })
    expect(pages).toEqual([null, 'page-two'])
    expect(readCursor()).toMatchObject({
      watermark: end,
      page_count: 0,
      page_token: null,
      tracked_rows: 2,
    })
    expect(
      db.prepare('SELECT seller,sku,sellable,source_at FROM remote_amazon_stock_observations').all(),
    ).toEqual([{ seller, sku: 'U4-JIT', sellable: 7, source_at: end - 1000 }])
    invalidPage = true
    await expect(remoteStockDeltaWorkflow(env, workflow(1), step)).rejects.toThrow(
      'SOURCE_DELTA_PAGINATION_RESTART',
    )
    expect(readCursor()).toMatchObject({ watermark: end, page_count: 0, page_token: null })
    expect(
      db.prepare("SELECT watermark FROM inventory_delta_cursors WHERE seller='SELLERA'").get(),
    ).toEqual({ watermark: baseline })
    expect(noNetwork).not.toHaveBeenCalled()
  } finally {
    noNetwork.mockRestore()
    db.close()
  }
})
