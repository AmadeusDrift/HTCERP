import { z } from 'zod'
import { sourceMarket } from '../inventory-sync/source'
import { changeFor, livePriceCents } from '../partner-api/writes'

export const priceFeedType = 'JSON_LISTINGS_FEED'
export const priceFeedContentType = 'application/json; charset=UTF-8'
export type BulkShirtPrice = { expectedCents: number; cents: number }

export function shirtPriceMatch(raw: unknown, sku: string, price: BulkShirtPrice) {
  const input = { sku, audience: 'BZR' as const, ...price }
  const observed = livePriceCents(raw, input)
  if (observed === null) return 'NO_OFFER'
  if (observed === price.cents) return 'ALREADY_AT_TARGET'
  if (observed !== price.expectedCents) return 'OTHER_PRICE'
  const current = changeFor(raw, 'price.write', input)
  return current?.change.value === price.expectedCents ? 'MATCH' : 'OFFER_SETTINGS_DIFFER'
}

export function shirtPriceFeed(seller: string, skus: readonly string[], cents: number) {
  return {
    header: { sellerId: seller, version: '2.0', issueLocale: 'en_US' },
    messages: skus.map((sku, index) => ({
      messageId: index + 1,
      sku,
      operationType: 'PATCH',
      productType: 'PRODUCT',
      patches: [
        {
          op: 'replace',
          path: '/attributes/purchasable_offer',
          value: [
            {
              marketplace_id: sourceMarket,
              currency: 'USD',
              audience: 'BZR',
              our_price: [{ schedule: [{ value_with_tax: cents / 100 }] }],
            },
          ],
        },
      ],
    })),
  }
}

const processingReport = z.object({
  header: z.object({ feedId: z.string(), sellerId: z.string() }),
  summary: z.object({ messagesProcessed: z.number().int(), messagesAccepted: z.number().int() }),
  issues: z.array(
    z.object({
      messageId: z.number().int().optional(),
      code: z.string(),
      severity: z.string(),
      message: z.string(),
    }),
  ),
})

export function priceFeedResults(raw: unknown, feedId: string, seller: string, count: number) {
  const result = processingReport.parse(raw)
  const { header, summary, issues } = result
  const failures = new Map<number, string>()
  for (const issue of issues) {
    if (issue.severity !== 'ERROR' && issue.severity !== 'FATAL') continue
    if (!issue.messageId || issue.messageId < 1 || issue.messageId > count)
      throw new Error('FEED_REPORT_UNMAPPED_ERROR')
    failures.set(issue.messageId, (issue.code + ' · ' + issue.message).slice(0, 350))
  }
  if (
    header.feedId !== feedId ||
    header.sellerId !== seller ||
    summary.messagesProcessed !== count ||
    summary.messagesAccepted !== count - failures.size
  )
    throw new Error('FEED_REPORT_COUNT_MISMATCH')
  return failures
}
