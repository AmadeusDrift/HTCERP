import type { AutomaticStockTargets } from './stock-targets'

export async function deltaScanId(
  generation: string,
  lane: string,
  rows: unknown[],
  targets: ReadonlySet<string> | undefined,
  stockTargets: AutomaticStockTargets,
) {
  const bands = stockTargets.rolling
    ? [true, ...[...stockTargets.bySku.entries()].sort(([a], [b]) => a.localeCompare(b))]
    : [...stockTargets.bySku.keys()].sort()
  const input = JSON.stringify([generation, lane, rows, Array.from(targets ?? []).sort(), bands])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return (
    'inventory-delta-' +
    Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
  )
}
