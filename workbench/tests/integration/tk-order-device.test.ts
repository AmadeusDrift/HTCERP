import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import app from '../../apps/api/src'
import type { AppEnv } from '../../apps/api/src/bindings'
import { investigationFixture } from './assistant-run-fixture'

it('accepts one complete three-shop capture from a paired device and preserves unique orders and separate sizes', async () => {
  const { db, env } = investigationFixture()
  const bindings = env as unknown as AppEnv['Bindings']
  const adminToken = 'a'.repeat(64)
  const viewerToken = 'b'.repeat(64)
  const request = (path: string, data: unknown, token?: string, session?: string) =>
    new Request(`https://htcerp.app${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(session ? { cookie: `__Host-workbench_session=${session}` } : {}),
      },
      body: JSON.stringify(data),
    })
  try {
    db.exec(
      "INSERT INTO accounts(id,username,role,salt,password_hash) VALUES('tk-admin','tk-admin','admin','','')",
    )
    for (const [id, secret] of [
      ['tk-admin', adminToken],
      ['alice', viewerToken],
    ])
      db.prepare('INSERT INTO account_sessions VALUES(?,?,1,?)').run(
        createHash('sha256').update(secret).digest('hex'),
        id,
        Math.floor(Date.now() / 1000) + 60,
      )
    expect(
      (await app.fetch(request('/api/tk-sales/pair', {}, undefined, viewerToken), bindings)).status,
    ).toBe(403)
    const admin = await app.fetch(request('/api/tk-sales/pair', {}, undefined, adminToken), bindings)
    const { code } = (await admin.json()) as { code: string }
    expect(admin.status).toBe(201)
    const pair = await app.fetch(request('/api/tk-order-device/pair', { code }), bindings)
    const { token } = (await pair.json()) as { token: string }
    expect(pair.status).toBe(201)
    expect((await app.fetch(request('/api/tk-order-device/pair', { code }), bindings)).status).toBe(401)

    const id = '577730792925467621'
    const day = '2026-12-04'
    const items = [
      { sku: 'SKU1', name: '铝板画横版', specification: '12×08inch(30×20cm)', quantity: 1 },
      { sku: 'SKU2', name: '铝板画', specification: '4x16inch(10x40cm)', quantity: 2 },
    ]
    const capture = {
      shops: [
        { name: 'Xizu Home', orders: [{ id, day, items }] },
        { name: 'Zhiwe HOME', orders: [] },
        { name: 'Hufa Home', orders: [{ id, day, items }] },
      ],
    }
    expect((await app.fetch(request('/api/tk-order-device/orders', capture), bindings)).status).toBe(401)
    expect(
      (
        await app.fetch(
          request('/api/tk-order-device/orders', { shops: capture.shops.slice(0, 1) }, token),
          bindings,
        )
      ).status,
    ).toBe(400)
    for (let round = 0; round < 2; round++)
      expect(
        (await app.fetch(request('/api/tk-order-device/orders', capture, token), bindings)).status,
      ).toBe(200)
    expect(db.prepare('SELECT COUNT(*) AS count FROM tk_orders').get()).toMatchObject({ count: 2 })
    const response = await app.request(
      `https://htcerp.app/api/tk-sales/summary?day=${day}`,
      { headers: { cookie: `__Host-workbench_session=${viewerToken}` } },
      bindings,
    )
    expect(await response.json()).toMatchObject({
      shops: [
        { name: 'Xizu Home', orders: 1, units: 3, aluminum2030: 1, aluminum1040: 2 },
        { name: 'Zhiwe HOME', orders: 0, units: 0, aluminum2030: 0, aluminum1040: 0 },
        { name: 'Hufa Home', orders: 1, units: 3, aluminum2030: 1, aluminum1040: 2 },
      ],
    })
    expect(
      (await app.fetch(request('/api/tk-sales/revoke', {}, undefined, adminToken), bindings)).status,
    ).toBe(200)
    expect(
      (await app.fetch(request('/api/tk-order-device/orders', capture, token), bindings)).status,
    ).toBe(401)
  } finally {
    db.close()
  }
})
