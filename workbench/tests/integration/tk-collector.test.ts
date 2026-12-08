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

it('handles duplicate third-party order IDs and non-sku brass items without failing collection', async () => {
  const dupId = '577730792925468888'
  const rows = [
    `订单号: 2001\n第三方单号: ${dupId}\n店铺: tiktok/Xizu Home`,
    `复古黄铜摆件\n数量：1\n(共 1 件)\n创建时间：2026-12-05 09:00:00`,
    `订单号: 2002\n第三方单号: ${dupId}\n店铺: tiktok/Xizu Home`,
    `铝板画20*30CM\nsku: ABC-1 规格：20x30cm\n数量：2\n(共 2 件)\n创建时间：2026-12-05 09:00:00`,
  ]
  const entries = await collectShop('Xizu Home', {
    select: vi.fn(),
    snapshot: async () => ({ page: 1, total: 2, next: false, rows }),
    next: vi.fn(),
    pause: vi.fn(),
  })
  expect(entries).toHaveLength(1)
  expect(entries[0].items).toHaveLength(2)
  expect(entries[0].items[0]).toMatchObject({ name: '复古黄铜摆件', quantity: 1 })
  expect(entries[0].items[1]).toMatchObject({ sku: 'ABC-1', quantity: 2 })
})

it('fills login form via placeholder/type fallback and accepts auto-scheduled collector.html?auto=1 sender', () => {
  class FallbackInput {
    constructor(
      public placeholder: string,
      public type = 'text',
    ) {}
    id = ''
    name = ''
    disabled = false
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
    new FallbackInput('请输入商户号', 'text'),
    new FallbackInput('请输入手机号/用户名', 'text'),
    new FallbackInput('请输入密码', 'password'),
  ]
  const submitBtn = {
    type: 'submit',
    textContent: '登录',
    disabled: false,
    click: vi.fn(),
    getClientRects: () => [1],
  }
  const listener =
    vi.fn<(work: (message: unknown, sender: unknown, reply: (reply: Reply) => void) => void) => void>()
  const location = new URL('http://htccustom.com/user/login')
  runInNewContext(
    readFileSync(new URL('../../extensions/tk-orders/source.js', import.meta.url), 'utf8'),
    {
      location,
      URLSearchParams,
      self: null,
      top: null,
      Event,
      HTMLInputElement: FallbackInput,
      document: {
        getElementById: () => null,
        querySelectorAll: (selector: string) => (selector.includes('button') ? [submitBtn] : inputs),
      },
      chrome: {
        runtime: {
          id: 'test-extension',
          getURL: (file: string) => `chrome-extension://test-extension/${file}`,
          onMessage: { addListener: listener },
        },
      },
    },
  )
  const reply = vi.fn<(reply: Reply) => void>()
  listener.mock.calls[0][0](
    {
      channel: 'tk-order-source',
      action: 'submit',
      credentials: { merchant: 'M01', username: 'user1', password: 'secret' },
    },
    { id: 'test-extension', url: 'chrome-extension://test-extension/collector.html?auto=1' },
    reply,
  )
  expect(reply.mock.calls[0][0].error).toBeUndefined()
  expect(inputs.map((i) => i.current)).toEqual(['M01', 'user1', 'secret'])
  expect(submitBtn.click).toHaveBeenCalledOnce()
})

it('persists credentials even when storage.local.setAccessLevel throws or is unavailable', async () => {
  const store: Record<string, unknown> = {}
  const prevChrome = (globalThis as Record<string, unknown>).chrome
  ;(globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, store[k]])),
        set: async (patch: Record<string, unknown>) => {
          Object.assign(store, patch)
        },
        setAccessLevel: () => Promise.reject(new Error('Context cannot call setAccessLevel')),
      },
    },
    runtime: {
      sendNativeMessage: () => {
        throw new Error('native messaging unavailable')
      },
    },
  }
  try {
    // @ts-expect-error Native extension ES module has no TypeScript declarations.
    const { loadCredentials, saveCredentials } = await import('../../extensions/tk-orders/collector.mjs')
    expect(await loadCredentials()).toBeNull()
    await saveCredentials({ merchant: ' M01 ', username: ' user1 ', password: 'secret' })
    expect(await loadCredentials()).toEqual({
      merchant: 'M01',
      username: 'user1',
      password: 'secret',
      source: 'extension',
    })
  } finally {
    ;(globalThis as Record<string, unknown>).chrome = prevChrome
  }
})

