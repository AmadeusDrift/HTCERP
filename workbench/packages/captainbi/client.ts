import { z } from 'zod'
import { PublicError } from '../contracts/errors'

const origin = 'https://openapi.captainbi.com'
const tokenUrl = `${origin}/oauth2/token`
export const captainOrderPageSize = 100
const maxWindowSeconds = 31 * 86_400
const outputTimeShift = 8 * 3600
// Unix seconds through 9999-12-31. Contemporary millisecond timestamps are outside this range.
const maxUnixSeconds = 253_402_300_799
const tokenMarginMs = 30_000

type Credentials = { CAPTAINBI_APP_ID?: string; CAPTAINBI_APP_SECRET?: string }
type Token = { value: string; expiresAt: number }
type TokenCache = {
  load(): Promise<Token | null>
  save(token: Token): Promise<void>
  remove(value: string): Promise<void>
}

export type CaptainOrder = {
  orderId: string
  marketplaceId: string
  purchasedAt: string
  updatedAt: string
  status: string | null
  items: { itemId: string; sku: string | null; quantity: number; itemCents: number | null }[]
}

const uint = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.int().nonnegative())
const id = uint.pipe(z.number().positive())
const unixSeconds = uint.pipe(z.number().max(maxUnixSeconds))
const shiftedSeconds = id.pipe(z.number().max(maxUnixSeconds - outputTimeShift))
const textId = z.string().trim().min(1)
const headerId = z.string().regex(/^[!-~]+$/)
const bearerToken = z.string().regex(/^[-A-Za-z0-9._~+/]+=*$/)
const authSchema = z.object({
  token_type: z.string().regex(/^bearer$/i),
  access_token: bearerToken,
  expires_in: id,
})
const siteSchema = z.object({
  site_id: id,
  // The global directory contains vendor codes such as BRtrans. Only an exact US/USD pair is syncable.
  code: z.string().trim().min(1).max(32).toUpperCase(),
  currency_code: z.string().trim().min(1).max(32).toUpperCase(),
})
const channelSchema = z.object({
  id,
  site_id: id,
  platform: uint.pipe(z.literal(1)),
  Merchant_ID: textId,
  title: textId,
  status: uint.pipe(z.union([z.literal(0), z.literal(1)])),
  open_channel_id: headerId,
})
// Select fields at both levels, because the same payload also contains buyer, delivery and gift data.
const orderSchema = z.object({
  id: id.optional(),
  site_id: id.optional(),
  AmazonOrderId: textId,
  MarketplaceId: textId,
  PurchaseDate: shiftedSeconds,
  LastUpdateDate: shiftedSeconds,
  modified_time: unixSeconds,
  OrderStatus: z.string().nullish(),
  order_item: z
    .array(
      z.object({
        OrderId: id.optional(),
        site_id: id.optional(),
        OrderItemId: textId,
        SellerSKU: z.string().nullish(),
        QuantityOrdered: uint,
        ItemPrice_CurrencyCode: z.string().nullish(),
        ItemPrice_Amount: z.union([z.string(), z.number()]).nullish(),
      }),
    )
    .min(1),
})
const sitesSchema = z.array(siteSchema)
const channelsSchema = z.array(channelSchema).max(captainOrderPageSize)
const ordersSchema = z.array(orderSchema).max(captainOrderPageSize)

function invalidData(detail?: string) {
  return new PublicError(
    'CAPTAINBI_DATA_INVALID',
    '船长 BI 返回的数据不完整或超出请求范围。' + (detail ?? ''),
    502,
    'captainbi',
  )
}

function checked<T>(schema: z.ZodType<T>, raw: unknown, label: '站点' | '店铺' | '订单' | '认证'): T {
  const result = schema.safeParse(raw)
  if (!result.success) {
    // Only schema-defined keys and numeric array positions belong in diagnostics, never vendor data or credentials.
    const issue = result.error.issues[0]
    const field = issue?.path.map((part) => String(part)).join('.') || 'data'
    let detail = label + '字段 ' + field + '（' + (issue?.code ?? 'invalid') + '）。'
    if (field === 'data' && raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const keys = ['list', 'rows', 'data', 'items', 'records', 'total', 'page'].filter((k) => k in raw)
      detail += '数据容器为对象' + (keys.length ? '（' + keys.join('、') + '）' : '') + '。'
    }
    if (label === '站点' && Array.isArray(raw)) {
      const row = raw[Number(issue?.path[0])]
      const show = (v: unknown) =>
        typeof v === 'string' && /^[A-Za-z0-9_-]{0,8}$/.test(v)
          ? JSON.stringify(v)
          : typeof v === 'number' && Number.isSafeInteger(v)
            ? String(v)
            : v === null
              ? 'null'
              : typeof v
      if (row && typeof row === 'object')
        detail +=
          '站点 ID / 国家 / 币种 ' +
          [row.site_id, row.code, row.currency_code].map(show).join(' / ') +
          '。'
    }
    throw invalidData(detail)
  }
  return result.data
}

