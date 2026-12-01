import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, FileSpreadsheet, Image as ImageIcon, Plus, Upload } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FulfillmentDispatch } from '../../../packages/order-sorting/fulfillment-dispatch'
import type { FulfillmentPackages } from '../../../packages/order-sorting/fulfillment-package'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import type { PackOrders } from '../../../packages/order-sorting/pack-service'
import { ErrorBox, Loading, Notice, Panel, request, useAccess, useData, useGo, useLocation } from './ui'
import './fulfillment-pack.css'

type Summary = ReturnType<FulfillmentPackages['summary']>
type DispatchDay = Awaited<ReturnType<FulfillmentDispatch['list']>>
type ExportHistory = Awaited<ReturnType<FulfillmentDispatch['history']>>
type ExportEntry = ExportHistory[number]
type RecentDates = Awaited<ReturnType<PackOrders['recentDates']>>
type BatchDate = Awaited<ReturnType<PackOrders['orderDateForBatch']>>
const packPath = '/order-sorting/pack'
const exportFile = (id: string) => '/api' + packPath + '/dispatch-files/' + encodeURIComponent(id)
const orderDate = (value: string | null | undefined) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value ? value : null
}
const storedOrderDate = (key: string) => {
  try { return orderDate(sessionStorage.getItem(key)) } catch { return null }
}
const isPreparing = (entry: ExportEntry) => ['queued', 'preparing', 'cooldown'].includes(entry.state)
const orderStates = { pending: '待发', reserved: '生成中', shipped: '已导出', skipped: '不发' } as const
const exportStates = { queued: '已加入后台队列', preparing: '正在准备主图、标签和备货单', cooldown: '后台继续准备资料',
  ready: '工作包已生成', failed: '生成未完成' } as const