it('skips 成品ID metadata lines above sku so real product names are captured for classification', async () => {
  const rows = [
    `订单号: 3001\n第三方单号: 577739326198419555\n店铺: tiktok/Xizu Home`,
    `铝板画竖版20*30CM(无锈迹)(LV工厂)\n成品ID: 9f6fm6tdd4f6\nsku: 1732625404077117856 规格：08×12inch(20×30cm)\n序号: 1 单价：￥9 数量：1\n铝板画10*40CM(LV工厂)\n成品ID: 9y41srpzzvf0\nsku: 1732790425832493472 规格：4x16inch(10x40cm)\n序号: 2 单价：￥9 数量：2\n(共 3 件)\n创建时间：2026-12-06 12:00:00`,
  ]
  const parsed = readOrders(rows, 'Xizu Home')
  expect(parsed).toEqual([
    {
      id: '577739326198419555',
      day: '2026-12-06',
      items: [
        {
          sku: '1732625404077117856',
          name: '铝板画竖版20*30CM(无锈迹)(LV工厂)',
          specification: '08×12inch(20×30cm)',
          quantity: 1,
        },
        {
          sku: '1732790425832493472',
          name: '铝板画10*40CM(LV工厂)',
          specification: '4x16inch(10x40cm)',
          quantity: 2,
        },
      ],
    },
  ])
  const { classifyTkItem } = await import('../../packages/tk-orders/ledger')
  expect(classifyTkItem(parsed[0].items[0])).toBe('tin')
  expect(
    classifyTkItem({
      sku: '1732',
      name: '1pc Funny Cast Iron Kitchen Sign - Vintage Wall Decor',
      specification: '8inx12in',
    }),
  ).toBe('tin')
  expect(
    classifyTkItem({
      sku: '1733',
      name: 'Desktop Figurine',
      specification: 'TK4CP-HTBJ-YX024',
    }),
  ).toBe('brass')
})

it('supports paced login submission with setTimeout and re-verifies inputs before clicking', async () => {
  class PacedInput {
    constructor(
      public id: string,
      public placeholder: string,
      public type = 'text',
    ) {}
    current = ''
    disabled = false
    get value() {
      return this.current
    }
    set value(v: string) {
      this.current = v
    }
    focus() {}
    getClientRects() {
      return [1]
    }
    dispatchEvent() {}
  }
  type Reply = { error?: string; result?: unknown }
  const inputs = [
    new PacedInput('merchant_name', '商户号'),
    new PacedInput('username', '手机号/用户名'),
    new PacedInput('password', '密码', 'password'),
  ]
  const button = { id: 'loginButton', disabled: false, click: vi.fn(), getClientRects: () => [1] }
  const listener =
    vi.fn<
      (work: (message: unknown, sender: unknown, reply: (reply: Reply) => void) => unknown) => void
    >()
  const location = new URL('http://htccustom.com/user/login?redirect=%2Fadmin%2Forders')
  runInNewContext(
    readFileSync(new URL('../../extensions/tk-orders/source.js', import.meta.url), 'utf8'),
    {
      location,
      URLSearchParams,
      self: null,
      top: null,
      Event,
      setTimeout: (fn: () => void) => {
        fn()
        return 0
      },
      HTMLInputElement: PacedInput,
      document: {
        getElementById: (id: string) => [...inputs, button].find((field) => field.id === id),
        querySelectorAll: () => inputs,
      },
      chrome: {
        runtime: {
          id: 'test-extension',
          getURL: (file: string) => `chrome-extension://test-extension/${file}`,
          onMessage: { addListener: listener },
        },
      },
    },
  )
  const replyPromise = new Promise<Reply>((resolve) => {
    const keptOpen = listener.mock.calls[0][0](
      {
        channel: 'tk-order-source',
        action: 'submit',
        paced: true,
        credentials: { merchant: 'M-01', username: 'u-01', password: 'p-01' },
      },
      { id: 'test-extension', url: 'chrome-extension://test-extension/collector.html' },
      resolve,
    )
    expect(keptOpen).toBe(true)
  })
  const result = await replyPromise
  expect(result.error).toBeUndefined()
  expect(inputs.map((i) => i.current)).toEqual(['M-01', 'u-01', 'p-01'])
  expect(button.click).toHaveBeenCalledOnce()
})

