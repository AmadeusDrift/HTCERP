import type { Actor } from '../../apps/api/src/access'
import type { ConnectionBindings } from '../connections/credentials'
import { PublicError } from '../contracts/errors'
import { type SourceIdentity, sourceConnection } from '../inventory-sync/source'
import { marketplace } from '../weekly-feedback/model'
import { feedbackOwnerRules, matchFeedbackOwner } from '../weekly-feedback/owner-rules'
import { salesTeamMembers } from './assignments'
import { dailySalesWindow } from './daily'
import { type DailySkuFactRow, readDailyFactsRange } from './daily-facts'
import {
  daysBefore,
  type PerformanceSkuList,
  provisionalPolicy,
  type SaleLine,
  type SalesDay,
  type StoreSales,
  salesDay,
  summarize,
} from './report'
import type { PerformanceSyncRun } from './sync'
import { matchSkuTeam, type SkuTeamPrefix, salesSkuTeamPrefixes, skuTeamNames } from './team-rules'

type Owner = { id: string | null; name: string; source: string; team?: SkuTeamPrefix['team'] }
async function ownersFor(db: D1Database, seller: string, skus: string[]) {
  const [rules, teamPrefixes] = await Promise.all([
    feedbackOwnerRules(db, seller),
    salesSkuTeamPrefixes(db, seller),
  ])
  const accounts = (
    await db
      .prepare(
        "SELECT id,username name FROM accounts WHERE active=1 AND role IN ('admin','operator') ORDER BY username",
      )
      .all<{ id: string; name: string }>()
  ).results
  const names = new Map(accounts.map((a) => [a.id, a.name]))
  const saved = new Map<string, Owner>()
  const uniqueSkus = [...new Set(skus)]
  const batches: string[][] = []
  for (let offset = 0; offset < uniqueSkus.length; offset += 500) {
    batches.push(uniqueSkus.slice(offset, offset + 500))
  }
  const ownerPages = await Promise.all(
    batches.map((batch) =>
      db
        .prepare(`SELECT o.sku,o.account_id,o.source FROM weekly_feedback_owners o
          JOIN json_each(?3) k ON k.value=o.sku
          WHERE o.seller=?1 AND o.marketplace=?2`)
        .bind(seller, marketplace, JSON.stringify(batch))
        .all<{ sku: string; account_id: string; source: string }>(),
    ),
  )
  for (const { results } of ownerPages) {
    for (const row of results) {
      const name = names.get(row.account_id)
      if (name) saved.set(row.sku, { id: row.account_id, name, source: row.source })
    }
  }
  const owners = new Map<string, Owner>()
  for (const sku of skus) {
    const team = matchSkuTeam(sku, teamPrefixes)
    if (team) {
      owners.set(sku, { id: null, name: skuTeamNames[team], source: 'team-rule', team })
      continue
    }
    const prior = saved.get(sku)
    const match = matchFeedbackOwner(sku, rules)
    const owner =
      prior?.source === 'manual'
        ? prior
        : match
          ? { id: match.account_id, name: names.get(match.account_id)!, source: 'rule' }
          : prior
    if (owner) owners.set(sku, owner)
  }
  return { owners, accounts }
}

export async function performanceSkuOwner(db: D1Database, seller: string, sku: string) {
  const { owners } = await ownersFor(db, seller, [sku])
  const owner = owners.get(sku)
  return { sku, operator: owner?.name ?? null, source: owner?.source ?? null }
}

type GroupedLine = {
  sku: string | null
  title: string
  units: number
  cents: number | null
  line_count: number
  cancelled_units: number
}
function factToGroupedLines(fact: DailySkuFactRow): GroupedLine[] {
  const out: GroupedLine[] = []
  if (fact.known_cents_lines > 0) {
    out.push({
      sku: fact.sku,
      title: fact.title,
      units: fact.known_cents_units,
      cents: fact.known_cents_sum,
      line_count: fact.known_cents_lines,
      cancelled_units: fact.unknown_cents_lines > 0 ? 0 : fact.cancelled_units,
    })
  }
  if (fact.unknown_cents_lines > 0) {
    out.push({
      sku: fact.sku,
      title: fact.title,
      units: fact.unknown_cents_units,
      cents: null,
      line_count: fact.unknown_cents_lines,
      cancelled_units: fact.cancelled_units,
    })
  }
  return out
}

