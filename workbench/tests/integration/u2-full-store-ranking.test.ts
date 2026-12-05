import { describe, expect, it } from 'vitest'
import { buildU2FullStoreRanking, u2SalesSeller } from '../../packages/store-sales/u2-full-store-ranking'

const window = { start: '2026-12-03T08:00:00Z', end: '2026-12-04T08:00:00Z' }

describe('U2 full-store closing ranking', () => {
  it('groups ERP product SKU aliases, shows each operator’s units, and excludes regular-store sandals', () => {
    const result = buildU2FullStoreRanking(
      {
        seller: u2SalesSeller,
        window,
        haul: { units: 22 },
        allSkuUnits: [
          ['CANVAS-A', 12, 'jack'],
          ['CANVAS-B', 5, 'nick'],
          ['U225MMLX643.MG-Pewter-42', 2, 'Abby'],
          ['ANOTHER', 2, null],
        ],
      },
      new Map([
        ['CANVAS-A', { code: 'CANVAS', name: '帆布画3045画芯' }],
        ['CANVAS-B', { code: 'CANVAS', name: '帆布画3045画芯' }],
      ]),
    )
    expect(result).toMatchObject({
      total: 20,
      missingUnits: 1,
      excludedUnits: 2,
      products: [
        {
          name: '帆布画3045画芯',
          units: 17,
          owners: [
            { name: 'Jack', units: 12 },
            { name: 'Nick', units: 5 },
          ],
        },
        { units: 2, owners: [{ name: '未分配', units: 2 }] },
      ],
    })
  })

  it('skips a different seller', () => {
    expect(
      buildU2FullStoreRanking(
        { seller: 'U4', window, haul: { units: 1 }, allSkuUnits: [['A', 1]] },
        new Map(),
      ),
    ).toBeNull()
  })
})
