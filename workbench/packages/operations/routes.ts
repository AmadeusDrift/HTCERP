import { Hono } from 'hono'
import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { memberDiagnostic, memberStepResult } from '../contracts/presentation'
import { backfillAmazon } from './backfill-amazon'
import { createJob, jobAction, jobView, listJobs } from './jobs'
import {
  createSchema,
  currentStrategy,
  getRun,
  models,
  now,
  type OpsBindings,
  parse,
  settingsSchema,
  sourceConfigured,
  usage,
} from './model'
import { potentialProducts } from './potential'
import { researchQueue } from './queue'

type Actor = { id: string; email: string; local: boolean; role: 'admin' | 'operator' | 'viewer' }
type OpsEnv = { Bindings: OpsBindings; Variables: { actor: Actor } }
export const operationsRoutes = new Hono<OpsEnv>()
operationsRoutes.get('/potential', async (c) => {
  const q = parse(
    z.object({
      category: z.string().max(1000).optional(),
      grade: z.enum(['priority', 'watch', 'hold', 'unknown', 'undated']).optional(),
      page: z.coerce.number().int().min(1).max(100000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20),
    }),
    c.req.query(),
  )
  return c.json(await potentialProducts(c.env.DB, now(), q.page, q.pageSize, q.grade, q.category))
})
operationsRoutes.get('/strategy', async (c) => {
  const { geekbi, openrouter } = await sourceConfigured(c.env)
  return c.json({
    ...(await currentStrategy(c.env.DB)),
    usage: await usage(c.env.DB),
    capabilities: { discovery: geekbi, research: openrouter },
    ...(c.var.actor.role === 'admin'
      ? { connections: { productData: geekbi, openrouter, geekbi }, verification: 'unverified', models }
      : {}),
  })
})
operationsRoutes.post('/strategy', async (c) => {
  const actor = c.get('actor')
  if (actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可修改策略与预算', 403)
  const body = parse(
    z.object({ baseVersion: z.number().int().positive(), settings: settingsSchema }).strict(),
    await c.req.json(),
  )
  const result =
    await c.env.DB.prepare(`INSERT INTO strategy_versions(version,settings_json,actor,created_at)
    SELECT ?,?,?,? WHERE ?=(SELECT MAX(version) FROM strategy_versions)
    AND (EXISTS(SELECT 1 FROM accounts WHERE id=? AND role='admin' AND active=1)
      OR (?=1 AND NOT EXISTS(SELECT 1 FROM accounts)))`)
      .bind(
        body.baseVersion + 1,
        JSON.stringify(body.settings),
        actor.email,
        now(),
        body.baseVersion,
        actor.id,
        Number(actor.local),
      )
      .run()
  if (!result.meta.changes) throw new PublicError('CONFLICT', '策略已有更新，请刷新后重新编辑', 409)
  return c.json({ version: body.baseVersion + 1, settings: body.settings })
})
operationsRoutes.get('/jobs', async (c) => {
  const q = parse(
    z.object({
      page: z.coerce.number().int().min(1).max(100000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(30),
      kind: z.enum(['', 'research', 'discovery']).default(''),
      status: z
        .enum([
          '',
          'queued',
          'running',
          'pausing',
          'paused',
          'cancelling',
          'cancelled',
          'partial',
          'succeeded',
          'failed',
        ])
        .default(''),
    }),
    c.req.query(),
  )
  return c.json(
    await listJobs(
      c.env.DB,
      q.kind,
      q.status,
      q.page,
      q.pageSize,
      c.var.actor.role === 'admin' ? undefined : c.var.actor.email,
    ),
  )
})
operationsRoutes.get('/dispatch', async (c) => {
  const admin = c.var.actor.role === 'admin'
  const rows =
    await c.env.DB.prepare(`SELECT t.token,t.lane,t.active,t.priority,t.owner,t.run_id AS runId,j.title,
    (SELECT COUNT(*) FROM job_seen s WHERE s.run_id=t.run_id) examined,
    (SELECT count(DISTINCT x.owner) FROM service_tickets x WHERE x.lane=t.lane AND x.expires>unixepoch() AND x.id<>t.id) peers,
    (SELECT min(seconds) FROM dispatch_durations d WHERE d.lane=t.lane) fast,
    (SELECT max(seconds) FROM dispatch_durations d WHERE d.lane=t.lane) slow
    FROM service_tickets t LEFT JOIN job_runs j ON t.run_id=j.id
    WHERE t.expires>unixepoch() AND (?=1 OR t.owner=?) ORDER BY t.active DESC,t.priority DESC,t.id LIMIT 100`)
      .bind(Number(admin), c.var.actor.email)
      .all()
  return c.json({ items: rows.results })
})
operationsRoutes.post('/dispatch/:token/priority', async (c) => {
  if (c.var.actor.role !== 'admin') throw new PublicError('FORBIDDEN', '只有管理员可以调整顺序。', 403)
  const result = await c.env.DB.prepare(
    'UPDATE service_tickets SET priority=1 WHERE token=? AND active=0 AND expires>unixepoch()',
  )
    .bind(c.req.param('token'))
    .run()
  return c.json({ updated: result.meta.changes > 0 })
})
operationsRoutes.use('/jobs/:id', async (c, next) => {
  if (
    c.var.actor.role !== 'admin' &&
    (await getRun(c.env.DB, c.req.param('id'))).actor !== c.var.actor.email
  )
    throw new PublicError('NOT_FOUND', '未找到任务。', 404)
  return next()
})
operationsRoutes.use('/jobs/:id/*', async (c, next) => {
  if (
    c.var.actor.role !== 'admin' &&
    (await getRun(c.env.DB, c.req.param('id'))).actor !== c.var.actor.email
  )
    throw new PublicError('NOT_FOUND', '未找到任务。', 404)
  return next()
})
operationsRoutes.get('/jobs/:id', async (c) => {
  const job = await jobView(c.env.DB, c.req.param('id'))
  return c.json({
    ...job,
    steps: job.steps.map(({ evidenceRef, ...step }) => ({
      ...step,
      title: memberDiagnostic(step.title),
      summary: memberDiagnostic(step.summary),
      result: memberStepResult(step.result, c.var.actor.role === 'admin'),
    })),
  })
})
operationsRoutes.get('/jobs/:id/queue', async (c) => {
  const id = c.req.param('id')
  await getRun(c.env.DB, id)
  const q = parse(
    z.object({
      page: z.coerce.number().int().min(1).max(100000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(30),
    }),
    c.req.query(),
  )
  const page = await researchQueue(c.env.DB, id, q.page, q.pageSize)
  return c.json({ ...page, items: page.items.map(({ evidenceRef, ...row }) => row) })
})
operationsRoutes.post('/jobs', async (c) => {
  const actor = c.get('actor')
  if (actor.role === 'viewer') throw new PublicError('FORBIDDEN', '只读角色不能创建任务', 403)
  return c.json(await createJob(c.env, parse(createSchema, await c.req.json()), actor.email), 201)
})
operationsRoutes.post('/jobs/:id/amazon-compare', async (c) => {
  if (c.var.actor.role === 'viewer') throw new PublicError('FORBIDDEN', '只读角色不能补查 Amazon。', 403)
  return c.json(await backfillAmazon(c.env, c.req.param('id')))
})
operationsRoutes.post('/jobs/:id/:action', async (c) => {
  if (c.get('actor').role === 'viewer') throw new PublicError('FORBIDDEN', '只读角色不能操作任务', 403)
  return c.json(
    await jobAction(c.env, c.req.param('id'), c.req.param('action'), c.var.actor.role === 'admin'),
  )
})
