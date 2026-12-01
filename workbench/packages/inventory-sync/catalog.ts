import { type CatalogItem, compareSku } from './catalog-input'
import { SourceStore, type SourceReportCoverage } from './source'

type SavedItem = {
  sku: string
  sellable: number | null
  created_at: number | null
  listing_status: string
  listing_status_raw: string | null
  inventory_chunk: number | null
  listings_chunk: number | null
  ordered: number | null
  fnsku: string | null
  label_count: number
}
export type CatalogRun = { seq: number; scope: string; parent: string | null }

export async function startCatalog(db: D1Database, id: string) {
  await db
    .prepare(`INSERT INTO inventory_catalog_runs(generation,scope,parent)
    SELECT r.id,CASE WHEN old.connection_revision IS r.connection_revision AND old.marketplace=r.marketplace
      THEN coalesce(prev.scope,r.id) ELSE r.id END,c.generation
    FROM inventory_source_runs r LEFT JOIN inventory_source_current c ON c.seller=r.seller
    LEFT JOIN inventory_source_runs old ON old.id=c.generation
    LEFT JOIN inventory_catalog_runs prev ON prev.generation=c.generation AND prev.retained=1
    WHERE r.id=? AND r.state='RUNNING' ON CONFLICT(generation) DO NOTHING`)
    .bind(id)
    .run()
  const run = await db
    .prepare('SELECT seq,scope,parent FROM inventory_catalog_runs WHERE generation=?')
    .bind(id)
    .first<CatalogRun>()
  if (!run) throw Error('SOURCE_RUN_NOT_RUNNING')
  return run
}

function unchanged(item: CatalogItem, old: SavedItem) {
  return (
    (item.inventoryChunk !== undefined) === (old.inventory_chunk !== null) &&
    (item.listingsChunk !== undefined) === (old.listings_chunk !== null) &&
    (item.orderPage === undefined || old.ordered === 1) &&
    (item.sellable ?? null) === old.sellable &&
    (item.createdAt ?? null) === old.created_at &&
    (item.status ?? 'unknown') === old.listing_status &&
    (item.statusRaw ?? null) === old.listing_status_raw &&
    (item.fnsku ?? null) === old.fnsku &&
    old.label_count === (item.fnsku ? 1 : 0)
  )
}