function unique<T>(values: T[]) {
  if (new Set(values).size !== values.length) throw invalidData()
}

function usdLineCents(currency: string | null | undefined, amount: string | number | null | undefined) {
  if (currency?.trim().toUpperCase() !== 'USD' || amount == null || String(amount).trim() === '')
    return null
  // At 2^46 dollars a JSON number's spacing exceeds one cent. A decimal string still retains both digits.
  if (typeof amount === 'number' && amount >= 2 ** 46) throw invalidData()
  // ItemPrice is already the whole ordered line. Accept decimal strings with trailing fractional zeroes.
  const parts = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(amount).trim())
  if (!parts) throw invalidData()
  const cents = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'))
  if (!Number.isSafeInteger(cents)) throw invalidData()
  return cents
}

function amazonDate(seconds: number) {
  return new Date((seconds + outputTimeShift) * 1000).toISOString()
}

function normalizeOrder(row: z.infer<typeof orderSchema>, start: number, end: number): CaptainOrder {
  // The query filters Captain's modification time, which is distinct from Amazon's LastUpdateDate.
  if (row.modified_time < start || row.modified_time > end || row.LastUpdateDate < row.PurchaseDate) {
    throw invalidData('订单更新时间超出窗口，或早于购买时间。')
  }
  unique(row.order_item.map((item) => item.OrderItemId))
  return {
    orderId: row.AmazonOrderId,
    marketplaceId: row.MarketplaceId,
    purchasedAt: amazonDate(row.PurchaseDate),
    updatedAt: amazonDate(row.LastUpdateDate),
    status: row.OrderStatus?.trim() || null,
    items: row.order_item.map((item) => {
      if (
        (row.id !== undefined && item.OrderId !== undefined && row.id !== item.OrderId) ||
        (row.site_id !== undefined && item.site_id !== undefined && row.site_id !== item.site_id)
      ) {
        throw invalidData()
      }
      return {
        itemId: item.OrderItemId,
        sku: item.SellerSKU?.trim() || null,
        quantity: item.QuantityOrdered,
        itemCents: usdLineCents(item.ItemPrice_CurrencyCode, item.ItemPrice_Amount),
      }
    }),
  }
}

function unavailable(retryable = false) {
  return new PublicError('CAPTAINBI_UNAVAILABLE', '船长 BI 请求未完成。', 502, 'captainbi', retryable)
}

function retrySeconds(value: string | null) {
  if (!value) return undefined
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000)
  return Number.isSafeInteger(seconds) ? Math.max(1, seconds) : undefined
}

function limited(response: Response) {
  return new PublicError(
    'CAPTAINBI_RATE_LIMITED',
    '船长 BI 请求受限，请检查调用额度或稍后再试。',
    429,
    'captainbi',
    true,
    retrySeconds(response.headers.get('Retry-After')),
  )
}

type Reply = { response: Response; body: Record<string, unknown> | null }

async function exchange(request: typeof fetch, url: string, init: RequestInit): Promise<Reply> {
  const signal = AbortSignal.timeout(15_000)
  const timeout = () =>
    new PublicError('CAPTAINBI_TIMEOUT', '船长 BI 请求超时。', 504, 'captainbi', true)
  let response: Response
  try {
    response = await request(url, { ...init, redirect: 'manual', credentials: 'omit', signal })
  } catch {
    if (signal.aborted) throw timeout()
    throw unavailable(true)
  }
  if (response.redirected || (response.status >= 300 && response.status < 400)) throw unavailable()
  if (response.status === 429) throw limited(response)
  // HTTP authentication and server errors can have an HTML or empty body.
  const raw: unknown = await response.json().catch(() => null)
  if (signal.aborted) throw timeout()
  const body =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  return { response, body }
}

