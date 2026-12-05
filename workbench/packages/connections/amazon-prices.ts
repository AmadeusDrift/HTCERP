import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { AmazonUS } from '../amazon/adapter'
import { PublicError } from '../contracts/errors'
import { sourceConnection } from '../inventory-sync/source'
import { priceInput } from '../partner-api/permissions'
import { changeFor, livePriceCents } from '../partner-api/writes'
import { latestShirtPriceBatch, startShirtPriceBatch } from './amazon-price-batches'

const inputSchema = priceInput.extend({ id: z.uuid() })
const listingFields = 'summaries,attributes,fulfillmentAvailability,offers'
type PriceChange = {
  id: string
  seller: string
  connection_revision: string
  actor_id: string
  sku: string
  audience: 'ALL' | 'BZR'
  expected_cents: number
  target_cents: number
  status: 'SENDING' | 'CONFIRMED' | 'REJECTED' | 'ACCEPTED' | 'UNKNOWN'
  outcome: string | null
  reference: string | null
  created_at: number
  updated_at: number
}

const view = (row: PriceChange) => ({
  id: row.id,
  sku: row.sku,
  audience: row.audience,
  expectedCents: row.expected_cents,
  cents: row.target_cents,
  status: row.status,
  outcome: row.outcome,
  reference: row.reference,
  createdAt: row.created_at,
})
const find = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM internal_amazon_price_changes WHERE id=?').bind(id).first<PriceChange>()
const finish = (
  db: D1Database,
  row: PriceChange,
  status: PriceChange['status'],
  outcome: string,
  reference?: string | null,
) =>
  db
    .prepare(`UPDATE internal_amazon_price_changes SET status=?,outcome=?,reference=coalesce(?,reference),updated_at=?
    WHERE id=? AND status=? RETURNING *`)
    .bind(status, outcome, reference ?? null, Date.now(), row.id, row.status)
    .first<PriceChange>()
const conflict = () => new PublicError('CONFLICT', '此请求编号已使用，或该报价已有尚未核实的改价。', 409)

function priceDiagnostics(
  listing: unknown,
  input: { sku: string; audience: 'ALL' | 'BZR'; cents: number; expectedCents: number },
) {
  const configuredCents = changeFor(listing, 'price.write', input)?.change.value ?? null
  const issues = z
    .object({
      issues: z
        .array(
          z.object({
            code: z.string(),
            message: z.string(),
            attributeNames: z.array(z.string()).optional(),
          }),
        )
        .optional(),
    })
    .safeParse(listing)
  const pricingIssues = (issues.success ? (issues.data.issues ?? []) : [])
    .filter(
      (issue) =>
        issue.attributeNames?.includes('purchasable_offer') || /pric|offer/i.test(issue.message),
    )
    .slice(0, 5)
    .map(({ code, message }) => ({ code, message: message.slice(0, 350) }))
  return { observedCents: livePriceCents(listing, input), configuredCents, pricingIssues }
}

export const amazonPrices = new Hono<AppEnv>()
amazonPrices.use('*', async (c, next) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可以核对或修改 Amazon 价格。', 403)
  await next()
})

amazonPrices.get('/manage', (c) => {
  const request = z.uuid().safeParse(c.req.query('request'))
  return c.redirect('/settings?tab=amazon-prices' + (request.success ? '&request=' + request.data : ''))
})