it('waits for spinners before clicking tiktok/shop, supports deselect, and reports safe shop diagnostics', () => {
  type Reply = { error?: string; result?: unknown }
  class FilterSpan {
    className = 'item__style-wojNcK'
    clicks = 0
    constructor(
      public textContent: string,
      private onClick: (span: FilterSpan) => void,
    ) {}
    getClientRects() {
      return [1]
    }
    getAttribute() {
      return null
    }
    click() {
      this.clicks++
      this.onClick(this)
    }
  }
  let spinning = true
  const setChecked = (span: FilterSpan, active: boolean) => {
    span.className = active ? 'item__style-wojNcK checked__style-2z0pLI' : 'item__style-wojNcK'
  }
  const toggle = (span: FilterSpan) => {
    const active = !span.className.includes('checked__')
    setChecked(span, active)
    spinning = true
  }
  const tiktok = new FilterSpan('tiktok', toggle)
  const xizu = new FilterSpan('Xizu Home', toggle)
  const zhiwe = new FilterSpan('Zhiwe HOME', toggle)
  const hufa = new FilterSpan('Hufa Home', toggle)
  const spans = [tiktok, xizu, zhiwe, hufa]
  const tableRows = [
    { innerText: '订单详情' },
    { innerText: heading('577730792925467621') },
    { innerText: '商品明细' },
  ]
  const listener =
    vi.fn<(work: (message: unknown, sender: unknown, reply: (reply: Reply) => void) => void) => void>()
  const location = new URL('http://htccustom.com/admin/orders')
  runInNewContext(
    readFileSync(new URL('../../extensions/tk-orders/source.js', import.meta.url), 'utf8'),
    {
      location,
      URLSearchParams,
      self: null,
      top: null,
      Event,
      document: {
        body: { innerText: '总记录 : 719 条' },
        getElementById: () => null,
        querySelector: (selector: string) =>
          selector === '.ant-spin-spinning' ? (spinning ? {} : null) : null,
        querySelectorAll: (selector: string) => {
          if (selector === 'span') return spans
          if (selector === 'table tr') return tableRows
          return []
        },
      },
      chrome: {
        runtime: {
          id: 'test-extension',
          getURL: (file: string) => `chrome-extension://test-extension/${file}`,
          onMessage: { addListener: listener },
        },
      },
    },
  )
  const call = (action: string, extra: Record<string, unknown> = {}) => {
    const reply = vi.fn<(reply: Reply) => void>()
    listener.mock.calls[0][0](
      { channel: 'tk-order-source', action, ...extra },
      { id: 'test-extension', url: 'chrome-extension://test-extension/collector.html?auto=1' },
      reply,
    )
    return reply.mock.calls[0][0]
  }

  // Initial page load still spinning: must not click tiktok or shop yet
  expect(call('select', { shop: 'Xizu Home' })).toEqual({ result: false })
  expect(tiktok.clicks).toBe(0)
  expect(xizu.clicks).toBe(0)

  // Initial load settles -> clicks tiktok only, which triggers filtratePanel + orderList spinner
  spinning = false
  expect(call('select', { shop: 'Xizu Home' })).toEqual({ result: false })
  expect(tiktok.clicks).toBe(1)
  expect(xizu.clicks).toBe(0)

  // While tiktok request is still spinning, must NOT click Xizu Home (prevents out-of-order overwrite)
  expect(call('select', { shop: 'Xizu Home' })).toEqual({ result: false })
  expect(xizu.clicks).toBe(0)

  // tiktok request finishes -> clicks Xizu Home, which starts shop spinner
  spinning = false
  expect(call('select', { shop: 'Xizu Home' })).toEqual({ result: false })
  expect(xizu.clicks).toBe(1)

  // While Xizu Home request is still spinning, select must NOT claim completion
  expect(call('select', { shop: 'Xizu Home' })).toEqual({ result: false })

  // Xizu Home request finishes -> select completes
  spinning = false
  expect(call('select', { shop: 'Xizu Home' })).toEqual({ result: true })

  // Deselect waits for spinner, unchecks target shop, and waits for clear request to settle
  spinning = true
  expect(call('deselect', { shop: 'Xizu Home' })).toEqual({ result: false })
  expect(xizu.clicks).toBe(1)

  spinning = false
  expect(call('deselect', { shop: 'Xizu Home' })).toEqual({ result: false })
  expect(xizu.clicks).toBe(2)
  expect(call('deselect', { shop: 'Xizu Home' })).toEqual({ result: false })
  spinning = false
  expect(call('deselect', { shop: 'Xizu Home' })).toEqual({ result: true })

  // Diagnostics surface firstRowShop without customer PII
  const diag = call('diagnose').result as Record<string, unknown>
  expect(diag.firstRowShop).toBe('tiktok/Hufa Home')
  expect(JSON.stringify(diag)).not.toContain('隐私字段')
})

