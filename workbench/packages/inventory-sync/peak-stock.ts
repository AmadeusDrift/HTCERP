const peakStockStartsAt = Date.parse('2026-11-28T10:45:00Z')
const peakStockEndsAt = Date.parse('2026-11-30T11:15:00Z')
export const peakStockPrioritySkus = [
  'HUAB-BD-JIT-3613',
  'HUVT.YKL-GJ08Y-JIT-00609',
  'HUVT.YKL-GJ08Y-JIT-00779',
  'HUAB-YKLBD-JIT-1122',
]

export function peakStockWindow(now: number) {
  return now >= peakStockStartsAt && now < peakStockEndsAt
}

export function peakStockTarget(sku: string, now: number, automatic: boolean) {
  return automatic && peakStockWindow(now) && peakStockPrioritySkus.includes(sku) ? 15 : 5
}
