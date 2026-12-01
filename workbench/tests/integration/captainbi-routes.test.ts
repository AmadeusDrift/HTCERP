import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import app from '../../apps/api/src/index'
import { scheduleCaptainPage } from '../../packages/captainbi/scheduled'
import { lastSalesDay } from '../../packages/store-sales/daily'
import { investigationFixture } from './assistant-run-fixture'

afterEach(() => vi.unstubAllGlobals())
const keys = {
  credentials: { CAPTAINBI_APP_ID: 'fake-app', CAPTAINBI_APP_SECRET: 'fixture-only-secret' },
}
const channel = (id: number) => ({
  id,
  site_id: 1,
  platform: 1,
  title: 'Store ' + id,
  Merchant_ID: 'SELLER' + id,
  status: 1,
  open_channel_id: 'fixture-channel-key-' + id,
})

function setup() {
  const { env, db } = investigationFixture()
  const secret = '2'.repeat(64)
  db.exec(
    "UPDATE accounts SET role='admin' WHERE id='bob'; INSERT INTO title_audit_store(singleton,seller) VALUES(1,'SELLER1')",
  )
  db.prepare(
    'INSERT INTO account_sessions(token_hash,account_id,auth_version,expires_at) VALUES(?,?,1,?)',
  ).run(createHash('sha256').update(secret).digest('hex'), 'bob', Math.floor(Date.now() / 1000) + 3600)
  const bindings = { ...env, CONNECTIONS_KEY: 'ab'.repeat(32), CAPTAINBI_DAILY_LIMIT: '100' }
  const request = (path: string, body?: unknown, origin = 'https://htcerp.app') =>
    app.request(
      'https://htcerp.app/api/connections/captainbi' + path,
      {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          cookie: '__Host-workbench_session=' + secret,
          origin,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      bindings,
    )
  let channels = [channel(1), channel(2)]
  const vendor = vi.fn(async (resource: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(resource, init)
    const url = new URL(req.url)
    expect(url.origin).toBe('https://openapi.captainbi.com')
    if (url.pathname === '/oauth2/token') {
      const form = await req.formData()
      if (!form.has('client_secret')) return Response.json({ error: 'invalid_client' }, { status: 400 })
      return Response.json({ access_token: 'fixture-bearer', token_type: 'bearer', expires_in: 3600 })
    }
    expect(req.headers.get('authorization')).toBe('Bearer fixture-bearer')
    if (url.pathname.endsWith('/get_site_list'))
      return Response.json({
        code: 200,
        data: [{ site_id: 1, site_name: '美国', code: 'US', currency_code: 'USD' }],
      })
    if (url.pathname.endsWith('/get_channel_list')) return Response.json({ code: 200, data: channels })
    if (url.pathname.endsWith('/get_order_list')) {
      expect(req.headers.get('OpenChannelId')).toMatch(/^fixture-channel-key-[12]$/)
      return Response.json({ code: 200, data: [] })
    }
    throw new Error('unexpected vendor request')
  })
  vi.stubGlobal('fetch', vendor)
  return {
    db,
    bindings,
    request,
    vendor,
    channels: (next: typeof channels) => {
      channels = next
    },
  }
}

it('keeps credential entry offline, restricts the connection to admins, and probes OAuth without a store read', async () => {
  const h = setup()
  try {
    expect(await (await h.request('')).json()).toMatchObject({
      configured: false,
      stores: [],
      usedToday: 0,
    })
    expect((await h.request('/test', {})).status).toBe(409)
    expect((await h.request('/credentials', keys, 'https://unrelated.example')).status).toBe(403)
    expect(await (await h.request('/credentials', keys)).json()).toEqual({ ok: true })
    await scheduleCaptainPage(h.bindings, Date.now())
    expect(h.vendor).not.toHaveBeenCalled()
    const row = JSON.stringify(h.db.prepare('SELECT * FROM captainbi_connection').get())
    expect(row).not.toContain('fake-app')
    expect(row).not.toContain('fixture-only-secret')
    expect(await (await h.request('/network', {})).json()).toMatchObject({
      reachable: true,
      httpStatus: 400,
    })
    h.db.exec("UPDATE accounts SET role='operator' WHERE id='bob'")
    expect((await h.request('')).status).toBe(403)
    expect((await h.request('/discover', {})).status).toBe(403)
    expect(h.vendor).toHaveBeenCalledTimes(1)
  } finally {
    h.db.close()
  }
})

it('discovers all channels explicitly and retires revoked stores, tokens and opt-ins on key rotation', async () => {
  const h = setup()
  try {
    await h.request('/credentials', keys)
    expect(await (await h.request('/test', {})).json()).toMatchObject({ authenticated: true })
    expect(await (await h.request('/discover', {})).json()).toMatchObject({ stores: 2 })
    const status = await (await h.request('')).json()
    expect(status).toMatchObject({
      configured: true,
      usedToday: 3,
      stores: [
        { id: 1, overlap: true, automatic: false },
        { id: 2, overlap: false, automatic: false },
      ],
    })
    expect(JSON.stringify(status)).not.toMatch(/fixture-|ciphertext|channel_hash|openChannelId/)
    expect(JSON.stringify(h.db.prepare('SELECT * FROM captainbi_stores').all())).not.toContain(
      'fixture-channel-key',
    )
    expect(JSON.stringify(h.db.prepare('SELECT * FROM captainbi_connection').get())).not.toContain(
      'fixture-bearer',
    )
    expect((await h.request('/stores/1/automatic', { enabled: true })).status).toBe(200)
    h.channels([channel(1)])
    await h.request('/discover', {})
    expect(await (await h.request('')).json()).toMatchObject({
      stores: [
        { id: 1, active: true, automatic: true },
        { id: 2, active: false, automatic: false },
      ],
    })
    expect((await h.request('/stores/2/sync', { date: lastSalesDay(Date.now()) })).status).toBe(404)
    await h.request('/credentials', {
      credentials: { ...keys.credentials, CAPTAINBI_APP_SECRET: 'new-fixture-key' },
    })
    expect(await (await h.request('')).json()).toMatchObject({
      stores: [],
      lastAuthAt: null,
      lastDiscoveredAt: null,
      usedToday: 5,
    })
    expect((await h.request('/stores/1/report')).status).toBe(404)
  } finally {
    h.db.close()
  }
})

it('reserves the daily request cap atomically and keeps a previous complete directory on failure', async () => {
  const h = setup()
  try {
    await h.request('/credentials', keys)
    await h.request('/discover', {})
    h.bindings.CAPTAINBI_DAILY_LIMIT = '4'
    const responses = await Promise.all([h.request('/discover', {}), h.request('/test', {})])
    expect(responses.some((r) => r.status === 429)).toBe(true)
    expect(await (await h.request('')).json()).toMatchObject({
      usedToday: 4,
      stores: [{ id: 1 }, { id: 2 }],
    })
    expect(h.vendor).toHaveBeenCalledTimes(4)
  } finally {
    h.db.close()
  }
})

it('runs one opted-in store page per scheduled tick and never calls a store twice for a completed day', async () => {
  const h = setup()
  try {
    await h.request('/credentials', keys)
    await h.request('/discover', {})
    await h.request('/stores/1/automatic', { enabled: true })
    await h.request('/stores/2/automatic', { enabled: true })
    const now = Date.now()
    await Promise.all([scheduleCaptainPage(h.bindings, now), scheduleCaptainPage(h.bindings, now)])
    expect(h.vendor).toHaveBeenCalledTimes(4)
    await scheduleCaptainPage(h.bindings, now + 300000)
    await scheduleCaptainPage(h.bindings, now + 600000)
    expect(h.vendor).toHaveBeenCalledTimes(5)
    expect(await (await h.request('/stores/1/report?date=' + lastSalesDay(now))).json()).toMatchObject({
      report: { orders: 0, lines: 0, units: 0 },
    })
  } finally {
    h.db.close()
  }
})