it('recovers via reselect when page 1 stays stuck on stale multi-shop rows', async () => {
  const mixedRows = [
    ...order('577730792925467621'), // Hufa Home row mixed into unfiltered 719 total
    `订单号: 1001234567890124\n第三方单号: 577730792925467699\n店铺: tiktok/Xizu Home`,
    `铝板画横版20*30CM\nsku: 1732761526089256995 规格：12×08inch(30×20cm)\n数量：1\n(共 1 件)\n创建时间：2026-12-07 12:00:00`,
  ]
  const filteredRows = [
    `订单号: 1001234567890124\n第三方单号: 577730792925467699\n店铺: tiktok/Xizu Home`,
    `铝板画横版20*30CM\nsku: 1732761526089256995 规格：12×08inch(30×20cm)\n数量：1\n(共 1 件)\n创建时间：2026-12-07 12:00:00`,
  ]
  let recovered = false
  const reselect = vi.fn(async () => {
    recovered = true
  })
  const entries = await collectShop('Xizu Home', {
    select: vi.fn(),
    reselect,
    snapshot: async () =>
      recovered
        ? { page: 1, total: 1, next: false, rows: filteredRows }
        : { page: 1, total: 719, next: true, rows: mixedRows },
    next: vi.fn(),
    pause: vi.fn(),
  })
  expect(reselect).toHaveBeenCalledWith('Xizu Home')
  expect(entries).toHaveLength(1)
  expect(entries[0].id).toBe('577730792925467699')
})

it('uses a 5-minute scheduled retry cooldown for transient capture failures while keeping 15-minute auth backoff', async () => {
  const store: Record<string, unknown> = {
    token: 'a'.repeat(64),
    schedule: '00:00',
    scheduleEnabled: true,
    status: {},
  }
  const prevChrome = (globalThis as Record<string, unknown>).chrome
  ;(globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, store[k]])),
      },
    },
  }
  try {
    // @ts-expect-error Native extension ES module has no TypeScript declarations.
    const { shouldRunScheduled } = await import('../../extensions/tk-orders/collector.mjs')
    const now = Date.now()

    // 6 minutes after transient page-unavailable -> eligible to retry before the 17:15 alert window
    store.status = { state: 'failed', code: 'page-unavailable', attemptedAt: now - 360_000 }
    expect(await shouldRunScheduled()).toBe(true)

    // 2 minutes after transient page-unavailable -> still inside 5-minute cooldown
    store.status = { state: 'failed', code: 'page-unavailable', attemptedAt: now - 120_000 }
    expect(await shouldRunScheduled()).toBe(false)

    // 6 minutes after login-required -> still inside 15-minute auth backoff
    store.status = { state: 'failed', code: 'login-required', attemptedAt: now - 360_000 }
    expect(await shouldRunScheduled()).toBe(false)
  } finally {
    ;(globalThis as Record<string, unknown>).chrome = prevChrome
  }
})

