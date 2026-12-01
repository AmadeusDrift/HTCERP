import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../contracts/errors'
import { lastSalesDay } from '../store-sales/daily'
import { probeCaptainNetwork } from './client'
import {
  authenticateCaptain,
  captainConnection,
  connectionChanged,
  saveCaptainCredentials,
} from './connection'
import { captainReport, syncCaptainPage } from './sales'
import {
  authorizedCaptainStore,
  captainStatus,
  discoverCaptainStores,
  setCaptainAutomatic,
} from './stores'

export const captainRoutes = new Hono<AppEnv>()

function validId(id: string) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
    throw new PublicError('INVALID_INPUT', '请选择有效的船长店铺。', 400)
  return Number(id)
}

function validDay(input: unknown) {
  const parsed = z.iso.date().safeParse(input)
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请选择有效的美西经营日。', 400)
  return parsed.data
}

captainRoutes.get('/', async (c) => c.json(await captainStatus(c.env)))

captainRoutes.post('/credentials', async (c) => {
  await saveCaptainCredentials(c.env, await c.req.json(), c.var.actor)
  return c.json({ ok: true })
})

captainRoutes.post('/network', async (c) => c.json(await probeCaptainNetwork()))
captainRoutes.post('/test', async (c) => c.json(await authenticateCaptain(c.env)))
captainRoutes.post('/discover', async (c) => c.json(await discoverCaptainStores(c.env)))

captainRoutes.post('/stores/:id/automatic', async (c) => {
  const data = z.strictObject({ enabled: z.boolean() }).safeParse(await c.req.json())
  if (!data.success) throw new PublicError('INVALID_INPUT', '请选择自动同步状态。', 400)
  await setCaptainAutomatic(c.env, validId(c.req.param('id')), data.data.enabled)
  return c.json({ ok: true })
})

captainRoutes.get('/stores/:id/report', async (c) => {
  const store = await authorizedCaptainStore(c.env, validId(c.req.param('id')))
  return c.json(
    await captainReport(c.env, store, validDay(c.req.query('date') ?? lastSalesDay(Date.now()))),
  )
})

captainRoutes.post('/stores/:id/sync', async (c) => {
  const body = z.strictObject({ date: z.iso.date() }).safeParse(await c.req.json())
  if (!body.success) throw new PublicError('INVALID_INPUT', '请选择要同步的美西经营日。', 400)
  const store = await authorizedCaptainStore(c.env, validId(c.req.param('id')))
  const { client, revision } = await captainConnection(c.env)
  if (store.revision !== revision) throw connectionChanged()
  return c.json(await syncCaptainPage(c.env, store, body.data.date, client))
})
