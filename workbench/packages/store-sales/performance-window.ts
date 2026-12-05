import { dailySalesWindow } from './daily'
import { daysBefore, salesDay } from './report'

const iso = (time: number) => new Date(time).toISOString()

export const performanceCoverageStart = (now: number) =>
  dailySalesWindow(daysBefore(salesDay(new Date(now)), 7)).start

export function performanceWindow(now: number, coverageFrom: string, previous: string | null) {
  const through = iso(now - 180000)
  const basis = previous ? 'updated' : 'created'
  const reconcile = previous && salesDay(new Date(previous)) !== salesDay(new Date(through))
  const overlap = reconcile ? 86400000 : 3600000
  const from = previous ? iso(Date.parse(previous) - overlap) : coverageFrom
  if (Date.parse(through) <= Date.parse(previous ?? from)) return null
  return { from, through, basis } as const
}
