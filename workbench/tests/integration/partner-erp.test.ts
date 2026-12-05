import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import app from '../../apps/api/src/index'
import { sourceConnection } from '../../packages/inventory-sync/source'
import { erpPermissions } from '../../packages/partner-api/permissions'
import { erpDatasets } from '../../packages/partner-api/routes'
import { PartnerStore } from '../../packages/partner-api/store'
import { investigationFixture } from './assistant-run-fixture'

it('registers each ERP dataset once and runs all projections against the migration schema', () => {
  const { db } = investigationFixture()
  try {
    const paths = erpDatasets.map((dataset) => dataset.path)
    expect(new Set(paths).size).toBe(paths.length)
    for (const dataset of erpDatasets) {
      expect(erpPermissions[dataset.permission].default).toBe(
        dataset.permission === 'erp.ownership_rules.read',
      )
      const bindings: Record<number, string> = {}
      if ('scope' in dataset) {
        bindings[1] = 'SELLERTEST'
        if (dataset.scope === 'seller-revision') bindings[2] = 'revision'
      }
      const query = db.prepare(dataset.sql + ' LIMIT 2 OFFSET 0')
      expect(() => (Object.keys(bindings).length ? query.all(bindings) : query.all())).not.toThrow()
    }
  } finally {
    db.close()
  }
})

it('defaults rule reads on separately, returns the effective operator, and honors revocation', async () => {
  const { db, env } = investigationFixture()
  const bindings = {
    ...env,
    SP_CLIENT_ID: 'app',
    SP_CLIENT_SECRET: 'secret',
    SP_REFRESH_TOKEN: 'refresh',
  }
  try {
    db.exec(`INSERT INTO title_audit_store(singleton,seller) VALUES('1','SELLERTEST');
      UPDATE accounts SET role='operator' WHERE id='alice';
      INSERT INTO weekly_feedback_owner_rules VALUES
        ('SELLERTEST','ATVPDKIKX0DER','prefix','SKU-',0,'bob','alice'),
        ('OTHERSELLER','ATVPDKIKX0DER','prefix','FOREIGN-',0,'bob','alice');
      INSERT INTO weekly_feedback_owners VALUES
        ('SELLERTEST','ATVPDKIKX0DER','SKU-01','alice','manual','bob','2026-11-17'),
        ('OTHERSELLER','ATVPDKIKX0DER','FOREIGN-01','bob','manual','bob','2026-11-17');
      INSERT INTO daily_sales_sku_teams VALUES ('SKU-01','a');`)
    const store = new PartnerStore(env.DB)
    const client = await store.create('rules test', 7, (await sourceConnection(bindings)).identity)
    const request = (path: string) =>
      app.request(
        'https://htcerp.app/api/partner/v1/erp/rules/' + path,
        {
          headers: { authorization: 'Bearer ' + client.token },
        },
        bindings,
      )
    expect(client.permissions).toContain('erp.ownership_rules.read')
    expect(client.permissions).toContain('erp.business_rules.read')
    expect(await (await request('operator-matches')).json()).toMatchObject({
      items: [{ pattern: 'SKU-', priority: 0 }],
      next_offset: null,
    })
    expect(await (await request('sku-operators')).json()).toMatchObject({
      items: [{ sku: 'SKU-01', source: 'manual' }],
      next_offset: null,
    })
    expect(await (await request('resolve-operator?sku=SKU-01')).json()).toMatchObject({
      sku: 'SKU-01',
      operator: 'alice',
      source: 'manual',
    })
    expect(await (await request('sku-teams')).json()).toMatchObject({
      items: [{ sku: 'SKU-01', team: 'a' }],
    })
    expect((await request('performance-workbook')).status).toBe(200)
    await store.setPermission(client.id, 'erp.ownership_rules.read', false)
    expect((await request('sku-operators')).status).toBe(403)
    expect((await request('performance-workbook')).status).toBe(200)
  } finally {
    db.close()
  }
})

it('allows only granted ERP modules, scopes patrols to the current seller, and audits reads', async () => {
  const { db, env } = investigationFixture()
  const bindings = {
    ...env,
    SP_CLIENT_ID: 'app',
    SP_CLIENT_SECRET: 'secret',
    SP_REFRESH_TOKEN: 'refresh',
  }
  const amazon = vi.fn()
  vi.stubGlobal('fetch', amazon)
  try {
    db.exec("INSERT INTO title_audit_store(singleton,seller) VALUES(1,'SELLERTEST')")
    const store = new PartnerStore(env.DB)
    const identity = (await sourceConnection(bindings)).identity
    const client = await store.create('ERP reader', 7, identity)
    const addRun = db.prepare(`INSERT INTO inventory_source_runs
      (id,seller,started_at,activated_at,order_from,order_through,state,connection_revision,error)
      VALUES (?,?,?,0,0,1,'COMPLETE',?,'internal detail')`)
    addRun.run('older', identity.seller, 1, identity.revision)
    addRun.run('newer', identity.seller, 2, identity.revision)
    addRun.run('foreign', 'OTHERSELLER', 3, identity.revision)
    addRun.run('old-revision', identity.seller, 4, 'old-revision')
    const request = (path: string, method = 'GET') =>
      app.request(
        'https://htcerp.app/api/partner/v1/erp/' + path,
        { method, headers: { authorization: 'Bearer ' + client.token } },
        bindings,
      )
    const session = 'e'.repeat(64)
    db.exec("UPDATE accounts SET role='admin' WHERE id='bob'")
    db.prepare(
      'INSERT INTO account_sessions (token_hash,account_id,auth_version,expires_at) VALUES(?,?,1,?)',
    ).run(createHash('sha256').update(session).digest('hex'), 'bob', Math.floor(Date.now() / 1000) + 600)
    const permission = (enabled: boolean) =>
      app.request(
        'https://htcerp.app/api/partner-admin/clients/' + client.id + '/permissions',
        {
          method: 'POST',
          headers: {
            cookie: '__Host-workbench_session=' + session,
            'content-type': 'application/json',
            origin: 'https://htcerp.app',
          },
          body: JSON.stringify({ permission: 'erp.inventory_patrol.read', enabled }),
        },
        bindings,
      )
    expect((await request('inventory-patrols')).status).toBe(403)
    expect((await permission(true)).status).toBe(200)
    expect((await request('sorting-batches')).status).toBe(403)
    const first = await request('inventory-patrols?limit=1')
    expect(first.status).toBe(200)
    const page = (await first.json()) as { items: Record<string, unknown>[]; next_offset: number | null }
    expect(page).toMatchObject({ items: [{ id: 'newer' }], next_offset: 1 })
    expect(page.items[0]).not.toHaveProperty('error')
    expect(await (await request('inventory-patrols?limit=1&offset=1')).json()).toMatchObject({
      items: [{ id: 'older' }],
      next_offset: null,
    })
    expect((await request('inventory-patrols', 'POST')).status).toBeGreaterThanOrEqual(400)
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM partner_audit WHERE operation='erp.inventory_patrol.read' AND status=200",
        )
        .get()?.n,
    ).toBe(2)
    expect((await permission(false)).status).toBe(200)
    expect((await request('inventory-patrols')).status).toBe(403)
    expect(amazon).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    db.close()
  }
})
