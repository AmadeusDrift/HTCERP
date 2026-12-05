import type { WorkflowStep } from 'cloudflare:workers'
import { AmazonUS } from '../amazon/adapter'
import { PublicError } from '../contracts/errors'
import { sourceConnection, sourceMarket } from '../inventory-sync/source'
import type { OpsBindings } from '../operations/model'
import {
  priceFeedContentType,
  priceFeedResults,
  priceFeedType,
  shirtPriceFeed,
  shirtPriceMatch,
} from './amazon-price-feed'

export const shirtPriceBatchPrefix = 'amazon-shirt-prices-'
const scanSize = 240
const feedSize = 12000
const retry = { retries: { limit: 5, delay: '15 seconds', backoff: 'exponential' } } as const
const noRetry = { retries: { limit: 0, delay: '1 second' } } as const
const activeBatches = "'QUEUED','SCANNING','SUBMITTING','PROCESSING','VERIFYING','UNKNOWN'"
type Batch = {
  id: string
  seller: string
  revision: string
  actor_id: string
  expected_cents: number
  target_cents: number
  status: string
  error: string | null
  created_at: number
  updated_at: number
}

export const findShirtPriceBatch = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM internal_amazon_price_batches WHERE id=?').bind(id).first<Batch>()

export async function shirtPriceBatchView(db: D1Database, batch: Batch) {
  const [{ results }, feeds] = await Promise.all([
    db
      .prepare(
        'SELECT status,count(*) AS count FROM internal_amazon_price_batch_items WHERE batch_id=? GROUP BY status',
      )
      .bind(batch.id)
      .all<{ status: string; count: number }>(),
    db
      .prepare(
        'SELECT feed_id AS id,status FROM internal_amazon_price_batch_feeds WHERE batch_id=? ORDER BY number',
      )
      .bind(batch.id)
      .all<{ id: string | null; status: string }>(),
  ])
  return {
    id: batch.id,
    status: batch.status,
    error: batch.error,
    expectedCents: batch.expected_cents,
    cents: batch.target_cents,
    createdAt: batch.created_at,
    updatedAt: batch.updated_at,
    counts: Object.fromEntries(results.map((row) => [row.status, row.count])),
    feeds: feeds.results,
  }
}

export async function startShirtPriceBatch(
  env: OpsBindings,
  actor: string,
  expected: number,
  target: number,
) {
  const { identity } = await sourceConnection(env)
  const now = Date.now()
  const id = shirtPriceBatchPrefix + crypto.randomUUID()
  const batch = await env.DB.prepare(`INSERT OR IGNORE INTO internal_amazon_price_batches
    (id,seller,revision,actor_id,expected_cents,target_cents,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'QUEUED',?,?) RETURNING *`)
    .bind(id, identity.seller, identity.revision, actor, expected, target, now, now)
    .first<Batch>()
  if (!batch) {
    const current = await env.DB.prepare(`SELECT * FROM internal_amazon_price_batches
      WHERE seller=? AND status IN (${activeBatches}) LIMIT 1`)
      .bind(identity.seller)
      .first<Batch>()
    if (!current || current.expected_cents !== expected || current.target_cents !== target)
      throw new PublicError('CONFLICT', '此店铺已有尚未处理完的 T 恤改价批次。', 409)
    return shirtPriceBatchView(env.DB, current)
  }
  try {
    await env.RUNNER.create({ id, params: { runId: id } })
  } catch {
    const existing = await env.RUNNER.get(id)
      .then((instance) => instance.status())
      .catch(() => null)
    if (!existing) {
      await batchStatus(env.DB, id, 'FAILED', 'WORKFLOW_START_FAILED')
      throw new PublicError('SOURCE_UNAVAILABLE', '改价批次没有启动，请稍后重试。', 503)
    }
  }
  return shirtPriceBatchView(env.DB, batch)
}

export async function latestShirtPriceBatch(db: D1Database) {
  const row = await db
    .prepare(`SELECT * FROM internal_amazon_price_batches
    WHERE seller=(SELECT seller FROM title_audit_store WHERE singleton=1) ORDER BY created_at DESC LIMIT 1`)
    .first<Batch>()
  return row ? shirtPriceBatchView(db, row) : null
}

async function batchStatus(db: D1Database, id: string, status: string, error: string | null = null) {
  await db
    .prepare('UPDATE internal_amazon_price_batches SET status=?,error=?,updated_at=? WHERE id=?')
    .bind(status, error, Date.now(), id)
    .run()
}

