import type { WorkflowStep } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { AmazonUS } from '../../packages/amazon/adapter'
import {
  latestShirtPriceBatch,
  shirtPriceBatchWorkflow,
  startShirtPriceBatch,
} from '../../packages/connections/amazon-price-batches'
import { investigationFixture } from './assistant-run-fixture'

it('scans unsold catalog SKUs, changes only the eligible Haul price and retains the Amazon receipt', async () => {
  const { db, env: base, create } = investigationFixture()
  const env = { ...base, RUNNER: { create } as unknown as typeof base.RUNNER }
  const market = 'ATVPDKIKX0DER'
  const matching = 'HUC.TX-BLACK-JIT-01001-XL'
  const atTarget = 'HUC.TX-BLACK-JIT-01002-XL'
  const mismatch = 'HUC.TX-BLACK-JIT-01003-XL'
  const regular = 'HUC.TX-BLACK-JIT-01004-XL'
  const outside = 'HUC.BAG-BLACK-JIT-01005'
  const prior = 'HUC.TX-BLACK-JIT-01006-XL'
  const details = vi
    .spyOn(AmazonUS.prototype, 'priceListingDetails')
    .mockImplementation(async (_seller, skus) =>
      skus.map((sku) => ({
        sku,
        summaries: [{ marketplaceId: market, productType: 'SHIRT' }],
        attributes: {
          purchasable_offer: [
            {
              currency: 'USD',
              marketplace_id: market,
              audience: 'BZR',
              our_price: [
                { schedule: [{ value_with_tax: sku === mismatch || sku === atTarget ? 6.09 : 6.59 }] },
              ],
            },
          ],
        },
        offers: [
          {
            marketplaceId: market,
            audience: { value: sku === regular ? 'ALL' : 'BZR' },
            price: { currency: 'USD', amount: sku === atTarget ? 6.09 : 6.59 },
          },
        ],
      })),
    )
  const upload = vi.spyOn(AmazonUS.prototype, 'uploadPriceFeed').mockResolvedValue('document-fixture')
  const send = vi.spyOn(AmazonUS.prototype, 'submitPriceFeed').mockResolvedValue('4321')
  const status = vi.spyOn(AmazonUS.prototype, 'priceFeedStatus').mockResolvedValue({
    processingStatus: 'DONE',
    resultFeedDocumentId: 'result-fixture',
  })
  const report = vi.spyOn(AmazonUS.prototype, 'priceFeedReport').mockResolvedValue({
    header: { feedId: '4321', sellerId: 'SELLERA' },
    summary: { messagesProcessed: 1, messagesAccepted: 1 },
    issues: [],
  })
  const prices = vi
    .spyOn(AmazonUS.prototype, 'listingPrices')
    .mockImplementation(async (_seller, skus) => skus.map((sku) => ({ sku, asin: null, price: 6.09 })))
  const step = {
    do: (_name: string, ...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
    sleep: async () => {},
  } as unknown as WorkflowStep
  try {
    db.exec(`INSERT INTO title_audit_store VALUES(1,'SELLERA',0);
      UPDATE accounts SET role='admin' WHERE id='bob';
      INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team) VALUES('SELLERA','ATVPDKIKX0DER','HUC.','c');
      INSERT INTO weekly_feedback_runs(id,seller,marketplace,week,started,status)
      VALUES('shirt-listings','SELLERA','ATVPDKIKX0DER','2026-11-16','now','done');`)
    const insert = db.prepare(
      "INSERT INTO weekly_feedback_listings(run,sku,title,role) VALUES('shirt-listings',?,'Fixture','child')",
    )
    for (const sku of [matching, atTarget, mismatch, regular, outside, prior]) insert.run(sku)
    db.prepare(`INSERT INTO internal_amazon_price_changes
      (id,seller,connection_revision,actor_id,sku,audience,expected_cents,target_cents,status,created_at,updated_at)
      VALUES('prior','SELLERA','fixture','bob',?,'BZR',659,609,'ACCEPTED',0,0)`).run(prior)
    const batch = await startShirtPriceBatch(env, 'bob', 659, 609)
    expect((await startShirtPriceBatch(env, 'bob', 659, 609)).id).toBe(batch.id)
    await shirtPriceBatchWorkflow(env, step, batch.id)
    expect(send).toHaveBeenCalledExactlyOnceWith('document-fixture', 'JSON_LISTINGS_FEED')
    expect(JSON.parse(upload.mock.calls[0][0]).messages).toEqual([
      {
        messageId: 1,
        sku: matching,
        operationType: 'PATCH',
        productType: 'PRODUCT',
        patches: [
          {
            op: 'replace',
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
    ])
    expect(await latestShirtPriceBatch(env.DB)).toMatchObject({
      status: 'COMPLETE',
      counts: { CONFIRMED: 2, ALREADY_AT_TARGET: 1, OFFER_SETTINGS_DIFFER: 1, NO_OFFER: 1 },
      feeds: [{ id: '4321', status: 'DONE' }],
    })
    expect(
      db.prepare("SELECT status FROM internal_amazon_price_changes WHERE id='prior'").get()?.status,
    ).toBe('CONFIRMED')
  } finally {
    for (const mock of [details, upload, send, status, report, prices]) mock.mockRestore()
    db.close()
  }
})
