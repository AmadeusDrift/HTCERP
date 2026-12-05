import { expect, it, vi } from 'vitest'
import { AmazonUS } from '../../packages/amazon/adapter'
import {
  parseReadInput,
  planRemoteRead,
  replayRemoteRead,
} from '../../packages/remote-amazon/read-catalog'
import { amazonSalesValue, amazonSalesWindow } from '../../packages/store-sales/amazon-metrics'

const now = Date.parse('2026-12-04T14:15:59.000Z')
const marketplaceId = 'ATVPDKIKX0DER'
const asin = 'B000000001'

it('uses identical catalogue, offer and image projections with direct and remotely supplied responses', async () => {
  const imageUrl = 'https://m.media-amazon.com/images/I/example.png'
  const cases = [
    {
      input: { kind: 'catalog', query: 'organizer' },
      body: { items: [{ asin, summaries: [{ marketplaceId, itemName: 'Organizer' }] }] },
      invoke: (amazon: AmazonUS) => amazon.search('organizer', 10),
    },
    {
      input: { kind: 'offer', asin },
      body: { payload: { Offers: [{ ListingPrice: { Amount: 9.5, CurrencyCode: 'USD' } }] } },
      invoke: (amazon: AmazonUS) => amazon.offer(asin),
    },
    {
      input: { kind: 'image', asin },
      body: {
        asin,
        images: [{ marketplaceId, images: [{ variant: 'MAIN', link: imageUrl, height: 1500 }] }],
      },
      invoke: (amazon: AmazonUS) => amazon.mainImageByAsin(asin, true),
    },
  ]
  for (const entry of cases) {
    const directFetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'fixture' }))
      .mockResolvedValueOnce(Response.json(entry.body))
    const expected = await entry.invoke(
      new AmazonUS(
        { SP_CLIENT_ID: 'ID', SP_CLIENT_SECRET: 'SECRET', SP_REFRESH_TOKEN: 'TOKEN' },
        directFetch,
      ),
    )
    const input = parseReadInput(entry.input)
    const address = await planRemoteRead(input, 'U4FIXTURESELLER', now)
    expect(address).toBe(String(directFetch.mock.calls[1][0]))
    expect(await replayRemoteRead(input, 'U4FIXTURESELLER', address, 200, entry.body, now)).toEqual(
      expected,
    )
  }
})

it('uses the same Amazon request and parser for U2 and U4 sales', async () => {
  const input = parseReadInput({ kind: 'sales', day: '2026-12-03' })
  const body = {
    payload: [
      {
        interval: '2026-12-03T08:00:00.000Z--2026-12-04T08:00:00.000Z',
        unitCount: 6,
        orderItemCount: 4,
        totalSales: { amount: 29.5, currencyCode: 'USD' },
      },
    ],
  }
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'U2-fixture' }))
    .mockResolvedValueOnce(Response.json(body))
  const direct = new AmazonUS(
    { SP_CLIENT_ID: 'U2-ID', SP_CLIENT_SECRET: 'U2-SECRET', SP_REFRESH_TOKEN: 'U2-REFRESH' },
    send,
  )
  const value = await direct.partnerSales('2026-12-03T08:00:00.000Z', '2026-12-04T08:00:00.000Z')
  const url = await planRemoteRead(input, 'U4FIXTURESELLER', now)
  expect(url).toBe(String(send.mock.calls[1][0]))
  const { window, until } = amazonSalesWindow('2026-12-03', now)
  expect(await replayRemoteRead(input, 'U4FIXTURESELLER', url, 200, body, now)).toEqual(
    amazonSalesValue({ date: '2026-12-03' }, value, window, until, now),
  )
  await expect(
    replayRemoteRead(input, 'U4FIXTURESELLER', url + '&sku=other', 200, body, now),
  ).rejects.toMatchObject({ code: 'DATA_INCOMPLETE' })
})

it('freezes an in-progress business day at the same cutoff for both paths', async () => {
  const input = parseReadInput({ kind: 'sales', day: '2026-12-04', sku: 'A-JIT' })
  const request = await planRemoteRead(input, 'U4FIXTURESELLER', now)
  const { window, until } = amazonSalesWindow('2026-12-04', now)
  expect(new URL(request).searchParams.get('interval')).toBe(
    `${window.start}--${new Date(until).toISOString()}`,
  )
  expect(new URL(request).searchParams.get('sku')).toBe('A-JIT')
})

it('binds listing reads to the U4 seller, preserves the issue query, and normalizes feedback permission errors', async () => {
  const listing = parseReadInput({ kind: 'listing', sku: 'TEST/BLUE' })
  const url = new URL(await planRemoteRead(listing, 'U4FIXTURESELLER', now))
  expect(url.pathname).toBe('/listings/2021-08-01/items/U4FIXTURESELLER/TEST%2FBLUE')
  expect(url.searchParams.get('includedData')).toBe('summaries,issues')
  expect(() => parseReadInput({ kind: 'listing', sku: 'TEST', seller: 'U2' })).toThrow()
  const feedback = parseReadInput({ kind: 'feedback', asin: 'B000000001' })
  const request = await planRemoteRead(feedback, 'U4FIXTURESELLER', now)
  await expect(
    replayRemoteRead(feedback, 'U4FIXTURESELLER', request, 403, {}, now),
  ).rejects.toMatchObject({ code: 'FEEDBACK_FORBIDDEN' })
  await expect(
    replayRemoteRead(feedback, 'U4FIXTURESELLER', request, 204, null, now),
  ).resolves.toMatchObject({ asin: 'B000000001', topics: [] })
})
