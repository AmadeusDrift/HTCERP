import { z } from 'zod'
import { AmazonUS } from '../amazon/adapter'
import { PublicError } from '../contracts/errors'
import { listingRows } from '../partner-api/reads'
import { amazonSalesValue, amazonSalesWindow } from '../store-sales/amazon-metrics'
import { lowRatingsQuery } from '../weekly-feedback/low-ratings-query'
import { artifactInput } from './read-artifacts'

const hasControlChar = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
const sku = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine((s) => !['.', '..'].includes(s) && !hasControlChar(s))
const asin = z
  .string()
  .trim()
  .regex(/^[A-Z0-9]{10}$/)
const cursor = z.string().min(1).max(1500).optional()
const kioskId = z
  .string()
  .min(1)
  .max(250)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/)
const inputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sales'), day: z.iso.date(), sku: sku.optional() }).strict(),
  z.object({ kind: z.literal('listing'), sku }).strict(),
  z
    .object({
      kind: z.literal('audit'),
      from: z.iso.datetime({ offset: true }),
      through: z.iso.datetime({ offset: true }),
      haul: z.boolean(),
      cursor,
    })
    .strict(),
  z
    .object({
      kind: z.literal('listings'),
      from: z.iso.datetime({ offset: true }),
      through: z.iso.datetime({ offset: true }),
      cursor,
    })
    .strict(),
  z.object({ kind: z.literal('catalog'), query: z.string().trim().min(1).max(100), cursor }).strict(),
  z.object({ kind: z.literal('offer'), asin }).strict(),
  z
    .object({
      kind: z.literal('feedback'),
      asin,
      sort: z.enum(['MENTIONS', 'STAR_RATING_IMPACT']).default('MENTIONS'),
    })
    .strict(),
  z.object({ kind: z.literal('image'), asin }).strict(),
  z
    .object({ kind: z.literal('review-submit'), start: z.iso.date(), end: z.iso.date(), cursor })
    .strict(),
  z.object({ kind: z.literal('review-status'), id: kioskId }).strict(),
  z.object({ kind: z.literal('review-document'), id: kioskId }).strict(),
  z
    .object({
      kind: z.literal('weekly-listings'),
      from: z.iso.datetime({ offset: true }),
      through: z.iso.datetime({ offset: true }),
      cursor,
    })
    .strict(),
  z.object({ kind: z.literal('weekly-asins'), asins: z.array(asin).min(1).max(20), cursor }).strict(),
  z
    .object({
      kind: z.literal('weekly-skus'),
      skus: z
        .array(sku)
        .min(1)
        .max(20)
        .refine((values) => values.length === 1 || values.every((s) => !s.includes(','))),
    })
    .strict(),
  z
    .object({
      kind: z.literal('fee-prices'),
      skus: z
        .array(sku.refine((s) => !s.includes(',')))
        .min(1)
        .max(20),
    })
    .strict(),
  z
    .object({
      kind: z.literal('fees'),
      items: z
        .array(z.object({ sku, price: z.number().positive().max(1000000) }).strict())
        .min(1)
        .max(20),
    })
    .strict(),
  z
    .object({ kind: z.literal('inventory-delta'), from: z.iso.datetime({ offset: true }), cursor })
    .strict(),
  artifactInput,
])
export type RemoteReadInput = z.infer<typeof inputSchema>
export const parseReadInput = (raw: unknown) => inputSchema.parse(raw)
const badRequest = () => new PublicError('INVALID_INPUT', 'U4 查询时间范围无效。', 400)
const invalid = () => new PublicError('DATA_INCOMPLETE', 'U4 返回的查询结果无法验证。', 502, 'amazon')

export function validateReadWindow(input: RemoteReadInput, now = Date.now()) {
  if (input.kind === 'sales') amazonSalesWindow(input.day, now)
  if (
    (input.kind === 'audit' || input.kind === 'weekly-listings') &&
    !(Date.parse(input.through) >= Date.parse(input.from) && Date.parse(input.through) <= now)
  )
    throw badRequest()
  if (
    input.kind === 'review-submit' &&
    !(
      input.start <= input.end &&
      Date.parse(input.end) <= now &&
      Date.parse(input.end) - Date.parse(input.start) <= 6 * 86400000
    )
  )
    throw badRequest()
  if (input.kind === 'listings') {
    const from = Date.parse(input.from),
      through = Date.parse(input.through)
    if (
      !(
        from >= now - 700 * 86_400_000 &&
        through > from &&
        through - from <= 7 * 86_400_000 &&
        through <= now - 120_000
      )
    )
      throw badRequest()
  }
  return input
}