export async function reconcileCatalogPage(
  store: SourceStore,
  id: string,
  run: CatalogRun,
  shard: number,
  after: string | null,
  incoming: CatalogItem[],
  orderFrom: number,
  orderThrough: number,
) {
  const through = incoming.at(-1)?.sku
  const previous =
    run.scope === id
      ? []
      : (
          await store.db
            .prepare(`SELECT r.sku,r.sellable,r.created_at,
    r.listing_status,r.listing_status_raw,r.inventory_chunk,r.listings_chunk,r.ordered,
    (SELECT min(f.fnsku) FROM inventory_source_fnskus f WHERE f.generation=r.generation AND f.sku=r.sku) fnsku,
    (SELECT count(*) FROM inventory_source_fnskus f WHERE f.generation=r.generation AND f.sku=r.sku) label_count
    FROM inventory_source_rows r JOIN inventory_source_runs origin ON origin.id=r.generation AND origin.state='COMPLETE'
    WHERE r.catalog_scope=?1 AND r.catalog_shard=?2 AND r.catalog_seq<?3 AND r.sku>?4 AND r.catalog_deleted=0
      AND NOT EXISTS (SELECT 1 FROM inventory_source_rows n JOIN inventory_source_runs nr ON nr.id=n.generation AND nr.state='COMPLETE'
        WHERE n.catalog_scope=r.catalog_scope AND n.sku=r.sku AND n.catalog_seq>r.catalog_seq AND n.catalog_seq<?3)
    ${through === undefined ? '' : 'AND r.sku<=?'} ORDER BY r.sku LIMIT 500`)
            .bind(run.scope, shard, run.seq, after ?? '', ...(through === undefined ? [] : [through]))
            .all<SavedItem>()
        ).results
  const end = previous.length === 500 ? previous[499].sku : through
  const old = new Map(previous.map((r) => [r.sku, r]))
  const changed: (CatalogItem & { removed?: boolean })[] = []
  let inventory = 0,
    listings = 0
  for (const item of incoming) {
    if (
      (after !== null && compareSku(item.sku, after) <= 0) ||
      (end !== undefined && compareSku(item.sku, end) > 0)
    )
      continue
    if (item.inventoryChunk !== undefined) inventory++
    if (item.listingsChunk !== undefined) listings++
    const prior = old.get(item.sku)
    if (!prior || !unchanged(item, prior)) changed.push(item)
    old.delete(item.sku)
  }
  for (const sku of old.keys()) changed.push({ sku, removed: true })
  for (let i = 0; i < changed.length; i += 500) {
    const batch = changed.slice(i, i + 500)
    const write = store.db
      .prepare(`INSERT INTO inventory_source_rows(generation,sku,channel,sellable,created_at,
      listing_status,listing_status_raw,creation_source,inventory_chunk,listings_chunk,ordered,new_listing,
      ordered_evidence,catalog_scope,catalog_seq,catalog_shard,catalog_deleted)
      SELECT r.id,j.value->>'$.sku',CASE WHEN instr(upper(j.value->>'$.sku'),'J1T')>0 THEN 'J1T' ELSE 'JIT' END,
      j.value->>'$.sellable',j.value->>'$.createdAt',coalesce(j.value->>'$.status','unknown'),j.value->>'$.statusRaw',
      CASE WHEN j.value->>'$.createdAt' IS NOT NULL THEN 'ALL_LISTINGS_OPEN_DATE' END,
      j.value->>'$.inventoryChunk',j.value->>'$.listingsChunk',
      CASE WHEN j.value->>'$.orderPage' IS NOT NULL OR q.ordered_generation IS NOT NULL THEN 1 END,
      CASE WHEN j.value->>'$.createdAt' BETWEEN r.activated_at-604800000 AND r.started_at OR q.new_generation IS NOT NULL THEN 1 ELSE 0 END,
      CASE WHEN j.value->>'$.orderPage' IS NOT NULL THEN ? || (j.value->>'$.orderPage') END,
      ?,?,?,coalesce(j.value->>'$.removed',0)
      FROM inventory_source_runs r CROSS JOIN json_each(?) j
      LEFT JOIN inventory_source_qualifications q ON q.seller=r.seller AND q.sku=j.value->>'$.sku'
      WHERE r.id=? AND r.state='RUNNING' ON CONFLICT(generation,sku) DO NOTHING`)
      .bind(
        `AMAZON_HAUL_ORDERS:${orderFrom}:${orderThrough}:page-`,
        run.scope,
        run.seq,
        shard,
        JSON.stringify(batch),
        id,
      )
    const labels = store.fnskuIndex(id, batch, false)
    if (labels) await store.db.batch([write, labels])
    else await write.run()
  }
  return { after: end ?? after, done: previous.length < 500 || end === through, inventory, listings }
}

