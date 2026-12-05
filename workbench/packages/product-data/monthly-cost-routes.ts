import { Hono } from 'hono'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { inventoryDeviceScope } from '../inventory-sync/connection'
import {
  importMonthlyCosts,
  listMonthlyProductCosts,
  lookupMonthlyCosts,
  previewMonthlyCostImport,
  saveMonthlyCost,
} from './monthly-costs'

export const monthlyCostRoutes = new Hono<AppEnv>()

monthlyCostRoutes.use('*', async (c, next) => {
  if (c.var.actor.role !== 'admin')
    throw new PublicError('FORBIDDEN', '仅管理员可查看和维护月度成本。', 403)
  await next()
})

monthlyCostRoutes.post('/lookup', async (c) =>
  c.json(
    await lookupMonthlyCosts(
      c.env.DB,
      await inventoryDeviceScope(c.env.DB),
      await c.req.json().catch(() => null),
    ),
  ),
)

monthlyCostRoutes.post('/by-products', async (c) =>
  c.json(
    await listMonthlyProductCosts(
      c.env.DB,
      await inventoryDeviceScope(c.env.DB),
      await c.req.json().catch(() => null),
    ),
  ),
)

monthlyCostRoutes.post('/import-preview', async (c) =>
  c.json(
    await previewMonthlyCostImport(
      c.env.DB,
      await inventoryDeviceScope(c.env.DB),
      await c.req.json().catch(() => null),
    ),
  ),
)

monthlyCostRoutes.post('/import', async (c) =>
  c.json(
    await importMonthlyCosts(
      c.env.DB,
      await inventoryDeviceScope(c.env.DB),
      c.var.actor.id,
      await c.req.json().catch(() => null),
    ),
  ),
)

monthlyCostRoutes.post('/', async (c) =>
  c.json(
    await saveMonthlyCost(
      c.env.DB,
      await inventoryDeviceScope(c.env.DB),
      c.var.actor.id,
      await c.req.json().catch(() => null),
    ),
  ),
)
