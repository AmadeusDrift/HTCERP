import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CaptainClient,
  captainOrderPageSize,
  probeCaptainNetwork,
} from '../../packages/captainbi/client'
import { PublicError } from '../../packages/contracts/errors'

const origin = 'https://openapi.captainbi.com'
const credentials = { CAPTAINBI_APP_ID: 'fixture-client', CAPTAINBI_APP_SECRET: 'fixture-secret' }
const auth = (value = 'fixture-access', seconds = 3600) =>
  Response.json({ token_type: 'bearer', access_token: value, expires_in: seconds })
const page = (data: unknown) => Response.json({ code: '200', msg: 'fixture only', data })
const modified = 1_790_000_000
const purchased = '2026-06-01T06:59:59.000Z'
const updated = '2026-06-02T02:05:00.000Z'
const shifted = (iso: string) => Date.parse(iso) / 1000 - 8 * 3600

function item() {
  return {
    OrderItemId: 'line-1',
    SellerSKU: 'red-XL',
    QuantityOrdered: 3,
    ItemPrice_CurrencyCode: 'USD',
    ItemPrice_Amount: '19.9900',
    GiftMessageText: 'private-gift',
    InvoiceData_InvoiceTitle: 'private-invoice',
    ShippingPrice_Amount: 999,
    ItemTax_Amount: 999,
    PromotionDiscount_Amount: 999,
  }
}
function order() {
  return {
    id: 27,
    site_id: 1,
    AmazonOrderId: 'fixture-order-1',
    MarketplaceId: 'ATVPDKIKX0DER',
    PurchaseDate: shifted(purchased),
    LastUpdateDate: shifted(updated),
    modified_time: modified,
    OrderStatus: 'Shipped',
    Money_Amount: 999,
    LocalDate: 0,
    BuyerEmail: 'private-buyer@example.test',
    Ad_AddressLine1: 'private-delivery',
    order_item: [item()],
  }
}
function channel() {
  return {
    id: 24,
    site_id: '1',
    platform: '1',
    Merchant_ID: 'SELLER',
    title: 'Fixture shop',
    status: '1',
    open_channel_id: 'fixture-channel',
    operation_user_admin_id: 918,
  }
}
const orderPage = (api: CaptainClient) => api.orders('fixture-channel', 1, modified, modified + 60)
const mockRequest = () => vi.fn<typeof fetch>()
const reserveSlot = () => vi.fn(async () => {})

it('keeps US sites available when another vendor directory entry uses a non-ISO currency code', async () => {
  const request = mockRequest()
    .mockResolvedValueOnce(auth())
    .mockResolvedValueOnce(
      page([
        { site_id: 13, code: 'BR', currency_code: 'BRtrans' },
        { site_id: 1, code: 'us', currency_code: 'usd' },
      ]),
    )
  expect(await new CaptainClient(credentials, undefined, request).sites()).toEqual([
    { siteId: 13, country: 'BR', currency: 'BRTRANS' },
    { siteId: 1, country: 'US', currency: 'USD' },
  ])
})