export async function performanceReport(
  env: ConnectionBindings,
  actor: Pick<Actor, 'id' | 'role'>,
  now = new Date(),
  expected?: SourceIdentity,
): Promise<StoreSales> {
  const source = await sourceConnection(env, expected).catch(() => null)
  if (
    !source ||
    !source.credentials.SP_REFRESH_TOKEN ||
    !source.credentials.SP_CLIENT_ID ||
    !source.credentials.SP_CLIENT_SECRET
  )
    return performanceReportForScope(env.DB, actor, now, null)
  const { identity } = source
  const db = env.DB
  const state = await db
    .prepare(
      'SELECT coverage_from,through_at,updated_at FROM performance_sync_state WHERE seller=? AND connection_revision=?',
    )
    .bind(identity.seller, identity.revision)
    .first<{ coverage_from: string; through_at: string | null; updated_at: string }>()
  const latest = await db
    .prepare(
      'SELECT * FROM performance_sync_runs WHERE seller=? AND connection_revision=? ORDER BY started_at DESC,rowid DESC LIMIT 1',
    )
    .bind(identity.seller, identity.revision)
    .first<PerformanceSyncRun>()
  return performanceReportForScope(
    db,
    actor,
    now,
    identity,
    {
      status: latest?.status ?? (state?.through_at ? 'complete' : 'idle'),
      coverageFrom: state?.coverage_from ?? null,
      through: state?.through_at ?? null,
      updatedAt: latest?.updated_at ?? state?.updated_at ?? null,
      pages: latest?.pages ?? 0,
      lines: latest?.line_count ?? 0,
      error: latest?.error ?? null,
    },
    async (start, end) => !!state?.through_at && state.coverage_from <= start && state.through_at >= end,
  )
}

export async function performanceReportForScope(
  db: D1Database,
  actor: Pick<Actor, 'id' | 'role'>,
  now: Date,
  identity: SourceIdentity | null,
  sync: StoreSales['sync'] = {
    status: 'not_configured',
    coverageFrom: null,
    through: null,
    updatedAt: null,
    pages: 0,
    lines: 0,
    error: null,
  },
  covers: (start: string, end: string) => Promise<boolean> = async () => false,
): Promise<StoreSales> {
  const yesterday = daysBefore(salesDay(now), 1)
  const report: StoreSales = {
    source: 'pending',
    yesterday,
    days: [],
    policy: provisionalPolicy,
    listingsStatus: 'pending',
    sync,
  }
  if (!identity) return report
  const dateList = Array.from({ length: 7 }, (_, offset) => daysBefore(yesterday, offset))
  const [facts, coverageList] = await Promise.all([
    readDailyFactsRange(db, identity, dateList),
    Promise.all(
      dateList.map(async (date) => {
        const { start, end } = dailySalesWindow(date)
        return [date, await covers(start, end)] as const
      }),
    ),
  ])
  const coverageByDate = new Map(coverageList)
  const factsByDate = new Map<string, GroupedLine[]>()
  for (const fact of facts) {
    const list = factsByDate.get(fact.sale_date) ?? []
    list.push(...factToGroupedLines(fact))
    factsByDate.set(fact.sale_date, list)
  }
  const groups = dateList.map((date) => ({
    date,
    rows: factsByDate.get(date) ?? [],
    complete: coverageByDate.get(date) ?? false,
  }))
  const skus = [...new Set(groups.flatMap((g) => g.rows.flatMap((r) => (r.sku ? [r.sku] : []))))]
  const [{ owners }, teamMembers] = await Promise.all([
    ownersFor(db, identity.seller, skus),
    salesTeamMembers(db),
  ])
  for (const { date, rows, complete } of groups) {
    if (!complete && !rows.length) continue
    const lines: (SaleLine & { ownerId: string | null; ownerTeam?: SkuTeamPrefix['team'] })[] = rows.map(
      (row) => ({
        title: row.title,
        sku: row.sku,
        operator: row.sku ? (owners.get(row.sku)?.name ?? null) : null,
        ownerId: row.sku ? (owners.get(row.sku)?.id ?? null) : null,
        ownerTeam: row.sku ? owners.get(row.sku)?.team : undefined,
        units: row.units,
        unitCents: null,
        shippingCents: null,
        lineCents: row.cents,
        lineCount: row.line_count,
        isJit: row.sku ? /j(?:i|1)t/i.test(row.sku) : false,
      }),
    )
    const visible =
      actor.role === 'admin'
        ? lines
        : lines.filter(
            (line) =>
              line.ownerId === actor.id ||
              (line.ownerTeam && teamMembers[line.ownerTeam].includes(actor.id)),
          )
    const operators = [...new Set(visible.map((line) => line.operator))].map((name) => {
      const owned = visible.filter((line) => line.operator === name)
      return { name: owned[0].operator, summary: summarize(owned, []) }
    })
    const products = new Map<string, SalesDay['products'][number]>()
    for (const line of visible) {
      if (!line.sku) continue
      const product = products.get(line.sku) ?? {
        sku: line.sku,
        title: line.title,
        operator: line.operator,
        units: 0,
        cents: 0,
      }
      product.units += line.units
      product.cents =
        product.cents === null || line.lineCents == null ? null : product.cents + line.lineCents
      products.set(line.sku, product)
    }
    report.days.push({
      date,
      coverage: complete ? 'synced' : 'partial',
      team: summarize(lines, []),
      operators,
      products: [...products.values()],
      quality: {
        unassignedUnits: lines
          .filter((line) => line.ownerId === null && !line.ownerTeam)
          .reduce((n, l) => n + l.units, 0),
        cancelledUnits: rows.reduce((n, l) => n + l.cancelled_units, 0),
        missingSkuUnits: lines.filter((line) => !line.sku).reduce((n, l) => n + l.units, 0),
      },
    })
  }
  if (report.days.length) report.source = 'live'
  return report
}

