import type { ConnectionBindings } from '../connections/credentials'
import { PublicError } from '../contracts/errors'
import { lastSalesDay } from '../store-sales/daily'
import { daysBefore } from '../store-sales/report'
import { budgetDay, captainConnection, requestBudget } from './connection'
import { syncCaptainPage } from './sales'
import { authorizedCaptainStore } from './stores'

// Each tick advances one page. Stores take turns, including a store resuming a multi-page day.
export async function scheduleCaptainPage(env: ConnectionBindings, tick: number) {
  const yesterday = lastSalesDay(tick)
  const claim = await env.DB.prepare(`UPDATE captainbi_stores SET last_auto_tick=?
    WHERE (revision,id)=(SELECT s.revision,s.id FROM captainbi_stores s JOIN captainbi_connection c ON c.nonce=s.revision
      WHERE s.automatic=1 AND s.active=1 AND s.country='US' AND s.currency='USD'
        AND (s.last_auto_day IS NULL OR s.last_auto_day<?) AND s.last_auto_tick<?
        AND NOT EXISTS(SELECT 1 FROM captainbi_stores t WHERE t.revision=c.nonce AND t.last_auto_tick=?)
        AND COALESCE((SELECT attempts FROM captainbi_usage WHERE day=?),0)<?
      ORDER BY s.last_auto_tick,s.id LIMIT 1)
    RETURNING id,revision,last_auto_day AS lastDay,auto_target_day AS target`)
    .bind(tick, yesterday, tick, tick, budgetDay(tick), requestBudget(env))
    .first<{
      id: number
      revision: string
      lastDay: string | null
      target: string | null
    }>()
  if (!claim) return
  const earliest = daysBefore(yesterday, 6)
  const nextDay = claim.lastDay ? daysBefore(claim.lastDay, -1) : yesterday
  const target =
    claim.target && claim.target >= earliest && claim.target <= yesterday
      ? claim.target
      : nextDay >= earliest
        ? nextDay
        : earliest
  try {
    const selected = await env.DB.prepare(`UPDATE captainbi_stores SET auto_target_day=?
      WHERE id=? AND revision=? AND automatic=1 AND last_auto_tick=?`)
      .bind(target, claim.id, claim.revision, tick)
      .run()
    if (!selected.meta.changes) return
    const store = await authorizedCaptainStore(env, claim.id)
    const { client, revision } = await captainConnection(env)
    if (revision !== claim.revision || store.revision !== revision) return
    const result = await syncCaptainPage(env, store, target, client)
    await env.DB.prepare(`UPDATE captainbi_stores SET auto_error=NULL,
      last_auto_day=CASE WHEN ? THEN ? ELSE last_auto_day END,
      auto_target_day=CASE WHEN ? THEN NULL ELSE auto_target_day END
      WHERE revision=? AND id=? AND last_auto_tick=? AND automatic=1`)
      .bind(Number(result.complete), target, Number(result.complete), revision, store.id, tick)
      .run()
  } catch (error) {
    const rejected = error instanceof PublicError && [401, 403].includes(error.status)
    const message =
      error instanceof PublicError ? error.message : '自动同步未完成，请检查船长连接后重试。'
    await env.DB.prepare(`UPDATE captainbi_stores SET auto_error=?,automatic=CASE WHEN ? THEN 0 ELSE automatic END
      WHERE revision=? AND id=? AND last_auto_tick=? AND automatic=1`)
      .bind(message, Number(rejected), claim.revision, claim.id, tick)
      .run()
  }
}
