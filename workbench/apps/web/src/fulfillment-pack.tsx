import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Image as ImageIcon,
  Search,
  Upload,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FulfillmentDispatch } from '../../../packages/order-sorting/fulfillment-dispatch'
import type { FulfillmentPackages } from '../../../packages/order-sorting/fulfillment-package'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import type { PackOrders } from '../../../packages/order-sorting/pack-service'
import type { AttributeRow } from '../../../packages/order-sorting/rules'
import { type ProductFactory, resolvedProductFactory } from '../../../packages/product-data/factory'
import { isCGroupProduct, isSkuInProductCode } from '../../../packages/product-data/sku'
import { matchSkuTeam, type SkuTeamPrefix } from '../../../packages/product-data/team-prefixes'
import { Button, EmptyState, Input, SelectField, StatusBadge } from './components/ui'
import { packPath } from './order-sorting-queries'
import {
  ErrorBox,
  Loading,
  Notice,
  PageLink,
  Panel,
  request,
  useAccess,
  useData,
  useGo,
  useLocation,
} from './ui'
import './fulfillment-pack.css'

type Summary = ReturnType<FulfillmentPackages['summary']>
type DispatchDay = Awaited<ReturnType<FulfillmentDispatch['list']>>
type ExportHistory = Awaited<ReturnType<FulfillmentDispatch['history']>>
type ExportEntry = ExportHistory[number]
type RecentDates = Awaited<ReturnType<PackOrders['recentDates']>>
type BatchDate = Awaited<ReturnType<PackOrders['orderDateForBatch']>>
const exportFile = (id: string) => '/api' + packPath + '/dispatch-files/' + encodeURIComponent(id)
const orderDate = (value: string | null | undefined) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value ? value : null
}
const storedOrderDate = (key: string) => {
  try {
    return orderDate(sessionStorage.getItem(key))
  } catch {
    return null
  }
}
const isPreparing = (entry: ExportEntry) => ['queued', 'preparing', 'cooldown'].includes(entry.state)
const orderStates = { pending: '待发', reserved: '生成中', shipped: '已导出', skipped: '不发' } as const
const exportStates = {
  queued: '已加入后台队列',
  preparing: '正在准备主图、标签和备货单',
  cooldown: '后台继续准备资料',
  ready: '工作包已生成',
  failed: '生成未完成',
} as const
const exportLabel = (entry: ExportEntry) =>
  entry.factoryOrderDate ? `工厂下单 ${entry.factoryOrderDate}` : exportStates[entry.state]

