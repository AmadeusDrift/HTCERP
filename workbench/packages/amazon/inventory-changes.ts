import { z } from 'zod'

export function inventoryChangeQuery(from: number, nextToken?: string) {
  const market = 'ATVPDKIKX0DER'
  return new URLSearchParams({
    granularityType: 'Marketplace',
    granularityId: market,
    marketplaceIds: market,
    details: 'true',
    startDateTime: new Date(from).toISOString(),
    ...(nextToken && { nextToken }),
  })
}
export function parseInventoryChanges(raw: unknown) {
  const value = z
    .object({
      payload: z.object({ inventorySummaries: z.array(z.record(z.string(), z.unknown())) }),
      pagination: z.object({ nextToken: z.string().optional() }).optional(),
    })
    .parse(raw)
  return { rows: value.payload.inventorySummaries, nextToken: value.pagination?.nextToken ?? null }
}
