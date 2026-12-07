import type { QueryClient } from '@tanstack/react-query'

export type InvalidateTarget =
  | string
  | { exact: string }
  | { prefix: string }
  | { predicate: (queryKey: readonly unknown[]) => boolean }

function stripQueryAndHash(path: string): string {
  const clean = path.split(/[?#]/, 1)[0] ?? ''
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean
}

function firstSegment(path: string): string | null {
  const clean = stripQueryAndHash(path)
  const match = /^\/[^/]+/.exec(clean)
  return match ? match[0] : null
}

/**
 * Resolve the minimal set of TanStack Query keys/prefixes that a write mutation
 * should invalidate. Never returns an unbounded wildcard and never invalidates `/session`.
 */
export function resolveInvalidationTargets(mutationPath: string): InvalidateTarget[] {
  const clean = stripQueryAndHash(mutationPath)
  if (!clean) return []

  // Read-only probe/preview POST endpoints do not mutate persisted list state.
  if (
    clean === '/title-audit/preview' ||
    clean === '/connections/amazon/listing-fields' ||
    clean === '/connections/amazon/order-fields' ||
    clean === '/weekly-feedback/wecom-test' ||
    clean === '/group-notifications/daily-sales/preview'
  ) {
    return []
  }

  // Product candidate / Amazon review endpoints
  const productMatch = /^\/products\/([^/]+)\/(candidate|amazon(?:\/.*)?)$/.exec(clean)
  if (productMatch) {
    const productPath = `/products/${productMatch[1]}`
    if (productMatch[2] === 'candidate') {
      return [
        { exact: productPath },
        { prefix: '/products?' },
        { prefix: '/candidates' },
        { prefix: '/potential' },
        { prefix: '/daily' },
      ]
    }
    return [{ exact: productPath }, { exact: `${productPath}/amazon` }, { prefix: '/products?' }]
  }

  // Background jobs & dispatch queue
  if (/^\/jobs\/[^/]+\/amazon-compare$/.test(clean)) {
    return [{ prefix: '/jobs' }, { prefix: '/products' }, { prefix: '/daily' }]
  }
  if (clean === '/jobs' || clean.startsWith('/jobs/')) {
    return [{ prefix: '/jobs' }, { prefix: '/dispatch' }]
  }
  if (clean.startsWith('/dispatch/')) {
    return [{ prefix: '/dispatch' }, { prefix: '/jobs' }]
  }

  // Admin reports
  if (clean === '/admin-reports' || clean.startsWith('/admin-reports/')) {
    return [{ prefix: '/admin-reports' }]
  }

  // Strategy & catalog meta
  if (clean === '/strategy' || clean.startsWith('/strategy/')) {
    return [{ exact: '/strategy' }, { prefix: '/catalog/meta' }, { prefix: '/potential' }]
  }

  // Connections
  if (clean.startsWith('/connections/amazon/prices')) {
    return [{ prefix: '/connections/amazon/prices' }]
  }
  if (clean.startsWith('/connections/remote-amazon')) {
    return [{ prefix: '/connections/remote-amazon' }, { prefix: '/operations-exports/u4' }]
  }
  if (clean.startsWith('/connections/captainbi')) {
    return [{ prefix: '/connections/captainbi' }, { prefix: '/connections' }]
  }
  if (clean === '/connections' || clean.startsWith('/connections/')) {
    return [{ prefix: '/connections' }, { prefix: '/store-sales' }, { prefix: '/inventory-sync' }]
  }

  // Weekly feedback
  if (clean === '/weekly-feedback' || clean.startsWith('/weekly-feedback/')) {
    return [{ prefix: '/weekly-feedback' }]
  }

  // Group notifications (shared with TK sales push selector)
  if (clean === '/group-notifications' || clean.startsWith('/group-notifications/')) {
    return [{ prefix: '/group-notifications' }, { prefix: '/tk-sales/push' }]
  }

  // Inventory sync
  if (clean.startsWith('/inventory-sync/automatic')) {
    return [{ prefix: '/inventory-sync/automatic' }, { exact: '/inventory-sync' }]
  }
  if (clean.startsWith('/inventory-sync/live')) {
    return [{ prefix: '/inventory-sync/live' }, { exact: '/inventory-sync' }]
  }
  if (clean.startsWith('/inventory-sync/replenishment')) {
    return [{ prefix: '/inventory-sync/replenishment' }]
  }
  if (clean === '/inventory-sync' || clean.startsWith('/inventory-sync/')) {
    return [{ prefix: '/inventory-sync' }]
  }

  // Partner admin
  if (clean === '/partner-admin' || clean.startsWith('/partner-admin/')) {
    return [{ prefix: '/partner-admin' }]
  }

  // Operations exports
  if (clean === '/operations-exports' || clean.startsWith('/operations-exports/')) {
    return [{ prefix: '/operations-exports' }]
  }

  // Product data & order sorting
  if (clean === '/order-sorting/product-data/owner-accounts') {
    return [
      { exact: '/order-sorting/product-data/owner-accounts' },
      { exact: '/order-sorting/product-data/team-owners' },
      { exact: '/order-sorting/product-data/sales-attributions' },
    ]
  }
  if (clean.startsWith('/order-sorting/')) {
    return [{ prefix: '/order-sorting' }]
  }

  // Store sales & performance
  if (clean === '/store-sales/owner') {
    return [
      { prefix: '/store-sales' },
      { prefix: '/performance' },
      { exact: '/order-sorting/product-data/sales-attributions' },
    ]
  }
  if (clean === '/store-sales' || clean.startsWith('/store-sales/')) {
    return [{ prefix: '/store-sales' }, { prefix: '/performance' }]
  }
  if (clean === '/performance' || clean.startsWith('/performance/')) {
    return [{ prefix: '/performance' }, { prefix: '/store-sales' }]
  }

  // Reviews
  if (clean === '/reviews' || clean.startsWith('/reviews/')) {
    return [{ prefix: '/reviews' }]
  }

  // Title audit
  if (clean === '/title-audit/terms' || clean.startsWith('/title-audit/terms/')) {
    return [{ prefix: '/title-audit/terms' }]
  }
  if (clean === '/title-audit' || clean.startsWith('/title-audit/')) {
    return [{ prefix: '/title-audit' }]
  }

  // TK sales
  if (clean.startsWith('/tk-sales/push')) {
    return [{ prefix: '/tk-sales/push' }, { prefix: '/tk-sales/ledger' }]
  }
  if (clean === '/tk-sales' || clean.startsWith('/tk-sales/')) {
    return [{ prefix: '/tk-sales' }]
  }

  // Safe scoped fallback: only the top-level API domain, never global wildcard or `/session`.
  const segment = firstSegment(clean)
  if (!segment || segment === '/session') return []
  return [{ prefix: segment }]
}

function queryKeyMatchesPrefix(key: string, prefix: string): boolean {
  if (key === prefix) return true
  if (prefix.endsWith('/') || prefix.endsWith('?')) return key.startsWith(prefix)
  if (!key.startsWith(prefix)) return false
  const next = key.charAt(prefix.length)
  return next === '/' || next === '?' || next === '#'
}

export function matchesInvalidationTarget(
  queryKey: readonly unknown[],
  target: InvalidateTarget,
): boolean {
  if (typeof target === 'string') {
    const first = queryKey[0]
    return typeof first === 'string' && queryKeyMatchesPrefix(first, target)
  }
  if ('exact' in target) {
    return queryKey[0] === target.exact
  }
  if ('prefix' in target) {
    const first = queryKey[0]
    return typeof first === 'string' && queryKeyMatchesPrefix(first, target.prefix)
  }
  return target.predicate(queryKey)
}

export async function invalidateTargets(
  cache: QueryClient,
  targets: readonly InvalidateTarget[],
): Promise<void> {
  if (!targets.length) return
  await cache.invalidateQueries({
    predicate: ({ queryKey }) => targets.some((target) => matchesInvalidationTarget(queryKey, target)),
  })
}