function successful({ response, body }: Reply, oauth: boolean) {
  const code =
    typeof body?.code === 'number' || (typeof body?.code === 'string' && /^\d+$/.test(body.code))
      ? Number(body.code)
      : null
  if (code === 429 || code === 100904 || code === 100910) throw limited(response)
  if (response.status >= 500) throw unavailable(true)
  // Only a bearer-token rejection may be retried. A shop or account authorization failure is final.
  const tokenRejected =
    code === 100906 ||
    code === 401 ||
    body?.error === 'invalid_token' ||
    (response.status === 401 && code === null && body?.error === undefined)
  if (!oauth && tokenRejected) {
    throw new PublicError('CAPTAINBI_TOKEN_REJECTED', '船长 BI 访问令牌已失效。', 403, 'captainbi')
  }
  if (
    response.status === 401 ||
    response.status === 403 ||
    code === 403 ||
    (code !== null && code >= 100901 && code <= 100914) ||
    (oauth && body?.error)
  ) {
    throw new PublicError('CAPTAINBI_AUTH_FAILED', '请核对船长 BI 凭据及店铺授权。', 403, 'captainbi')
  }
  if (response.status !== 200) throw unavailable()
  if (!body || (!oauth && code === null) || (oauth && body.code !== undefined && code === null)) {
    throw invalidData('响应缺少业务状态。')
  }
  if ((code !== null && code !== 200) || body.error !== undefined) throw unavailable()
  return body
}

function authForm() {
  const form = new FormData()
  form.set('grant_type', 'client_credentials')
  form.set('scope', 'all')
  return form
}

function pageQuery(page: number) {
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new PublicError('INVALID_INPUT', '船长 BI 页码必须为正整数。', 400)
  }
  return new URLSearchParams({ page: String(page), rows: String(captainOrderPageSize) })
}

const defaultRequest: typeof fetch = (input, init) => fetch(input, init)

export async function probeCaptainNetwork(request: typeof fetch = defaultRequest) {
  const { response, body } = await exchange(request, tokenUrl, { method: 'POST', body: authForm() })
  // The official OAuth endpoint returns 400 invalid_client for this exact credential-free form.
  if (response.status !== 400 || body?.error !== 'invalid_client' || body.access_token !== undefined) {
    throw unavailable()
  }
  return { reachable: true as const, httpStatus: response.status, checkedAt: new Date().toISOString() }
}

function reusable(token: Token | null | undefined): token is Token {
  return (
    !!token &&
    Number.isSafeInteger(token.expiresAt) &&
    token.expiresAt > Date.now() + tokenMarginMs &&
    bearerToken.safeParse(token.value).success
  )
}

async function guardedLocal<T>(operation: () => Promise<T> | undefined) {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof PublicError) throw error
    throw new PublicError(
      'CAPTAINBI_STATE_UNAVAILABLE',
      '无法读取或保存船长 BI 连接状态。',
      503,
      'workbench',
    )
  }
}

export class CaptainClient {
  readonly #clientId: string
  readonly #clientSecret: string
  readonly #request: typeof fetch
  readonly #reserve?: () => Promise<void>
  readonly #cache?: TokenCache
  #token: Token | null = null
  #pending?: Promise<Token>

  constructor(
    credentials: Credentials,
    reserve?: () => Promise<void>,
    request: typeof fetch = defaultRequest,
    tokenCache?: TokenCache,
  ) {
    this.#clientId = credentials.CAPTAINBI_APP_ID ?? ''
    this.#clientSecret = credentials.CAPTAINBI_APP_SECRET ?? ''
    this.#reserve = reserve
    this.#request = request
    this.#cache = tokenCache
  }

