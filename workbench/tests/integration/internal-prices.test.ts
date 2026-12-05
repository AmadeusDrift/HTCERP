import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import type { Role } from '../../apps/api/src/access'
import type { AppEnv } from '../../apps/api/src/bindings'
import { AmazonUS } from '../../packages/amazon/adapter'
import { connections } from '../../packages/connections/routes'
import { PublicError } from '../../packages/contracts/errors'
import { investigationFixture } from './assistant-run-fixture'

it('lets only ERP administrators change a matching Haul offer and records idempotent, verified results', async () => {
  const { db, env } = investigationFixture()
  let role: Role = 'operator'
  const app = new Hono<AppEnv>()
    .use('*', async (c, next) => {
      c.set('actor', {
        id: 'bob',
        username: 'bob',
        email: 'bob@test',
        role,
        position: null,
        local: false,
      })
      await next()
    })
    .route('/api', connections)
    .onError((error) => Response.json({}, { status: error instanceof PublicError ? error.status : 500 }))
  const sku = 'HUC.TX-BLACK-JIT-02149-XL'
  const market = 'ATVPDKIKX0DER'
  let price = 6.59
  const read = vi.spyOn(AmazonUS.prototype, 'partnerListing').mockImplementation(async () => ({
    sku,
    summaries: [{ marketplaceId: market, productType: 'SHIRT' }],
    attributes: {
      purchasable_offer: [
        {
          marketplace_id: market,
          currency: 'USD',
          audience: 'BZR',
          our_price: [{ schedule: [{ value_with_tax: price }] }],
        },
        {
          marketplace_id: market,
          currency: 'USD',
          audience: 'ALL',
          our_price: [{ schedule: [{ value_with_tax: 8.99 }] }],
        },
      ],
    },
    offers: [
      { marketplaceId: market, audience: { value: 'BZR' }, price: { amount: price, currency: 'USD' } },
    ],
  }))
  const patch = vi
    .spyOn(AmazonUS.prototype, 'partnerPatch')
    .mockImplementation(async (_seller, _sku, _body, preview, onSend) => {
      if (preview) return { accepted: true, reference: null, outcome: 'VALID' }
      onSend?.()
      price = 6.09
      return { accepted: true, reference: 'amazon-fixture', outcome: 'ACCEPTED' }
    })
  const quotes = vi
    .spyOn(AmazonUS.prototype, 'listingPrices')
    .mockResolvedValue([{ sku, asin: null, price: 6.59 }])
  const input = {
    id: '310d1376-b6fe-4426-b450-fa71c4a7cc02',
    sku,
    audience: 'BZR',
    expectedCents: 659,
    cents: 609,
  }
  const post = (body: object) =>
    app.request(
      '/api/connections/amazon/prices',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    )
  const quote = () =>
    app.request(
      '/api/connections/amazon/prices/quotes',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ skus: [sku], audience: 'BZR' }),
      },
      env,
    )
  const history = () => app.request('/api/connections/amazon/prices', {}, env)
  try {
    db.exec(
      "INSERT INTO title_audit_store VALUES(1,'SELLERA',0); UPDATE accounts SET role='admin' WHERE id='bob'",
    )
    expect((await post(input)).status).toBe(403)
    expect((await quote()).status).toBe(403)
    expect((await history()).status).toBe(403)
    expect(read).not.toHaveBeenCalled()
    expect(quotes).not.toHaveBeenCalled()
    role = 'admin'
    expect(await (await quote()).json()).toEqual({ quotes: [{ sku, asin: null, price: 6.59 }] })
    expect(patch).not.toHaveBeenCalled()
    const response = await post(input)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'CONFIRMED', reference: 'amazon-fixture' })
    expect(await (await history()).json()).toMatchObject({
      items: [{ id: input.id, sku, createdAt: expect.any(Number), status: 'CONFIRMED' }],
    })
    const oldPage = await app.request(
      '/api/connections/amazon/prices/manage?request=' + input.id,
      {},
      env,
    )
    expect(oldPage.headers.get('location')).toBe('/settings?tab=amazon-prices&request=' + input.id)
    expect(patch.mock.calls.map(([, , body, preview]) => [preview, body])).toEqual([
      [
        true,
        {
          productType: 'PRODUCT',
          patches: [
            {
              op: 'merge',
              path: '/attributes/purchasable_offer',
              value: [
                {
                  marketplace_id: market,
                  currency: 'USD',
                  audience: 'BZR',
                  our_price: [{ schedule: [{ value_with_tax: 6.09 }] }],
                },
              ],
            },
          ],
        },
      ],
      [false, patch.mock.calls[0][2]],
    ])
    expect(await (await post(input)).json()).toMatchObject({ status: 'CONFIRMED' })
    expect((await post({ ...input, cents: 599 })).status).toBe(409)
    expect(await (await post({ ...input, id: crypto.randomUUID() })).json()).toMatchObject({
      status: 'REJECTED',
      outcome: 'CURRENT_VALUE_CHANGED',
    })
    expect(patch).toHaveBeenCalledTimes(2)
    patch.mockImplementationOnce(async () => ({ accepted: false, reference: null, outcome: 'INVALID' }))
    expect(
      await (await post({ ...input, id: crypto.randomUUID(), expectedCents: 609, cents: 599 })).json(),
    ).toMatchObject({ status: 'REJECTED', outcome: 'VALIDATION_INVALID' })
    expect(patch).toHaveBeenCalledTimes(3)
    expect(patch.mock.calls[2][3]).toBe(true)
    patch
      .mockResolvedValueOnce({ accepted: false, reference: null, outcome: 'AMAZON_HTTP_400' })
      .mockResolvedValueOnce({ accepted: true, reference: null, outcome: 'VALID' })
      .mockImplementationOnce(async (_seller, _sku, _body, _preview, onSend) => {
        onSend?.()
        price = 5.99
        return { accepted: true, reference: 'amazon-replace', outcome: 'ACCEPTED' }
      })
    expect(
      await (await post({ ...input, id: crypto.randomUUID(), expectedCents: 609, cents: 599 })).json(),
    ).toMatchObject({ status: 'CONFIRMED', reference: 'amazon-replace' })
    expect(
      patch.mock.calls
        .slice(3)
        .map(([, , body, preview]) => [preview, (body as { patches: { op: string }[] }).patches[0].op]),
    ).toEqual([
      [true, 'merge'],
      [true, 'replace'],
      [false, 'replace'],
    ])
  } finally {
    read.mockRestore()
    patch.mockRestore()
    quotes.mockRestore()
    db.close()
  }
})
