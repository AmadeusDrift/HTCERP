import { Hono } from 'hono'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { connectionDigest, inventoryDeviceScope } from '../inventory-sync/connection'
import { productSalesAttributions } from '../product-data/effective-sales'
import {
  backfillProductMasterFromLegacy,
  readStructuredProducts,
  reconcileProductMaster,
} from '../product-data/master-store'
import { monthlyCostRoutes } from '../product-data/monthly-cost-routes'
import { pendingSalesProducts } from '../product-data/sales-gaps'
import {
  batchSaveProductSkuIdentities,
  listProductSkuIdentities,
  saveProductSkuIdentity,
} from '../product-data/sales-identities'
import {
  addSalesSkuTeamPrefix,
  batchSaveSalesSkuTeamPrefixes,
  productOwnerAccounts,
  productTeamOwners,
  salesSkuTeamPrefixes,
  saveProductOwnerAccount,
} from '../product-data/team-prefixes'
import { FulfillmentPackages } from './fulfillment-package'
import { batchSaveFulfillmentRules, fulfillmentRules, saveFulfillmentRule } from './fulfillment-rules'
import { ManualFactory } from './manual-factory'
import { packOrdersRoutes, streamPackLabelResult } from './pack-routes'
import { PickingSheets, pickingResponse } from './picking-service'
import { pickingFilename } from './picking-workbook'
import { OrderSorting } from './service'

export const orderSortingRoutes = new Hono<AppEnv>()
orderSortingRoutes.route('/pack', packOrdersRoutes)
orderSortingRoutes.route('/product-data/monthly-costs', monthlyCostRoutes)
orderSortingRoutes.get('/product-data/sku-identities', async (c) => {
  const { sellerAccountId } = await inventoryDeviceScope(c.env.DB)
  return c.json(await listProductSkuIdentities(c.env.DB, sellerAccountId))
})
orderSortingRoutes.post('/product-data/sku-identities', async (c) => {
  const { sellerAccountId } = await inventoryDeviceScope(c.env.DB)
  return c.json(
    await saveProductSkuIdentity(c.env.DB, sellerAccountId, await c.req.json().catch(() => null)),
  )
})
orderSortingRoutes.post('/product-data/sku-identities/batch', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可批量维护同品 SKU 关系。', 403)
  const { sellerAccountId } = await inventoryDeviceScope(c.env.DB)
  return c.json(
    await batchSaveProductSkuIdentities(c.env.DB, sellerAccountId, await c.req.json().catch(() => null)),
  )
})
const optionalScope = (db: D1Database) =>
  inventoryDeviceScope(db).catch((error) => {
    if (error instanceof PublicError && error.code === 'NOT_CONFIGURED') return null
    throw error
  })

