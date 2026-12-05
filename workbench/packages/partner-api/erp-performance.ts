import { z } from 'zod'
import type { ConnectionBindings } from '../connections/credentials'
import { performanceReport } from '../store-sales/live'
import { daysBefore, salesDay } from '../store-sales/report'
import type { ErpDataset } from './erp-dataset'
import { validate } from './permissions'
import type { Client } from './store'

export const erpPerformance = [
  {
    path: 'performance/order-lines',
    permission: 'erp.performance.read',
    scope: 'seller-revision',
    sql: `SELECT purchased_at, updated_at, sku, asin, title, quantity, status, cancelled,
      item_cents, shipping_cents, discount_cents, tax_cents, known_cents, observed_at
      FROM performance_order_lines
      WHERE seller = ?1 AND connection_revision = ?2
      ORDER BY purchased_at DESC, order_id, item_id`,
  },
  {
    path: 'performance/sync-runs',
    permission: 'erp.performance.read',
    scope: 'seller-revision',
    sql: `SELECT id, basis, from_at, through_at, status, pages, line_count, excluded_orders,
      started_at, updated_at
      FROM performance_sync_runs
      WHERE seller = ?1 AND connection_revision = ?2
      ORDER BY started_at DESC, id`,
  },
  {
    path: 'performance/sync-coverage',
    permission: 'erp.performance.read',
    scope: 'seller-revision',
    sql: `SELECT coverage_from, through_at, updated_at
      FROM performance_sync_state
      WHERE seller = ?1 AND connection_revision = ?2
      ORDER BY coverage_from DESC`,
  },
  {
    path: 'sales/reports',
    permission: 'erp.sales.read',
    scope: 'seller',
    sql: `WITH snapshots AS (
      SELECT id, report_date, updated_at, CASE WHEN json_valid(report_json) THEN report_json END AS report
      FROM daily_sales_runs WHERE status = 'ready'
    )
    SELECT id, report_date, updated_at,
      json_extract(report, '$.window.start') AS from_at,
      json_extract(report, '$.window.end') AS through_at,
      json_extract(report, '$.haul.units') AS haul_units,
      json_extract(report, '$.jit.units') AS jit_units,
      json_extract(report, '$.jimei.units') AS j1t_units,
      json_extract(report, '$.unassignedUnits') AS unassigned_units,
      json_extract(report, '$.a.units') AS team_a_units,
      json_extract(report, '$.b.units') AS team_b_units,
      json_extract(report, '$.c.units') AS team_c_units,
      json_extract(report, '$.teamJit.a.units') AS team_a_jit_units,
      json_extract(report, '$.teamJit.b.units') AS team_b_jit_units,
      json_extract(report, '$.teamJit.c.units') AS team_c_jit_units,
      json_extract(report, '$.previousUnits') AS previous_units,
      json_extract(report, '$.previousJitUnits') AS previous_jit_units,
      json_extract(report, '$.previousYearUnits') AS previous_year_units
    FROM snapshots WHERE json_extract(report, '$.seller') = ?1
    ORDER BY report_date DESC, updated_at DESC, id`,
  },
] as const satisfies readonly ErpDataset[]

export async function erpPerformanceReport(env: ConnectionBindings, client: Client, query: unknown) {
  const yesterday = daysBefore(salesDay(new Date()), 1)
  const { from, to } = validate(
    z
      .object({ from: z.iso.date().optional(), to: z.iso.date().default(yesterday) })
      .strict()
      .transform(({ from, to }) => ({ from: from ?? daysBefore(to, 6), to }))
      .refine(({ from, to }) => to <= yesterday && from <= to && from >= daysBefore(to, 6)),
    query,
  )
  const anchor = new Date(daysBefore(to, -1) + 'T12:00:00Z')
  const report = await performanceReport(env, { id: client.id, role: 'admin' }, anchor, {
    seller: client.seller,
    revision: client.amazon_revision,
  })
  const { sync } = report
  return {
    source: report.source,
    from,
    to,
    timezone: 'America/Los_Angeles',
    policy: report.policy,
    listingsStatus: report.listingsStatus,
    sync: sync
      ? {
          status: sync.status,
          coverageFrom: sync.coverageFrom,
          through: sync.through,
          updatedAt: sync.updatedAt,
          pages: sync.pages,
          lines: sync.lines,
        }
      : null,
    days: report.days
      .filter(({ date }) => date >= from)
      .map((day) => ({
        date: day.date,
        coverage: day.coverage,
        team: day.team,
        quality: day.quality,
        operators: day.operators.map(({ summary }) => ({ summary })),
        products: day.products.map(({ sku, title, units, cents }) => ({ sku, title, units, cents })),
      })),
  }
}
