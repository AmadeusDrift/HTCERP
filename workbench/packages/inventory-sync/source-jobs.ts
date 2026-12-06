import type { WorkflowStep } from 'cloudflare:workers'
import { AmazonUS } from '../amazon/adapter'
import type { OpsBindings } from '../operations/model'
import { ingestCatalogSnapshotsFromR2 } from '../store-sales/catalog-snapshots'
import { InventoryAutomatic } from './automatic'
import { pruneCatalog, publishCatalog, startCatalog } from './catalog'
import { archiveOrderInputs } from './catalog-input'
import { reconcileCatalog } from './catalog-workflow'
import { forgetInventoryReport, sharedInventoryReport } from './shared-inventory-report'
import {
  AmazonSourceClient,
  inventorySourceSettings,
  type ReportPart,
  type SourceIdentity,
  type SourceRun,
  SourceStore,
  sourceChannel,
  sourceConnection,
  sourceErrorCode,
  sourceMarket,
} from './source'
import {
  type ArchivedSourcePart,
  archiveSourcePages,
  sourceShardPlans,
  stageSourcePage,
  stageSourceShard,
} from './source-pages'

const retry = { retries: { limit: 4, delay: '30 seconds' as const, backoff: 'exponential' as const } }
type SourceClient = Pick<AmazonSourceClient, 'download'> & {
  create(kind: ReportPart, checkpoint?: string): Promise<string>
  poll(id: string): Promise<{
    status: string
    documentId: string | null
    sourceAt: string | null
    sourceReportId?: string | null
  }>
}
type SourceOrders = (start: string, end: string, token?: string) => ReturnType<AmazonUS['haulSalesPage']>
export type SourceDependencies = { client: SourceClient } & (
  | { orders: SourceOrders; remote?: never }
  | {
      orders?: never
      remote: {
        scope: () => Promise<SourceIdentity>
        evidence: (
          start: string,
          end: string,
          cursor?: string,
        ) => Promise<{ skus: string[]; nextToken: string | null }>
      }
    }
)

/** Deterministic cron dispatch; durable RUNNING rows can recover a crash before RUNNER.create. */
export async function launchInventoryPatrol(env: Pick<OpsBindings, 'DB' | 'RUNNER'>, now = Date.now()) {
  const settings = await inventorySourceSettings(env.DB)
  if (!settings.enabled || settings.mode !== 'READ_ONLY' || settings.activatedAt === null) return null
  const seller = (
    await env.DB.prepare('SELECT seller FROM title_audit_store WHERE singleton=1').first<{
      seller: string
    }>()
  )?.seller
  if (!seller) throw new Error('SOURCE_SELLER_NOT_CONFIGURED')
  const running = await env.DB.prepare(
    "SELECT id,started_at FROM inventory_source_runs WHERE seller=? AND state='RUNNING'",
  )
    .bind(seller)
    .first<{ id: string; started_at: number }>()
  if (running) {
    const instance = await env.RUNNER.get(running.id).catch(() => null)
    const state = await instance?.status().catch(() => null)
    if (state && ['errored', 'terminated', 'complete'].includes(state.status)) {
      await new SourceStore(env.DB).fail(running.id)
      return null
    }
    if (!state) await env.RUNNER.create({ id: running.id, params: { runId: running.id } })
    return running.id
  }
  const latest = await env.DB.prepare(
    'SELECT started_at FROM inventory_source_runs WHERE seller=? ORDER BY started_at DESC LIMIT 1',
  )
    .bind(seller)
    .first<{ started_at: number }>()
  if (latest && now - latest.started_at < Math.max(1440, settings.intervalMinutes) * 60000) return null
  // Keep the current snapshot available to the plan workflow and its cron fallback until it is seeded.
  const pending = await env.DB.prepare(`SELECT 1 FROM inventory_source_current c
    JOIN inventory_source_runs r ON r.id=c.generation AND r.state='COMPLETE'
    JOIN inventory_automatic_settings s ON s.singleton=1 AND s.enabled=1 AND r.started_at>s.activated_after
    LEFT JOIN inventory_automatic_generations g ON g.generation=r.id
    WHERE c.seller=? AND COALESCE(g.state,'SEEDING')='SEEDING'`)
    .bind(seller)
    .first()
  if (pending) return null
  const current = await env.DB.prepare(
    'SELECT r.order_through FROM inventory_source_current c JOIN inventory_source_runs r ON r.id=c.generation WHERE c.seller=?',
  )
    .bind(seller)
    .first<{ order_through: number }>()
  const id = 'inventory-patrol-' + seller + '-' + Math.floor(now / 60000)
  const store = new SourceStore(env.DB)
  // Two-minute Orders API availability lag; one-day overlap also catches delayed order visibility.
  await store.begin(
    id,
    seller,
    now,
    settings.activatedAt,
    now - 180000,
    current ? current.order_through - 86400000 : settings.activatedAt - 7 * 86400000,
  )
  const inserted = await env.DB.prepare('SELECT id FROM inventory_source_runs WHERE id=?')
    .bind(id)
    .first()
  if (!inserted) return null
  try {
    await env.RUNNER.create({ id, params: { runId: id } })
  } catch (error) {
    // A duplicate create is successful dispatch. Unknown launch failures remain recoverable next cron.
    const existing = await env.RUNNER.get(id)
      .then((i) => i.status())
      .catch(() => null)
    if (!existing) throw error
  }
  return id
}
export const scheduleInventoryPatrol = launchInventoryPatrol

