import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { requiredRole } from '../../apps/api/src/access'
import type { AppEnv, Bindings } from '../../apps/api/src/bindings'
import { connectionDigest, InventoryConnection } from '../../packages/inventory-sync/connection'
import { inventoryDeviceRoutes } from '../../packages/inventory-sync/device-routes'
import { inventoryRoutes } from '../../packages/inventory-sync/routes'
import { PackOrders } from '../../packages/order-sorting/pack-service'

const member = { id: 'member', username: 'gandy', role: 'operator' as const }
const sibling = { id: 'other', username: 'other', role: 'operator' }
const admin = { id: 'admin', username: 'Admin', role: 'admin' }
const grantSql = readFileSync(
  new URL('../../scripts/grant-pack-plugin-gandy.sql', import.meta.url),
  'utf8',
)

it('limits member sessions and issued tokens to explicit Pack orders authorization', async () => {
  const sqlite = new DatabaseSync(':memory:')
  try {
    sqlite.exec('PRAGMA foreign_keys=ON')
    for (const migration of [
      '0008_accounts.sql',
      '0010_account_positions.sql',
      '0043_inventory_devices.sql',
      '0045_inventory_device_handoff.sql',
      '0077_pack_plugin_access.sql',
    ])
      sqlite.exec(readFileSync(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'))
    sqlite.exec(
      `CREATE TABLE title_audit_store(singleton INTEGER PRIMARY KEY,seller TEXT); INSERT INTO title_audit_store VALUES(1,'SELLER')`,
    )
    const now = Date.now()
    for (const actor of [member, sibling, admin]) {
      sqlite
        .prepare('INSERT INTO accounts(id,username,role,salt,password_hash) VALUES(?,?,?,?,?)')
        .run(actor.id, actor.username, actor.role, '', '')
      sqlite
        .prepare('INSERT INTO account_sessions VALUES(?,?,1,?)')
        .run(actor.id, actor.id, Math.floor(now / 1000) + 600)
    }
    function prepare(sql: string, values: SQLInputValue[] = []) {
      return {
        bind: (...args: SQLInputValue[]) => prepare(sql, args),
        first: () => sqlite.prepare(sql).get(...values) ?? null,
        run: () => ({ meta: sqlite.prepare(sql).run(...values) }),
      }
    }
    const DB = { prepare } as unknown as D1Database
    const env = { DB } as Bindings
    const connection = new InventoryConnection(DB)
    expect(requiredRole('GET', '/api/inventory-sync/connection/session')).toBe('viewer')
    expect(requiredRole('POST', '/api/inventory-sync/connection/authorize')).toBe('viewer')
    expect(requiredRole('GET', '/api/inventory-sync')).toBe('admin')
    expect(requiredRole('POST', '/api/inventory-sync/settings')).toBe('admin')
    await expect(connection.session(member)).rejects.toMatchObject({ status: 403 })
    sqlite.exec(grantSql)
    sqlite.exec(grantSql)
    expect(sqlite.prepare('SELECT account_id,capability FROM inventory_pack_access').all()).toEqual([
      { account_id: member.id, capability: 'pack_orders' },
    ])
    await expect(connection.session(member)).resolves.toMatchObject({ capability: 'pack_orders' })
    await expect(connection.session(sibling)).rejects.toMatchObject({ status: 403 })
    const verifier = 'a'.repeat(64)
    const request = {
      requestId: crypto.randomUUID(),
      challenge: await connectionDigest(verifier),
      name: 'Order export',
    }
    const cookie = 'c'.repeat(64)
    sqlite
      .prepare('INSERT INTO account_sessions VALUES(?,?,1,?)')
      .run(await connectionDigest(cookie), member.id, Math.floor(now / 1000) + 600)
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('actor', { ...member, email: member.username, local: false, position: null })
      await next()
    })
    app.route('/inventory-sync', inventoryRoutes)
    const relay = await app.request(
      'https://htcerp.app/inventory-sync/connection/authorize',
      {
        method: 'POST',
        body: JSON.stringify({ ...request, requestId: crypto.randomUUID() }),
        headers: { 'Content-Type': 'application/json', Cookie: `__Host-workbench_session=${cookie}` },
      },
      env,
    )
    expect(await relay.json()).toMatchObject({ capability: 'pack_orders' })
    await expect(connection.authorize(sibling, sibling.id, request, now)).rejects.toMatchObject({
      status: 403,
    })
    await expect(connection.authorize(member, sibling.id, request, now)).rejects.toMatchObject({
      status: 401,
    })
    const grant = await connection.authorize(member, member.id, request, now)
    expect(grant).toMatchObject({ capability: 'pack_orders' })
    await expect(
      connection.connect({ grantId: grant.grantId, verifier }, now + 1),
    ).rejects.toMatchObject({ status: 401 })
    const proof = { grantId: grant.grantId, verifier, capability: 'pack_orders' }
    const device = await connection.connect(proof, now + 1)
    expect(device).toMatchObject({ capability: 'pack_orders' })
    expect(await connection.connect(proof, now + 2)).toEqual(device)
    expect(sqlite.prepare('SELECT id FROM inventory_devices').all()).toEqual([])
    const packImport = vi
      .spyOn(PackOrders.prototype, 'import')
      .mockResolvedValue({ labels: [], newRows: 0 } as never)
    const packStatus = vi
      .spyOn(PackOrders.prototype, 'get')
      .mockResolvedValue({ labels: [], newRows: 0 } as never)
    const route = (path: string, method = 'GET', token = device.token) =>
      inventoryDeviceRoutes.request(
        'https://htcerp.app' + path,
        {
          method,
          body: method === 'POST' ? '{}' : undefined,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        },
        env,
      )
    const batchPath = '/pack-orders/' + crypto.randomUUID()
    expect(await (await route('/heartbeat', 'POST')).json()).toMatchObject({
      status: 'ACTIVE',
      capability: 'pack_orders',
    })
    expect((await route('/pack-orders/import?workflow=fulfillment', 'POST')).status).toBe(200)
    expect((await route(batchPath + '?workflow=fulfillment')).status).toBe(200)
    expect(packImport).toHaveBeenCalledOnce()
    expect(packStatus).toHaveBeenCalledOnce()
    for (const [path, method] of [
      ['/work', 'GET'],
      ['/results', 'POST'],
      ['/live/claim', 'POST'],
      ['/automatic/claim', 'POST'],
      ['/pack-orders/import', 'POST'],
      [batchPath + '/labels?workflow=fulfillment', 'POST'],
    ])
      expect((await route(path, method)).status, path).toBe(401)
    sqlite.prepare('UPDATE accounts SET auth_version=2 WHERE id=?').run(member.id)
    expect((await route('/heartbeat', 'POST')).status).toBe(401)
    sqlite.prepare('DELETE FROM inventory_pack_access WHERE account_id=?').run(member.id)
    sqlite.exec(grantSql)
    expect(sqlite.prepare('SELECT id FROM inventory_pack_devices').all()).toEqual([])
    expect((await route(batchPath + '?workflow=fulfillment')).status).toBe(401)

    const standardGrant = await connection.authorize(
      admin,
      admin.id,
      { ...request, requestId: crypto.randomUUID() },
      now,
    )
    const standard = await connection.connect({ grantId: standardGrant.grantId, verifier }, now + 1)
    expect(standard).not.toHaveProperty('capability')
    expect((await route('/work', 'GET', standard.token)).status).toBe(200)
    expect((await route(batchPath + '?workflow=fulfillment', 'GET', standard.token)).status).toBe(200)
  } finally {
    vi.restoreAllMocks()
    sqlite.close()
  }
})
