import { Hono } from 'hono'
import type { AppEnv } from '../../apps/api/src/bindings'
import { FulfillmentDispatch } from './fulfillment-dispatch'

export function createFulfillmentDispatchRoutes(routes = new Hono<AppEnv>()) {
  routes.get('/days/:date/dispatch', async (c) =>
    c.json(await new FulfillmentDispatch(c.env).list(c.req.param('date'))),
  )
  routes.get('/days/:date/dispatch/history', async (c) =>
    c.json(await new FulfillmentDispatch(c.env).history(c.req.param('date'))),
  )
  routes.post('/days/:date/dispatch', async (c) =>
    c.json(
      await new FulfillmentDispatch(c.env).start(
        c.req.param('date'),
        await c.req.json(),
        c.var.actor.email,
      ),
      202,
    ),
  )
  routes.post('/days/:date/dispatch/skip', async (c) =>
    c.json(await new FulfillmentDispatch(c.env).skip(c.req.param('date'), await c.req.json())),
  )
  routes.get('/dispatch-files/:id', (c) => new FulfillmentDispatch(c.env).file(c.req.param('id')))
  routes.get('/dispatch-images/:sku', (c) =>
    new FulfillmentDispatch(c.env).thumbnail(c.req.param('sku'), (task) =>
      c.executionCtx.waitUntil(task),
    ),
  )
  return routes
}