export async function seedInventoryAutomatic(env: OpsBindings, generation: string, step: WorkflowStep) {
  // A completed source snapshot can also be seeded after a pause without requesting new reports.
  for (let page = 0; page < 2000; page++) {
    const planned = await step.do('automatic-plan-' + page, retry, () =>
      new InventoryAutomatic(env).plan(Date.now(), 500, generation),
    )
    if (planned.complete) return planned
  }
  return { complete: false, generation }
}

export async function inventoryPatrolWorkflow(
  env: OpsBindings,
  id: string,
  step: WorkflowStep,
  injected?: SourceDependencies,
) {
  const store = new SourceStore(env.DB)
  try {
    const run = await step.do('inventory-source-start', async () => {
      const r = await env.DB.prepare(
        "SELECT * FROM inventory_source_runs WHERE id=? AND state='RUNNING'",
      )
        .bind(id)
        .first<SourceRun>()
      if (!r) throw new Error('SOURCE_RUN_NOT_RUNNING')
      const connection = injected ? null : (await sourceConnection(env)).identity
      const remoteIdentity = (await injected?.remote?.scope()) ?? null
      const identity = connection ?? remoteIdentity
      if (identity && identity.seller !== r.seller) throw new Error('SOURCE_CONNECTION_CHANGED')
      const revision = identity?.revision ?? null
      const saved =
        await env.DB.prepare(`UPDATE inventory_source_runs SET connection_revision=? WHERE id=? AND state='RUNNING'
        AND (connection_revision IS NULL OR connection_revision IS ?)`)
          .bind(revision, id, revision)
          .run()
      if (!saved.meta.changes) throw new Error('SOURCE_CONNECTION_CHANGED')
      // Existing Workflows replay a cached start without this field and finish using their old pages.
      return {
        ...r,
        connection,
        remoteIdentity,
        joinReports: true,
        catalog: await startCatalog(env.DB, id),
      }
    })
    const client: SourceClient =
      injected?.client ?? new AmazonSourceClient(env, undefined, run.connection!)
    const orders =
      injected?.orders ??
      (async (start: string, end: string, token?: string) => {
        const c = await sourceConnection(env, run.connection!)
        const api = new AmazonUS(c.credentials, undefined, env.DB)
        return api.haulSalesPage(start, end, token)
      })
    const parts: ArchivedSourcePart[] = []
    const complete = ({ kind, manifest, sourceAt }: ArchivedSourcePart) =>
      step.do('source-complete-' + kind, retry, () =>
        store.completePart(id, kind, manifest.reportId, manifest.rows, sourceAt, manifest.coverage),
      )
    for (const kind of ['inventory', 'listings'] as const) {
      // Report creation is read-only but Amazon offers no idempotency key. A crash after Amazon accepts
      // the request may create an extra report; only the checkpointed ID can be ingested or published.
      let reportId = '',
        documentId: string | null = null,
        sourceAt: string | null = null,
        sourceReportId: string | null = null
      let failure = 'SOURCE_REPORT_POLL_TIMEOUT'
      for (let attempt = 0; attempt < 3 && !documentId; attempt++) {
        const checkpoint = attempt ? kind + '-retry-' + attempt : kind
        if (attempt)
          await step.sleep('source-backoff-' + checkpoint, attempt === 1 ? '5 minutes' : '15 minutes')
        reportId = await step.do('source-create-' + checkpoint, retry, async () =>
          kind === 'inventory' && run.connection
            ? (
                await sharedInventoryReport(env.DB, run.connection, sourceMarket, () =>
                  client.create(kind),
                )
              ).id
            : run.remoteIdentity
              ? client.create(kind, checkpoint)
              : client.create(kind),
        )
        failure = 'SOURCE_REPORT_POLL_TIMEOUT'
        for (let poll = 0; poll < 120; poll++) {
          const result = await step.do('source-poll-' + checkpoint + '-' + poll, retry, () =>
            client.poll(reportId),
          )
          if (result.status === 'DONE') {
            documentId = result.documentId
            sourceAt = result.sourceAt
            sourceReportId = result.sourceReportId ?? null
            failure = 'SOURCE_REPORT_DOCUMENT_MISSING'
            break
          }
          if (!['IN_QUEUE', 'IN_PROGRESS'].includes(result.status)) {
            failure = 'SOURCE_REPORT_TERMINAL_FAILURE'
            break
          }
          await step.sleep('source-wait-' + checkpoint + '-' + poll, '30 seconds')
        }
        if (!documentId && kind === 'inventory' && run.connection)
          await step.do('source-forget-' + checkpoint, retry, () =>
            forgetInventoryReport(env.DB, run.connection!, sourceMarket, reportId),
          )
      }
      if (!documentId) throw new Error(failure)
      const key = `inventory-source/${id}/${kind}`
      await step.do('source-download-' + kind, retry, () =>
        client.download(documentId!, env.ARCHIVE, key + '/raw.tsv'),
      )
      const manifest = await step.do('source-chunk-' + kind, retry, () =>
        archiveSourcePages(
          env.ARCHIVE,
          key,
          kind,
          sourceReportId ?? reportId,
          documentId!,
          !!run.joinReports,
        ),
      )
      const part = { kind, key, manifest, sourceAt }
      parts.push(part)
      if (!run.joinReports) {
        for (let chunk = 0; chunk < manifest.chunks; chunk++) {
          await step.do('source-stage-' + kind + '-' + chunk, retry, () =>
            stageSourcePage(env.ARCHIVE, store, id, { kind, key, index: chunk }),
          )
        }
        await complete(part)
      }
    }
    if (run.joinReports && !run.catalog) {
      for (const shard of sourceShardPlans(parts)) {
        if (!shard.pages.length) continue
        if (shard.join) {
          await step.do('source-join-' + shard.index, retry, () =>
            stageSourceShard(env.ARCHIVE, store, id, shard.pages),
          )
        } else {
          for (const page of shard.pages) {
            await step.do('source-stage-' + page.kind + '-' + page.index, retry, () =>
              stageSourcePage(env.ARCHIVE, store, id, page),
            )
          }
        }
      }
      for (const part of parts) await complete(part)
    }
    let token: string | undefined,
      pages = 0
    const tokens = new Set<string>()
    const orderInputs: { shard: number; key: string }[] = []
    for (;;) {
      const pageToken = token
      const result: { nextToken: string | null; inputs?: { shard: number; key: string }[] } =
        await step.do('source-orders-' + pages, retry, async () => {
          const start = new Date(run.order_from).toISOString(),
            end = new Date(run.order_through).toISOString()
          let page: { skus: string[]; nextToken: string | null }
          if (injected?.remote) page = await injected.remote.evidence(start, end, pageToken)
          else {
            const raw = await orders(start, end, pageToken)
            page = {
              nextToken: raw.nextToken,
              skus: raw.orders.flatMap((o) =>
                o.items.filter((i) => i.units > 0 && i.sku && sourceChannel(i.sku)).map((i) => i.sku!),
              ),
            }
          }
          const { skus } = page
          const inputs = run.catalog
            ? await archiveOrderInputs(env.ARCHIVE, `inventory-source/${id}/order-inputs`, pages, skus)
            : undefined
          if (!run.catalog) {
            await store.ordered(
              id,
              skus,
              `AMAZON_HAUL_ORDERS:${run.order_from}:${run.order_through}:page-${pages}`,
            )
          }
          // Archive qualification evidence only; no buyer names, addresses, or access tokens.
          await env.ARCHIVE.put(
            `inventory-source/${id}/orders-${pages}.json`,
            JSON.stringify({
              skus: [...new Set(skus)],
              from: run.order_from,
              through: run.order_through,
            }),
          )
          return { nextToken: page.nextToken, ...(inputs ? { inputs } : {}) }
        })
      if (result.inputs) orderInputs.push(...result.inputs)
      pages++
      if (!result.nextToken) break
      if (tokens.has(result.nextToken) || pages >= 2000)
        throw new Error('SOURCE_ORDER_PAGINATION_INCOMPLETE')
      tokens.add(result.nextToken)
      token = result.nextToken
    }
    if (run.catalog) {
      await reconcileCatalog(
        env.ARCHIVE,
        store,
        step,
        id,
        run.catalog,
        parts,
        orderInputs,
        run.order_from,
        run.order_through,
      )
    } else {
      await step.do('source-orders-complete', retry, () => store.completePart(id, 'orders', null, pages))
    }
    await step.do('source-publish', retry, async () => {
      if (run.connection) await sourceConnection(env, run.connection)
      if (injected?.remote) {
        const identity = await injected.remote.scope()
        if (
          identity.seller !== run.remoteIdentity?.seller ||
          identity.revision !== run.remoteIdentity?.revision
        )
          throw new Error('SOURCE_CONNECTION_CHANGED')
      }
      if (run.catalog) {
        const verified = parts.map(({ manifest, sourceAt }) => ({
          report: manifest.reportId,
          rows: manifest.rows,
          coverage: manifest.coverage,
          sourceAt,
        }))
        await publishCatalog(env.DB, id, run.catalog, verified[0], verified[1], pages)
      } else await store.publish(id)
    })
    // Keep catalog snapshot (open-date, FBA stock, price, volume) automatically updated from archived R2 reports.
    await step.do('source-catalog-snapshot', retry, async () => {
      const shop: 'U2' | 'U4' = injected?.remote ? 'U4' : 'U2'
      await ingestCatalogSnapshotsFromR2(env.DB, env.ARCHIVE, {
        shop,
        seller: run.seller,
        runId: id,
        inventoryKey: `inventory-source/${id}/inventory/raw.tsv`,
        listingsKey: `inventory-source/${id}/listings/raw.tsv`,
      }).catch(() => null)
    })
    // Checkpoint every bounded candidate page. A partial seed cannot authorize execution.
    if (!injected?.remote) {
      await seedInventoryAutomatic(env, id, step)
      for (let batch = 0; batch < 400; batch++) {
        const removed = await step.do('automatic-prune-' + batch, retry, () =>
          new InventoryAutomatic(env).prune(),
        )
        if (removed.removed < 5000 && removed.scansRemoved < 100) break
      }
    }
    // Keep two completed snapshots; clear older/failed staging in bounded D1 mutations.
    // R2 reports remain archived and all run/qualification metadata is retained.
    for (let batch = 0; batch < 400; batch++) {
      const removed = await step.do('source-prune-' + batch, retry, () => store.prune(id))
      if (removed < 5000) break
    }
    if (run.catalog) {
      for (let batch = 0; batch < 400; batch++) {
        const removed = await step.do('catalog-prune-' + batch, retry, () => pruneCatalog(env.DB, id))
        if (removed < 5000) break
      }
    }
    return { generation: id, mode: 'READ_ONLY', executionEnabled: false }
  } catch (error) {
    if (error instanceof Error && error.name === 'WorkflowInternalError') throw error
    await step.do('source-failed', async () => store.fail(id, error))
    // Never serialize upstream response bodies, credentials, presigned URLs, or pagination tokens.
    throw new Error(sourceErrorCode(error))
  }
}