async function read(
  amazon: AmazonUS,
  input: RemoteReadInput,
  seller: string,
  requestedAt: number,
): Promise<unknown> {
  switch (input.kind) {
    case 'sales': {
      const { window, until } = amazonSalesWindow(input.day, requestedAt)
      const data = await amazon.partnerSales(window.start, new Date(until).toISOString(), input.sku)
      return amazonSalesValue({ date: input.day, sku: input.sku }, data, window, until, requestedAt)
    }
    case 'listing':
      return amazon.listingIssues(seller, input.sku)
    case 'audit':
      return amazon.auditListings(
        seller,
        Date.parse(input.from),
        Date.parse(input.through),
        input.cursor,
        input.haul,
      )
    case 'listings': {
      const from = new Date(input.from).toISOString(),
        through = new Date(input.through).toISOString()
      const data = await amazon.partnerListings(seller, from, through, input.cursor)
      if (input.cursor && input.cursor === data.nextToken)
        throw new PublicError(
          'UPSTREAM_CURSOR_LOOP',
          'Amazon 返回重复分页游标，当前范围未完成。',
          502,
          'amazon',
          true,
        )
      return {
        items: listingRows(data, seller, from, through),
        nextToken: data.nextToken ?? null,
        numberOfResults: data.numberOfResults,
      }
    }
    case 'catalog':
      return amazon.search(input.query, 10, input.cursor)
    case 'offer':
      return amazon.offer(input.asin)
    case 'feedback':
      return amazon.reviewTopics(input.asin, input.sort)
    case 'image':
      return amazon.mainImageByAsin(input.asin, true)
    case 'review-submit':
      return amazon.submitDataKioskQuery(lowRatingsQuery(input.start, input.end), input.cursor)
    case 'review-status':
      return amazon.dataKioskQueryStatus(input.id)
    case 'review-document':
      return amazon.dataKioskDocumentUrl(input.id)
    case 'weekly-listings':
      return amazon.feedbackListings(
        seller,
        Date.parse(input.from),
        Date.parse(input.through),
        input.cursor,
      )
    case 'weekly-asins':
      return amazon.feedbackListingsByAsin(seller, input.asins, input.cursor)
    case 'weekly-skus':
      return amazon.feedbackListingsBySku(seller, input.skus)
    case 'fee-prices':
      return amazon.haulPricesForFees(seller, input.skus)
    case 'fees':
      return amazon.fbaFeesForSkus(input.items)
    case 'inventory-delta':
      return amazon.inventoryChanges(Date.parse(input.from), input.cursor)
    default:
      throw invalid()
  }
}

type RequestSpec = { url: string; method: 'GET' | 'POST'; body?: string }

function getReadRequest(
  operation: RemoteReadInput['kind'],
  input: URL | Request | string,
  init?: RequestInit,
): RequestSpec {
  const url = new URL(String(input))
  const method = ['review-submit', 'fees'].includes(operation) ? 'POST' : 'GET'
  if (
    (init?.method ?? 'GET') !== method ||
    url.origin !== 'https://sellingpartnerapi-na.amazon.com' ||
    url.username ||
    url.password ||
    (method === 'POST' && typeof init?.body !== 'string')
  )
    throw invalid()
  return { url: url.toString(), method, ...(method === 'POST' && { body: init?.body as string }) }
}

/** Reuse the actual adapter to construct the request. The planning transport never calls fetch. */
export async function planRemoteRequest(input: RemoteReadInput, seller: string, requestedAt: number) {
  let request: RequestSpec | undefined
  let calls = 0
  const transport: typeof fetch = async (address, init) => {
    calls++
    request = getReadRequest(input.kind, address, init)
    return new Response(null, { status: 503 })
  }
  try {
    await read(AmazonUS.forRecordedRead(transport), input, seller, requestedAt)
  } catch (error) {
    if (
      calls !== 1 ||
      !request ||
      !(error instanceof PublicError) ||
      error.code !== 'SOURCE_UNAVAILABLE'
    )
      throw error
    return request
  }
  throw invalid()
}

export async function planRemoteRead(input: RemoteReadInput, seller: string, requestedAt: number) {
  return (await planRemoteRequest(input, seller, requestedAt)).url
}

export const protocol4Reads = [
  'review-submit',
  'review-status',
  'review-document',
  'review-file',
  'image-file',
  'fees',
  'inventory-delta',
]
export const remoteNeedsProtocol4 = (kind: RemoteReadInput['kind']) => protocol4Reads.includes(kind)

/** Validate and project the response with the same code that parses U2 responses. */
export async function replayRemoteRead(
  input: RemoteReadInput,
  seller: string,
  expectedUrl: string,
  status: number,
  body: unknown,
  requestedAt: number,
) {
  const planned = await planRemoteRequest(input, seller, requestedAt)
  if (planned.url !== expectedUrl) throw invalid()
  let used = false
  const transport: typeof fetch = async (url, init) => {
    const request = getReadRequest(input.kind, url, init)
    if (used || request.url !== expectedUrl || request.body !== planned.body) throw invalid()
    used = true
    return [204, 205, 304].includes(status)
      ? new Response(null, { status })
      : Response.json(body ?? null, { status })
  }
  return read(AmazonUS.forRecordedRead(transport), input, seller, requestedAt)
}