type VerifiedPart = {
  report: string
  rows: number
  sourceAt: string | null
  coverage: SourceReportCoverage
}
export async function publishCatalog(
  db: D1Database,
  id: string,
  run: CatalogRun,
  inventory: VerifiedPart,
  listings: VerifiedPart,
  orders: number,
) {
  const state = await db
    .prepare(`SELECT r.state,c.generation current,r.started_at,c.published_at FROM inventory_source_runs r
    LEFT JOIN inventory_source_current c ON c.seller=r.seller WHERE r.id=?`)
    .bind(id)
    .first<{ state: string; current: string | null; started_at: number; published_at: number | null }>()
  if (state?.state === 'COMPLETE') return
  if (
    state?.state !== 'RUNNING' ||
    state.current !== run.parent ||
    (state.published_at ?? 0) > state.started_at
  )
    throw Error('SOURCE_CONNECTION_CHANGED')
  // One D1 transaction exposes the complete generation, its qualifications and retention together.
  const guard =
    "r.id=? AND r.state='RUNNING' AND (SELECT generation FROM inventory_source_current WHERE seller=r.seller) IS ?"
  await db.batch([
    db
      .prepare(`UPDATE inventory_source_runs AS r SET inventory_report=?,inventory_count=?,inventory_source_at=?,inventory_coverage=?,
      listings_report=?,listings_count=?,listings_source_at=?,listings_coverage=?,orders_count=?,
      inventory_status='COMPLETE',listings_status='COMPLETE',orders_status='COMPLETE',state='COMPLETE',finished_at=? WHERE ${guard}`)
      .bind(
        inventory.report,
        inventory.rows,
        inventory.sourceAt,
        JSON.stringify(inventory.coverage),
        listings.report,
        listings.rows,
        listings.sourceAt,
        JSON.stringify(listings.coverage),
        orders,
        Date.now(),
        id,
        run.parent,
      ),
    db
      .prepare(`INSERT INTO inventory_source_current(seller,generation,published_at)
      SELECT seller,id,started_at FROM inventory_source_runs WHERE id=? AND state='COMPLETE'
      ON CONFLICT(seller) DO UPDATE SET generation=excluded.generation,published_at=excluded.published_at
      WHERE inventory_source_current.published_at<=excluded.published_at`)
      .bind(id),
    db
      .prepare(`INSERT INTO inventory_source_qualifications(seller,sku,ordered_generation,new_generation)
      SELECT s.seller,v.sku,CASE WHEN v.ordered=1 THEN s.id END,CASE WHEN v.new_listing=1 THEN s.id END
      FROM inventory_source_runs s JOIN inventory_catalog_items v ON v.generation=s.id
      LEFT JOIN inventory_source_qualifications q ON q.seller=s.seller AND q.sku=v.sku
      WHERE s.id=? AND ((v.ordered=1 AND q.ordered_generation IS NULL) OR (v.new_listing=1 AND q.new_generation IS NULL))
      ON CONFLICT(seller,sku) DO UPDATE SET ordered_generation=coalesce(inventory_source_qualifications.ordered_generation,excluded.ordered_generation),
      new_generation=coalesce(inventory_source_qualifications.new_generation,excluded.new_generation)`)
      .bind(id),
    db
      .prepare(`UPDATE inventory_catalog_runs SET retained=0 WHERE retained=1 AND generation IN (
      SELECT old.id FROM inventory_source_runs old JOIN inventory_source_runs r ON r.seller=old.seller AND r.state='COMPLETE' AND r.id=?
      WHERE old.state='COMPLETE' AND old.id NOT IN (SELECT id FROM inventory_source_runs WHERE seller=r.seller AND state='COMPLETE'
        ORDER BY started_at DESC,id DESC LIMIT 2) AND old.id NOT IN (SELECT generation FROM inventory_source_current))`)
      .bind(id),
  ])
  const published = await db
    .prepare('SELECT state FROM inventory_source_runs WHERE id=?')
    .bind(id)
    .first<{ state: string }>()
  if (published?.state !== 'COMPLETE') throw Error('SOURCE_SNAPSHOT_INCOMPLETE')
}

/** A physical version can outlive the run that created it. Keep it while either retained snapshot needs it. */
export async function pruneCatalog(db: D1Database, id: string, limit = 5000) {
  const result = await db
    .prepare(`DELETE FROM inventory_source_rows WHERE rowid IN (
    SELECT v.rowid FROM inventory_source_rows v JOIN inventory_source_runs origin ON origin.id=v.generation
    JOIN inventory_source_runs latest ON latest.id=? AND latest.state='COMPLETE' AND latest.seller=origin.seller
    WHERE v.catalog_seq IS NOT NULL AND origin.state<>'RUNNING' AND origin.started_at<=latest.started_at
    AND (origin.state='FAILED' OR (v.catalog_deleted=1 AND NOT EXISTS (
      SELECT 1 FROM inventory_source_rows older WHERE older.catalog_scope=v.catalog_scope AND older.sku=v.sku
      AND older.catalog_seq<v.catalog_seq
    )) OR NOT EXISTS (
      SELECT 1 FROM inventory_catalog_runs snap JOIN inventory_source_runs sr ON sr.id=snap.generation AND sr.state='COMPLETE'
      WHERE snap.scope=v.catalog_scope AND snap.retained=1 AND snap.seq>=v.catalog_seq
      AND NOT EXISTS (SELECT 1 FROM inventory_source_rows newer JOIN inventory_source_runs nr ON nr.id=newer.generation AND nr.state='COMPLETE'
        WHERE newer.catalog_scope=v.catalog_scope AND newer.sku=v.sku AND newer.catalog_seq>v.catalog_seq AND newer.catalog_seq<=snap.seq)
    )) LIMIT ?)`)
    .bind(id, limit)
    .run()
  return result.meta.changes
}