orderSortingRoutes.get('/product-data/pending-sales', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可查看待补产品资料。', 403)
  const scope = await optionalScope(c.env.DB)
  return c.json(scope ? await pendingSalesProducts(c.env.DB, scope.sellerAccountId) : [])
})
orderSortingRoutes.get('/product-data/team-prefixes', async (c) => {
  const scope = await optionalScope(c.env.DB)
  return c.json(scope ? await salesSkuTeamPrefixes(c.env.DB, scope.sellerAccountId) : [])
})
orderSortingRoutes.get('/product-data/team-owners', async (c) =>
  c.json(await productTeamOwners(c.env.DB)),
)
orderSortingRoutes.get('/product-data/owner-accounts', async (c) =>
  c.json(await productOwnerAccounts(c.env.DB)),
)
orderSortingRoutes.post('/product-data/owner-accounts', async (c) =>
  c.json(await saveProductOwnerAccount(c.env.DB, await c.req.json().catch(() => null))),
)
orderSortingRoutes.get('/product-data/sales-attributions', async (c) => {
  const scope = await optionalScope(c.env.DB)
  return c.json(await productSalesAttributions(c.env.DB, scope?.sellerAccountId ?? null))
})
orderSortingRoutes.post('/product-data/team-prefixes', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可维护销量归属。', 403)
  const { sellerAccountId } = await inventoryDeviceScope(c.env.DB)
  return c.json(await addSalesSkuTeamPrefix(c.env.DB, sellerAccountId, await c.req.json()))
})
orderSortingRoutes.post('/product-data/team-prefixes/batch', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可批量维护运营组归属。', 403)
  const { sellerAccountId } = await inventoryDeviceScope(c.env.DB)
  return c.json(
    await batchSaveSalesSkuTeamPrefixes(c.env.DB, sellerAccountId, await c.req.json().catch(() => null)),
  )
})
orderSortingRoutes.get('/fulfillment-rules', async (c) => c.json(await fulfillmentRules(c.env.DB)))
orderSortingRoutes.get('/fulfillment-rules/pending/:date', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可查看待补分拣规则。', 403)
  return c.json(await new FulfillmentPackages(c.env).pendingRules(c.req.param('date')))
})
orderSortingRoutes.post('/fulfillment-rules', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可保存分拣规则。', 403)
  return c.json(await saveFulfillmentRule(c.env.DB, await c.req.json()))
})
orderSortingRoutes.post('/fulfillment-rules/batch', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可批量保存分拣规则。', 403)
  return c.json(await batchSaveFulfillmentRules(c.env.DB, await c.req.json().catch(() => null)))
})
orderSortingRoutes.get('/state', async (c) => c.json(await new OrderSorting(c.env).state()))
orderSortingRoutes.get('/history', async (c) => {
  const time = c.req.query('time'),
    id = c.req.query('id')
  return c.json(
    await new OrderSorting(c.env).history(
      time === undefined && id === undefined ? null : { time: Number(time), id },
    ),
  )
})
orderSortingRoutes.post('/product-data/item', async (c) =>
  c.json(
    await new OrderSorting(c.env).saveItem(c.var.actor.role, await c.req.json(), c.var.actor.email),
  ),
)
orderSortingRoutes.post('/product-data/batch-items', async (c) =>
  c.json(
    await new OrderSorting(c.env).batchSaveItems(
      c.var.actor.role,
      await c.req.json(),
      c.var.actor.email,
    ),
  ),
)
orderSortingRoutes.get('/product-data/master', async (c) =>
  c.json(
    await readStructuredProducts(c.env.DB, {
      autoBackfill: false,
      search: c.req.query('search') || undefined,
      factory: c.req.query('factory') || undefined,
      groupKey: c.req.query('group') || undefined,
      ownerLabel: c.req.query('owner') || undefined,
      productCode: c.req.query('code') || undefined,
    }),
  ),
)
orderSortingRoutes.post('/product-data/master/reconcile', async (c) => {
  if (c.var.actor.role === 'viewer')
    throw new PublicError('FORBIDDEN', '仅运营和管理员可执行主数据回填与对账。', 403)
  const body = (await c.req.json().catch(() => null)) as { backfill?: boolean; force?: boolean } | null
  const backfill = body?.backfill
    ? await backfillProductMasterFromLegacy(c.env.DB, { force: Boolean(body.force) })
    : null
  const report = await reconcileProductMaster(c.env.DB)
  return c.json({ backfill, report })
})
orderSortingRoutes.post('/config', async (c) =>
  c.json(
    await new OrderSorting(c.env).configure(c.var.actor.role, await c.req.json(), c.var.actor.email),
  ),
)
orderSortingRoutes.post('/preview', async (c) =>
  c.json(await new OrderSorting(c.env).preview(await c.req.json())),
)
// Preview never writes order history or the deduplication ledger.
orderSortingRoutes.post('/picking-preview', async (c) => {
  const plan = await new OrderSorting(c.env).preview(await c.req.json())
  if (plan.totalRows > 20 || plan.groups.length !== 1)
    throw new PublicError('INVALID_INPUT', '备货单预览每次最多 20 条、一个分组。', 400)
  const scope = await inventoryDeviceScope(c.env.DB),
    group = plan.groups[0]
  const id = 'preview-' + (await connectionDigest(JSON.stringify(plan)))
  return pickingResponse(
    await new PickingSheets(c.env).generate(scope, id, group, plan.date),
    pickingFilename(group),
  )
})
orderSortingRoutes.post('/run', async (c) =>
  c.json(await new OrderSorting(c.env).run(await c.req.json(), c.var.actor.email)),
)
orderSortingRoutes.get('/runs/:id', async (c) =>
  c.json(await new OrderSorting(c.env).getRun(c.req.param('id'))),
)
orderSortingRoutes.get('/runs/:id/files', async (c) =>
  c.json(await new ManualFactory(c.env).status(c.req.param('id'))),
)
orderSortingRoutes.post('/runs/:id/files/:group', async (c) =>
  streamPackLabelResult(
    await new ManualFactory(c.env).prepareGroup(c.req.param('id'), c.req.param('group')),
  ),
)
orderSortingRoutes.post('/runs/:id/group-picking/:group', async (c) =>
  streamPackLabelResult(
    await new ManualFactory(c.env).prepareGroup(c.req.param('id'), c.req.param('group'), 'picking'),
  ),
)
orderSortingRoutes.post('/runs/:id/group-labels/:group', async (c) =>
  streamPackLabelResult(
    await new ManualFactory(c.env).prepareGroup(c.req.param('id'), c.req.param('group'), 'labels'),
  ),
)
orderSortingRoutes.get('/runs/:id/group-picking/:group', async (c) =>
  new ManualFactory(c.env).groupFile(c.req.param('id'), c.req.param('group'), 'picking'),
)
orderSortingRoutes.get('/runs/:id/group-labels/:group', async (c) =>
  new ManualFactory(c.env).groupFile(c.req.param('id'), c.req.param('group'), 'labels'),
)
orderSortingRoutes.get('/assets/:key', async (c) => {
  const asset = await new OrderSorting(c.env).asset(c.req.param('key'))
  return new Response(asset.object.body, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="workbook.xlsx"; filename*=UTF-8''${encodeURIComponent(asset.name)}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
