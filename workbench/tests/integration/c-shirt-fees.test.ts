import { describe, expect, it, vi } from 'vitest'
import {
  type FeeRow,
  orderEvidence,
  type Snapshot,
  shirtFeeTick,
  snapshotKey,
  summarizeFees,
} from '../../packages/store-sales/c-shirt-fees'

const time = '2026-11-20T00:55:00Z'
function quote(id: number, cents: number | null): FeeRow {
  return {
    sku: 'HUC.TX-BLACK-JIT-' + id + '-XL',
    asin: 'B' + String(id).padStart(9, '0'),
    price: 6.59,
    cents,
    at: time,
    error: null,
  }
}
describe('C team shirt fee report', () => {
  it('requires Amazon shipment evidence for the specific line', () => {
    expect(orderEvidence('SHIPPED', 0, 'AMAZON', null, 1)).toBe(2)
    expect(orderEvidence('PARTIALLY_SHIPPED', 0, 'AMAZON', 1, 2)).toBe(2)
    expect(orderEvidence('PARTIALLY_SHIPPED', 0, 'AMAZON', 0, 2)).toBe(1)
    expect(orderEvidence('PENDING', 0, 'AMAZON', null, 1)).toBe(1)
    expect(orderEvidence('SHIPPED', 1, 'AMAZON', 1, 1)).toBe(0)
    expect(orderEvidence('SHIPPED', 0, 'MERCHANT', 1, 1)).toBe(0)
  })
  it('compares peer fulfillment fees and flags changes only for comparable observations', () => {
    const rows = [quote(1, 99), quote(2, 99), quote(3, 348), quote(4, null), quote(5, 99)]
    const first = summarizeFees('2026-11-20', time, rows, [])
    expect(first.follow).toEqual([rows[2].sku])
    expect(first.text).toContain('4/5')
    expect(first.text).toContain('首次建立基线')
    const prior: Snapshot = {
      ...first,
      day: '2026-11-19',
      scope: 'test',
      observed: time,
      rows: [quote(3, 99), { ...quote(1, 500), asin: 'OTHER' }],
    }
    const later = summarizeFees('2026-11-20', time, rows, [prior])
    expect(later.text).toContain('$0.99 → $3.48')
    expect(later.text).toContain('异常变动 1 款')
    expect(new TextEncoder().encode(later.text).length).toBeLessThanOrEqual(2000)
  })
  it('tracks both 1624 frame prefixes together, keeping common fee tiers out of the outliers', () => {
    const rows = Array.from({ length: 19 }, (_, i) => ({
      ...quote(i, i < 10 ? 50 : 177),
      sku: (i % 2 ? 'HUC.SLNKH-1624-JIT-' : 'HUC.SLNKFBH-1624-JIT-') + i,
    }))
    const report = summarizeFees('2026-11-27', time, rows, [], 'frame')
    expect(report.text).toContain('$1.77/件｜9 个 SKU')
    expect(report.text).toContain('$1.10/件')
    expect(report.follow).toEqual([])
    rows[18].cents = 348
    expect(summarizeFees('2026-11-27', time, rows, [], 'frame').follow).toEqual([rows[18].sku])
    expect(snapshotKey('2026-11-27', 'frame')).not.toBe(snapshotKey('2026-11-27'))
  })
  it('prepares without posting at 08:55 Beijing and posts once across the 09:00 retries', async () => {
    const day = '2026-11-20'
    const objects = new Map<string, string>([
      [snapshotKey(day), JSON.stringify({ text: 'fee summary' })],
    ])
    const archive = {
      head: async (key: string) => (objects.has(key) ? {} : null),
      get: async (key: string) =>
        objects.has(key) ? { json: async () => JSON.parse(objects.get(key)!) } : null,
      put: async (key: string, value: string, opts?: { onlyIf?: unknown }) => {
        if (opts?.onlyIf && objects.has(key)) return null
        objects.set(key, value)
        return {}
      },
    }
    const env = {
      ARCHIVE: archive,
      C_TEAM_TSHIRT_FEE_WEBHOOK:
        'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=00000000-0000-4000-8000-000000000000',
    } as unknown as Parameters<typeof shirtFeeTick>[0]
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ errcode: 0 }))
    try {
      await shirtFeeTick(env, Date.parse(day + 'T00:55:00Z'))
      expect(post).not.toHaveBeenCalled()
      await Promise.all(
        [0, 0, 5].map((minute) => shirtFeeTick(env, Date.parse(day + 'T01:00:00Z') + minute * 60000)),
      )
      expect(post).toHaveBeenCalledTimes(1)
      expect(JSON.parse(post.mock.calls[0][1]!.body as string).text.content).toBe('fee summary')
      expect([...objects.values()].map((v) => JSON.parse(v).status)).toContain('sent')
    } finally {
      post.mockRestore()
    }
  })
})
