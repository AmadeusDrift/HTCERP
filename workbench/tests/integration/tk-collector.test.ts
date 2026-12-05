import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
// @ts-expect-error The browser extension runs this native JavaScript module without a build step.
import { collectShop, readOrders, restoreOrders } from '../../extensions/tk-orders/orders.mjs'

const heading = (id: string) =>
  `订单号: 1001234567890123\n第三方单号: ${id}\n店铺: tiktok/Hufa Home\n收货人: 隐私字段`
const order = (id: string) => [
  heading(id),
  `铝板画横版20*30CM\nsku: 1732761526089256995 材质：铝 规格：12×08inch(30×20cm)\n序号: 1 单价：￥9 数量：1\n铝板画10*40CM\nsku: 1732761526089256996 规格：4x16inch(10x40cm)\n数量：2 已取消：2\n(共 3 件)\n已取消\n创建时间：2026-12-04 12:00:00`,
]

it('fills only the verified order login form and stops when a challenge is shown', () => {
  class LoginInput {
    constructor(
      public id: string,
      public placeholder: string,
    ) {}
    current = ''
    set value(value: string) {
      this.current = value
    }
    getClientRects() {
      return [1]
    }
    dispatchEvent() {}
  }
  type Reply = { error?: string; result?: unknown }
  const inputs = [
    new LoginInput('merchant_name', '商户号'),
    new LoginInput('username', '手机号/用户名'),
    new LoginInput('password', '密码'),
  ]
  const button = { id: 'loginButton', click: vi.fn(), getClientRects: () => [1] }
  const listener =
    vi.fn<(work: (message: unknown, sender: unknown, reply: (reply: Reply) => void) => void) => void>()
  const location = new URL('http://htccustom.com/user/login?redirect=%2Fadmin%2Forders')
  runInNewContext(
    readFileSync(new URL('../../extensions/tk-orders/source.js', import.meta.url), 'utf8'),
    {
      location,
      URLSearchParams,
      self: null,
      top: null,
      Event,
      HTMLInputElement: LoginInput,
      document: {
        getElementById: (id: string) => [...inputs, button].find((field) => field.id === id),
        querySelectorAll: () => inputs,
      },
      chrome: { runtime: { id: 'test-extension', onMessage: { addListener: listener } } },
    },
  )
  const submit = () => {
    const reply = vi.fn<(reply: Reply) => void>()
    listener.mock.calls[0][0](
      {
        channel: 'tk-order-source',
        action: 'submit',
        credentials: {
          merchant: 'mock-merchant',
          username: 'mock-user',
          password: 'mock-password',
        },
      },
      { id: 'test-extension' },
      reply,
    )
    return reply.mock.calls[0][0]
  }
  expect(submit().error).toBeUndefined()
  expect(inputs.map((input) => input.current)).toEqual(['mock-merchant', 'mock-user', 'mock-password'])
  expect(button.click).toHaveBeenCalledOnce()
  location.search = '?redirect=%2Fadmin%2Foverview'
  expect(submit().error).toBe('login-page-mismatch')
  location.search = '?redirect=%2Fadmin%2Forders'
  inputs.push(new LoginInput('challenge', '验证码'))
  expect(submit().error).toBe('login-page-mismatch')
  expect(button.click).toHaveBeenCalledOnce()
})

it('captures shop, order, and every item including cancelled lines, without customer data', () => {
  const rows = readOrders(order('577730792925467621'), 'Hufa Home')
  expect(rows).toEqual([
    {
      id: '577730792925467621',
      day: '2026-12-04',
      items: [
        {
          sku: '1732761526089256995',
          name: '铝板画横版20*30CM',
          specification: '12×08inch(30×20cm)',
          quantity: 1,
        },
        {
          sku: '1732761526089256996',
          name: '铝板画10*40CM',
          specification: '4x16inch(10x40cm)',
          quantity: 2,
        },
      ],
    },
  ])
  expect(() => readOrders(order('577730792925467621'), 'Xizu Home')).toThrow('shop')
  expect(() => readOrders([heading('577730792925467621'), '创建时间：2026-12-04'], 'Hufa Home')).toThrow(
    'detail',
  )
})

it('reuses a session or submits once and explicitly opens orders if redirected elsewhere', async () => {
  const login = vi.fn()
  const open = vi.fn()
  await restoreOrders({
    open,
    state: vi
      .fn()
      .mockResolvedValueOnce('login')
      .mockResolvedValueOnce('signed-in')
      .mockResolvedValueOnce('orders'),
    login,
  })
  expect(login).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledTimes(2)
  login.mockClear()
  await restoreOrders({ open, state: async () => 'orders', login })
  expect(login).not.toHaveBeenCalled()
})

it('waits for new orders after the page number changes and refuses an incomplete shop', async () => {
  const first = '577730792925467621',
    second = '577730792925467622'
  const snapshot = vi
    .fn()
    .mockResolvedValueOnce({ page: 1, total: 2, next: true, rows: order(first) })
    .mockResolvedValueOnce({ page: 2, total: 2, next: false, rows: order(first) })
    .mockResolvedValueOnce({ page: 2, total: 2, next: false, rows: order(second) })
  const select = vi.fn(),
    next = vi.fn(),
    pause = vi.fn()
  const entries = await collectShop('Hufa Home', { select, snapshot, next, pause })
  expect(entries.map((entry: { id: string }) => entry.id)).toEqual([first, second])
  expect(next).toHaveBeenCalledTimes(1)
  expect(pause).toHaveBeenCalled()
  await expect(
    collectShop('Hufa Home', {
      select,
      snapshot: async () => ({ page: 1, total: 2, next: false, rows: order(first) }),
      next,
      pause,
    }),
  ).rejects.toThrow('incomplete')
})
