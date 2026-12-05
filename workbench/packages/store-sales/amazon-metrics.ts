import type { AmazonUS } from '../amazon/adapter'
import { PublicError } from '../contracts/errors'
import { dailySalesWindow } from './daily'
import { salesDay } from './report'

export function amazonSalesWindow(date: string, now: number) {
  const today = salesDay(new Date(now))
  if (date > today || date < new Date(now - 700 * 86400000).toISOString().slice(0, 10)) {
    throw new PublicError('INVALID_INPUT', '销售日期超出查询范围。', 400)
  }
  const window = dailySalesWindow(date)
  const until = Math.min(Date.parse(window.end), Math.floor((now - 120000) / 300000) * 300000)
  if (until <= Date.parse(window.start))
    throw new PublicError('DATA_UNAVAILABLE', '暂时没有可交付的数据。', 503, 'amazon', true)
  return { window, until, today }
}

export function amazonSalesValue(
  query: { date: string; sku?: string },
  result: Awaited<ReturnType<AmazonUS['partnerSales']>>,
  window: { start: string; end: string },
  until: number,
  checkedAt: number,
) {
  return {
    date: query.date,
    sku: query.sku ?? null,
    units: result.unitCount,
    items: result.orderItemCount,
    amount: result.totalSales.amount,
    currency: 'USD',
    from: window.start,
    through: new Date(until).toISOString(),
    complete: until === Date.parse(window.end),
    stale: false,
    checkedAt,
    source: 'amazon-sales',
  }
}