async function seedBatch(db: D1Database, batch: Batch) {
  await db
    .prepare(`WITH candidates(sku) AS (
    SELECT i.sku FROM inventory_published_rows i JOIN inventory_source_current c ON c.generation=i.generation
    WHERE c.seller=?1 AND (upper(i.sku) GLOB 'HUBTX-BLACK-*' OR upper(i.sku) GLOB 'HUC.TX-BLACK-*')
    UNION SELECT f.sku FROM weekly_feedback_listings f JOIN weekly_feedback_runs w ON w.id=f.run
    WHERE w.seller=?1 AND w.marketplace=?2 AND (upper(f.sku) GLOB 'HUBTX-BLACK-*' OR upper(f.sku) GLOB 'HUC.TX-BLACK-*')
    UNION SELECT p.sku FROM performance_order_lines p WHERE p.seller=?1 AND p.connection_revision=?3
    AND (upper(p.sku) GLOB 'HUBTX-BLACK-*' OR upper(p.sku) GLOB 'HUC.TX-BLACK-*')
  )
  INSERT OR IGNORE INTO internal_amazon_price_batch_items(batch_id,sku,status)
  SELECT ?4,c.sku,CASE WHEN EXISTS(SELECT 1 FROM internal_amazon_price_changes ch
      WHERE ch.seller=?1 AND ch.sku=c.sku AND ch.audience='BZR' AND ch.status IN ('SENDING','ACCEPTED','UNKNOWN'))
    THEN 'PRIOR_SUBMISSION' ELSE 'QUEUED' END
  FROM candidates c
  WHERE length(c.sku) BETWEEN 1 AND 120 AND c.sku NOT GLOB '*[^A-Za-z0-9._-]*'
    AND (SELECT team FROM sku_team_prefixes t WHERE t.seller=?1 AND t.marketplace=?2
      AND instr(upper(c.sku),t.prefix)=1 ORDER BY length(t.prefix) DESC,t.prefix LIMIT 1)='c'`)
    .bind(batch.seller, sourceMarket, batch.revision, batch.id)
    .run()
  await batchStatus(db, batch.id, 'SCANNING')
}

async function skuPage(db: D1Database, id: string, state: string, cursor: string, limit = scanSize) {
  return (
    await db
      .prepare(`SELECT sku FROM internal_amazon_price_batch_items
    WHERE batch_id=? AND status=? AND sku>? ORDER BY sku LIMIT ?`)
      .bind(id, state, cursor, limit)
      .all<{ sku: string }>()
  ).results.map((row) => row.sku)
}

function updateStates(db: D1Database, id: string, states: Record<string, string>) {
  return db
    .prepare(`UPDATE internal_amazon_price_batch_items AS item SET status=value
    FROM json_each(?) s WHERE item.batch_id=? AND item.sku=s.key`)
    .bind(JSON.stringify(states), id)
    .run()
}

async function checkBatchActor(db: D1Database, actor: string) {
  if (
    !(await db
      .prepare("SELECT 1 FROM accounts WHERE id=? AND role='admin' AND active=1")
      .bind(actor)
      .first())
  )
    throw new Error('BATCH_ADMIN_CHANGED')
}

