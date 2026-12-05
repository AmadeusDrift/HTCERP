import type { WorkflowStep } from 'cloudflare:workers'

type Cursor = { page_token: string | null; page_count: number; page_through: number }
type StockPage<T> = { rows: T[]; nextToken: string | null }

export async function stockWindowBusy(db: D1Database, seller: string, now: number) {
  return Boolean(
    await db
      .prepare(`SELECT 1 FROM inventory_source_current c
    JOIN inventory_source_runs r ON r.id=c.generation
    JOIN inventory_delta_cursors d ON d.seller=c.seller AND d.revision=r.connection_revision AND d.lane='stock'
    WHERE c.seller=? AND d.lease_until>?`)
      .bind(seller, now)
      .first(),
  )
}

export async function resumeStockWindow<T>(
  db: D1Database,
  step: WorkflowStep,
  seller: string,
  revision: string,
  generation: string,
  owner: string,
  from: number,
  end: number,
  fetchPage: ((from: number, token?: string) => Promise<StockPage<T>>) | null,
  consume: (rows: T[], through: number) => Promise<{ matches: number; added: number }>,
  archivedReportReady?: () => Promise<boolean>,
  capturePage?: (from: number, token: string | undefined, checkpoint: string) => Promise<StockPage<T>>,
) {
  const key = [seller, revision, owner, generation]
  const owned = `seller=? AND revision=? AND lane='stock' AND lease_id=? AND
    EXISTS(SELECT 1 FROM inventory_source_current c WHERE c.seller=inventory_delta_cursors.seller AND c.generation=?)
    AND EXISTS(SELECT 1 FROM inventory_delta_settings WHERE singleton=1 AND enabled=1)`
  const retry = { retries: { limit: 2, delay: '5 seconds', backoff: 'exponential' } } as const
  const renew = () =>
    db
      .prepare(`UPDATE inventory_delta_cursors SET lease_until=?,
    page_token=CASE WHEN page_generation=? THEN page_token END,
    page_count=CASE WHEN page_generation=? THEN page_count ELSE 0 END,
    page_through=CASE WHEN page_generation=? THEN COALESCE(page_through,?) ELSE ? END,page_generation=?
    WHERE ${owned} AND watermark<? RETURNING page_token,page_count,page_through`)
      .bind(Date.now() + 900_000, generation, generation, generation, end, end, generation, ...key, end)
      .first<Cursor>()
  let added = 0,
    matches = 0
  try {
    for (let i = 0; i < 3000; i++) {
      const leased = capturePage ? await step.do('stock-window-lease-' + i, retry, renew) : null
      let captured: StockPage<T> | undefined, readError: unknown
      if (capturePage && leased) {
        try {
          captured = await capturePage(from, leased.page_token ?? undefined, 'stock-window-remote-' + i)
        } catch (error) {
          if (error instanceof Error && error.name === 'WorkflowInternalError') throw error
          readError = error
        }
      }
      const page = await step.do('stock-window-page-' + i, retry, async () => {
        // Single-owner renewal. A new, complete baseline supersedes old-generation page tokens.
        const c = capturePage ? leased : await renew()
        if (!c) return { done: true, matches: 0, added: 0 }
        // Leave the watermark and saved token intact; the next owner validates the full archive.
        if (
          c.page_count > 0 &&
          c.page_count % 100 === 0 &&
          archivedReportReady &&
          (await archivedReportReady())
        )
          return { done: true, matches: 0, added: 0 }
        let data: StockPage<T>
        try {
          if (readError) throw readError
          if (captured) data = captured
          else if (fetchPage) data = await fetchPage(from, c.page_token ?? undefined)
          else throw new Error('SOURCE_DELTA_PAGE_MISSING')
        } catch (error) {
          if (c.page_token && error instanceof Error && /SP_HTTP_400$/.test(error.message)) {
            // Amazon can invalidate pagination tokens. Keep the committed watermark and restart this window.
            await db
              .prepare(`UPDATE inventory_delta_cursors SET page_token=NULL,page_count=0,
              lease_id='',lease_until=? WHERE ${owned} AND page_count=?`)
              .bind(Date.now() + 300_000, ...key, c.page_count)
              .run()
            return { done: true, matches: 0, added: 0, invalid: true }
          }
          throw error
        }
        if (data.nextToken && data.nextToken === c.page_token) {
          await db
            .prepare(`UPDATE inventory_delta_cursors SET page_token=NULL,page_count=0,
            lease_id='',lease_until=? WHERE ${owned} AND page_count=?`)
            .bind(Date.now() + 300_000, ...key, c.page_count)
            .run()
          return { done: true, matches: 0, added: 0, invalid: true }
        }
        const current = await db
          .prepare(`SELECT 1 FROM inventory_delta_cursors WHERE ${owned} AND page_count=?`)
          .bind(...key, c.page_count)
          .first()
        if (!current) return { done: true, matches: 0, added: 0 }
        const result = await consume(data.rows, c.page_through)
        const done = !data.nextToken
        const wrote = await db
          .prepare(`UPDATE inventory_delta_cursors SET page_token=?,
          page_count=CASE WHEN ? THEN 0 ELSE page_count+1 END, page_generation=CASE WHEN ? THEN NULL ELSE page_generation END,
          page_through=CASE WHEN ? THEN NULL ELSE page_through END,watermark=CASE WHEN ? THEN page_through ELSE watermark END,
          last_success_at=CASE WHEN ? THEN ? ELSE last_success_at END,tracked_rows=tracked_rows+?,
          lease_id=CASE WHEN ? THEN '' ELSE lease_id END,lease_until=? WHERE ${owned} AND page_count=?`)
          .bind(
            data.nextToken,
            +done,
            +done,
            +done,
            +done,
            +done,
            Date.now(),
            result.matches,
            +done,
            done ? 0 : Date.now() + 900_000,
            ...key,
            c.page_count,
          )
          .run()
        return { done: done || !wrote.meta.changes, ...result }
      })
      if ('invalid' in page && page.invalid) throw Error('SOURCE_DELTA_PAGINATION_RESTART')
      added += page.added
      matches += page.matches
      if (page.done) break
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'WorkflowInternalError') throw error
    await db
      .prepare(
        "UPDATE inventory_delta_cursors SET lease_until=0 WHERE seller=? AND revision=? AND lane='stock' AND lease_id=? AND lease_until<>0",
      )
      .bind(seller, revision, owner)
      .run()
    throw error
  }
  await db
    .prepare(
      "UPDATE inventory_delta_cursors SET lease_until=0 WHERE seller=? AND revision=? AND lane='stock' AND lease_id=? AND lease_until<>0",
    )
    .bind(seller, revision, owner)
    .run()
  return { lane: 'stock', matches, queued: added }
}