function formFields(init?: RequestInit) {
  if (!(init?.body instanceof FormData)) throw Error('Expected multipart form data')
  return Object.fromEntries(init.body)
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('credential-free OAuth connectivity', () => {
  it('requires the official invalid-client response and exposes only the status and check time', async () => {
    const request = mockRequest().mockResolvedValue(
      Response.json(
        { error: 'invalid_client', error_description: 'fixture private text' },
        { status: 400 },
      ),
    )
    const result = await probeCaptainNetwork(request)
    expect(result).toEqual({
      reachable: true,
      httpStatus: 400,
      checkedAt: new Date(result.checkedAt).toISOString(),
    })
    expect(request.mock.calls).toHaveLength(1)
    const [url, init] = request.mock.calls[0]
    expect(url).toBe(`${origin}/oauth2/token`)
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit' })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(init?.headers).toBeUndefined()
    expect(formFields(init)).toEqual({
      grant_type: 'client_credentials',
      scope: 'all',
    })
  })

  it.each([
    () => Response.json({ error: 'invalid_request' }, { status: 400 }),
    () => Response.json({ error: 'invalid_client', access_token: 'unexpected' }, { status: 400 }),
    () => Response.json({ error: 'invalid_client' }),
    () => new Response('<html>gateway</html>', { status: 400 }),
    () => new Response(null, { status: 302, headers: { location: 'https://other.example/' } }),
  ])('does not accept generic or unexpected endpoints', async (reply) => {
    const request = mockRequest().mockResolvedValueOnce(reply())
    await expect(probeCaptainNetwork(request)).rejects.toMatchObject({ code: 'CAPTAINBI_UNAVAILABLE' })
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('server-side Captain BI reads', () => {
  it('uses the official multipart grant and keeps each read within its authorized endpoint', async () => {
    const request = mockRequest()
      .mockResolvedValueOnce(auth())
      .mockResolvedValueOnce(
        page([{ site_id: '1', code: 'US', currency_code: 'USD', unknown: 'ignored' }]),
      )
      .mockResolvedValueOnce(
        page([channel(), { ...channel(), id: 25, open_channel_id: 'disabled', status: 0 }]),
      )
      .mockResolvedValueOnce(
        page([
          {
            ...order(),
            order_item: [
              item(),
              { ...item(), OrderItemId: 'line-2', ItemPrice_Amount: null },
              { ...item(), OrderItemId: 'line-3', ItemPrice_CurrencyCode: 'CAD' },
              { ...item(), OrderItemId: 'line-4', ItemPrice_Amount: '0.00' },
              { ...item(), OrderItemId: 'line-5', SellerSKU: null, ItemPrice_CurrencyCode: null },
            ],
          },
        ]),
      )
    const reserve = reserveSlot()
    const api = new CaptainClient(credentials, reserve, request)
    await expect(api.authenticate()).resolves.toBeUndefined()
    expect(await api.sites()).toEqual([{ siteId: 1, country: 'US', currency: 'USD' }])
    expect(await api.channels(2)).toEqual([
      {
        id: 24,
        siteId: 1,
        seller: 'SELLER',
        title: 'Fixture shop',
        active: true,
        openChannelId: 'fixture-channel',
      },
      {
        id: 25,
        siteId: 1,
        seller: 'SELLER',
        title: 'Fixture shop',
        active: false,
        openChannelId: 'disabled',
      },
    ])
    expect(await orderPage(api)).toEqual([
      {
        orderId: 'fixture-order-1',
        marketplaceId: 'ATVPDKIKX0DER',
        purchasedAt: purchased,
        updatedAt: updated,
        status: 'Shipped',
        items: [
          { itemId: 'line-1', sku: 'red-XL', quantity: 3, itemCents: 1999 },
          { itemId: 'line-2', sku: 'red-XL', quantity: 3, itemCents: null },
          { itemId: 'line-3', sku: 'red-XL', quantity: 3, itemCents: null },
          { itemId: 'line-4', sku: 'red-XL', quantity: 3, itemCents: 0 },
          { itemId: 'line-5', sku: null, quantity: 3, itemCents: null },
        ],
      },
    ])
    expect(JSON.stringify(api)).toBe('{}')
    expect(reserve).toHaveBeenCalledTimes(4)
    const [grant, sites, channels, orders] = request.mock.calls
    expect(grant[0]).toBe(`${origin}/oauth2/token`)
    expect(grant[1]).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit' })
    expect(grant[1]?.body).toBeInstanceOf(FormData)
    expect(formFields(grant[1])).toEqual({
      grant_type: 'client_credentials',
      scope: 'all',
      client_id: credentials.CAPTAINBI_APP_ID,
      client_secret: credentials.CAPTAINBI_APP_SECRET,
    })
    expect(grant[1]?.headers).toBeUndefined()
    expect(sites[0]).toBe(`${origin}/v1/open_user/get_site_list`)
    expect(sites[1]?.headers).toEqual({ Authorization: 'Bearer fixture-access' })
    const channelUrl = new URL(String(channels[0]))
    expect(channelUrl.origin + channelUrl.pathname).toBe(`${origin}/v1/open_user/get_channel_list`)
    expect(Object.fromEntries(channelUrl.searchParams)).toEqual({
      page: '2',
      rows: '100',
      platform: '1',
    })
    expect(channels[1]?.headers).toEqual(sites[1]?.headers)
    const orderUrl = new URL(String(orders[0]))
    expect(orderUrl.origin + orderUrl.pathname).toBe(`${origin}/v1/open_order/get_order_list`)
    expect(Object.fromEntries(orderUrl.searchParams)).toEqual({
      page: '1',
      rows: '100',
      start_modified_time: String(modified),
      end_modified_time: String(modified + 60),
    })
    expect(orders[1]?.headers).toEqual({
      Authorization: 'Bearer fixture-access',
      OpenChannelId: 'fixture-channel',
    })
    for (const [, init] of [sites, channels, orders]) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' })
      expect(init?.body).toBeUndefined()
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it('accepts a complete 100-order page, the inclusive end second, and a terminal empty page', async () => {
    const rows = Array.from({ length: captainOrderPageSize }, (_, index) => ({
      ...order(),
      AmazonOrderId: `order-${index}`,
      modified_time: modified + 60,
    }))
    const request = mockRequest()
      .mockResolvedValueOnce(auth())
      .mockResolvedValueOnce(page(rows))
      .mockResolvedValueOnce(page([]))
    const client = new CaptainClient(credentials, undefined, request)
    expect(await orderPage(client)).toHaveLength(100)
    expect(await client.orders('fixture-channel', 2, modified, modified + 60)).toEqual([])
  })

  it('rejects unsafe inputs before reserving quota, obtaining tokens or contacting the vendor', async () => {
    const reserve = reserveSlot()
    const request = mockRequest()
    const api = new CaptainClient(credentials, reserve, request)
    for (const args of [
      ['', 1, 0, 90],
      ['ch\r\nheader', 1, 0, 90],
      ['ch', 0, 0, 90],
      ['ch', 1, 90, 80],
      ['ch', 1, 0, 31 * 86400 + 1],
      ['ch', 1, modified * 1000, modified * 1000 + 1],
    ] as const) {
      const [ch, n, start, end] = args
      await expect(api.orders(ch, n, start, end)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(api.channels(1.5)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(new CaptainClient({}, reserve, request).sites()).rejects.toMatchObject({
      code: 'CAPTAINBI_NOT_CONFIGURED',
    })
    expect(reserve).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    ['missing order items', { ...order(), order_item: undefined }],
    ['empty item list', { ...order(), order_item: [] }],
    ['missing modification timestamp', { ...order(), modified_time: undefined }],
    ['modification timestamp outside requested interval', { ...order(), modified_time: modified - 1 }],
    ['milliseconds in vendor date', { ...order(), PurchaseDate: Date.parse(purchased) }],
    ['missing purchase date represented by zero', { ...order(), PurchaseDate: 0 }],
    ['Amazon update before purchase', { ...order(), LastUpdateDate: 1 }],
    ['missing marketplace', { ...order(), MarketplaceId: null }],
    ['missing line ID', { ...order(), order_item: [{ ...item(), OrderItemId: null }] }],
    ['duplicated line ID', { ...order(), order_item: [item(), item()] }],
    ['mismatched parent order', { ...order(), order_item: [{ ...item(), OrderId: 99 }] }],
    ['mismatched site', { ...order(), order_item: [{ ...item(), site_id: 99 }] }],
    ['fractional quantity', { ...order(), order_item: [{ ...item(), QuantityOrdered: 2.5 }] }],
    ['negative quantity', { ...order(), order_item: [{ ...item(), QuantityOrdered: -1 }] }],
    [
      'unsafe integer amount',
      { ...order(), order_item: [{ ...item(), ItemPrice_Amount: '90071992547409.92' }] },
    ],
    ['sub-cent USD', { ...order(), order_item: [{ ...item(), ItemPrice_Amount: '1.001' }] }],
    [
      'numeric USD too large to distinguish cents',
      { ...order(), order_item: [{ ...item(), ItemPrice_Amount: 2 ** 46 }] },
    ],
  ])('rejects the entire page for %s', async (_description, broken) => {
    const request = mockRequest()
      .mockResolvedValueOnce(auth())
      .mockResolvedValueOnce(page([{ ...order(), AmazonOrderId: 'valid-before-bad' }, broken]))
    const api = new CaptainClient(credentials, undefined, request)
    await expect(orderPage(api)).rejects.toMatchObject({ code: 'CAPTAINBI_DATA_INVALID' })
  })

  it('rejects duplicate orders, overfull pages, an unexpected platform and ambiguous channels', async () => {
    const request = mockRequest()
      .mockResolvedValueOnce(auth())
      .mockResolvedValueOnce(page([order(), order()]))
      .mockResolvedValueOnce(
        page(Array.from({ length: 101 }, (_, n) => ({ ...order(), AmazonOrderId: String(n) }))),
      )
      .mockResolvedValueOnce(page([{ ...channel(), platform: 2 }]))
      .mockResolvedValueOnce(page([channel(), { ...channel(), id: 31 }]))
      .mockResolvedValueOnce(page({ records: [] }))
    const api = new CaptainClient(credentials, undefined, request)
    for (const read of [
      () => orderPage(api),
      () => orderPage(api),
      () => api.channels(1),
      () => api.channels(1),
      () => api.sites(),
    ]) {
      await expect(read()).rejects.toMatchObject({ code: 'CAPTAINBI_DATA_INVALID' })
    }
  })
})

describe('token lifecycle and upstream errors', () => {
  it('reuses a shared expiring token safely and authenticates forcibly against the vendor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    let stored: { value: string; expiresAt: number } | null = null
    const cache = {
      load: vi.fn(async () => stored),
      save: vi.fn(async (value) => {
        stored = value
      }),
      remove: vi.fn(async () => {
        stored = null
      }),
    }
    const request = mockRequest()
      .mockResolvedValueOnce(auth('first', 120))
      .mockResolvedValueOnce(auth('forced', 120))
      .mockResolvedValueOnce(auth('renewed', 120))
    const reserve = reserveSlot()
    const first = new CaptainClient(credentials, reserve, request, cache)
    await Promise.all([first.authenticate(), first.authenticate(), first.authenticate()])
    expect(request).toHaveBeenCalledTimes(1)
    expect(cache.save).toHaveBeenCalledWith({ value: 'first', expiresAt: Date.now() + 120_000 })
    const second = new CaptainClient(credentials, reserve, request, cache)
    await second.authenticate()
    expect(request).toHaveBeenCalledTimes(1)
    await second.authenticate(true)
    expect(request).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + 91_000)
    await second.authenticate()
    expect(reserve).toHaveBeenCalledTimes(3)
    expect(cache.save).toHaveBeenLastCalledWith({ value: 'renewed', expiresAt: Date.now() + 120_000 })
  })

  it.each([
    () => Response.json({ access_token: 'private-token', token_type: 'Basic', expires_in: 10 }),
    () => Response.json({ access_token: 'private-token', token_type: 'bearer' }),
    () => Response.json({ access_token: 'private-token', token_type: 'bearer', expires_in: 0 }),
    () => Response.json({ access_token: 'private\nbad', token_type: 'bearer', expires_in: 10 }),
    () =>
      Response.json({ data: { access_token: 'private-token', token_type: 'bearer', expires_in: 10 } }),
  ])('rejects malformed OAuth success responses without exposing provider values', async (reply) => {
    const request = mockRequest().mockResolvedValueOnce(reply())
    await expect(
      new CaptainClient(credentials, undefined, request).authenticate(),
    ).rejects.toMatchObject({
      code: 'CAPTAINBI_DATA_INVALID',
    })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      () =>
        Response.json(
          { error: 'invalid_client', error_description: 'private grant and token' },
          { status: 400 },
        ),
      'CAPTAINBI_AUTH_FAILED',
    ],
    [
      () => new Response(null, { status: 307, headers: { location: 'https://other.example/private' } }),
      'CAPTAINBI_UNAVAILABLE',
    ],
  ] as const)(
    'stops at a rejected or redirected credential-bearing OAuth grant',
    async (reply, code) => {
      const request = mockRequest().mockResolvedValueOnce(reply())
      const reserve = reserveSlot()
      const outcome = await new CaptainClient(credentials, reserve, request)
        .authenticate(true)
        .catch((error) => error)
      expect(outcome).toMatchObject({ code })
      expect(String(outcome) + JSON.stringify(outcome)).not.toMatch(/private|fixture-|other\.example/)
      expect(request).toHaveBeenCalledTimes(1)
      expect(reserve).toHaveBeenCalledTimes(1)
    },
  )

  it('refreshes once for explicit token rejection and charges each request even when cache eviction lags', async () => {
    const cache = {
      load: async () => ({ value: 'stale', expiresAt: Date.now() + 3_600_000 }),
      save: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    }
    const reserve = reserveSlot()
    const request = mockRequest()
      .mockResolvedValueOnce(Response.json({ code: 100906, msg: 'private' }))
      .mockResolvedValueOnce(auth('new'))
      .mockResolvedValueOnce(page([]))
    const api = new CaptainClient(credentials, reserve, request, cache)
    expect(await api.sites()).toEqual([])
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'GET'])
    expect(request.mock.calls[0][1]?.headers).toEqual({ Authorization: 'Bearer stale' })
    expect(request.mock.calls[2][1]?.headers).toEqual({ Authorization: 'Bearer new' })
    expect(cache.remove).toHaveBeenCalledWith('stale')
    expect(reserve).toHaveBeenCalledTimes(3)
  })

  it('does not retry twice when a refreshed token is also unauthorized', async () => {
    const request = mockRequest()
      .mockResolvedValueOnce(auth('first'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(auth('second'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    const reserve = reserveSlot()
    const api = new CaptainClient(credentials, reserve, request)
    await expect(api.sites()).rejects.toMatchObject({ code: 'CAPTAINBI_TOKEN_REJECTED' })
    expect(reserve).toHaveBeenCalledTimes(4)
    expect(request).toHaveBeenCalledTimes(4)
  })

  it.each([
    [() => Response.json({ code: 100904 }), 'CAPTAINBI_RATE_LIMITED', 429],
    [() => Response.json({ code: '100910' }), 'CAPTAINBI_RATE_LIMITED', 429],
    [() => Response.json({ code: 429 }), 'CAPTAINBI_RATE_LIMITED', 429],
    [
      () => new Response('private', { status: 429, headers: { 'Retry-After': '42' } }),
      'CAPTAINBI_RATE_LIMITED',
      429,
    ],
    [
      () => Response.json({ code: 100913, msg: 'private' }, { status: 401 }),
      'CAPTAINBI_AUTH_FAILED',
      403,
    ],
    [() => Response.json({ code: '403', msg: 'private' }), 'CAPTAINBI_AUTH_FAILED', 403],
    [() => Response.json({ code: 500, msg: 'private' }), 'CAPTAINBI_UNAVAILABLE', 502],
    [() => new Response('private', { status: 503 }), 'CAPTAINBI_UNAVAILABLE', 502],
    [() => Response.json({ code: 200, data: [] }, { status: 206 }), 'CAPTAINBI_UNAVAILABLE', 502],
    [() => Response.json({ data: [], msg: 'private' }), 'CAPTAINBI_DATA_INVALID', 502],
    [() => new Response('private'), 'CAPTAINBI_DATA_INVALID', 502],
    [
      () => new Response(null, { status: 307, headers: { location: 'https://other.example/private' } }),
      'CAPTAINBI_UNAVAILABLE',
      502,
    ],
  ] as const)(
    'sanitizes upstream errors and does not spend quota retrying %s',
    async (reply, code, status) => {
      const response = reply()
      const request = mockRequest().mockResolvedValueOnce(auth()).mockResolvedValueOnce(response)
      const api = new CaptainClient(credentials, undefined, request)
      const failure = await api.sites().catch((error: PublicError) => error)
      expect(failure).toMatchObject({ code, status, source: 'captainbi' })
      if (response.headers.has('Retry-After')) expect(failure).toMatchObject({ retryAfterSeconds: 42 })
      expect(String(failure) + JSON.stringify(failure)).not.toMatch(/private|other\.example|fixture-/)
      expect(request).toHaveBeenCalledTimes(2)
    },
  )

  it('stops at the local quota boundary and avoids exposing transport or cache errors', async () => {
    const quotaError = new PublicError('LOCAL_QUOTA', '已达到本地每日额度。', 429)
    const request = mockRequest().mockResolvedValueOnce(auth())
    const reserve = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(quotaError)
    await expect(new CaptainClient(credentials, reserve, request).sites()).rejects.toBe(quotaError)
    expect(request).toHaveBeenCalledTimes(1)
    const privateFailure = Error('fixture-secret private upstream error')
    const cache = {
      load: async () => {
        throw privateFailure
      },
      save: async () => {},
      remove: async () => {},
    }
    await expect(
      new CaptainClient(credentials, undefined, request, cache).sites(),
    ).rejects.toMatchObject({
      code: 'CAPTAINBI_STATE_UNAVAILABLE',
    })
    expect(request).toHaveBeenCalledTimes(1)
    request.mockRejectedValueOnce(privateFailure)
    await expect(new CaptainClient(credentials, undefined, request).sites()).rejects.toMatchObject({
      code: 'CAPTAINBI_UNAVAILABLE',
    })
    const aborted = AbortSignal.abort()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(aborted)
    request.mockRejectedValueOnce(privateFailure)
    await expect(new CaptainClient(credentials, undefined, request).sites()).rejects.toMatchObject({
      code: 'CAPTAINBI_TIMEOUT',
    })
  })

  it('uses the default Worker fetch without an illegal receiver', async () => {
    vi.stubGlobal('fetch', async function (this: unknown, _url: unknown, init: RequestInit) {
      if (this !== undefined) throw TypeError('Illegal invocation')
      return init.method === 'POST' ? auth() : page([])
    })
    expect(await new CaptainClient(credentials).sites()).toEqual([])
  })
})