amazonPrices.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT * FROM internal_amazon_price_changes
    WHERE seller=(SELECT seller FROM title_audit_store WHERE singleton=1) ORDER BY created_at DESC,id DESC LIMIT 100`).all<PriceChange>()
  return c.json({ items: results.map(view) })
})

const quoteSchema = z
  .object({
    skus: z.array(priceInput.shape.sku).min(1).max(20),
    audience: priceInput.shape.audience,
  })
  .strict()
amazonPrices.post('/quotes', async (c) => {
  const parsed = quoteSchema.safeParse(await c.req.json())
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '每次可核对 1 至 20 个 SKU。', 400)
  const { identity, credentials } = await sourceConnection(c.env)
  const amazon = new AmazonUS(credentials, undefined, c.env.DB)
  const quotes = await amazon.listingPrices(
    identity.seller,
    [...new Set(parsed.data.skus)],
    parsed.data.audience,
  )
  return c.json({ quotes })
})

amazonPrices.get('/quotes/:sku/haul', async (c) => {
  const parsed = priceInput.shape.sku.safeParse(c.req.param('sku'))
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请提供有效的 SKU。', 400)
  const sku = parsed.data
  const { identity, credentials } = await sourceConnection(c.env)
  const amazon = new AmazonUS(credentials, undefined, c.env.DB)
  const listing = await amazon.partnerListing(
    identity.seller,
    sku,
    'summaries,attributes,fulfillmentAvailability,offers,issues',
  )
  const input = { sku, audience: 'BZR' as const, cents: 1, expectedCents: 1 }
  return c.json({ sku, ...priceDiagnostics(listing, input) })
})

amazonPrices.get('/shirt-batches', async (c) => c.json({ batch: await latestShirtPriceBatch(c.env.DB) }))

amazonPrices.post('/shirt-batches', async (c) => {
  const schema = priceInput
    .pick({ cents: true, expectedCents: true })
    .refine((input) => input.cents < input.expectedCents)
  const parsed = schema.safeParse(await c.req.json())
  if (!parsed.success)
    throw new PublicError('INVALID_INPUT', '请填写高于目标价的原价，价格单位为美分。', 400)
  return c.json(
    {
      batch: await startShirtPriceBatch(
        c.env,
        c.var.actor.id,
        parsed.data.expectedCents,
        parsed.data.cents,
      ),
    },
    202,
  )
})

amazonPrices.post('/', async (c) => {
  const parsed = inputSchema.safeParse(await c.req.json())
  if (!parsed.success)
    throw new PublicError(
      'INVALID_INPUT',
      '请提供请求编号、SKU、报价渠道、原价及目标价格（美分）。',
      400,
    )
  const { id, ...input } = parsed.data
  const actor = c.var.actor.id
  const db = c.env.DB
  const { identity, credentials } = await sourceConnection(c.env)
  const now = Date.now()
  const row = await db
    .prepare(`INSERT OR IGNORE INTO internal_amazon_price_changes
    (id,seller,connection_revision,actor_id,sku,audience,expected_cents,target_cents,status,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,?,'SENDING',?,? WHERE NOT EXISTS(
      SELECT 1 FROM internal_amazon_price_batch_items i JOIN internal_amazon_price_batches b ON b.id=i.batch_id
      WHERE b.seller=? AND i.sku=? AND ?='BZR' AND b.status IN ('QUEUED','SCANNING','SUBMITTING','PROCESSING','VERIFYING','UNKNOWN')
      AND i.status IN ('QUEUED','MATCH','READY','FEED_READY','ACCEPTED'))
    RETURNING *`)
    .bind(
      id,
      identity.seller,
      identity.revision,
      actor,
      input.sku,
      input.audience,
      input.expectedCents,
      input.cents,
      now,
      now,
      identity.seller,
      input.sku,
      input.audience,
    )
    .first<PriceChange>()
  if (!row) {
    const previous = await find(db, id)
    if (
      !previous ||
      previous.actor_id !== actor ||
      previous.seller !== identity.seller ||
      previous.sku !== input.sku ||
      previous.audience !== input.audience ||
      previous.expected_cents !== input.expectedCents ||
      previous.target_cents !== input.cents
    )
      throw conflict()
    return c.json(view(previous))
  }

  const amazon = new AmazonUS(credentials, undefined, db, {
    owner: 'internal-price:' + actor,
    shouldContinue: async () => {
      await sourceConnection(c.env, identity)
      return !!(await db
        .prepare("SELECT 1 FROM accounts WHERE id=? AND active=1 AND role='admin'")
        .bind(actor)
        .first())
    },
  })
  const fetchListing = () => amazon.partnerListing(identity.seller, input.sku, listingFields)
  const record = async (status: PriceChange['status'], outcome: string, reference?: string | null) => {
    const saved = await finish(db, row, status, outcome, reference)
    if (!saved) throw conflict()
    return c.json(view(saved))
  }
  let sent = false
  try {
    const raw = await fetchListing()
    const current = changeFor(raw, 'price.write', input)
    if (!current) return record('REJECTED', 'OFFER_NOT_ELIGIBLE')
    if (
      current.change.value !== input.expectedCents ||
      livePriceCents(raw, input) !== input.expectedCents
    )
      return record('REJECTED', 'CURRENT_VALUE_CHANGED')
    if (input.cents === input.expectedCents) return record('CONFIRMED', 'ALREADY_AT_TARGET')
    let issue = ''
    const patchFor = (op: 'merge' | 'replace') => ({
      productType: 'PRODUCT',
      patches: [{ ...current.change.patch, op }],
    })
    const preview = (patch: ReturnType<typeof patchFor>) =>
      amazon.partnerPatch(identity.seller, input.sku, patch, true, undefined, (diagnostic) => {
        issue = diagnostic
      })
    let patch = patchFor('merge')
    let validation = await preview(patch)
    if (validation.outcome === 'AMAZON_HTTP_400') {
      const mergeIssue = issue
      issue = ''
      patch = patchFor('replace')
      validation = await preview(patch)
      if (!validation.accepted && !issue) issue = mergeIssue
    }
    if (validation.outcome === 'ACCEPTED')
      return record('UNKNOWN', 'UNEXPECTED_PREVIEW_ACCEPTED', validation.reference)
    if (!validation.accepted)
      return record(
        'REJECTED',
        'VALIDATION_' + validation.outcome + (issue ? ' · ' + issue : ''),
        validation.reference,
      )
    const before = await fetchListing()
    if (
      JSON.stringify(changeFor(before, 'price.write', input)) !== JSON.stringify(current) ||
      livePriceCents(before, input) !== input.expectedCents
    )
      return record('REJECTED', 'CURRENT_VALUE_CHANGED')
    const result = await amazon.partnerPatch(identity.seller, input.sku, patch, false, () => {
      sent = true
    })
    if (!result.accepted) return record('REJECTED', 'AMAZON_' + result.outcome, result.reference)
    const observed = await fetchListing()
      .then((raw) => livePriceCents(raw, input))
      .catch(() => null)
    return observed === input.cents
      ? record('CONFIRMED', 'LIVE_TARGET_OBSERVED', result.reference)
      : record('ACCEPTED', 'AWAITING_LIVE_PRICE', result.reference)
  } catch {
    return record(sent ? 'UNKNOWN' : 'REJECTED', sent ? 'CHECK_AMAZON_BEFORE_RETRY' : 'PRECHECK_FAILED')
  }
})

amazonPrices.get('/:id', async (c) => {
  const row = await find(c.env.DB, c.req.param('id'))
  if (!row) throw new PublicError('NOT_FOUND', '找不到这个改价请求。', 404)
  return c.json(view(row))
})

amazonPrices.post('/:id/reconcile', async (c) => {
  const db = c.env.DB
  let row = await find(db, c.req.param('id'))
  if (!row) throw new PublicError('NOT_FOUND', '找不到这个改价请求。', 404)
  if (row.status === 'SENDING' && row.updated_at < Date.now() - 5 * 60000) {
    row = (await finish(db, row, 'UNKNOWN', 'CHECK_AMAZON_BEFORE_RETRY')) ?? row
  }
  if (!['ACCEPTED', 'UNKNOWN'].includes(row.status)) return c.json(view(row))
  const expected = { seller: row.seller, revision: row.connection_revision }
  const { credentials } = await sourceConnection(c.env, expected)
  const amazon = new AmazonUS(credentials, undefined, db)
  const listing = await amazon.partnerListing(
    row.seller,
    row.sku,
    'summaries,attributes,fulfillmentAvailability,offers,issues',
  )
  const input = {
    sku: row.sku,
    audience: row.audience,
    cents: row.target_cents,
    expectedCents: row.expected_cents,
  }
  const observedCents = livePriceCents(listing, input)
  if (observedCents !== row.target_cents)
    return c.json({ ...view(row), ...priceDiagnostics(listing, input) })
  const saved = await finish(db, row, 'CONFIRMED', 'LIVE_TARGET_OBSERVED')
  return c.json(view(saved ?? row))
})