it('retries a shop once in a fresh tab on transient page-unavailable inside synchronize', async () => {
  vi.useFakeTimers()
  const store: Record<string, unknown> = {
    token: 'b'.repeat(64),
    schedule: '00:00',
    scheduleEnabled: true,
    status: {},
  }
  let nextTabId = 1
  const createdTabs: number[] = []
  let xizuOpens = 0
  const shopRow = (shop: string, id: string) => [
    `订单号: 1001\n第三方单号: ${id}\n店铺: tiktok/${shop}`,
    `铝板画横版20*30CM\nsku: 1732761526089256995 规格：12×08inch(30×20cm)\n数量：1\n(共 1 件)\n创建时间：2026-12-07 12:00:00`,
  ]
  const tabShopMap = new Map<number, string>()
  const prevChrome = (globalThis as Record<string, unknown>).chrome
  const prevNavigator = globalThis.navigator
  const prevFetch = globalThis.fetch
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/orders')) {
      return {
        status: 200,
        json: async () => ({ orders: 3, syncedAt: 1796635027547 }),
      }
    }
    return { status: 200, json: async () => ({ ok: true }) }
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, _opts: unknown, cb: (lock: object) => Promise<unknown>) => cb({}),
      },
    },
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  ;(globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        get: async (keys: string[] | string) => {
          const list = Array.isArray(keys) ? keys : [keys]
          return Object.fromEntries(list.map((k) => [k, store[k]]))
        },
        set: async (patch: Record<string, unknown>) => {
          Object.assign(store, patch)
        },
      },
    },
    tabs: {
      query: async () => [],
      create: async () => {
        const id = nextTabId++
        createdTabs.push(id)
        return { id, url: 'http://htccustom.com/admin/orders', status: 'complete' }
      },
      get: async (id: number) => ({ id, url: 'http://htccustom.com/admin/orders', status: 'complete' }),
      remove: async () => {},
      sendMessage: async (tabId: number, msg: { action: string; shop?: string }) => {
        if (msg.action === 'state') return { result: 'orders' }
        if (msg.action === 'diagnose') {
          return {
            result: {
              state: 'orders',
              loginFields: '-u-b',
              hasTiktok: true,
              tiktokChecked: true,
              visibleShops: ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'],
              checkedShops: ['Xizu Home'],
              firstRowShop: 'tiktok/Hufa Home',
              tableRows: 61,
              totalText: '总记录 : 719 条',
              spinning: false,
            },
          }
        }
        if (msg.action === 'select') {
          const shop = msg.shop ?? ''
          if (!tabShopMap.has(tabId)) {
            tabShopMap.set(tabId, shop)
            if (shop === 'Xizu Home') xizuOpens++
          }
          return { result: true }
        }
        if (msg.action === 'deselect') return { result: true }
        if (msg.action === 'snapshot') {
          const shop = msg.shop ?? ''
          // First Xizu Home tab permanently stays stuck on wrong-shop rows -> forces page-unavailable
          if (shop === 'Xizu Home' && xizuOpens <= 1) {
            return {
              result: {
                page: 1,
                total: 719,
                next: true,
                rows: shopRow('Hufa Home', '577730792925467621'),
              },
            }
          }
          return {
            result: {
              page: 1,
              total: 1,
              next: false,
              rows: shopRow(shop, `5777307929254676${tabId}`),
            },
          }
        }
        return { result: null }
      },
    },
  }
  try {
    // @ts-expect-error Native extension ES module has no TypeScript declarations.
    const { synchronize } = await import('../../extensions/tk-orders/collector.mjs')
    const promise = synchronize(false)
    await vi.runAllTimersAsync()
    const outcome = await promise
    expect(outcome.state).toBe('synced')
    expect(xizuOpens).toBe(2)
    expect(createdTabs).toHaveLength(4) // 2 attempts for Xizu Home + 1 for Zhiwe HOME + 1 for Hufa Home

    // Verify persistent failure reports checked=[...] and rowShop=... in diagnostic detail
    store.status = {}
    xizuOpens = -99 // force all Xizu Home tabs to return Hufa Home rows
    const failPromise = synchronize(true)
    await vi.runAllTimersAsync()
    const failedOutcome = await failPromise
    expect(failedOutcome.state).toBe('failed')
    expect(failedOutcome.code).toBe('page-unavailable')
    expect(failedOutcome.detail).toContain('checked=[Xizu Home]')
    expect(failedOutcome.detail).toContain('rowShop=tiktok/Hufa Home')
    expect(failedOutcome.detail).toContain('v=0.3.3')
  } finally {
    vi.useRealTimers()
    ;(globalThis as Record<string, unknown>).chrome = prevChrome
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator })
    globalThis.fetch = prevFetch
  }
})
