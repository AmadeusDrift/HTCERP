import type { WorkflowStep } from 'cloudflare:workers'
import { gunzipSync } from 'node:zlib'
import { beforeEach, expect, it, vi } from 'vitest'
import type { OpsBindings } from '../../packages/operations/model'
import {
  archivedHaulWindowUnits,
  haulHistoryArchiveWorkflow,
} from '../../packages/store-sales/history-archive'

const { orders, connection } = vi.hoisted(() => ({
  orders: vi.fn(),
  connection: { identity: { seller: 'seller', revision: 'revision' }, credentials: {} },
}))
vi.mock('../../packages/amazon/adapter', () => ({
  AmazonUS: class {
    performanceOrders = orders
  },
}))
vi.mock('../../packages/inventory-sync/source', () => ({
  sourceConnection: async () => connection,
}))

const id = 'haul-history-archive-2025-12-03-to-2025-12-05-stest'
const prefix = 'haul-sales-history/v1/seller/2025-12-03'
const order = (sku: string, orderId: string, programs = ['AMAZON_HAUL']) => ({
  orderId,
  programs,
  createdTime: '2025-12-03T09:00:00.000Z',
  lastUpdatedTime: '2025-12-03T10:00:00.000Z',
  salesChannel: { marketplaceId: 'ATVPDKIKX0DER' },
  buyer: { name: 'private' },
  orderItems: [{ orderItemId: 'item', quantityOrdered: 2, product: { sellerSku: sku } }],
})

function fixture() {
  const saved = new Map<string, string | ArrayBuffer>()
  const put = vi.fn(async (key: string, value: string | ArrayBuffer, options?: R2PutOptions) => {
    if (options?.onlyIf && saved.has(key)) return null
    saved.set(key, value)
    return {}
  })
  const create = vi.fn(async () => ({}))
  const env = {
    DB: {},
    ARCHIVE: {
      put,
      head: async (key: string) => (saved.has(key) ? {} : null),
      get: async (key: string) =>
        saved.has(key) ? { json: async () => JSON.parse(saved.get(key) as string) } : null,
    },
    RUNNER: { create },
  } as unknown as OpsBindings
  const sleep = vi.fn(async () => {})
  const step = {
    do: async (_name: string, ...args: unknown[]) => (args.at(-1) as () => unknown)(),
    sleep,
  } as unknown as WorkflowStep
  return { env, step, saved, create, sleep }
}

beforeEach(() => orders.mockReset())

it('archives Haul-only history without private fields and chains only after a complete day', async () => {
  const one = order('regular', 'one')
  orders
    .mockResolvedValueOnce({
      orders: [one, order('unrelated', 'nonhaul', [])],
      pagination: { nextToken: 'next' },
    })
    .mockResolvedValueOnce({ orders: [one, order('jit', 'two')] })
  const { env, step, saved, create, sleep } = fixture()
  await expect(haulHistoryArchiveWorkflow(env, step, id)).resolves.toMatchObject({
    alreadyArchived: false,
  })
  const manifest = JSON.parse(saved.get(prefix + '/manifest.json') as string)
  expect(manifest).toMatchObject({
    rows: 2,
    units: 4,
    excludedOrders: 1,
    missingSku: 0,
    program: 'AMAZON_HAUL',
  })
  expect(manifest.windows).toHaveLength(7)
  expect(manifest.windows[0]).toEqual({ to: '2025-12-03T12:00:00.000Z', units: 4 })
  await expect(
    archivedHaulWindowUnits(
      env.ARCHIVE,
      'seller',
      '2025-12-03T08:00:00.000Z',
      '2025-12-03T12:00:00.000Z',
    ),
  ).resolves.toBe(4)
  await expect(
    archivedHaulWindowUnits(
      env.ARCHIVE,
      'seller',
      '2025-12-03T08:00:00.000Z',
      '2025-12-03T12:01:00.000Z',
    ),
  ).resolves.toBeNull()
  expect(manifest.pages).toHaveLength(2)
  expect(gunzipSync(Buffer.from(saved.get(manifest.pages[0]) as ArrayBuffer)).toString()).not.toMatch(
    /buyer|private|rawJson/,
  )
  expect(sleep).toHaveBeenCalledWith('space-history-pages-1', '30 seconds')
  expect(create).toHaveBeenCalledWith({
    id: 'haul-history-archive-2025-12-04-to-2025-12-05-stest',
    params: { runId: 'haul-history-archive-2025-12-04-to-2025-12-05-stest' },
  })
  await expect(haulHistoryArchiveWorkflow(env, step, id)).resolves.toMatchObject({
    alreadyArchived: true,
  })
  expect(orders).toHaveBeenCalledTimes(2)
})

it('keeps partial pages out of the manifest when a cursor repeats', async () => {
  orders.mockResolvedValue({ orders: [order('regular', 'one')], pagination: { nextToken: 'repeated' } })
  const { env, step, saved, create } = fixture()
  await expect(haulHistoryArchiveWorkflow(env, step, id)).rejects.toThrow('repeated Haul history cursor')
  expect(saved.has(prefix + '/manifest.json')).toBe(false)
  await expect(
    archivedHaulWindowUnits(
      env.ARCHIVE,
      'seller',
      '2025-12-03T08:00:00.000Z',
      '2025-12-03T12:00:00.000Z',
    ),
  ).resolves.toBeNull()
  expect(create).not.toHaveBeenCalled()
})