async function readPrices(
  env: OpsBindings,
  amazon: AmazonUS,
  batch: Batch,
  skus: string[],
  mode: 'match' | 'verify',
) {
  const states: Record<string, string> = {}
  const query = async (group: string[]) => {
    if (mode === 'verify') {
      const rows = await amazon.listingPrices(batch.seller, group, 'BZR')
      for (const row of rows)
        if (row.price !== null && Math.round(row.price * 100) === batch.target_cents)
          states[row.sku] = 'CONFIRMED'
      return
    }
    const rows = await amazon.priceListingDetails(batch.seller, group)
    const raw = new Map(rows.map((row) => [row.sku, row]))
    for (const sku of group)
      states[sku] = shirtPriceMatch(raw.get(sku), sku, {
        expectedCents: batch.expected_cents,
        cents: batch.target_cents,
      })
  }
  // The shared adapter paces the seller's SearchListingsItems calls.
  for (let offset = 0; offset < skus.length; offset += 60) {
    const groups = [0, 20, 40]
      .map((index) => skus.slice(offset + index, offset + index + 20))
      .filter((group) => group.length)
    const settled = await Promise.allSettled(groups.map(query))
    const failed = settled.find((item) => item.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  }
  await updateStates(env.DB, batch.id, states)
}

async function preparePriceFeed(env: OpsBindings, batch: Batch, number: number) {
  const { DB: db, ARCHIVE: archive } = env
  const key = `amazon-prices/${batch.id}/offer-feed-${number}.json`
  if (await archive.head(key)) return key
  const reserved = await db
    .prepare(`SELECT sku FROM internal_amazon_price_batch_items
    WHERE batch_id=? AND feed_number=? ORDER BY message_id`)
    .bind(batch.id, number)
    .all<{ sku: string }>()
  const skus = reserved.results.length
    ? reserved.results.map((row) => row.sku)
    : await skuPage(db, batch.id, 'READY', '', feedSize)
  if (!skus.length) return null
  if (!reserved.results.length) {
    await db
      .prepare(`UPDATE internal_amazon_price_batch_items AS item
      SET status='FEED_READY',feed_number=?,message_id=CAST(s.key AS INTEGER)+1
      FROM json_each(?) s WHERE item.batch_id=? AND item.sku=s.value AND item.status='READY'`)
      .bind(number, JSON.stringify(skus), batch.id)
      .run()
  }
  await archive.put(key, JSON.stringify(shirtPriceFeed(batch.seller, skus, batch.target_cents)))
  return key
}

async function submitPriceBatchFeed(
  env: OpsBindings,
  batch: Batch,
  number: number,
  key: string,
  step: WorkflowStep,
) {
  const { DB: db } = env
  const document = await step.do('upload-feed-' + number, retry, async () => {
    const { credentials } = await sourceConnection(env, batch)
    const payload = await env.ARCHIVE.get(key)
    if (!payload) throw new Error('BATCH_FEED_MISSING')
    return new AmazonUS(credentials, undefined, db).uploadPriceFeed(
      await payload.text(),
      priceFeedContentType,
    )
  })
  return step.do('submit-feed-' + number, noRetry, async () => {
    await checkBatchActor(db, batch.actor_id)
    const { credentials } = await sourceConnection(env, batch)
    const prior = await db
      .prepare('SELECT feed_id FROM internal_amazon_price_batch_feeds WHERE batch_id=? AND number=?')
      .bind(batch.id, number)
      .first<{ feed_id: string | null }>()
    if (prior?.feed_id) return prior.feed_id
    if (prior) throw new Error('FEED_SUBMISSION_UNCERTAIN')
    await db
      .prepare("INSERT INTO internal_amazon_price_batch_feeds VALUES(?,?,NULL,'SUBMITTING')")
      .bind(batch.id, number)
      .run()
    const id = await new AmazonUS(credentials, undefined, db).submitPriceFeed(document, priceFeedType)
    await db
      .prepare(
        "UPDATE internal_amazon_price_batch_feeds SET feed_id=?,status='PROCESSING' WHERE batch_id=? AND number=?",
      )
      .bind(id, batch.id, number)
      .run()
    return id
  })
}

async function receivePriceFeed(
  env: OpsBindings,
  batch: Batch,
  number: number,
  id: string,
  step: WorkflowStep,
) {
  const db = env.DB
  for (let poll = 0; poll < 90; poll++) {
    const result = await step.do(`poll-feed-${number}-${poll}`, retry, async () => {
      const { credentials } = await sourceConnection(env, batch)
      return new AmazonUS(credentials, undefined, db).priceFeedStatus(id)
    })
    if (result.processingStatus === 'DONE') {
      await step.do('read-feed-report-' + number, retry, async () => {
        if (!result.resultFeedDocumentId) throw new Error('FEED_REPORT_NOT_AVAILABLE')
        const { credentials } = await sourceConnection(env, batch)
        const raw = await new AmazonUS(credentials, undefined, db).priceFeedReport(
          result.resultFeedDocumentId,
        )
        const count =
          (await db
            .prepare(`SELECT count(*) AS count FROM internal_amazon_price_batch_items
          WHERE batch_id=? AND feed_number=?`)
            .bind(batch.id, number)
            .first<number>('count')) ?? 0
        const failed = priceFeedResults(raw, id, batch.seller, count)
        await db.batch([
          db
            .prepare(`UPDATE internal_amazon_price_batch_items AS item SET status='REJECTED',issue=s.value
            FROM json_each(?) s WHERE item.batch_id=? AND item.feed_number=? AND item.message_id=CAST(s.key AS INTEGER)`)
            .bind(JSON.stringify(Object.fromEntries(failed)), batch.id, number),
          db
            .prepare(`UPDATE internal_amazon_price_batch_items SET status='ACCEPTED'
            WHERE batch_id=? AND feed_number=? AND status='FEED_READY'`)
            .bind(batch.id, number),
          db
            .prepare(
              "UPDATE internal_amazon_price_batch_feeds SET status='DONE' WHERE batch_id=? AND number=?",
            )
            .bind(batch.id, number),
        ])
      })
      return
    }
    if (result.processingStatus === 'FATAL' || result.processingStatus === 'CANCELLED')
      throw new Error('AMAZON_FEED_' + result.processingStatus)
    await step.sleep(`wait-feed-${number}-${poll}`, '30 seconds')
  }
  throw new Error('AMAZON_FEED_PROCESSING_PENDING')
}

export async function shirtPriceBatchWorkflow(env: OpsBindings, step: WorkflowStep, id: string) {
  const { DB: db } = env
  const batch = await findShirtPriceBatch(db, id)
  if (!batch || batch.status === 'COMPLETE') return
  async function scan(amazon: AmazonUS, state: string, key: string, mode: 'match' | 'verify') {
    let cursor = ''
    for (let part = 0; ; part++) {
      const last = await step.do(key + '-' + part, retry, async () => {
        const skus = await skuPage(db, id, state, cursor)
        if (!skus.length) return null
        await readPrices(env, amazon, batch!, skus, mode)
        if (key === 'recheck') {
          await db
            .prepare(`UPDATE internal_amazon_price_batch_items SET status='READY'
            WHERE batch_id=? AND status='MATCH' AND sku IN(SELECT value FROM json_each(?))`)
            .bind(id, JSON.stringify(skus))
            .run()
        }
        return skus.at(-1) ?? null
      })
      if (!last) return
      cursor = last
    }
  }
  try {
    const { credentials } = await sourceConnection(env, batch)
    const amazon = new AmazonUS(credentials, undefined, db)
    await step.do('seed', retry, () => seedBatch(db, batch))
    await scan(amazon, 'QUEUED', 'scan', 'match')
    await scan(amazon, 'MATCH', 'recheck', 'match')
    await step.do('state-submitting', retry, () => batchStatus(db, id, 'SUBMITTING'))
    const submitted: { id: string; number: number }[] = []
    for (let number = 1; ; number++) {
      const key = await step.do('prepare-feed-' + number, retry, () =>
        preparePriceFeed(env, batch, number),
      )
      if (!key) break
      const feedId = await submitPriceBatchFeed(env, batch, number, key, step)
      submitted.push({ id: feedId, number })
    }
    await step.do('state-processing', retry, () => batchStatus(db, id, 'PROCESSING'))
    for (const feed of submitted) await receivePriceFeed(env, batch, feed.number, feed.id, step)
    await step.do('state-verifying', retry, () => batchStatus(db, id, 'VERIFYING'))
    for (let round = 0; round < 3; round++) {
      await scan(amazon, 'ACCEPTED', 'verify-' + round, 'verify')
      await scan(amazon, 'PRIOR_SUBMISSION', 'verify-prior-' + round, 'verify')
      const pending = await step.do(
        'pending-' + round,
        retry,
        async () =>
          !!(await db
            .prepare(`SELECT 1
        FROM internal_amazon_price_batch_items WHERE batch_id=? AND status IN ('ACCEPTED','PRIOR_SUBMISSION') LIMIT 1`)
            .bind(id)
            .first()),
      )
      if (!pending || round === 2) break
      await step.sleep('wait-offers-' + round, '5 minutes')
    }
    await step.do('record-confirmed-prior', retry, async () => {
      await db
        .prepare(`UPDATE internal_amazon_price_changes AS changes
      SET status='CONFIRMED',outcome='LIVE_TARGET_OBSERVED',updated_at=?
      WHERE changes.seller=? AND changes.audience='BZR' AND changes.target_cents=? AND changes.status IN ('ACCEPTED','UNKNOWN')
      AND EXISTS(SELECT 1 FROM internal_amazon_price_batch_items item WHERE item.batch_id=? AND item.sku=changes.sku
        AND item.status='CONFIRMED' AND item.feed_number IS NULL)`)
        .bind(Date.now(), batch.seller, batch.target_cents, id)
        .run()
    })
    await step.do('state-complete', retry, () => batchStatus(db, id, 'COMPLETE'))
  } catch (error) {
    const hadSubmission = await db
      .prepare('SELECT 1 FROM internal_amazon_price_batch_feeds WHERE batch_id=? LIMIT 1')
      .bind(id)
      .first()
    const reason =
      error instanceof PublicError
        ? error.code
        : error instanceof Error
          ? error.message
          : 'UNEXPECTED_ERROR'
    await step.do('record-error', noRetry, () =>
      batchStatus(
        db,
        id,
        hadSubmission ? 'UNKNOWN' : 'FAILED',
        /^[A-Z][A-Z0-9_]{1,80}$/.test(reason) ? reason : 'UNEXPECTED_ERROR',
      ),
    )
  }
}