function requireAdmin(actor: Actor) {
  if (actor.role !== 'admin') throw new PublicError('FORBIDDEN', '仅管理员可管理 SKU 运营归属。', 403)
}
async function connected(env: ConnectionBindings) {
  return sourceConnection(env).catch(() => {
    throw new PublicError('NOT_CONFIGURED', '请先完成当前店铺的 Amazon 连接。', 409)
  })
}

export async function performanceSkus(
  env: ConnectionBindings,
  actor: Actor,
  query: string,
  scope?: SourceIdentity,
): Promise<PerformanceSkuList> {
  requireAdmin(actor)
  const identity = scope ?? (await connected(env)).identity
  const filter =
    'seller=? AND connection_revision=? AND sku IS NOT NULL AND instr(upper(sku),upper(?))>0'
  const args = [identity.seller, identity.revision, query]
  const { results } = await env.DB.prepare(`SELECT sku,MAX(title) title,SUM(quantity) units
    FROM performance_order_lines WHERE ${filter} GROUP BY sku ORDER BY sku LIMIT 100`)
    .bind(...args)
    .all<{ sku: string; title: string; units: number }>()
  const total = await env.DB.prepare(
    `SELECT COUNT(DISTINCT sku) total FROM performance_order_lines WHERE ${filter}`,
  )
    .bind(...args)
    .first<number>('total')
  const { owners, accounts } = await ownersFor(
    env.DB,
    identity.seller,
    results.map((r) => r.sku),
  )
  return {
    accounts,
    total: total ?? 0,
    items: results.map((row) => ({
      ...row,
      accountId: owners.get(row.sku)?.id ?? null,
      operator: owners.get(row.sku)?.name ?? null,
      source: owners.get(row.sku)?.source ?? null,
    })),
  }
}

export async function setPerformanceOwner(
  env: ConnectionBindings,
  actor: Actor,
  sku: string,
  accountId: string | null,
  scope?: SourceIdentity,
) {
  requireAdmin(actor)
  const identity = scope ?? (await connected(env)).identity
  const db = env.DB
  if (
    !(await db
      .prepare(
        'SELECT 1 FROM performance_order_lines WHERE seller=? AND connection_revision=? AND sku=? LIMIT 1',
      )
      .bind(identity.seller, identity.revision, sku)
      .first())
  )
    throw new PublicError('NOT_FOUND', '当前店铺没有该 SKU 的订单记录。', 404)
  const { owners, accounts } = await ownersFor(db, identity.seller, [sku])
  if (owners.get(sku)?.team) throw new PublicError('CONFLICT', '该 SKU 已按运营组归属。', 409)
  if (accountId && !accounts.some((a) => a.id === accountId))
    throw new PublicError('INVALID_INPUT', '请选择启用的运营或管理员账号。', 400)
  const previous = owners.get(sku)?.id ?? null
  const resultingOwner =
    accountId ??
    matchFeedbackOwner(sku, await feedbackOwnerRules(db, identity.seller))?.account_id ??
    null
  const now = new Date().toISOString()
  const assignment = accountId
    ? db
        .prepare(`INSERT INTO weekly_feedback_owners(seller,marketplace,sku,account_id,source,updated_by,updated_at)
    VALUES(?,?,?,?,'manual',?,?) ON CONFLICT(seller,marketplace,sku) DO UPDATE SET account_id=excluded.account_id,
    source=excluded.source,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
        .bind(identity.seller, marketplace, sku, accountId, actor.id, now)
    : db
        .prepare('DELETE FROM weekly_feedback_owners WHERE seller=? AND marketplace=? AND sku=?')
        .bind(identity.seller, marketplace, sku)
  await db.batch([
    assignment,
    db
      .prepare('INSERT INTO performance_owner_history VALUES(?,?,?,?,?,?,?,?)')
      .bind(
        crypto.randomUUID(),
        identity.seller,
        marketplace,
        sku,
        previous,
        resultingOwner,
        actor.id,
        now,
      ),
  ])
}
