import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import {
  invalidateTargets,
  matchesInvalidationTarget,
  resolveInvalidationTargets,
} from '../../apps/web/src/query-invalidation'

describe('query invalidation scoping', () => {
  it('returns empty targets for read-only preview/probe POST endpoints', () => {
    expect(resolveInvalidationTargets('/title-audit/preview')).toEqual([])
    expect(resolveInvalidationTargets('/connections/amazon/listing-fields')).toEqual([])
    expect(resolveInvalidationTargets('/connections/amazon/order-fields')).toEqual([])
    expect(resolveInvalidationTargets('/weekly-feedback/wecom-test')).toEqual([])
    expect(resolveInvalidationTargets('/group-notifications/daily-sales/preview')).toEqual([])
  })

  it('never invalidates /session or unrelated business domains', () => {
    const sampleMutations = [
      '/products/abc-1/candidate',
      '/products/abc-1/amazon/search',
      '/tk-sales/ledger/entry',
      '/title-audit/terms',
      '/order-sorting/product-data/owner-accounts',
      '/store-sales/owner',
      '/inventory-sync/replenishment/sales-rules',
      '/weekly-feedback/assign?shop=U4',
      '/admin-reports',
      '/jobs',
      '/unknown-domain/action',
    ]

    for (const path of sampleMutations) {
      const targets = resolveInvalidationTargets(path)
      expect(
        targets.some((t) => matchesInvalidationTarget(['/session'], t)),
        `mutation ${path} must not invalidate /session`,
      ).toBe(false)
    }

    const tkTargets = resolveInvalidationTargets('/tk-sales/ledger/entry')
    expect(tkTargets.some((t) => matchesInvalidationTarget(['/tk-sales/ledger?days=14'], t))).toBe(true)
    expect(tkTargets.some((t) => matchesInvalidationTarget(['/order-sorting/state'], t))).toBe(false)
    expect(tkTargets.some((t) => matchesInvalidationTarget(['/performance/workbench'], t))).toBe(false)
  })

  it('enforces clean path segment boundaries on prefix matching', () => {
    expect(matchesInvalidationTarget(['/products'], { prefix: '/products' })).toBe(true)
    expect(matchesInvalidationTarget(['/products?page=2'], { prefix: '/products' })).toBe(true)
    expect(matchesInvalidationTarget(['/products/123'], { prefix: '/products' })).toBe(true)
    expect(matchesInvalidationTarget(['/products-archive'], { prefix: '/products' })).toBe(false)
    expect(matchesInvalidationTarget(['/products/123'], { exact: '/products/123' })).toBe(true)
    expect(matchesInvalidationTarget(['/products/123/amazon'], { exact: '/products/123' })).toBe(false)
  })

  it('invalidates only matching queries in TanStack QueryClient', async () => {
    const client = new QueryClient()
    client.setQueryData(['/session'], { id: 'u1', role: 'admin' })
    client.setQueryData(['/order-sorting/state'], { config: { revision: 1, rows: [] }, runs: [] })
    client.setQueryData(['/products/p1'], { id: 'p1', stage: null })
    client.setQueryData(['/products?page=1'], { items: [{ id: 'p1' }] })
    client.setQueryData(['/candidates?page=1'], { items: [] })
    client.setQueryData(['/tk-sales/ledger?days=14'], { rows: [] })

    const targets = resolveInvalidationTargets('/products/p1/candidate')
    await invalidateTargets(client, targets)

    expect(client.getQueryState(['/products/p1'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['/products?page=1'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['/candidates?page=1'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['/session'])?.isInvalidated).toBe(false)
    expect(client.getQueryState(['/order-sorting/state'])?.isInvalidated).toBe(false)
    expect(client.getQueryState(['/tk-sales/ledger?days=14'])?.isInvalidated).toBe(false)
  })
})
