import type { WorkflowStep } from 'cloudflare:workers'
import { type CatalogRun, reconcileCatalogPage } from './catalog'
import {
  type CatalogInput,
  type CatalogItem,
  mergeCatalogInputs,
  mergeItems,
  readItems,
} from './catalog-input'
import type { SourceStore } from './source'
import { type ArchivedSourcePart, sourceShardPlans } from './source-pages'

const retry = { retries: { limit: 4, delay: '30 seconds' as const, backoff: 'exponential' as const } }
export async function reconcileCatalog(
  bucket: R2Bucket,
  store: SourceStore,
  step: WorkflowStep,
  id: string,
  run: CatalogRun,
  parts: ArchivedSourcePart[],
  orders: { shard: number; key: string }[],
  from: number,
  through: number,
) {
  let inventory = 0,
    listings = 0
  for (const shard of sourceShardPlans(parts)) {
    let inputs: CatalogInput[] = shard.pages.map((p) => ({
      kind: p.kind,
      index: p.index,
      key: p.key + '/chunk-' + p.index + '.json',
    }))
    for (const o of orders)
      if (o.shard === shard.index) inputs.push({ kind: 'orders', index: 0, key: o.key })
    if (shard.join && inputs.length - shard.pages.length <= 4) {
      // Ordinary shards fit in memory. Compare directly from the original report pages.
      // Bound each checkpoint even if an unusually large prior shard disappeared entirely.
      let offset = 0,
        cursor: string | null = null
      for (let segment = 0; ; segment++) {
        const start = offset,
          after: string | null = cursor
        const result: {
          offset: number
          cursor: string | null
          done: boolean
          inventory: number
          listings: number
        } = await step.do('catalog-shard-' + shard.index + '-' + segment, retry, async () => {
          const merged: CatalogItem[] = []
          for await (const item of mergeItems(bucket, inputs)) merged.push(item)
          let offset = start,
            cursor: string | null = after,
            inventory = 0,
            listings = 0,
            done = false
          for (let b = 0; b < 16 && !done; b++) {
            const batch = merged.slice(offset, offset + 500)
            const r = await reconcileCatalogPage(
              store,
              id,
              run,
              shard.index,
              cursor,
              batch,
              from,
              through,
            )
            inventory += r.inventory
            listings += r.listings
            if (!r.done && r.after === cursor) throw Error('SOURCE_REPORT_COUNT_MISMATCH')
            cursor = r.after
            if (r.done) {
              offset += batch.length
              done = batch.length === 0
            }
          }
          return { offset, cursor, inventory, listings, done }
        })
        inventory += result.inventory
        listings += result.listings
        if (result.done) break
        offset = result.offset
        cursor = result.cursor
      }
      continue
    }
    let level = 0
    let count = 0,
      key = ''
    while (inputs.length) {
      const groups: CatalogInput[] = []
      for (let p = 0; p < inputs.length; p += 8) {
        const group = inputs.slice(p, p + 8)
        const name = 'catalog-sort-' + shard.index + '-' + level + '-' + p
        const sorted = await step.do(name, retry, () =>
          mergeCatalogInputs(bucket, group, 'inventory-source/' + id + '/' + name),
        )
        groups.push({ kind: 'sorted', ...sorted })
        count = sorted.count
        key = sorted.key
      }
      if (groups.length === 1) break
      inputs = groups
      level++
    }
    // Include the trailing open range, including wholly empty shards, to detect removals.
    let after: string | null = null
    for (let page = 0; page <= count; page++) {
      for (let segment = 0; ; segment++) {
        const cursor: string | null = after
        const result: { after: string | null; done: boolean; inventory: number; listings: number } =
          await step.do(
            'catalog-compare-' + shard.index + '-' + page + '-' + segment,
            retry,
            async () => {
              const items = page === count ? [] : await readItems(bucket, key + '/' + page)
              return reconcileCatalogPage(store, id, run, shard.index, cursor, items, from, through)
            },
          )
        after = result.after
        inventory += result.inventory
        listings += result.listings
        if (result.done) break
        if (after === cursor) throw Error('SOURCE_REPORT_COUNT_MISMATCH')
      }
    }
  }
  if (
    inventory !== parts.find((p) => p.kind === 'inventory')?.manifest.rows ||
    listings !== parts.find((p) => p.kind === 'listings')?.manifest.rows
  )
    throw Error('SOURCE_REPORT_COUNT_MISMATCH')
}
