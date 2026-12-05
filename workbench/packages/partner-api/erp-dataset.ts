import { z } from 'zod'
import { connectionDigest, inventoryDeviceScope } from '../inventory-sync/connection'
import { conflict, type ErpPermission, validate } from './permissions'
import type { Client } from './store'

export type ErpDataset = {
  path: string
  permission: ErpPermission
  sql: string
  scope?: 'seller' | 'seller-revision' | 'warehouse'
}

const pageSchema = z
  .object({
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/)
      .transform(Number)
      .pipe(z.number().max(200))
      .optional(),
    offset: z
      .string()
      .regex(/^\d{1,16}$/)
      .transform(Number)
      .pipe(z.number().int().nonnegative())
      .optional(),
  })
  .strict()

export async function erpWarehouseKey(db: D1Database, client: Client) {
  const scope = await inventoryDeviceScope(db)
  if (scope.sellerAccountId !== client.seller || scope.marketplaceId !== client.marketplace)
    throw conflict()
  return connectionDigest(
    JSON.stringify([scope.sellerAccountId, scope.marketplaceId, scope.warehouseCode]),
  )
}

export async function erpPage(db: D1Database, client: Client, dataset: ErpDataset, input: unknown) {
  const { limit = 100, offset = 0 } = validate(pageSchema, input)
  let parameters: string[]
  switch (dataset.scope) {
    case 'seller':
      parameters = [client.seller]
      break
    case 'seller-revision':
      parameters = [client.seller, client.amazon_revision]
      break
    case 'warehouse':
      parameters = [await erpWarehouseKey(db, client)]
      break
    default:
      parameters = []
  }
  const { results } = await db
    .prepare(dataset.sql + ' LIMIT ? OFFSET ?')
    .bind(...parameters, limit + 1, offset)
    .all()
  return { items: results.slice(0, limit), next_offset: results.length > limit ? offset + limit : null }
}
