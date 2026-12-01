import { dailySalesWindow } from './daily'
import { daysBefore, salesDay } from './report'

export function exportDateRange(through: string | null, coverage: string | null, now = new Date()) {
  const today = salesDay(now)
  const latest = through ? salesDay(new Date(Date.parse(through) - 1)) : ''
  let first = coverage ? salesDay(new Date(coverage)) : ''
  if (first && coverage && dailySalesWindow(first).start < coverage) first = daysBefore(first, -1)
  return { first, last: latest > today ? today : latest, today, yesterday: daysBefore(today, 1) }
}
