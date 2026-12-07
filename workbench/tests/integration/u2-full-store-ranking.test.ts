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

  it('merges ERP-fallback aliases by name and disambiguates an ERP fallback from an explicit product of the same name', () => {
    const result = buildU2FullStoreRanking(
      {
        seller: u2SalesSeller,
        window,
        haul: { units: 17 },
        allSkuUnits: [
          ['HUC.SLNKFBH-1624-JIT-00055-B', 2, '家宇'],
          ['HUC.SLNKH-1624-JIT-00421-A', 5, '家宇'],
          ['MAGNET-EXPLICIT', 6, 'vita'],
          ['HUVT.YKL-BXT-001', 4, 'vita'],
        ],
      },
      new Map([
        [
          'HUC.SLNKFBH-1624-JIT-00055-B',
          { code: 'ERP:HUC.SLNKFBH-1624:三联内框帆布画1624', name: '三联内框帆布画1624' },
        ],
        [
          'HUC.SLNKH-1624-JIT-00421-A',
          { code: 'ERP:HUC.SLNKH-1624:三联内框帆布画1624', name: '三联内框帆布画1624' },
        ],
        ['MAGNET-EXPLICIT', { code: 'IRREGULAR-ACRYLIC-MAGNET', name: '异形亚克力冰箱贴' }],
        ['HUVT.YKL-BXT-001', { code: 'ERP:异形亚克力冰箱贴', name: '异形亚克力冰箱贴' }],
      ]),
    )
    expect(result?.products).toMatchObject([
      { name: '三联内框帆布画1624', units: 7 },
      { name: '异形亚克力冰箱贴（IRREGULAR-ACRYLIC-MAGNET）', units: 6 },
      { name: '异形亚克力冰箱贴（ERP）', units: 4 },
    ])
  })
})