async function encodeExcel(file: File) {
  if (!/\.xlsx$/i.test(file.name) || !file.size || file.size > 12_000_000)
    throw new Error('请选择 12 MB 以内的 Seller Flex .xlsx 订单。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 32768)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 32768))
  return btoa(text)
}

function OrderThumbnail({ sku }: { sku: string }) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!failed || attempt >= 4) return
    const timer = window.setTimeout(
      () => {
        setAttempt((value) => value + 1)
        setFailed(false)
      },
      7000 + attempt * 2500,
    )
    return () => window.clearTimeout(timer)
  }, [failed, attempt])
  return (
    <span className="dispatch-thumbnail">
      {failed ? (
        <ImageIcon aria-label="主图暂未缓存" size={17} />
      ) : (
        <img
          src={'/api' + packPath + '/dispatch-images/' + encodeURIComponent(sku) + '?preview=' + attempt}
          alt={sku + ' 主图'}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}

export function FulfillmentPackPanel() {
  const { edit, session } = useAccess()
  const { params, url } = useLocation()
  const go = useGo()
  const queryClient = useQueryClient()
  const storageKey = 'pack-order-date:' + (session?.id ?? '')
  const explicitDate = orderDate(params.get('packDate'))
  const hint = params.get('packBatch')
  const batchId = !explicitDate && hint && /^[a-f\d-]{36}$/i.test(hint) ? hint : null
  const preferredDate = !batchId && session ? storedOrderDate(storageKey) : null
  const batchDate = useData<BatchDate>(packPath + '/' + batchId + '/order-date', Boolean(batchId))
  const linkedDate = orderDate(batchDate.data?.date)
  const resolvingLink = Boolean(batchId && batchDate.isPending)
  const recent = useData<RecentDates>(packPath + '/recent-dates')
  const discoveredDate = linkedDate ?? preferredDate ?? recent.data?.[0]?.date
  const date = explicitDate ?? discoveredDate ?? ''
  const discovering = !date && recent.isPending
  const hasDate = Boolean(date) && !resolvingLink
  const dayPath = packPath + '/days/' + date + '/dispatch'
  const day = useData<DispatchDay>(dayPath, hasDate)
  const historyPath = dayPath + '/history'
  const history = useQuery({
    queryKey: [historyPath],
    queryFn: () => request<ExportHistory>(historyPath),
    enabled: hasDate,
    refetchInterval: (query) => (query.state.data?.some(isPreparing) ? 3000 : false),
    refetchIntervalInBackground: true,
  })
  const [source, setSource] = useState<File | null>(null)
  const [inputKey, setInputKey] = useState(0)
  const [error, setError] = useState<Error | null>(null)
  const [busy, setBusy] = useState<'import' | 'export' | 'skip' | null>(null)
  const [message, setMessage] = useState('')
  const [justImported, setJustImported] = useState<string | null>(null)
  const [checklist, setChecklist] = useState<{ date: string; ids: Set<string> }>({
    date: '',
    ids: new Set(),
  })
  const [craft, setCraft] = useState('')
  const [factory, setFactory] = useState('')
  const [orderSearch, setOrderSearch] = useState('')
  const [status, setStatus] = useState<keyof typeof orderStates>('pending')
  const [limit, setLimit] = useState(80)
  const input = useRef<HTMLInputElement>(null)
  const requestedDownloads = useRef(new Set<string>())
  const orders = day.data?.lines ?? []
  const pendingIds = new Set(
    orders.filter((row) => row.state === 'pending').map((row) => row.transferId),
  )
  const selected =
    checklist.date === date
      ? new Set([...checklist.ids].filter((id) => pendingIds.has(id)))
      : new Set<string>()
  const term = orderSearch.trim().toLowerCase()
  const factoryOptions = [...new Set<string>(orders.map((row) => row.factory ?? '待核对'))].sort()
  const scoped = orders.filter(
    (row) =>
      row.state === status &&
      (!craft || craft === (row.craft ?? '待核对')) &&
      (!factory || factory === (row.factory ?? '待核对')) &&
      (!term ||
        [row.sku, row.fnsku, row.transferId, row.title].some((value) =>
          value?.toLowerCase().includes(term),
        )),
  )
  const scopedRows = new Set(scoped)
  const filteredIds = [...new Set(scoped.map((row) => row.transferId))]
  const allFilteredSelected = filteredIds.every((id) => selected.has(id))
  const selectedRows = orders.filter((row) => selected.has(row.transferId))
  const outsideFilter = selectedRows.filter((row) => !scopedRows.has(row)).length
  const exports = history.data ?? []
  const active = exports.filter(isPreparing)
  const latestReady = exports.find((entry) => entry.state === 'ready')
  const otherExports = exports.filter((entry) => entry.id !== latestReady?.id)
  const finished = history.data
    ?.filter((item) => !isPreparing(item))
    .map((item) => item.id + item.state)
    .join(',')
  const refetchDay = day.refetch
  useEffect(() => {
    if (finished) void refetchDay()
  }, [finished, refetchDay])
  useEffect(() => {
    for (const job of history.data ?? []) {
      if (isPreparing(job) || !requestedDownloads.current.delete(job.id) || job.state !== 'ready')
        continue
      const link = document.createElement('a')
      link.href = exportFile(job.id)
      link.download = job.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
    }
  }, [history.data])

  const selectDate = useCallback(
    (value: string, replace = false, remember = true) => {
      if (!orderDate(value)) return
      if (remember && session) {
        try {
          sessionStorage.setItem(storageKey, value)
        } catch {
          /* The URL still preserves the date. */
        }
      }
      const target = new URL(url, window.location.origin)
      target.searchParams.set('packDate', value)
      target.searchParams.delete('packBatch')
      target.searchParams.delete('factoryDay')
      const next = target.pathname + target.search + target.hash
      if (next !== url) go(next, replace)
    },
    [go, session, storageKey, url],
  )
  useEffect(() => {
    if (!explicitDate && !resolvingLink && discoveredDate) {
      if (linkedDate) setJustImported(linkedDate)
      selectDate(discoveredDate, true, Boolean(linkedDate))
    }
  }, [discoveredDate, explicitDate, linkedDate, resolvingLink, selectDate])

  function changeDate(next: string) {
    setChecklist({ date: '', ids: new Set() })
    setStatus('pending')
    setCraft('')
    setFactory('')
    setOrderSearch('')
    setLimit(80)
    setError(null)
    setMessage('')
    selectDate(next)
  }

  function choose(ids: string[], checked: boolean) {
    const next = new Set(selected)
    for (const id of ids) {
      if (checked) next.add(id)
      else next.delete(id)
    }
    setChecklist({ date, ids: next })
  }

  function invertFilteredSelection() {
    const next = new Set(selected)
    for (const id of filteredIds) {
      if (next.has(id)) next.delete(id)
      else next.add(id)
    }
    setChecklist({ date, ids: next })
  }

  async function act(action: NonNullable<typeof busy>, operation: () => Promise<void>) {
    setBusy(action)
    setError(null)
    try {
      await operation()
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('操作失败。'))
    } finally {
      setBusy(null)
    }
  }

  async function importExcel() {
    if (!source) return
    await act('import', async () => {
      const batch = await request<Summary>(packPath + '/manual-import', {
        requestId: crypto.randomUUID(),
        filename: source.name,
        base64: await encodeExcel(source),
      })
      setSource(null)
      setInputKey((key) => key + 1)
      changeDate(batch.date)
      setJustImported(batch.date)
      setMessage(
        batch.newRows
          ? `已合并 ${batch.newRows} 条新明细，跳过 ${batch.skippedRows} 条重复。`
          : '订单已核对，本次没有新增明细。',
      )
      const importedDay = [packPath + '/days/' + batch.date + '/dispatch']
      await queryClient.cancelQueries({ queryKey: importedDay, exact: true })
      await Promise.all([
        recent.refetch(),
        queryClient.invalidateQueries({ queryKey: importedDay, exact: true }),
      ])
    })
  }

  async function submit(skip = false) {
    if (!selected.size || status !== 'pending') return
    if (skip && !window.confirm(`将选中的 ${selected.size} 个订单标记为「不发」？`)) return
    await act(skip ? 'skip' : 'export', async () => {
      const input = { ids: [...selected] }
      await Promise.all([
        queryClient.cancelQueries({ queryKey: [dayPath], exact: true }),
        queryClient.cancelQueries({ queryKey: [historyPath], exact: true }),
      ])
      if (skip) {
        await request(dayPath + '/skip', input)
        setChecklist({ date, ids: new Set() })
        setMessage('所选订单已标记为不发。')
      } else {
        const job = await request<ExportEntry>(dayPath, input)
        requestedDownloads.current.add(job.id)
        queryClient.setQueryData<ExportHistory>([historyPath], (previous) => [
          job,
          ...(previous ?? []).filter((entry) => entry.id !== job.id),
        ])
        setMessage('')
      }
      queryClient.setQueryData<DispatchDay>(
        [dayPath],
        (previous) =>
          previous && {
            ...previous,
            lines: previous.lines.map((row) =>
              selected.has(row.transferId) ? { ...row, state: skip ? 'skipped' : 'reserved' } : row,
            ),
          },
      )
      await Promise.all([day.refetch(), history.refetch()])
    })
  }

  const selectedUnits = selectedRows.reduce((total, row) => total + row.units, 0)
  const waiting = active.length > 0 || busy === 'export'
  const loading = resolvingLink || discovering || day.isLoading
  const canSelect = edit && status === 'pending'
  return (
    <div className="stack fulfillment-workbench">
      <ErrorBox
        error={error || day.error || recent.error || batchDate.error || history.error}
        retry={
          history.error
            ? () => {
                void history.refetch()
              }
            : undefined
        }
      />
      {edit && (
        <form
          className="panel fulfillment-import"
          aria-label="导入 Seller Flex 订单"
          onSubmit={(event) => {
            event.preventDefault()
            void importExcel()
          }}
        >
          <input
            ref={input}
            key={inputKey}
            className="fulfillment-file-input"
            type="file"
            accept=".xlsx"
            aria-label="选择 Seller Flex 订单 Excel"
            tabIndex={-1}
            disabled={!!busy}
            onChange={(event) => {
              setSource(event.target.files?.[0] ?? null)
              setMessage('')
              setError(null)
            }}
          />
          <button
            type="button"
            className="fulfillment-file-trigger"
            disabled={!!busy}
            onClick={() => input.current?.click()}
          >
            {source ? (
              <FileSpreadsheet size={16} aria-hidden="true" />
            ) : (
              <Upload size={16} aria-hidden="true" />
            )}
            <strong className="fulfillment-file-name" title={source?.name}>
              {source?.name ?? '选择 Seller Flex 订单 Excel'}
            </strong>
            {source && <span className="fulfillment-file-cta">更换</span>}
          </button>
          <button
            type="submit"
            className="primary fulfillment-import-action"
            disabled={!source || !!busy}
          >
            {busy === 'import' ? '正在导入…' : '导入去重并分解'}
          </button>
        </form>
      )}
      <section className="panel dispatch-panel" aria-label="订单清单">
        <div className="panel-body stack">
          <fieldset className="dispatch-filters dispatch-order-filters" aria-label="订单筛选">
            <label className="dispatch-date">
              Flex 要求发货日{' '}
              <input
                type="date"
                value={date}
                disabled={!!busy}
                onChange={(event) => changeDate(event.target.value)}
              />
            </label>
            {!!recent.data?.length && (
              <label>
                最近 Flex 日期{' '}
                <select
                  value={recent.data.some((item) => item.date === date) ? date : ''}
                  disabled={!!busy}
                  onChange={(event) => changeDate(event.target.value)}
                >
                  <option value="" disabled>
                    选择日期
                  </option>
                  {recent.data.map((item) => (
                    <option key={item.date} value={item.date}>
                      {item.date}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="product-filter-search">
              搜索订单{' '}
              <span>
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  placeholder="SKU、调拨单号或商品名称"
                  value={orderSearch}
                  disabled={!!busy || !date}
                  onChange={(event) => {
                    setOrderSearch(event.target.value)
                    setLimit(80)
                  }}
                />
              </span>
            </label>
            <label>
              工艺{' '}
              <select
                value={craft}
                disabled={!!busy || !date}
                onChange={(event) => {
                  setCraft(event.target.value)
                  setLimit(80)
                }}
              >
                <option value="">全部工艺</option>
                {['UV', '水晶标', '烫画', '帆布画', '待核对'].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label>
              工厂{' '}
              <select
                value={factory}
                disabled={!!busy || !date}
                onChange={(event) => {
                  setFactory(event.target.value)
                  setLimit(80)
                }}
              >
                <option value="">全部工厂</option>
                {factory && !factoryOptions.includes(factory) && <option>{factory}</option>}
                {factoryOptions.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label>
              状态{' '}
              <select
                value={status}
                disabled={!!busy || !date}
                onChange={(event) => {
                  setStatus(event.target.value as typeof status)
                  setLimit(80)
                }}
              >
                {Object.entries(orderStates).map(([value, name]) => (
                  <option value={value} key={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {(term || craft || factory || status !== 'pending') && (
              <button
                type="button"
                className="secondary"
                disabled={!!busy}
                onClick={() => {
                  setOrderSearch('')
                  setCraft('')
                  setFactory('')
                  setStatus('pending')
                  setLimit(80)
                }}
              >
                清除筛选
              </button>
            )}
            {edit && date && (
              <PageLink
                className="btn secondary"
                href={
                  '/product-data?view=rules&packDate=' + encodeURIComponent(date) + '&rulesScope=orders'
                }
              >
                查看分拣规则
              </PageLink>
            )}
          </fieldset>
          {(message || (justImported === date && pendingIds.size > 0)) && (
            <div className="dispatch-next" role="status">
              <Check size={16} aria-hidden="true" />{' '}
              {message || '订单已分解。勾选要发的订单后下载汇总。'}
            </div>
          )}
          {waiting && (
            <div className="dispatch-job" role="status" aria-live="polite">
              <div>
                <strong>
                  {busy === 'export' && !active.length
                    ? '正在提交工作包'
                    : exportStates[active[0]?.state ?? 'preparing']}
                </strong>
                <span>
                  {active.length > 1 ? `${active.length} 个工作包处理中` : '可以继续处理其他订单'}
                </span>
              </div>
              <progress aria-label="工作包生成进度" />
            </div>
          )}
          {latestReady && (
            <div className="dispatch-job dispatch-ready">
              <div>
                <strong>工作包已生成</strong>
                <span>
                  {exportLabel(latestReady)} · {latestReady.count} 个订单
                </span>
                <a className="btn primary" href={exportFile(latestReady.id)}>
                  <Download size={15} aria-hidden="true" /> 下载 ZIP
                </a>
              </div>
            </div>
          )}
          {exports[0]?.state === 'failed' && (
            <Notice>{exports[0].note || '工作包生成未完成，订单仍在待发清单，可重新导出。'}</Notice>
          )}
          {loading ? (
            <Loading />
          ) : (
            <>
              <div className="dispatch-selection">
                <div className="dispatch-selection-main">
                  <span aria-live="polite">
                    <strong>{filteredIds.length} 个订单</strong>
                    <small> · {scoped.length} 条明细</small>
                  </span>
                  {canSelect && (
                    <div className="actions wrap">
                      <button
                        type="button"
                        className={selected.size ? 'secondary' : 'primary'}
                        disabled={allFilteredSelected || !!busy}
                        onClick={() => choose(filteredIds, true)}
                      >
                        全选筛选结果
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!filteredIds.length || !!busy}
                        onClick={invertFilteredSelection}
                      >
                        反选筛选结果
                      </button>
                      {!!selected.size && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={!!busy}
                          onClick={() => setChecklist({ date, ids: new Set() })}
                        >
                          清除选择
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {canSelect && (
                  <div className="dispatch-export-actions">
                    <small aria-live="polite" id="dispatch-selection-summary">
                      {selected.size ? (
                        <>
                          <strong>
                            已选 {selected.size} 单 · {selectedUnits} 件
                          </strong>
                          {outsideFilter ? ` · ${outsideFilter} 条明细在当前筛选之外` : ''}
                        </>
                      ) : pendingIds.size ? (
                        '勾选待发订单后下载'
                      ) : (
                        '该日期暂无待发订单'
                      )}
                    </small>
                    {!!selected.size && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={!!busy}
                        onClick={() => void submit(true)}
                      >
                        标记不发
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary dispatch-download"
                      disabled={!selected.size || !!busy}
                      aria-describedby="dispatch-selection-summary"
                      onClick={() => void submit()}
                    >
                      <Download size={16} aria-hidden="true" /> 下载本日汇总
                    </button>
                  </div>
                )}
              </div>
              {scoped.length ? (
                <div className="table-wrap dispatch-order-table">
                  <table>
                    <thead>
                      <tr>
                        {canSelect && <th scope="col">选择</th>}
                        <th scope="col">主图与 SKU</th>
                        <th scope="col">工艺</th>
                        <th scope="col">工厂</th>
                        <th scope="col">件数</th>
                        <th scope="col">状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scoped.slice(0, limit).map((row) => (
                        <tr
                          key={JSON.stringify([row.transferId, row.sku, row.fnsku])}
                          data-selected={selected.has(row.transferId)}
                        >
                          {canSelect && (
                            <td>
                              <input
                                type="checkbox"
                                aria-label={'选择订单 ' + row.transferId + ' ' + row.sku}
                                checked={selected.has(row.transferId)}
                                disabled={!!busy}
                                onChange={(event) => choose([row.transferId], event.target.checked)}
                              />
                            </td>
                          )}
                          <td>
                            <div className="dispatch-product">
                              <OrderThumbnail sku={row.sku} />
                              <div>
                                <strong>{row.sku}</strong>
                                <small title={row.title}>{row.title || row.fnsku}</small>
                                <small>{row.transferId}</small>
                              </div>
                            </div>
                          </td>
                          <td>{row.craft ?? '待核对'}</td>
                          <td>{row.factory ?? '待核对'}</td>
                          <td>{row.units}</td>
                          <td>
                            <span className="dispatch-state" data-state={row.state}>
                              {orderStates[row.state]}
                            </span>
                            {!!row.pending.length && (
                              <small className="dispatch-review">{row.pending.join('、')}</small>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Notice>
                  {!date
                    ? '请先导入 Seller Flex 订单 Excel。'
                    : orders.length
                      ? '当前筛选下没有订单。'
                      : '这个 Flex 日期没有 C 组订单。'}
                </Notice>
              )}
              {scoped.length > limit && (
                <button
                  type="button"
                  className="secondary dispatch-more"
                  onClick={() => setLimit((value) => value + 80)}
                >
                  显示更多订单
                </button>
              )}
            </>
          )}
        </div>
      </section>
      {!!otherExports.length && (
        <Panel title="导出记录">
          <div className="panel-body dispatch-history">
            {otherExports.map((entry) => (
              <div className="dispatch-history-item" key={entry.id}>
                <div>
                  <strong>{exportLabel(entry)}</strong>
                  <small>
                    {entry.count} 个订单 · {entry.filename}
                  </small>
                  {entry.note && <small>{entry.note}</small>}
                </div>
                {entry.state === 'ready' ? (
                  <a className="btn secondary" href={exportFile(entry.id)}>
                    <Download size={15} aria-hidden="true" /> 下载 ZIP
                  </a>
                ) : (
                  <span className="dispatch-state">{exportStates[entry.state]}</span>
                )}
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  )
}

const factories = ['高璐工厂', '王总工厂', '石狮工厂'] as const
const crafts = ['UV', '水晶标', '烫画', '帆布画'] as const
export const fulfillmentRulePath = '/order-sorting/fulfillment-rules'
type PendingRules = Awaited<ReturnType<FulfillmentPackages['pendingRules']>>

function productRuleRows(products: AttributeRow[], rules: FulfillmentRule[], prefixes: SkuTeamPrefix[]) {
  const rows = new Map(
    rules.map((rule) => [
      rule.code,
      {
        code: rule.code,
        name: '',
        terms: new Set<string>(),
        rule: rule as FulfillmentRule | undefined,
        factory: rule.factory as ProductFactory | null | undefined,
      },
    ]),
  )
  const matchingRules = [...rules].sort((a, b) => b.code.length - a.code.length)
  for (const product of products) {
    const code = String(product[2] ?? '')
      .trim()
      .toUpperCase()
    const group = String(product[0] ?? '')
      .trim()
      .toUpperCase()
    if (!isCGroupProduct(code, group, matchSkuTeam(String(product[3] || code).trim(), prefixes)))
      continue
    const row = rows.get(code) ?? {
      code,
      name: '',
      terms: new Set<string>(),
      factory: undefined,
      rule: matchingRules.find((rule) => isSkuInProductCode(code, rule.code)),
    }
    const name = String(product[4] ?? '').trim()
    row.name ||= name
    row.factory = resolvedProductFactory(product, row.rule) ?? row.factory
    row.terms.add(name.toUpperCase())
    row.terms.add(
      String(product[3] ?? '')
        .trim()
        .toUpperCase(),
    )
    rows.set(code, row)
  }
  return [...rows.values()]
}

export function FulfillmentRulesPanel({
  products,
  prefixes,
  rules,
  canMaintain,
  onMaintain,
}: {
  products?: AttributeRow[]
  prefixes?: SkuTeamPrefix[]
  rules: ReturnType<typeof useData<FulfillmentRule[]>>
  canMaintain: boolean
  onMaintain: (
    code: string,
    sample?: string,
    suggestion?: Pick<FulfillmentRule, 'factory' | 'craft' | 'pod'>,
  ) => void
}) {
  const { edit, session } = useAccess()
  const { params } = useLocation()
  const queryClient = useQueryClient()
  const recent = useData<RecentDates>(packPath + '/recent-dates', edit)
  const [selectedDate, setSelectedDate] = useState('')
  const recentDates = recent.data ?? []
  const date =
    selectedDate ||
    (orderDate(params.get('packDate')) ??
      storedOrderDate('pack-order-date:' + (session?.id ?? '')) ??
      recentDates[0]?.date) ||
    ''
  const pending = useData<PendingRules>(fulfillmentRulePath + '/pending/' + date, edit && Boolean(date))
  const [search, setSearch] = useState('')
  const [factoryFilter, setFactoryFilter] = useState('')
  const [craftFilter, setCraftFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(25)
  const [view, setView] = useState<'catalog' | 'pending'>(() =>
    params.get('rulesScope') === 'orders' ? 'pending' : 'catalog',
  )
  const [inlineDraft, setInlineDraft] = useState<{
    code: string
    factory: ProductFactory | ''
    craft: (typeof crafts)[number] | ''
    pod: boolean
    excluded: boolean
    piecesPerSale: number
    version?: string
  } | null>(null)
  const [inlineBusy, setInlineBusy] = useState(false)
  const [inlineError, setInlineError] = useState<Error | null>(null)
  const [inlineMsg, setInlineMsg] = useState('')
  if (!edit) return null
  const term = search.trim().toUpperCase()
  const allRules = rules.data ?? []
  const catalog = productRuleRows(products ?? [], allRules, prefixes ?? [])

  function openInlineEdit(
    code: string,
    rule?: FulfillmentRule,
    fallbackFactory?: ProductFactory | null,
    suggestion?: Pick<FulfillmentRule, 'factory' | 'craft' | 'pod'>,
  ) {
    setInlineError(null)
    setInlineMsg('')
    const targetCode = rule?.code ?? code
    const base = rule ?? suggestion
    setInlineDraft({
      code: targetCode,
      factory: (base?.factory ?? fallbackFactory ?? '') as ProductFactory | '',
      craft: (base?.craft ?? '') as (typeof crafts)[number] | '',
      pod: Boolean(base?.pod),
      excluded: Boolean(rule?.excluded),
      piecesPerSale: rule?.piecesPerSale ?? 1,
      version: rule?.version,
    })
  }

  async function saveInlineRule() {
    if (!inlineDraft) return
    setInlineBusy(true)
    setInlineError(null)
    setInlineMsg('')
    try {
      const payload = inlineDraft.excluded
        ? {
            code: inlineDraft.code,
            factory: null,
            craft: null,
            pod: false,
            excluded: true,
            version: inlineDraft.version,
          }
        : {
            code: inlineDraft.code,
            factory: inlineDraft.factory || null,
            craft: inlineDraft.craft || null,
            pod: inlineDraft.pod || (inlineDraft.factory === '高璐工厂' && inlineDraft.craft === 'UV'),
            excluded: false,
            piecesPerSale:
              inlineDraft.factory === '高璐工厂'
                ? Math.max(1, Math.round(inlineDraft.piecesPerSale || 1))
                : 1,
            version: inlineDraft.version,
          }
      await request(fulfillmentRulePath, payload)
      setInlineDraft(null)
      setInlineMsg(`已保存 ${inlineDraft.code} 的分拣规则。`)
      await Promise.all([
        rules.refetch(),
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) => String(queryKey[0]).startsWith(fulfillmentRulePath + '/pending/'),
        }),
      ])
    } catch (failure) {
      setInlineError(
        failure instanceof Error ? failure : new Error('保存分拣规则失败，请核对工厂与工艺。'),
      )
    } finally {
      setInlineBusy(false)
    }
  }
  const filtered = Boolean(term || factoryFilter || craftFilter || statusFilter)
  const list = catalog.filter(
    ({ code, terms, rule, factory }) =>
      (!term ||
        code.includes(term) ||
        isSkuInProductCode(term, code) ||
        [...terms].some((value) => value.includes(term))) &&
      (!factoryFilter || factory === factoryFilter) &&
      (!craftFilter || rule?.craft === craftFilter) &&
      (!statusFilter ||
        (statusFilter === 'missing' && !rule) ||
        (statusFilter === 'saved' && rule) ||
        (statusFilter === 'excluded' && rule?.excluded) ||
        (statusFilter === 'pod' && rule?.pod && !rule.excluded)),
  )
  const pageCount = Math.max(1, Math.ceil(list.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  return (
    <section className="product-workspace-card product-rules" aria-label="C 组分拣规则工作区">
      <ErrorBox
        error={inlineError || (view === 'pending' ? recent.error || pending.error : rules.error)}
      />
      {inlineMsg && <Notice success>{inlineMsg}</Notice>}

      <div className="product-top-strip">
        <fieldset className="product-segment" aria-label="分拣规则列表">
          <button type="button" aria-pressed={view === 'catalog'} onClick={() => setView('catalog')}>
            按产品查规则
          </button>
          <button type="button" aria-pressed={view === 'pending'} onClick={() => setView('pending')}>
            订单待补规则
            {pending.data && (
              <span className={pending.data.length ? 'product-gap-tag' : 'product-segment-count'}>
                {pending.data.length}
              </span>
            )}
          </button>
        </fieldset>

        {view === 'catalog' && (
          <fieldset className="unified-pill-strip" aria-label="分拣规则快速筛选">
            <button
              type="button"
              aria-pressed={!statusFilter && !factoryFilter}
              onClick={() => {
                setStatusFilter('')
                setFactoryFilter('')
                setPage(0)
              }}
            >
              全部 <strong>{catalog.length}</strong>
            </button>
            <button
              type="button"
              className="tone-warn"
              aria-pressed={statusFilter === 'missing'}
              onClick={() => {
                setStatusFilter(statusFilter === 'missing' ? '' : 'missing')
                setFactoryFilter('')
                setPage(0)
              }}
            >
              待补规则 <strong>{catalog.filter((item) => !item.rule).length}</strong>
            </button>
            {factories.map((factory) => {
              const count = catalog.filter((item) => item.factory === factory).length
              const active = factoryFilter === factory
              return (
                <button
                  key={factory}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setFactoryFilter(active ? '' : factory)
                    setStatusFilter('')
                    setPage(0)
                  }}
                >
                  {factory.replace('工厂', '')} <strong>{count}</strong>
                </button>
              )
            })}
            <button
              type="button"
              aria-pressed={statusFilter === 'pod'}
              onClick={() => {
                setStatusFilter(statusFilter === 'pod' ? '' : 'pod')
                setFactoryFilter('')
                setPage(0)
              }}
            >
              含八点半{' '}
              <strong>{catalog.filter((item) => item.rule?.pod && !item.rule.excluded).length}</strong>
            </button>
            <button
              type="button"
              aria-pressed={statusFilter === 'excluded'}
              onClick={() => {
                setStatusFilter(statusFilter === 'excluded' ? '' : 'excluded')
                setFactoryFilter('')
                setPage(0)
              }}
            >
              已排除 <strong>{catalog.filter((item) => item.rule?.excluded).length}</strong>
            </button>
          </fieldset>
        )}
      </div>

      {view === 'pending' && (
        <>
          <div className="product-filter-card">
            <div className="product-filter-strip">
              <span className="product-filter-more-item">
                <span>订单日期</span>
                <select
                  className="erp-select erp-select--sm"
                  aria-label="订单日期"
                  value={date}
                  disabled={recent.isLoading || !recentDates.length}
                  onChange={(event) => setSelectedDate(event.target.value)}
                >
                  {!recentDates.some((item) => item.date === date) && (
                    <option value={date}>{date || '暂无导入日期'}</option>
                  )}
                  {recentDates.map((item) => (
                    <option key={item.date} value={item.date}>
                      {item.date}（{item.batchCount} 批）
                    </option>
                  ))}
                </select>
              </span>
              {pending.data && (
                <div className="product-filter-strip-end">
                  <span className="product-results">
                    <strong>{pending.data.length}</strong> 条待补规则
                  </span>
                </div>
              )}
            </div>
          </div>
          {recent.isLoading || (date && pending.isLoading) ? (
            <Loading />
          ) : pending.data?.length ? (
            <div className="erp-table-scroll">
              <table className="erp-table erp-table--compact" aria-label="订单待补规则">
                <thead>
                  <tr>
                    <th>产品代码 / SKU</th>
                    <th>商品</th>
                    <th className="is-numeric">件数</th>
                    <th>参考规则</th>
                    <th className="is-sticky-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pending.data.map((item) => (
                    <tr key={item.code}>
                      <td>
                        <strong className="product-code">{item.code}</strong>
                        {item.skus
                          .filter((sku) => sku !== item.code)
                          .map((sku) => (
                            <span className="pending-sku-sub" key={sku}>
                              {sku}
                            </span>
                          ))}
                      </td>
                      <td>{item.name || '—'}</td>
                      <td className="is-numeric">{item.units}</td>
                      <td>
                        {item.suggestion
                          ? `${item.suggestion.factory} · ${item.suggestion.craft}`
                          : item.relatedCodes.length
                            ? '同系列规则不一致'
                            : '—'}
                        {!!item.relatedCodes.length && (
                          <span className="pending-sku-sub">{item.relatedCodes.join('、')}</span>
                        )}
                      </td>
                      <td className="is-sticky-right">
                        <Button
                          size="xs"
                          variant="primary"
                          disabled={!canMaintain}
                          onClick={() =>
                            onMaintain(item.code, item.skus[0], item.suggestion ?? undefined)
                          }
                        >
                          维护产品资料
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            !pending.error &&
            !recent.error && (
              <Notice>{date ? '该日期的 C 组产品已有分拣规则。' : '暂无已导入的订单。'}</Notice>
            )
          )}
        </>
      )}

      {view === 'catalog' && (
        <>
          <div className="product-filter-card">
            <fieldset className="product-filter-strip" aria-label="规则筛选">
              <div className="product-filter-strip-search">
                <Input
                  size="sm"
                  type="search"
                  aria-label="搜索分拣规则"
                  icon={<Search size={13} aria-hidden="true" />}
                  placeholder="搜索产品代码、SKU 或名称"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value)
                    setPage(0)
                  }}
                  onClear={() => {
                    setSearch('')
                    setPage(0)
                  }}
                />
              </div>
              <SelectField
                size="sm"
                aria-label="工厂筛选"
                value={factoryFilter}
                onChange={(event) => {
                  setFactoryFilter(event.target.value)
                  setPage(0)
                }}
                options={[
                  { value: '', label: '全部工厂' },
                  ...factories.map((factory) => ({ value: factory, label: factory })),
                ]}
              />
              <SelectField
                size="sm"
                aria-label="工艺筛选"
                value={craftFilter}
                onChange={(event) => {
                  setCraftFilter(event.target.value)
                  setPage(0)
                }}
                options={[
                  { value: '', label: '全部工艺' },
                  ...crafts.map((craft) => ({ value: craft, label: craft })),
                ]}
              />
              <SelectField
                size="sm"
                aria-label="范围筛选"
                value={statusFilter}
                onChange={(event) => {
                  setStatusFilter(event.target.value)
                  setPage(0)
                }}
                options={[
                  { value: '', label: '全部状态' },
                  { value: 'missing', label: '待补规则' },
                  { value: 'saved', label: '已有规则' },
                  { value: 'pod', label: '包含八点半' },
                  { value: 'excluded', label: '已排除' },
                ]}
              />
              {filtered && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSearch('')
                    setFactoryFilter('')
                    setCraftFilter('')
                    setStatusFilter('')
                    setPage(0)
                  }}
                >
                  清除筛选
                </Button>
              )}
              <div className="product-filter-strip-end">
                <span className="product-results" aria-live="polite">
                  <strong>{filtered ? `${list.length} / ${catalog.length}` : list.length}</strong> 条记录
                </span>
              </div>
            </fieldset>
          </div>
          {rules.isLoading ? (
            <Loading />
          ) : (
            rules.data && (
              <>
                <div className="erp-table-scroll">
                  <table className="erp-table erp-table--compact" aria-label="C 组产品与分拣规则">
                    <thead>
                      <tr>
                        <th>产品代码</th>
                        <th>名称</th>
                        <th>工厂</th>
                        <th>工艺</th>
                        <th className="is-numeric">采购件数 / 件</th>
                        <th>状态</th>
                        <th className="is-sticky-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list
                        .slice(currentPage * pageSize, (currentPage + 1) * pageSize)
                        .map(({ code, name, rule, factory }) => {
                          const editing = inlineDraft?.code === (rule?.code ?? code)
                          const gaoluUv =
                            editing &&
                            !inlineDraft.excluded &&
                            inlineDraft.factory === '高璐工厂' &&
                            inlineDraft.craft === 'UV'
                          return (
                            <tr key={code} className={editing ? 'is-inline-editing' : undefined}>
                              <td className="product-code">{code}</td>
                              <td>{name || '—'}</td>
                              <td>
                                {editing ? (
                                  <select
                                    className="erp-select erp-select--sm"
                                    aria-label={`选择 ${code} 工厂`}
                                    disabled={inlineBusy || inlineDraft.excluded}
                                    value={inlineDraft.factory}
                                    onChange={(event) => {
                                      const nextFactory = event.target.value as ProductFactory | ''
                                      setInlineDraft({
                                        ...inlineDraft,
                                        factory: nextFactory,
                                        piecesPerSale:
                                          nextFactory === '高璐工厂' ? inlineDraft.piecesPerSale : 1,
                                      })
                                    }}
                                  >
                                    <option value="">选择工厂</option>
                                    {factories.map((f) => (
                                      <option key={f} value={f}>
                                        {f}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  (factory ?? <span className="muted">未设置</span>)
                                )}
                              </td>
                              <td>
                                {editing ? (
                                  <select
                                    className="erp-select erp-select--sm"
                                    aria-label={`选择 ${code} 工艺`}
                                    disabled={inlineBusy || inlineDraft.excluded}
                                    value={inlineDraft.craft}
                                    onChange={(event) => {
                                      const nextCraft = event.target.value as
                                        | (typeof crafts)[number]
                                        | ''
                                      setInlineDraft({
                                        ...inlineDraft,
                                        craft: nextCraft,
                                        pod:
                                          nextCraft === 'UV' ||
                                          (nextCraft === '帆布画' && inlineDraft.pod),
                                      })
                                    }}
                                  >
                                    <option value="">选择工艺</option>
                                    {crafts.map((c) => (
                                      <option key={c} value={c}>
                                        {c}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  (rule?.craft ?? <span className="muted">—</span>)
                                )}
                              </td>
                              <td className="is-numeric">
                                {editing ? (
                                  inlineDraft.excluded ? (
                                    '—'
                                  ) : (
                                    <input
                                      type="number"
                                      min={1}
                                      step={1}
                                      className="erp-input erp-input--sm inline-qty-input"
                                      aria-label={`${code} 采购件数`}
                                      disabled={inlineBusy || inlineDraft.factory !== '高璐工厂'}
                                      value={inlineDraft.piecesPerSale}
                                      onChange={(event) =>
                                        setInlineDraft({
                                          ...inlineDraft,
                                          piecesPerSale: Math.max(1, event.target.valueAsNumber || 1),
                                        })
                                      }
                                    />
                                  )
                                ) : !rule || rule.excluded ? (
                                  '—'
                                ) : (
                                  (rule.piecesPerSale ?? 1)
                                )}
                              </td>
                              <td>
                                {editing ? (
                                  <div className="inline-rule-flags">
                                    <label>
                                      <input
                                        type="checkbox"
                                        disabled={
                                          inlineBusy ||
                                          inlineDraft.excluded ||
                                          gaoluUv ||
                                          (inlineDraft.craft !== 'UV' && inlineDraft.craft !== '帆布画')
                                        }
                                        checked={!inlineDraft.excluded && (inlineDraft.pod || gaoluUv)}
                                        onChange={(event) =>
                                          setInlineDraft({ ...inlineDraft, pod: event.target.checked })
                                        }
                                      />
                                      八点半
                                    </label>
                                    <label>
                                      <input
                                        type="checkbox"
                                        disabled={inlineBusy}
                                        checked={inlineDraft.excluded}
                                        onChange={(event) =>
                                          setInlineDraft({
                                            ...inlineDraft,
                                            excluded: event.target.checked,
                                          })
                                        }
                                      />
                                      排除
                                    </label>
                                  </div>
                                ) : !rule ? (
                                  <StatusBadge tone="warning">待补规则</StatusBadge>
                                ) : (
                                  <div className="actions" style={{ gap: 5 }}>
                                    <StatusBadge
                                      tone={rule.excluded ? 'neutral' : rule.pod ? 'info' : 'success'}
                                      dot={!rule.excluded}
                                    >
                                      {rule.excluded ? '已排除' : rule.pod ? '八点半' : '已有规则'}
                                    </StatusBadge>
                                    {rule.code !== code && (
                                      <span className="muted">匹配 {rule.code}</span>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="is-sticky-right">
                                <div className="actions product-row-actions">
                                  {editing ? (
                                    <>
                                      <Button
                                        size="xs"
                                        variant="primary"
                                        disabled={
                                          inlineBusy ||
                                          (!inlineDraft.excluded &&
                                            (!inlineDraft.factory || !inlineDraft.craft))
                                        }
                                        onClick={() => void saveInlineRule()}
                                      >
                                        {inlineBusy ? '保存中…' : '保存'}
                                      </Button>
                                      <Button
                                        size="xs"
                                        disabled={inlineBusy}
                                        onClick={() => setInlineDraft(null)}
                                      >
                                        取消
                                      </Button>
                                    </>
                                  ) : (
                                    <>
                                      <Button
                                        size="xs"
                                        variant={rule ? 'secondary' : 'primary'}
                                        disabled={!canMaintain || inlineBusy}
                                        onClick={() => openInlineEdit(code, rule, factory)}
                                      >
                                        {rule ? '改规则' : '配规则'}
                                      </Button>
                                      <Button
                                        size="xs"
                                        disabled={!canMaintain || inlineBusy}
                                        onClick={() => onMaintain(rule?.code ?? code)}
                                      >
                                        完整资料
                                      </Button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      {!list.length && (
                        <tr>
                          <td colSpan={7} style={{ whiteSpace: 'normal', padding: 0 }}>
                            <EmptyState
                              kind={filtered ? 'filtered' : 'empty'}
                              title={filtered ? '当前筛选下没有产品或规则' : '暂无 C 组产品和规则'}
                              action={
                                filtered ? (
                                  <Button
                                    size="sm"
                                    onClick={() => {
                                      setSearch('')
                                      setFactoryFilter('')
                                      setCraftFilter('')
                                      setStatusFilter('')
                                      setPage(0)
                                    }}
                                  >
                                    清除筛选
                                  </Button>
                                ) : undefined
                              }
                            />
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {list.length > 0 && (
                  <div className="erp-table-foot">
                    <span>
                      第 {currentPage * pageSize + 1}–
                      {Math.min(list.length, (currentPage + 1) * pageSize)} 条 / 共 {list.length} 条
                    </span>
                    <div className="erp-table-pager">
                      <SelectField
                        size="sm"
                        aria-label="每页显示条数"
                        value={String(pageSize)}
                        onChange={(event) => {
                          setPageSize(Number(event.target.value))
                          setPage(0)
                        }}
                        options={[25, 50, 100].map((n) => ({
                          value: String(n),
                          label: `${n} 条 / 页`,
                        }))}
                      />
                      <Button size="sm" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>
                        <ChevronLeft size={14} aria-hidden="true" /> 上一页
                      </Button>
                      <span>
                        {currentPage + 1} / {pageCount}
                      </span>
                      <Button
                        size="sm"
                        disabled={currentPage + 1 >= pageCount}
                        onClick={() => setPage(currentPage + 1)}
                      >
                        下一页 <ChevronRight size={14} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )
          )}
        </>
      )}
    </section>
  )
}
