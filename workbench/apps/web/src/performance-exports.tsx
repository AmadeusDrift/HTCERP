import { Boxes, ClipboardList, Download } from 'lucide-react'
import { useState } from 'react'
import { Badge, ErrorBox, Loading, Panel, useAccess, useData, useWrite } from './ui'
import './performance-exports.css'

type Status = {
  shop: string
  through: string | null
  snapshot: string | null
  size: number
  inventoryGzipSize?: number | null
  inventoryReportCreatedAt?: string | null
  inventoryCachedAt?: string | null
  inventoryRefreshState?: 'queued' | 'running' | 'complete' | 'failed' | null
  inventoryStockThrough?: string | null
  inventoryMergedThrough?: string | null
  inventoryMergedSkus?: number | null
  first: string
  last: string
  today: string
  yesterday: string
}

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function filenameFromDisposition(disposition: string) {
  const extended = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  return extended
    ? decodeURIComponent(extended)
    : disposition.match(/filename="([^"]+)"/)?.[1] || 'report.csv'
}

function CsvButton({
  url,
  label,
  native = false,
}: {
  url: string | null
  label: string
  native?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function save() {
    if (!url || busy) return
    setBusy(true)
    setMessage('')
    try {
      if (native) {
        const probe = await fetch(url, { method: 'HEAD' })
        if (!probe.ok || !probe.headers.get('content-type')?.includes('text/csv')) {
          const fallback = await fetch(url)
          const detail = await fallback.json().catch(() => null)
          throw new Error(
            detail &&
              typeof detail === 'object' &&
              'message' in detail &&
              typeof detail.message === 'string'
              ? detail.message
              : '下载失败，请刷新后重试。',
          )
        }
        const link = document.createElement('a')
        link.href = url
        link.download = filenameFromDisposition(probe.headers.get('content-disposition') ?? '')
        document.body.appendChild(link)
        link.click()
        link.remove()
        setMessage('已交由浏览器下载，可在下载栏查看进度')
        return
      }
      const response = await fetch(url)
      if (!response.ok || !response.headers.get('content-type')?.includes('text/csv')) {
        const detail = await response.json().catch(() => null)
        throw new Error(
          detail &&
            typeof detail === 'object' &&
            'message' in detail &&
            typeof detail.message === 'string'
            ? detail.message
            : '下载失败，请刷新后重试。',
        )
      }
      const href = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = href
      link.download = filenameFromDisposition(response.headers.get('content-disposition') ?? '')
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(href), 60000)
      setMessage('已发送至浏览器下载')
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '下载失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="perf-export-action">
      <button type="button" className="btn" disabled={!url || busy} onClick={save}>
        <Download size={15} />
        {busy ? (native ? '正在准备下载…' : '正在下载…') : label}
      </button>
      <small role="status">{message}</small>
    </div>
  )
}

function U2ExportsCard() {
  const result = useData<Status>('/operations-exports/status', true, 60000)
  const [chosen, choose] = useState<string | null>(null)
  const s = result.data
  const day = chosen ?? s?.last ?? ''
  const valid = (d: string) => !!s?.first && d >= s.first && d <= s.last
  return (
    <Panel
      title="U2 · 亚马逊直连"
      className="perf-export-card"
      extra={
        s ? (
          <Badge tone="teal">{s.shop}</Badge>
        ) : result.isError ? (
          <Badge tone="red">读取失败</Badge>
        ) : (
          <Badge tone="neutral">读取中</Badge>
        )
      }
    >
      {result.isError ? (
        <div className="panel-body">
          <ErrorBox error={result.error} retry={() => void result.refetch()} />
        </div>
      ) : !s ? (
        <Loading />
      ) : (
        <div className="perf-export-rows">
          <div className="perf-export-item">
            <div className="perf-export-item-top">
              <ClipboardList size={19} aria-hidden="true" />
              <div className="perf-export-info">
                <strong>Haul 订单明细</strong>
                <small>
                  {s.through
                    ? '同步至 ' + beijing.format(new Date(s.through)) + '（北京时间）'
                    : '等待订单同步'}
                </small>
              </div>
              <div className="perf-export-actions">
                <CsvButton
                  key={day}
                  label="下载订单 CSV"
                  url={valid(day) ? '/api/operations-exports/orders.csv?day=' + day : null}
                />
              </div>
            </div>
            <div className="perf-export-item-controls">
              <div className="perf-export-date">
                <label>
                  美西经营日
                  <input
                    type="date"
                    value={day}
                    min={s.first}
                    max={s.last}
                    onChange={(e) => choose(e.target.value)}
                  />
                </label>
                {[
                  [s.today, '今天'],
                  [s.yesterday, '昨天'],
                ].map(([d, text]) => (
                  <button
                    className="btn"
                    type="button"
                    key={text}
                    disabled={!valid(d)}
                    aria-pressed={day === d}
                    onClick={() => choose(d)}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="perf-export-item">
            <div className="perf-export-item-top">
              <Boxes size={19} aria-hidden="true" />
              <div className="perf-export-info">
                <strong>FBA 库存报表</strong>
                {(s.inventoryRefreshState === 'running' ||
                  s.inventoryRefreshState === 'queued' ||
                  s.inventoryRefreshState === 'failed') && (
                  <small>
                    {s.inventoryRefreshState === 'failed'
                      ? '本轮完整报告未完成，可下载最近可用缓存'
                      : '正在更新完整报告，可下载当前缓存'}
                  </small>
                )}
                {s.inventoryMergedThrough && (
                  <small>
                    增量库存已合入至 {beijing.format(new Date(s.inventoryMergedThrough))}（北京时间）
                    {typeof s.inventoryMergedSkus === 'number' && s.inventoryMergedSkus > 0
                      ? ` · 更新 ${s.inventoryMergedSkus.toLocaleString()} 个 SKU`
                      : ''}
                  </small>
                )}
                {s.inventoryStockThrough && (
                  <small>
                    补库可售增量已查至 {beijing.format(new Date(s.inventoryStockThrough))}（香港时间）
                  </small>
                )}
                {s.snapshot ? (
                  <>
                    <small>
                      {s.inventoryReportCreatedAt
                        ? '亚马逊创建于 ' +
                          beijing.format(new Date(s.inventoryReportCreatedAt)) +
                          '（北京时间）'
                        : '报告创建时间未记录'}
                    </small>
                    <small>
                      {s.inventoryCachedAt
                        ? 'ERP 缓存于 ' +
                          beijing.format(new Date(s.inventoryCachedAt)) +
                          '（北京时间） · '
                        : '已缓存 · '}
                      {(s.size / 1048576).toFixed(1)} MB
                      {typeof s.inventoryGzipSize === 'number' && s.inventoryGzipSize > 0
                        ? `（压缩传输 ${(s.inventoryGzipSize / 1048576).toFixed(1)} MB）`
                        : ''}
                    </small>
                  </>
                ) : (
                  <small>等待库存报告缓存</small>
                )}
              </div>
              <div className="perf-export-actions">
                <CsvButton
                  native
                  label="下载库存 CSV"
                  url={s.snapshot ? '/api/operations-exports/inventory.csv' : null}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </Panel>
  )
}

type U4Status = {
  day: string
  through?: string | null
  first?: string
  last?: string
  today?: string
  yesterday: string
  device: { id?: string; name: string; online: boolean; protocolVersion: number } | null
  inventory: { createdAt: string | null; cachedAt: string; size?: number } | null
  inventoryWaiting: boolean
  orders: { ready: boolean; waiting: boolean }
}

function U4ExportsCard() {
  const { admin } = useAccess()
  const [day, selectDay] = useState<string | null>(null)
  const path = '/operations-exports/u4'
  const requestPath = day ? path + '/status?day=' + encodeURIComponent(day) : path + '/status'
  const info = useData<U4Status>(requestPath, true, 15000)
  const pair = useWrite<{ code: string; expiresAt: number }>()
  const sync = useWrite(() => void info.refetch())
  const status = info.data
  const code =
    status && !status.device && pair.data && pair.data.expiresAt > Date.now() ? pair.data : null
  const send = (kind: 'orders' | 'inventory') =>
    sync.mutate({
      path: '/connections/remote-amazon/jobs',
      body: { deviceId: status?.device?.id, kind, ...(kind === 'orders' && { day: status?.day }) },
    })
  const canSync = admin && !!status?.device?.id && status.device.protocolVersion >= 2

  return (
    <Panel
      title="U4 · 异地采集"
      className="perf-export-card"
      extra={
        status ? (
          <Badge tone={status.device ? (status.device.online ? 'teal' : 'amber') : 'neutral'}>
            {status.device
              ? `${status.device.name} · ${status.device.online ? '在线' : '离线'}`
              : '等待配对'}
          </Badge>
        ) : info.isError ? (
          <Badge tone="red">读取失败</Badge>
        ) : (
          <Badge tone="neutral">读取中</Badge>
        )
      }
    >
      {info.isError ? (
        <div className="panel-body">
          <ErrorBox
            error={info.error}
            retry={() => {
              selectDay(null)
              void info.refetch()
            }}
          />
        </div>
      ) : !status ? (
        <Loading />
      ) : (
        <>
          <div className="perf-export-rows">
            <div className="perf-export-item">
              <div className="perf-export-item-top">
                <ClipboardList size={19} aria-hidden="true" />
                <div className="perf-export-info">
                  <strong>U4 Haul 订单明细</strong>
                  <small>
                    {status.orders.waiting
                      ? '订单采集中'
                      : status.through
                        ? '同步至 ' + beijing.format(new Date(status.through)) + '（北京时间）'
                        : status.orders.ready
                          ? '该日订单已回传'
                          : '该日订单等待同步'}
                  </small>
                </div>
                <div className="perf-export-actions">
                  {canSync && status.day <= status.yesterday && (
                    <button
                      className="btn"
                      type="button"
                      disabled={sync.isPending || status.orders.waiting}
                      onClick={() => send('orders')}
                    >
                      采集 U4 订单
                    </button>
                  )}
                  <CsvButton
                    key={status.day}
                    label="下载 U4 订单 CSV"
                    url={status.orders.ready ? '/api' + path + '/orders.csv?day=' + status.day : null}
                  />
                </div>
              </div>
              <div className="perf-export-item-controls">
                <div className="perf-export-date">
                  <label>
                    U4 美西经营日
                    <input
                      type="date"
                      value={status.day}
                      min={status.first || undefined}
                      max={status.last || status.yesterday}
                      onChange={(e) => selectDay(e.target.value)}
                    />
                  </label>
                  {status.today &&
                    [
                      [status.today, '今天'],
                      [status.yesterday, '昨天'],
                    ].map(([d, text]) => {
                      const inRange =
                        !status.first || !status.last || (d >= status.first && d <= status.last)
                      return (
                        <button
                          className="btn"
                          type="button"
                          key={text}
                          disabled={!inRange}
                          aria-pressed={status.day === d}
                          onClick={() => selectDay(d)}
                        >
                          {text}
                        </button>
                      )
                    })}
                </div>
              </div>
            </div>
            <div className="perf-export-item">
              <div className="perf-export-item-top">
                <Boxes size={19} aria-hidden="true" />
                <div className="perf-export-info">
                  <strong>U4 FBA 库存报表</strong>
                  {status.inventory?.createdAt && (
                    <small>
                      亚马逊创建于 {beijing.format(new Date(status.inventory.createdAt))}（北京时间）
                    </small>
                  )}
                  <small>
                    {status.inventory
                      ? '最近回传于 ' +
                        beijing.format(new Date(status.inventory.cachedAt)) +
                        '（北京时间）' +
                        (typeof status.inventory.size === 'number'
                          ? ' · ' + (status.inventory.size / 1048576).toFixed(1) + ' MB'
                          : '')
                      : '等待异地库存报告'}
                  </small>
                  {status.inventoryWaiting && <small>库存采集已排队</small>}
                </div>
                <div className="perf-export-actions">
                  {canSync && (
                    <button
                      className="btn"
                      type="button"
                      disabled={sync.isPending || status.inventoryWaiting}
                      onClick={() => send('inventory')}
                    >
                      采集 U4 库存
                    </button>
                  )}
                  <CsvButton
                    label="下载 U4 库存 CSV"
                    url={status.inventory ? '/api' + path + '/inventory.csv' : null}
                  />
                </div>
              </div>
            </div>
          </div>
          {admin && (!status.device || code) && (
            <div className="panel-end perf-u4-pairing">
              {!status.device && (
                <button
                  className="btn"
                  disabled={pair.isPending}
                  type="button"
                  onClick={() =>
                    pair.mutate({ path: '/connections/remote-amazon/pair', body: { shop: 'U4' } })
                  }
                >
                  生成 U4 配对码
                </button>
              )}
              {code && (
                <div className="perf-export-date">
                  <label>
                    U4 配对码 · 10 分钟有效
                    <input
                      className="perf-pair-code"
                      value={code.code}
                      readOnly
                      onFocus={(e) => e.target.select()}
                    />
                  </label>
                </div>
              )}
            </div>
          )}
          {(pair.isError || sync.isError) && (
            <div className="panel-body stack">
              {pair.isError && <ErrorBox error={pair.error} />}
              {sync.isError && <ErrorBox error={sync.error} />}
            </div>
          )}
        </>
      )}
    </Panel>
  )
}

type Shop = { id: number; title: string; overlap: number }
type CacheInfo = { pages: number; complete: boolean; mode?: 'amazon-cache' | 'paused' }

function CaptainStoreReports({
  stores,
  yesterday,
  showAmazon,
}: {
  stores: Shop[]
  yesterday: string
  showAmazon: () => void
}) {
  const { admin } = useAccess()
  const [shop, selectShop] = useState(0)
  const store = stores.find((s) => s.id === shop) ?? stores[0]
  const [day, setDay] = useState(yesterday)
  if (!store) return <p className="panel-body">尚无已授权的船长美国站店铺。</p>
  return (
    <>
      <div className="perf-export-date perf-export-filters">
        <label>
          船长美国站店铺
          <select value={store.id} onChange={(e) => selectShop(Number(e.target.value))}>
            {stores.map((s) => (
              <option value={s.id} key={s.id}>
                {s.title}
                {s.overlap ? ' · 同时接入 SP-API' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          美西日期
          <input type="date" value={day} max={yesterday} onChange={(e) => setDay(e.target.value)} />
        </label>
      </div>
      {day && day <= yesterday ? (
        <CaptainDay
          key={store.id + ':' + day}
          store={store}
          day={day}
          admin={admin}
          showAmazon={showAmazon}
        />
      ) : (
        <p className="panel-body">请选择已经结束的美西日期。</p>
      )}
    </>
  )
}

function CaptainDay({
  store,
  day,
  admin,
  showAmazon,
}: {
  store: Shop
  day: string
  admin: boolean
  showAmazon: () => void
}) {
  const path = '/operations-exports/captain/' + store.id
  const info = useData<{ orders: CacheInfo; inventory: CacheInfo }>(
    path + '/status?day=' + day,
    true,
    60000,
  )
  const sync = useWrite<{ busy?: boolean }>(() => {
    void info.refetch()
  })
  if (info.isError) return <ErrorBox error={info.error} retry={() => void info.refetch()} />
  if (!info.data) return <Loading />
  return (
    <>
      {(['orders', 'inventory'] as const).map((kind) => {
        const cached = info.data[kind]
        const orders = kind === 'orders'
        const label = orders ? '订单' : '库存'
        if (cached.mode) {
          return (
            <div className="perf-export-row" key={kind}>
              <Boxes size={19} aria-hidden="true" />
              <div className="perf-export-info">
                <strong>船长 FBA 库存</strong>
                <small>
                  {store.title} · {cached.mode === 'paused' ? '库存已暂停' : '使用亚马逊库存缓存'}
                </small>
              </div>
              {cached.mode === 'amazon-cache' && (
                <button className="btn" type="button" onClick={showAmazon}>
                  查看亚马逊缓存
                </button>
              )}
            </div>
          )
        }
        return (
          <div className="perf-export-row" key={kind}>
            {orders ? (
              <ClipboardList size={19} aria-hidden="true" />
            ) : (
              <Boxes size={19} aria-hidden="true" />
            )}
            <div className="perf-export-info">
              <strong>{orders ? '船长整店订单' : '船长 FBA 库存变动'}</strong>
              <small>
                {store.title} · {day} ·{' '}
                {cached.pages
                  ? (cached.complete ? '已读完' : '部分缓存') + '（' + cached.pages + ' 页）'
                  : '还没有缓存'}
              </small>
              {!orders && <small>仅含当天更新的库存记录。可售、预留、在途等字段按船长口径导出。</small>}
            </div>
            {admin && !cached.complete && (
              <button
                type="button"
                className="btn"
                disabled={sync.isPending}
                onClick={() => sync.mutate({ path: path + '/cache', body: { kind, day } })}
              >
                {sync.isPending ? '读取中…' : '缓存下一页（占用额度）'}
              </button>
            )}
            <CsvButton
              label={'下载' + (!cached.complete && cached.pages ? '部分' : '') + label + ' CSV'}
              url={cached.pages ? '/api' + path + '/' + kind + '.csv?day=' + day : null}
            />
          </div>
        )
      })}
      {sync.isError && <ErrorBox error={sync.error} />}
    </>
  )
}

function CaptainExportsPanel({ showAmazon }: { showAmazon: () => void }) {
  const directory = useData<{ stores: Shop[]; yesterday: string }>('/operations-exports/captain/stores')
  return (
    <Panel title="船长 BI 报表导出" className="perf-exports">
      {directory.isError ? (
        <div className="panel-body">
          <ErrorBox error={directory.error} retry={() => void directory.refetch()} />
        </div>
      ) : directory.data ? (
        <CaptainStoreReports {...directory.data} showAmazon={showAmazon} />
      ) : (
        <Loading />
      )}
    </Panel>
  )
}

export function OperationsReportDownloads({
  source,
  onSourceChange,
}: {
  source: 'amazon' | 'captain'
  onSourceChange: (next: 'amazon' | 'captain') => void
}) {
  if (source === 'captain') {
    return <CaptainExportsPanel showAmazon={() => onSourceChange('amazon')} />
  }
  return (
    <div className="perf-export-grid">
      <U2ExportsCard />
      <U4ExportsCard />
    </div>
  )
}