const exportLabel = (entry: ExportEntry) => entry.factoryOrderDate
  ? `工厂下单 ${entry.factoryOrderDate}`
  : exportStates[entry.state]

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
    const timer = window.setTimeout(() => { setAttempt(value => value + 1); setFailed(false) }, 7000 + attempt * 2500)
    return () => window.clearTimeout(timer)
  }, [failed, attempt])
  return <span className="dispatch-thumbnail">{failed ? <ImageIcon aria-label="主图暂未缓存" size={17} /> :
    <img src={'/api' + packPath + '/dispatch-images/' + encodeURIComponent(sku) + '?preview=' + attempt}
      alt={sku + ' 主图'} loading="lazy" onError={() => setFailed(true)} />}</span>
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
    queryKey: [historyPath], queryFn: () => request<ExportHistory>(historyPath), enabled: hasDate,
    refetchInterval: query => query.state.data?.some(isPreparing) ? 3000 : false,
  })
  const [source, setSource] = useState<File | null>(null)
  const [inputKey, setInputKey] = useState(0)
  const [error, setError] = useState<Error | null>(null)
  const [busy, setBusy] = useState<'import' | 'export' | 'skip' | null>(null)
  const [message, setMessage] = useState('')
  const [justImported, setJustImported] = useState<string | null>(null)
  const [checklist, setChecklist] = useState<{ date: string; ids: Set<string> }>({ date: '', ids: new Set() })
  const [craft, setCraft] = useState('')
  const [status, setStatus] = useState<keyof typeof orderStates>('pending')
  const [limit, setLimit] = useState(80)
  const input = useRef<HTMLInputElement>(null)
  const requestedDownloads = useRef(new Set<string>())
  const orders = day.data?.lines ?? []
  const pendingIds = new Set(orders.filter(row => row.state === 'pending').map(row => row.transferId))
  const selected = checklist.date === date ? new Set([...checklist.ids].filter(id => pendingIds.has(id))) : new Set<string>()
  const scoped = orders.filter(row => row.state === status && (!craft || craft === (row.craft ?? '待核对')))
  const scopedRows = new Set(scoped)
  const filteredIds = [...new Set(scoped.map(row => row.transferId))]
  const allFilteredSelected = filteredIds.every(id => selected.has(id))
  const selectedRows = orders.filter(row => selected.has(row.transferId))
  const outsideFilter = selectedRows.filter(row => !scopedRows.has(row)).length
  const exports = history.data ?? []
  const active = exports.filter(isPreparing)
  const latestReady = exports.find(entry => entry.state === 'ready')
  const otherExports = exports.filter(entry => entry.id !== latestReady?.id)
  const finished = history.data?.filter(item => !isPreparing(item)).map(item => item.id + item.state).join(',')
  const refetchDay = day.refetch
  useEffect(() => { if (finished) void refetchDay() }, [finished, refetchDay])
  useEffect(() => {
    for (const job of history.data ?? []) {
      if (isPreparing(job) || !requestedDownloads.current.delete(job.id) || job.state !== 'ready') continue
      const link = document.createElement('a')
      link.href = exportFile(job.id)
      link.download = job.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
    }
  }, [history.data])

  const selectDate = useCallback((value: string, replace = false, remember = true) => {
    if (!orderDate(value)) return
    if (remember && session) {
      try { sessionStorage.setItem(storageKey, value) } catch { /* The URL still preserves the date. */ }
    }
    const target = new URL(url, window.location.origin)
    target.searchParams.set('packDate', value)
    target.searchParams.delete('packBatch')
    target.searchParams.delete('factoryDay')
    const next = target.pathname + target.search + target.hash
    if (next !== url) go(next, replace)
  }, [go, session, storageKey, url])
  useEffect(() => {
    if (!explicitDate && !resolvingLink && discoveredDate) {
      if (linkedDate) setJustImported(linkedDate)
      selectDate(discoveredDate, true, Boolean(linkedDate))
    }
  }, [discoveredDate, explicitDate, linkedDate, resolvingLink, selectDate])

  function changeDate(next: string) {
    setChecklist({ date: '', ids: new Set() })
    setStatus('pending')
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
    try { await operation() }
    catch (failure) { setError(failure instanceof Error ? failure : new Error('操作失败。')) }
    finally { setBusy(null) }
  }

  async function importExcel() {
    if (!source) return
    await act('import', async () => {
      const batch = await request<Summary>(packPath + '/manual-import', {
        requestId: crypto.randomUUID(), filename: source.name, base64: await encodeExcel(source),
      })
      setSource(null)
      setInputKey(key => key + 1)
      setStatus('pending')
      setCraft('')
      changeDate(batch.date)
      setJustImported(batch.date)
      setMessage(batch.newRows ? `已合并 ${batch.newRows} 条新明细，跳过 ${batch.skippedRows} 条重复。` : '订单已核对，本次没有新增明细。')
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
      await Promise.all([queryClient.cancelQueries({ queryKey: [dayPath], exact: true }),
        queryClient.cancelQueries({ queryKey: [historyPath], exact: true })])
      if (skip) {
        await request(dayPath + '/skip', input)
        setChecklist({ date, ids: new Set() })
        setMessage('所选订单已标记为不发。')
      } else {
        const job = await request<ExportEntry>(dayPath, input)
        requestedDownloads.current.add(job.id)
        queryClient.setQueryData<ExportHistory>([historyPath], previous =>
          [job, ...(previous ?? []).filter(entry => entry.id !== job.id)])
        setMessage('')
      }
      queryClient.setQueryData<DispatchDay>([dayPath], previous => previous && ({
        ...previous,
        lines: previous.lines.map(row => selected.has(row.transferId)
          ? { ...row, state: skip ? 'skipped' : 'reserved' } : row),
      }))
      await Promise.all([day.refetch(), history.refetch()])
    })
  }

  const selectedUnits = selectedRows.reduce((total, row) => total + row.units, 0)
  const waiting = active.length > 0 || busy === 'export'
  const loading = resolvingLink || discovering || day.isLoading
  const canSelect = edit && status === 'pending'
  return <div className="stack fulfillment-workbench">
    <ErrorBox error={error || day.error || recent.error || batchDate.error || history.error}
      retry={history.error ? () => { void history.refetch() } : undefined} />
    {edit && <form className="panel fulfillment-import" aria-label="导入 Seller Flex 订单"
      onSubmit={event => { event.preventDefault(); void importExcel() }}>
        <input ref={input} key={inputKey} className="fulfillment-file-input" type="file" accept=".xlsx"
          aria-label="选择 Seller Flex 订单 Excel" tabIndex={-1} disabled={!!busy} onChange={event => {
            setSource(event.target.files?.[0] ?? null); setMessage(''); setError(null)
          }} />
        <button type="button" className="fulfillment-file-trigger" disabled={!!busy} onClick={() => input.current?.click()}>
          {source ? <FileSpreadsheet size={16} aria-hidden="true" /> : <Upload size={16} aria-hidden="true" />}
          <strong className="fulfillment-file-name" title={source?.name}>{source?.name ?? '选择 Seller Flex 订单 Excel'}</strong>
          {source && <span className="fulfillment-file-cta">更换</span>}
        </button>
        <button type="submit" className="primary fulfillment-import-action" disabled={!source || !!busy}>
          {busy === 'import' ? '正在导入…' : '导入去重并分解'}
        </button>
    </form>}
    <section className="panel dispatch-panel" aria-label="订单清单">
      <div className="panel-body stack">
        <div className="dispatch-filters">
          <label className="dispatch-date">Flex 要求发货日 <input type="date" value={date} disabled={!!busy} onChange={event => changeDate(event.target.value)} /></label>
          {!!recent.data?.length && <label>最近 Flex 日期 <select value={recent.data.some(item => item.date === date) ? date : ''} disabled={!!busy}
            onChange={event => changeDate(event.target.value)}>
            <option value="" disabled>选择日期</option>
            {recent.data.map(item => <option key={item.date} value={item.date}>{item.date}</option>)}
          </select></label>}
          <label>工艺 <select value={craft} disabled={!!busy || !date} onChange={event => { setCraft(event.target.value); setLimit(80) }}>
            <option value="">全部工艺</option>
            {['UV', '水晶标', '烫画', '帆布画', '待核对'].map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label>状态 <select value={status} disabled={!!busy || !date}
            onChange={event => { setStatus(event.target.value as typeof status); setLimit(80) }}>
            {Object.entries(orderStates).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
          </select></label>
        </div>
        {(message || (justImported === date && pendingIds.size > 0)) && <div className="dispatch-next" role="status">
          <Check size={16} aria-hidden="true" /> {message || '订单已分解。勾选要发的订单后下载汇总。'}
        </div>}
        {waiting && <div className="dispatch-job" role="status" aria-live="polite">
          <div><strong>{busy === 'export' && !active.length ? '正在提交工作包' : exportStates[active[0]?.state ?? 'preparing']}</strong>
            <span>{active.length > 1 ? `${active.length} 个工作包处理中` : '可以继续处理其他订单'}</span></div>
          <progress aria-label="工作包生成进度" />
        </div>}
        {latestReady && <div className="dispatch-job dispatch-ready">
          <div><strong>{exportLabel(latestReady)}</strong>
            <span>{latestReady.count} 个订单已导出</span>
            <a className="btn primary" href={exportFile(latestReady.id)}>
              <Download size={15} aria-hidden="true" /> 下载 ZIP</a>
          </div>
        </div>}
        {exports[0]?.state === 'failed' && <Notice>{exports[0].note || '工作包生成未完成，订单仍在待发清单，可重新导出。'}</Notice>}
        {loading ? <Loading /> : <>
          <div className="dispatch-selection">
            <div className="dispatch-selection-main">
              <strong>C 组订单</strong>
              <small>{scoped.length} 条明细 · {filteredIds.length} 个订单</small>
              {canSelect && <div className="actions wrap">
                <button type="button" className={selected.size ? 'secondary' : 'primary'}
                  disabled={allFilteredSelected || !!busy} onClick={() => choose(filteredIds, true)}>全选筛选结果</button>
                <button type="button" className="secondary" disabled={!filteredIds.length || !!busy}
                  onClick={invertFilteredSelection}>反选筛选结果</button>
                {!!selected.size && <button type="button" className="secondary" disabled={!!busy}
                  onClick={() => setChecklist({ date, ids: new Set() })}>清除选择</button>}
              </div>}
            </div>
            {canSelect && <div className="dispatch-export-actions">
              <small aria-live="polite" id="dispatch-selection-summary">{selected.size
                ? <><strong>已选 {selected.size} 单 · {selectedUnits} 件</strong>{outsideFilter ? ` · ${outsideFilter} 条明细在当前筛选之外` : ''}</>
                : pendingIds.size ? '勾选待发订单后下载' : '该日期暂无待发订单'}</small>
              {!!selected.size && <button type="button" className="secondary" disabled={!!busy}
                onClick={() => void submit(true)}>标记不发</button>}
              <button type="button" className="primary dispatch-download" disabled={!selected.size || !!busy}
                aria-describedby="dispatch-selection-summary" onClick={() => void submit()}>
                <Download size={16} aria-hidden="true" /> 下载本日汇总
              </button>
            </div>}
          </div>
          {scoped.length ? <div className="table-wrap dispatch-order-table"><table>
            <thead><tr>{canSelect && <th scope="col">选择</th>}<th scope="col">主图与 SKU</th>
              <th scope="col">工艺</th><th scope="col">工厂</th><th scope="col">件数</th><th scope="col">状态</th></tr></thead>
            <tbody>{scoped.slice(0, limit).map(row => <tr key={JSON.stringify([row.transferId, row.sku, row.fnsku])} data-selected={selected.has(row.transferId)}>
              {canSelect && <td><input type="checkbox" aria-label={'选择订单 ' + row.transferId + ' ' + row.sku}
                checked={selected.has(row.transferId)} disabled={!!busy} onChange={event => choose([row.transferId], event.target.checked)} /></td>}
              <td><div className="dispatch-product"><OrderThumbnail sku={row.sku} /><div>
                <strong>{row.sku}</strong><small title={row.title}>{row.title || row.fnsku}</small><small>{row.transferId}</small>
              </div></div></td>
              <td>{row.craft ?? '待核对'}</td><td>{row.factory ?? '待核对'}</td><td>{row.units}</td>
              <td><span className="dispatch-state" data-state={row.state}>{orderStates[row.state]}</span>
                {!!row.pending.length && <small className="dispatch-review">{row.pending.join('、')}</small>}</td>
            </tr>)}</tbody>
          </table></div> : <Notice>{!date ? '请先导入 Seller Flex 订单 Excel。'
            : orders.length ? '当前筛选下没有订单。' : '这个 Flex 日期没有 C 组订单。'}</Notice>}
          {scoped.length > limit && <button type="button" className="secondary dispatch-more" onClick={() => setLimit(value => value + 80)}>
            显示更多订单
          </button>}
        </>}
      </div>
    </section>
    {!!otherExports.length && <Panel title="导出记录">
      <div className="panel-body dispatch-history">
        {otherExports.map(entry => <div className="dispatch-history-item" key={entry.id}>
          <div><strong>{exportLabel(entry)}</strong>
            <small>{entry.count} 个订单 · {entry.filename}</small>
            {entry.note && <small>{entry.note}</small>}</div>
          {entry.state === 'ready' ? <a className="btn secondary" href={exportFile(entry.id)}>
            <Download size={15} aria-hidden="true" /> 下载 ZIP</a> : <span className="dispatch-state">{exportStates[entry.state]}</span>}
        </div>)}
      </div>
    </Panel>}
  </div>
}

const factories = ['高璐工厂', '王总工厂', '石狮工厂'] as const
const crafts = ['UV', '水晶标', '烫画', '帆布画'] as const
const empty: FulfillmentRule = { code: '', factory: null, craft: null, pod: false, excluded: false }
const rulePath = '/order-sorting/fulfillment-rules'
type PendingRules = Awaited<ReturnType<FulfillmentPackages['pendingRules']>>

export function FulfillmentRulesPanel() {
  const { admin, session } = useAccess()
  const { params } = useLocation()
  const rules = useData<FulfillmentRule[]>(rulePath, admin)
  const recent = useData<RecentDates>(packPath + '/recent-dates', admin)
  const [selectedDate, setSelectedDate] = useState('')
  const recentDates = recent.data ?? []
  const date = selectedDate || (orderDate(params.get('packDate')) ?? storedOrderDate('pack-order-date:' + (session?.id ?? ''))
    ?? recentDates[0]?.date) || ''
  const pending = useData<PendingRules>(rulePath + '/pending/' + date, admin && Boolean(date))
  const [draft, setDraft] = useState<FulfillmentRule | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')
  const [message, setMessage] = useState('')
  if (!admin) return null
  const list = (rules.data ?? []).filter(rule => [rule.code, rule.factory, rule.craft].join(' ').toUpperCase().includes(search.trim().toUpperCase()))
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!draft) return
    setSaving(true)
    setError(null)
    setMessage('')
    try {
      const rule = draft.excluded ? { ...draft, factory: null, craft: null, pod: false } : draft
      const stored = await request<FulfillmentRule>(rulePath, rule)
      await Promise.all([rules.refetch(), ...(date ? [pending.refetch()] : [])])
      setDraft(null)
      setMessage(stored.code + ' 已保存。')
    } catch (failure) { setError(failure instanceof Error ? failure : new Error('规则保存失败。')) }
    finally { setSaving(false) }
  }
  return <Panel title="分拣设置" extra={<button type="button" onClick={() => { setDraft(empty); setMessage('') }} disabled={saving}>
    <Plus size={16} aria-hidden="true" /> 新增分拣规则
  </button>}>
    <div className="panel-body stack">
      <ErrorBox error={error || rules.error || recent.error || pending.error} />
      {message && <Notice success>{message}</Notice>}
      {draft && <form className="stack" onSubmit={submit}>
        <label>产品代码或完整 SKU <input value={draft.code} maxLength={120} required autoFocus
          onChange={event => setDraft({ ...draft, code: event.target.value })} /></label>
        <label>工厂 <select value={draft.factory ?? ''} required={!draft.excluded} disabled={draft.excluded}
          onChange={event => setDraft({ ...draft, factory: (event.target.value || null) as FulfillmentRule['factory'] })}>
          <option value="">选择工厂</option>{factories.map(factory => <option key={factory}>{factory}</option>)}
        </select></label>
        <label>工艺 <select value={draft.craft ?? ''} required={!draft.excluded} disabled={draft.excluded}
          onChange={event => {
            const craft = (event.target.value || null) as FulfillmentRule['craft']
            setDraft({ ...draft, craft, pod: craft === 'UV' ? true : craft === '帆布画' && draft.pod })
          }}>
          <option value="">选择工艺</option>{crafts.map(craft => <option key={craft}>{craft}</option>)}
        </select></label>
        <label><input type="checkbox" checked={draft.pod} disabled={draft.excluded || (draft.craft !== 'UV' && draft.craft !== '帆布画')}
          onChange={event => setDraft({ ...draft, pod: event.target.checked })} /> 同时加入八点半</label>
        <label><input type="checkbox" checked={!!draft.excluded}
          onChange={event => setDraft({ ...draft, excluded: event.target.checked })} /> 排除本商品</label>
        <div className="actions">
          <button type="submit" disabled={saving}>{saving ? '保存中…' : '保存规则'}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => setDraft(null)}>取消</button>
        </div>
      </form>}
      <div className="stack">
        <h3>待补分拣规则</h3>
        <label>订单日期 <select value={date} disabled={recent.isLoading || !recentDates.length}
          onChange={event => setSelectedDate(event.target.value)}>
          {!recentDates.some(item => item.date === date) && <option value={date}>{date || '暂无导入日期'}</option>}
          {recentDates.map(item => <option key={item.date} value={item.date}>{item.date}（{item.batchCount} 批）</option>)}
        </select></label>
        {recent.isLoading || (date && pending.isLoading) ? <Loading /> : pending.data?.length ? <div className="table-wrap"><table>
          <thead><tr><th>产品代码 / SKU</th><th>商品</th><th>件数</th><th>参考规则</th><th>操作</th></tr></thead>
          <tbody>{pending.data.map(item => <tr key={item.code}>
            <td><strong>{item.code}</strong>{item.skus.map(sku => <div key={sku}>{sku}</div>)}</td><td>{item.name || '—'}</td><td>{item.units}</td>
            <td>{item.suggestion ? `${item.suggestion.factory} · ${item.suggestion.craft}` : item.relatedCodes.length ? '同系列规则不一致' : '—'}
              {!!item.relatedCodes.length && <div className="muted">{item.relatedCodes.join('、')}</div>}</td>
            <td><button type="button" className="secondary" disabled={saving} onClick={() => {
              setDraft({ ...empty, ...item.suggestion, code: item.code }); setMessage('')
            }}>补规则</button></td>
          </tr>)}</tbody>
        </table></div> : !pending.error && !recent.error && <Notice>{date ? '该日期的 C 组产品已有分拣规则。' : '暂无已导入的订单。'}</Notice>}
      </div>
      <label>搜索分拣规则 <input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
      {rules.isLoading ? <Loading /> : <div className="table-wrap"><table>
        <thead><tr><th>产品代码</th><th>工厂</th><th>工艺</th><th>八点半</th><th>操作</th></tr></thead>
        <tbody>{list.map(rule => <tr key={rule.code}>
          <td>{rule.code}</td><td>{rule.factory ?? '排除'}</td><td>{rule.craft ?? '—'}</td>
          <td>{rule.pod ? '是' : '—'}</td>
          <td><button type="button" className="secondary" disabled={saving} onClick={() => { setDraft(rule); setMessage('') }}>编辑</button></td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  </Panel>
}