  async #issueToken() {
    const form = authForm()
    form.set('client_id', this.#clientId)
    form.set('client_secret', this.#clientSecret)
    await guardedLocal(() => this.#reserve?.())
    const requestedAt = Date.now()
    const reply = await exchange(this.#request, tokenUrl, { method: 'POST', body: form })
    const data = checked(authSchema, successful(reply, true), '认证')
    const token = { value: data.access_token, expiresAt: requestedAt + data.expires_in * 1000 }
    if (!Number.isSafeInteger(token.expiresAt) || token.expiresAt <= Date.now()) throw invalidData()
    await guardedLocal(() => this.#cache?.save(token))
    this.#token = token
    return token
  }

  async #accessToken(force = false) {
    if (!this.#clientId.trim() || !this.#clientSecret.trim()) {
      throw new PublicError(
        'CAPTAINBI_NOT_CONFIGURED',
        '请先配置船长 BI 的 APPID 和密钥。',
        409,
        'captainbi',
      )
    }
    if (this.#pending) return this.#pending
    if (!force) {
      if (reusable(this.#token)) return this.#token
      const cached = await guardedLocal(() => this.#cache?.load())
      if (this.#pending) return this.#pending
      if (reusable(this.#token)) return this.#token
      if (reusable(cached)) {
        this.#token = cached
        return cached
      }
    }
    this.#pending = this.#issueToken()
    try {
      return await this.#pending
    } finally {
      this.#pending = undefined
    }
  }

  async authenticate(force = false): Promise<void> {
    await this.#accessToken(force)
  }

  async #get(path: string, openChannelId?: string) {
    let token = await this.#accessToken()
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { Authorization: `Bearer ${token.value}` }
      if (openChannelId) headers.OpenChannelId = openChannelId
      await guardedLocal(() => this.#reserve?.())
      const reply = await exchange(this.#request, origin + path, { method: 'GET', headers })
      try {
        return successful(reply, false).data
      } catch (error) {
        if (!(error instanceof PublicError) || error.code !== 'CAPTAINBI_TOKEN_REJECTED') throw error
        if (this.#token?.value === token.value) this.#token = null
        await guardedLocal(() => this.#cache?.remove(token.value))
        if (attempt === 1) throw error
        token = await this.#accessToken(true)
      }
    }
  }

  async sites() {
    const rows = checked(sitesSchema, await this.#get('/v1/open_user/get_site_list'), '站点')
    if (new Set(rows.map((row) => row.site_id)).size !== rows.length) throw invalidData('站点编号重复。')
    return rows.map((row) => ({ siteId: row.site_id, country: row.code, currency: row.currency_code }))
  }

  async channels(page: number) {
    const query = pageQuery(page)
    query.set('platform', '1')
    const rows = checked(
      channelsSchema,
      await this.#get(`/v1/open_user/get_channel_list?${query}`),
      '店铺',
    )
    unique(rows.map((row) => row.id))
    unique(rows.map((row) => row.open_channel_id))
    return rows.map((row) => ({
      id: row.id,
      siteId: row.site_id,
      seller: row.Merchant_ID,
      title: row.title,
      active: row.status === 1,
      openChannelId: row.open_channel_id,
    }))
  }

  async inventoryPage(channel: string, page: number, from: number, to: number) {
    if (
      !headerId.safeParse(channel).success ||
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to < from ||
      to - from > maxWindowSeconds
    )
      throw new PublicError('INVALID_INPUT', '库存更新时间范围无效。', 400)
    const query = pageQuery(page)
    query.set('start_modified_time', String(from))
    query.set('end_modified_time', String(to))
    const count = z.union([z.number().int(), z.string().regex(/^-?\d+$/)]).nullish()
    const rows = z
      .array(
        z.object({
          id,
          SKU: z.string().min(1),
          asin: z.string().nullish(),
          title: z.string().nullish(),
          fulfillable_quantity: count,
          reserved_quantity: count,
          unsellable_quantity: count,
          inbound_working_quantity: count,
          inbound_shipped_quantity: count,
          inbound_receiving_quantity: count,
          is_delete: count,
        }),
      )
      .max(100)
      .safeParse(await this.#get('/v1/open_fba/inventory_list?' + query, channel))
    if (!rows.success)
      throw new PublicError('CAPTAINBI_DATA_INVALID', '船长库存页字段与接口规范不符。', 502)
    unique(rows.data.map((row) => row.id))
    return rows.data
  }

  async orders(
    openChannelId: string,
    page: number,
    startModified: number,
    endModified: number,
  ): Promise<CaptainOrder[]> {
    const query = pageQuery(page)
    if (
      !headerId.safeParse(openChannelId).success ||
      !Number.isSafeInteger(startModified) ||
      !Number.isSafeInteger(endModified) ||
      startModified < 0 ||
      endModified > maxUnixSeconds ||
      endModified < startModified ||
      endModified - startModified > maxWindowSeconds
    ) {
      throw new PublicError('INVALID_INPUT', '请检查船长 BI 店铺和更新时间窗口。', 400)
    }
    query.set('start_modified_time', String(startModified))
    query.set('end_modified_time', String(endModified))
    const rows = checked(
      ordersSchema,
      await this.#get(`/v1/open_order/get_order_list?${query}`, openChannelId),
      '订单',
    )
    unique(rows.map((row) => row.AmazonOrderId))
    return rows.map((row) => normalizeOrder(row, startModified, endModified))
  }
}
