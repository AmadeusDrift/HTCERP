import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { AmazonUS } from '../../packages/amazon/adapter'
import type { OpsBindings } from '../../packages/operations/model'
import { remoteAmazonDevice } from '../../packages/remote-amazon/routes'
import { auditWorkflow, launchAudit, remoteTitleAuditPrefix } from '../../packages/title-audit/jobs'
import { titleAudit } from '../../packages/title-audit/routes'
import { investigationFixture } from './assistant-run-fixture'

it('runs the existing Haul title checks on data returned through the U4 Windows queue', async () => {
  const { db, env } = investigationFixture()
  const bindings = { ...env, RUNNER: { create: vi.fn(async () => {}) } } as unknown as OpsBindings
  const noOutbound = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Workers cannot request Amazon in the U4 test'))
  const token = 'a'.repeat(64)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const tokenHash = Buffer.from(digest).toString('hex')
  const request = (path: string, input: unknown) =>
    remoteAmazonDevice.request(
      'https://erp.test' + path,
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      },
      env as unknown as Parameters<typeof remoteAmazonDevice.request>[2],
    )
  try {
    db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',1);
      INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture');
      INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
      VALUES('fixture',6535,'REMOTESELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1);`)
    db.prepare(`INSERT INTO remote_amazon_devices(id,token_hash,seller,marketplace,name,last_seen,protocol_version)
      VALUES('u4-device',?,'REMOTESELLER','ATVPDKIKX0DER','Win10',?,3)`).run(tokenHash, Date.now())
    await launchAudit(bindings, 'REMOTESELLER', Date.now(), remoteTitleAuditPrefix)
    const runId = String(
      db.prepare("SELECT id FROM title_audit_runs WHERE seller='REMOTESELLER'").get()?.id,
    )
    const step = {
      do: async (_name: string, ...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
      sleep: async () => {
        const device = await request('/reads/work', {})
        const { job } = await device.json<{ job: { id: string; kind: string; url: string } }>()
        const url = new URL(job.url)
        expect(job.kind).toBe('listings')
        expect(url.pathname).toBe('/listings/2021-08-01/items/REMOTESELLER')
        expect(url.searchParams.get('includedData')).toBe('summaries,issues,attributes,offers')
        const receipt = await request('/reads/' + job.id + '/result', {
          status: 200,
          body: {
            numberOfResults: 1,
            items: [
              {
                sku: 'U4-JIT',
                attributes: { is_value_stores_item: [{ value: true }] },
                summaries: [
                  { marketplaceId: 'ATVPDKIKX0DER', itemName: 'Spiderman Poster', status: ['BUYABLE'] },
                ],
              },
            ],
          },
        })
        expect(await receipt.json()).toMatchObject({ status: 'ready' })
      },
    } as unknown as WorkflowStep
    await auditWorkflow(bindings, runId, step)
    expect(db.prepare('SELECT status FROM title_audit_runs WHERE id=?').get(runId)).toMatchObject({
      status: 'done',
    })
    expect(db.prepare('SELECT sku,verdict FROM title_audit_rows WHERE run=?').all(runId)).toEqual([
      { sku: 'U4-JIT', verdict: '重点提醒' },
    ])
    expect(
      await (await titleAudit.request('/results?shop=U4&scope=haul', {}, bindings)).json(),
    ).toMatchObject({ total: 1, rows: [{ sku: 'U4-JIT' }] })
    expect(await (await titleAudit.request('/results?scope=haul', {}, bindings)).json()).toMatchObject({
      total: 0,
      rows: [],
    })
    expect(noOutbound).not.toHaveBeenCalled()
  } finally {
    noOutbound.mockRestore()
    db.close()
  }
})
it('publishes honest split-scan coverage and recovers a short final page without duplicating SKUs', async () => {
  const { db, env } = investigationFixture()
  const day = 86400000
  const insertRun = db.prepare(
    "INSERT INTO title_audit_runs(id,seller,started,status,version) VALUES(?,'SELLERA',?,'running','test')",
  )
  db.exec("INSERT INTO title_audit_store VALUES(1,'SELLERA',1)")
  insertRun.run('r', new Date(Date.now() - 2 * day).toISOString())
  const step = {
    do: async (_key: string, ...args: unknown[]) => await (args.at(-1) as () => Promise<unknown>)(),
  } as unknown as WorkflowStep
  const us = 'ATVPDKIKX0DER'
  const api = vi.spyOn(AmazonUS.prototype, 'auditListings')
  try {
    api
      .mockResolvedValueOnce({ numberOfResults: 1001, items: [] })
      .mockResolvedValueOnce({
        numberOfResults: 2,
        pagination: { nextToken: 'next' },
        items: [
          {
            sku: 'KU',
            summaries: [
              { asin: 'B000000001', marketplaceId: us, itemName: 'Kuromi Mug', status: ['BUYABLE'] },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        numberOfResults: 2,
        items: [
          {
            sku: 'SM',
            summaries: [{ marketplaceId: us, itemName: 'Spiderman Poster' }],
            issues: [
              {
                code: 'X',
                message: 'Amazon notice',
                enforcements: { actions: [{ action: 'CATALOG_ITEM_REMOVED' }] },
              },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({ numberOfResults: 0, items: [] })
    await auditWorkflow(env as unknown as OpsBindings, 'r', step)
    expect(db.prepare('select status from title_audit_runs').get()?.status).toBe('partial')
    const res = await titleAudit.request(
      '/results?' +
        new URLSearchParams({ state: '官方已限制销售', family: 'Marvel', term: 'Spider-Man', q: 'SM' }),
      {},
      env,
    )
    expect(await res.json()).toMatchObject({
      total: 1,
      rows: [{ sku: 'SM', verdict: '重点提醒', disposition: '官方已限制销售' }],
    })
    insertRun.run('r2', new Date(Date.now() - day).toISOString())
    api
      .mockResolvedValueOnce({ numberOfResults: 2, items: [{ sku: 'A' }] })
      .mockResolvedValueOnce({ numberOfResults: 1, items: [{ sku: 'A' }] })
      .mockResolvedValueOnce({ numberOfResults: 1, items: [{ sku: 'B' }] })
    await auditWorkflow(env as unknown as OpsBindings, 'r2', step)
    const latest = await titleAudit.request('/results', {}, env)
    expect(await latest.json()).toMatchObject({
      last: { status: 'done' },
      complete: { id: 'r2' },
      total: 2,
    })
  } finally {
    api.mockRestore()
    db.close()
  }
})

it('audits only confirmed new US Haul listings and continues from the completed batch', async () => {
  const { db, env } = investigationFixture()
  const bindings = { ...env, RUNNER: { create: vi.fn(async () => {}) } } as unknown as OpsBindings
  const step = {
    do: async (_name: string, ...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
  } as unknown as WorkflowStep
  const marketplaceId = 'ATVPDKIKX0DER'
  const scheduled = Date.parse('2026-11-12T13:30:00Z')
  const cutoff = scheduled - 120000
  const halfHour = 1800000
  db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',1);
    INSERT INTO title_audit_runs(id,seller,started,status,version)
    VALUES('full','SELLERA','2026-11-12T12:00:00Z','running','test');`)
  const api = vi
    .spyOn(AmazonUS.prototype, 'auditListings')
    .mockResolvedValueOnce({
      numberOfResults: 5,
      pagination: { nextToken: 'next' },
      items: [
        {
          sku: 'haul-attribute',
          attributes: { is_value_stores_item: [{ marketplace_id: marketplaceId, value: true }] },
          summaries: [{ marketplaceId, itemName: 'Spiderman Poster' }],
        },
        {
          sku: 'ordinary',
          summaries: [{ marketplaceId, itemName: 'Spiderman Poster' }],
        },
        {
          sku: 'haul-descriptor',
          attributes: { is_value_stores_item: [{ marketplace_id: marketplaceId, value: true }] },
          summaries: [{ marketplaceId, itemName: 'Rock Star Crew Neck T-Shirt' }],
        },
        {
          sku: 'haul-ambiguous',
          offers: [{ marketplaceId, audience: { value: 'BZR' } }],
          summaries: [{ marketplaceId, itemName: 'Dark Knight Dog Tag Key Ring' }],
        },
      ],
    })
    .mockResolvedValueOnce({
      numberOfResults: 5,
      items: [{ sku: 'haul-offer', offers: [{ marketplaceId, audience: { value: 'BZR' } }] }],
    })
  try {
    await launchAudit(bindings, 'SELLERA', scheduled)
    const run = db.prepare("SELECT id FROM title_audit_runs WHERE scope='haul'").get()!
    await auditWorkflow(bindings, String(run.id), step)
    expect(api.mock.calls).toEqual([
      ['SELLERA', cutoff - halfHour + 1, cutoff, undefined, true],
      ['SELLERA', cutoff - halfHour + 1, cutoff, 'next', true],
    ])
    const result = await titleAudit.request('/results?scope=haul', {}, bindings)
    expect(await result.json()).toMatchObject({
      total: 4,
      complete: { id: run.id, status: 'done', window_end_ms: cutoff },
      runs: [{ id: run.id }],
      rows: [
        { sku: 'haul-ambiguous', verdict: '重点提醒' },
        { sku: 'haul-attribute', verdict: '重点提醒' },
        { sku: 'haul-descriptor', verdict: '低优先级' },
        { sku: 'haul-offer' },
      ],
    })
    const priority = await titleAudit.request(
      '/results?scope=haul&result=' + encodeURIComponent('风险'),
      {},
      bindings,
    )
    expect(await priority.json()).toMatchObject({
      total: 2,
      rows: [{ sku: 'haul-ambiguous' }, { sku: 'haul-attribute' }],
    })
    const full = await titleAudit.request('/results', {}, bindings)
    expect(await full.json()).toMatchObject({ last: { id: 'full', status: 'running' }, total: 0 })

    await launchAudit(bindings, 'SELLERA', scheduled + halfHour)
    expect(
      db
        .prepare(
          "SELECT window_start_ms,window_end_ms FROM title_audit_runs WHERE scope='haul' AND status='running'",
        )
        .get(),
    ).toEqual({ window_start_ms: cutoff + 1, window_end_ms: cutoff + halfHour })
    expect(db.prepare('SELECT count(*) AS n FROM notification_deliveries').get()?.n).toBe(0)
  } finally {
    api.mockRestore()
    db.close()
  }
})
