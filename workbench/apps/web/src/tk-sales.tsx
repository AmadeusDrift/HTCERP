import { Download, Pencil, Plus, Send, Upload } from 'lucide-react'
import { type ChangeEvent, useRef, useState } from 'react'
import type { Session } from './models'
import {
  Badge,
  Dialog,
  ErrorBox,
  Field,
  Form,
  Loading,
  Notice,
  PageLink,
  Panel,
  Title,
  useData,
  useWrite,
} from './ui'
import './tk-sales.css'

type SheetId = 'summary' | 'xizu' | 'zhiwe' | 'hufa'
type ShopName = 'Xizu Home' | 'Zhiwe HOME' | 'Hufa Home'

type SummaryRow = {
  day: string
  hasData: boolean
  orders: number | null
  totalUnits: number | null
  tinQty: number | null
  tinAvgProfit: number | null
  tinProfit: number | null
  brassQty: number | null
  brassAvgProfit: number | null
  brassProfit: number | null
  clockQty: number | null
  clockAvgProfit: number | null
  clockProfit: number | null
  otherQty: number | null
  dayProfit: number | null
  monthProfit: number | null
  cumProfit: number | null
  manualRemark?: string | null
  autoOtherRemark?: string | null
  remark: string | null
}

type SummaryTotals = {
  orders: number
  totalUnits: number
  tinQty: number
  tinAvgProfit: number | null
  tinProfit: number
  brassQty: number
  brassAvgProfit: number | null
  brassProfit: number
  clockQty: number
  clockAvgProfit: number | null
  clockProfit: number
  otherQty: number
  dayProfit: number
  cumProfit: number
}

type ShopRow = {
  day: string
  source: 'manual' | 'synced' | 'empty'
  orders: number | null
  totalUnits: number | null
  tinQty: number | null
  tinUnitProfit: number | null
  tinProfitInherited: boolean
  tinProfit: number | null
  secQty: number | null
  secUnitProfit: number | null
  secProfitInherited: boolean
  secProfit: number | null
  otherQty: number
  dayProfit: number | null
  monthProfit: number | null
  cumProfit: number | null
  manualRemark?: string | null
  autoOtherRemark?: string | null
  remark: string | null
}

type ShopTotals = {
  orders: number
  totalUnits: number
  tinQty: number
  tinAvgProfit: number | null
  tinProfit: number
  secQty: number
  secAvgProfit: number | null
  secProfit: number
  otherQty: number
  dayProfit: number
  cumProfit: number
}

type ShopSheet = {
  meta: {
    id: Exclude<SheetId, 'summary'>
    shop: ShopName
    sheetName: string
    shortLabel: string
    title: string
    secondary: 'brass' | 'clock'
    secondaryLabel: string
  }
  rows: ShopRow[]
  windowTotals: ShopTotals
  allTotals: ShopTotals
  latestUnitProfits: { tin: number | null; sec: number | null }
}

type LedgerResponse = {
  startDay: string
  endDay: string
  windowDays: number
  windowStart: string
  windowEnd: string
  latestDataDay: string | null
  collector: {
    pairedAt: number | null
    syncedAt: number | null
    lastAttemptAt: number | null
    lastState: string | null
    lastErrorCode: string | null
    lastErrorDetail: string | null
    extensionVersion: string | null
  }
  unmatchedItems: { shop: ShopName; name: string; count: number }[]
  summary: {
    meta: { id: 'summary'; sheetName: string; shortLabel: string; title: string }
    rows: SummaryRow[]
    windowTotals: SummaryTotals
    allTotals: SummaryTotals
  }
  shops: Record<Exclude<SheetId, 'summary'>, ShopSheet>
  push: {
    settings: {
      autoPush: boolean
      windowDays: number
      lastPushedDay: string | null
      lastPushedAt: number | null
      lastDeliveryId: string | null
    }
    group: { id: string; name: string; webhookHint: string | null; enabled: boolean } | null
    availableGroups: { id: string; name: string; webhookHint: string | null }[]
    recentDeliveries: {
      id: string
      groupId: string
      trial: boolean
      status: string
      error: string | null
      createdAt: string
      updatedAt: string
    }[]
  }
}

type EditState =
  | { target: 'summary'; day: string; remark: string; autoOtherRemark?: string | null }
  | {
      target: 'shop'
      shop: ShopName
      shopLabel: string
      secondary: 'brass' | 'clock'
      secondaryLabel: string
      day: string
      tinUnitProfit: string
      secUnitProfit: string
      remark: string
      autoOtherRemark?: string | null
      applyForward: boolean
    }

const sheetTabs: { id: SheetId; label: string }[] = [
  { id: 'summary', label: '三店合并汇总' },
  { id: 'xizu', label: '一店 · Xizu' },
  { id: 'zhiwe', label: '二店 · Zhiwe' },
  { id: 'hufa', label: '四店 · Hufa' },
]

const deliveryLabels: Record<string, string> = {
  sent: '已发送',
  queued: '排队中',
  sending: '发送中',
  failed: '发送失败',
  unknown: '结果待核对',
  cancelled: '已取消',
}

function fmtInt(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Math.trunc(value).toLocaleString('en-US')
}

function fmtMoney(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtTime(timestamp: number | string | null | undefined) {
  if (!timestamp) return '未记录'
  return new Date(timestamp).toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong' })
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : Number.NaN
}

function CategoryCell({
  qty,
  unitProfit,
  profit,
  unitLabel = '单利',
}: {
  qty: number | null
  unitProfit: number | null
  profit: number | null
  unitLabel?: string
}) {
  if (qty === null) return <td className="muted">—</td>
  return (
    <td>
      <span className="tk-cell-main">{fmtInt(qty)} 件</span>
      <span className={`tk-cell-sub${(profit ?? 0) < 0 ? ' neg' : ''}`}>
        ¥{fmtMoney(profit ?? 0)}
        {unitProfit !== null ? ` · ${unitLabel} ${fmtMoney(unitProfit)}` : ''}
      </span>
    </td>
  )
}

function AddWecomGroupDialog({
  onClose,
  onAdded,
}: {
  onClose: () => void
  onAdded: (groupId: string) => void
}) {
  const [name, setName] = useState('')
  const [webhookUrl, setWebhookUrl] = useState('')
  const save = useWrite<{ id: string }>(({ id }) => onAdded(id))
  const valid = Boolean(name.trim() && webhookUrl.trim())
  return (
    <Dialog
      title="新增企业微信群 Webhook"
      onClose={() => {
        if (!save.isPending) onClose()
      }}
    >
      <Form
        className="panel-body stack"
        onSubmit={() => {
          if (!valid || save.isPending) return
          save.mutate({
            path: '/group-notifications/groups',
            body: {
              name: name.trim(),
              webhookUrl: webhookUrl.trim(),
              enabled: true,
              tkSales: true,
            },
          })
        }}
      >
        <Field label="群名称">
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：TK 家居三店日报群"
            maxLength={80}
            required
          />
        </Field>
        <Field
          label="群机器人 Webhook 链接"
          hint="在企业微信群添加群机器人后复制完整链接，ERP 加密保存后仅展示尾号。"
        >
          <input
            type="password"
            value={webhookUrl}
            onChange={(event) => setWebhookUrl(event.target.value)}
            placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
            maxLength={512}
            autoComplete="off"
            required
          />
        </Field>
        {save.isError && <ErrorBox error={save.error} />}
        <div className="tk-row-inline" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} disabled={save.isPending}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!valid || save.isPending}>
            {save.isPending ? '保存中…' : '保存并绑定'}
          </button>
        </div>
      </Form>
    </Dialog>
  )
}

export function TkSales() {
  const [activeTab, setActiveTab] = useState<SheetId>('summary')
  const [showAll, setShowAll] = useState(false)
  const [endDay, setEndDay] = useState('')
  const [code, setCode] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [editing, setEditing] = useState<EditState | null>(null)
  const [addingGroup, setAddingGroup] = useState(false)
  const [selectedGroupId, setSelectedGroupId] = useState<string>('')
  const [importNotice, setImportNotice] = useState('')
  const [pushNotice, setPushNotice] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const session = useData<Session>('/session')
  const isAdmin = session.data?.role === 'admin'
  const canEdit = session.data?.role === 'admin' || session.data?.role === 'operator'

  const queryParams = new URLSearchParams({ days: '14' })
  if (showAll) queryParams.set('all', '1')
  if (endDay) queryParams.set('endDay', endDay)
  const ledger = useData<LedgerResponse>(`/tk-sales/ledger?${queryParams.toString()}`, true, 30_000)

  const pair = useWrite<{ code: string }>({
    onDone: ({ code: next }) => {
      setCode(next)
      setCopyStatus('')
    },
    invalidate: [{ prefix: '/tk-sales' }],
  })
  const revoke = useWrite<{ ok: true }>({
    onDone: () => setCode(''),
    invalidate: [{ prefix: '/tk-sales' }],
  })
  const saveEntry = useWrite<{ ok: true }>({
    onDone: () => setEditing(null),
    invalidate: [{ prefix: '/tk-sales/ledger' }],
  })
  const importXlsx = useWrite<{ ledgerRows: number; summaryRemarks: number }>({
    onDone: (res) => {
      setImportNotice(`已导入 ${res.ledgerRows} 条店铺日记录、${res.summaryRemarks} 条主表备注。`)
    },
    invalidate: [{ prefix: '/tk-sales/ledger' }],
  })
  const savePushConfig = useWrite<{ ok: true }>({
    onDone: () => {
      setPushNotice('企微推送配置已更新。')
    },
    invalidate: [{ prefix: '/tk-sales/push' }, { prefix: '/tk-sales/ledger' }],
  })
  const sendPush = useWrite<{
    imagesSent: number
    totalImages: number
    windowStart: string
    windowEnd: string
  }>({
    onDone: (res) => {
      setPushNotice(
        `已向企业微信群发送 ${res.imagesSent}/${res.totalImages} 张报表图（${res.windowStart} ~ ${res.windowEnd}）。`,
      )
    },
    invalidate: [{ prefix: '/tk-sales/push' }],
  })

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopyStatus('已复制，回插件粘贴后点「连接 ERP」。')
    } catch {
      setCopyStatus('请点击上方的配对码，再手动复制。')
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportNotice('')
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') return
      const comma = reader.result.indexOf(',')
      const contentBase64 = comma >= 0 ? reader.result.slice(comma + 1) : reader.result
      importXlsx.mutate({
        path: '/tk-sales/import-xlsx',
        body: { filename: file.name, contentBase64 },
      })
    }
    reader.readAsDataURL(file)
  }

  function submitEdit() {
    if (!editing || saveEntry.isPending) return
    if (editing.target === 'summary') {
      saveEntry.mutate({
        path: '/tk-sales/ledger/entry',
        body: {
          target: 'summary',
          day: editing.day,
          remark: editing.remark.trim() || null,
        },
      })
      return
    }
    const tinUnitProfit = parseOptionalNumber(editing.tinUnitProfit)
    const secUnitProfit = parseOptionalNumber(editing.secUnitProfit)
    if (Number.isNaN(tinUnitProfit) || Number.isNaN(secUnitProfit)) return
    saveEntry.mutate({
      path: '/tk-sales/ledger/entry',
      body: {
        target: 'shop',
        shop: editing.shop,
        day: editing.day,
        tinUnitProfit,
        ...(editing.secondary === 'brass'
          ? { brassUnitProfit: secUnitProfit }
          : { clockUnitProfit: secUnitProfit }),
        remark: editing.remark.trim() || null,
        applyForward: editing.applyForward,
      },
    })
  }

  if (ledger.isPending) return <Loading />
  if (ledger.isError) return <ErrorBox error={ledger.error} retry={() => void ledger.refetch()} />

  const data = ledger.data
  const effectiveEndDay = endDay || data.endDay
  const activeShop = activeTab === 'summary' ? null : data.shops[activeTab]
  const activeGroupId = selectedGroupId || data.push.group?.id || ''

  return (
    <div className="tk-sales-page">
      <Title
        eyebrow="TK SALES"
        title="TK 销量汇总"
        desc={`一店 Xizu、二店 Zhiwe、四店 Hufa 自动汇总 · 企微默认按最近 ${data.windowDays} 天（${data.windowStart} ~ ${data.windowEnd}）导出 4 张表格图推送`}
      >
        <a className="btn" href="/api/tk-sales/export-xlsx" download>
          <Download />
          导出 Excel
        </a>
        {isAdmin && (
          <>
            <input ref={fileInputRef} type="file" accept=".xlsx" hidden onChange={handleFileChange} />
            <button
              type="button"
              disabled={importXlsx.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload />
              {importXlsx.isPending ? '正在导入…' : '导入 Excel'}
            </button>
          </>
        )}
      </Title>

      {importNotice && <Notice success>{importNotice}</Notice>}
      {importXlsx.isError && <ErrorBox error={importXlsx.error} />}
      {data.unmatchedItems.length > 0 && (
        <Notice>
          其他产品已自动计入「其他产品」列，并将当天抓取品名写入对应日期的备注中（共{' '}
          {fmtInt(data.summary.allTotals.otherQty)} 件）。
        </Notice>
      )}

      <section className="tk-kpi-grid" aria-label="TK 三店核心指标">
        <div className="tk-kpi-card">
          <span className="tk-kpi-label">近 {data.windowDays} 天总单量 / 件数</span>
          <span className="tk-kpi-value">
            {fmtInt(data.summary.windowTotals.orders)} 单 /{' '}
            {fmtInt(data.summary.windowTotals.totalUnits)} 件
          </span>
          <span className="tk-kpi-sub">
            {data.windowStart} ~ {data.windowEnd}
          </span>
        </div>
        <div className="tk-kpi-card">
          <span className="tk-kpi-label">近 {data.windowDays} 天利润合计</span>
          <span className={`tk-kpi-value${data.summary.windowTotals.dayProfit < 0 ? ' negative' : ''}`}>
            ¥ {fmtMoney(data.summary.windowTotals.dayProfit)}
          </span>
          <span className="tk-kpi-sub">
            铁皮画 {fmtInt(data.summary.windowTotals.tinQty)} · 黄铜{' '}
            {fmtInt(data.summary.windowTotals.brassQty)} · 挂钟{' '}
            {fmtInt(data.summary.windowTotals.clockQty)}
            {data.summary.windowTotals.otherQty > 0
              ? ` · 其他 ${fmtInt(data.summary.windowTotals.otherQty)}`
              : ''}
          </span>
        </div>
        <div className="tk-kpi-card">
          <span className="tk-kpi-label">历史累计利润（自 {data.startDay} 起）</span>
          <span className={`tk-kpi-value${data.summary.allTotals.cumProfit < 0 ? ' negative' : ''}`}>
            ¥ {fmtMoney(data.summary.allTotals.cumProfit)}
          </span>
          <span className="tk-kpi-sub">
            累计 {fmtInt(data.summary.allTotals.orders)} 单 / {fmtInt(data.summary.allTotals.totalUnits)}{' '}
            件
          </span>
        </div>
        <div className="tk-kpi-card">
          <span className="tk-kpi-label">采集与企微推送状态</span>
          <div className="tk-row-inline" style={{ marginTop: 2 }}>
            <Badge
              tone={
                data.collector.lastState === 'failed'
                  ? 'red'
                  : data.collector.syncedAt
                    ? 'green'
                    : data.collector.pairedAt
                      ? 'blue'
                      : 'neutral'
              }
            >
              {data.collector.lastState === 'failed'
                ? '上次采集失败'
                : data.collector.syncedAt
                  ? '插件已同步'
                  : data.collector.pairedAt
                    ? '已配对'
                    : '未配对'}
            </Badge>
            <Badge tone={data.push.group && data.push.settings.autoPush ? 'blue' : 'neutral'}>
              {data.push.group
                ? data.push.settings.autoPush
                  ? '企微自动推送'
                  : '企微手动模式'
                : '未绑企微群'}
            </Badge>
          </div>
          <span className="tk-kpi-sub">
            最近同步：{data.collector.syncedAt ? fmtTime(data.collector.syncedAt) : '暂无回传'}
          </span>
        </div>
      </section>

      <Panel title="销售与利润台账">
        <div className="tk-toolbar">
          <div className="tabs" role="tablist" aria-label="TK 报表视图">
            {sheetTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={activeTab === tab.id ? 'active' : ''}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="tk-controls">
            <fieldset className="tk-switch" aria-label="时间范围">
              <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>
                最近 14 天
              </button>
              <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>
                全部历史
              </button>
            </fieldset>
            <label>
              截止日期
              <input
                type="date"
                value={effectiveEndDay}
                onChange={(event) => setEndDay(event.target.value)}
              />
            </label>
          </div>
        </div>

        <div className="tk-table-scroll">
          {activeTab === 'summary' ? (
            <table className="tk-table">
              <thead>
                <tr>
                  <th className="left">日期</th>
                  <th>总单量</th>
                  <th>总件数</th>
                  <th>铁皮画</th>
                  <th>黄铜</th>
                  <th>挂钟</th>
                  <th>其他产品</th>
                  <th>单日利润</th>
                  <th>月度利润</th>
                  <th>累计利润</th>
                  <th className="left">备注</th>
                  {canEdit && <th className="left">操作</th>}
                </tr>
              </thead>
              <tbody>
                {data.summary.rows.map((row) => (
                  <tr key={row.day}>
                    <td className="day">{row.day}</td>
                    <td>{fmtInt(row.orders)}</td>
                    <td>{fmtInt(row.totalUnits)}</td>
                    <CategoryCell
                      qty={row.tinQty}
                      unitProfit={row.tinAvgProfit}
                      profit={row.tinProfit}
                      unitLabel="均利"
                    />
                    <CategoryCell
                      qty={row.brassQty}
                      unitProfit={row.brassAvgProfit}
                      profit={row.brassProfit}
                      unitLabel="均利"
                    />
                    <CategoryCell
                      qty={row.clockQty}
                      unitProfit={row.clockAvgProfit}
                      profit={row.clockProfit}
                      unitLabel="均利"
                    />
                    <td>{fmtInt(row.otherQty)}</td>
                    <td className={`profit${(row.dayProfit ?? 0) < 0 ? ' neg' : ''}`}>
                      {fmtMoney(row.dayProfit)}
                    </td>
                    <td className={`profit${(row.monthProfit ?? 0) < 0 ? ' neg' : ''}`}>
                      {fmtMoney(row.monthProfit)}
                    </td>
                    <td className={`profit${(row.cumProfit ?? 0) < 0 ? ' neg' : ''}`}>
                      {fmtMoney(row.cumProfit)}
                    </td>
                    <td className="remark" title={row.remark ?? ''}>
                      {row.remark ?? ''}
                    </td>
                    {canEdit && (
                      <td className="left">
                        <button
                          type="button"
                          className="tk-edit-btn"
                          onClick={() =>
                            setEditing({
                              target: 'summary',
                              day: row.day,
                              remark: row.manualRemark ?? '',
                              autoOtherRemark: row.autoOtherRemark ?? null,
                            })
                          }
                        >
                          <Pencil />
                          备注
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                <tr className="tk-row-window">
                  <td className="day">近 {data.windowDays} 天小计</td>
                  <td>{fmtInt(data.summary.windowTotals.orders)}</td>
                  <td>{fmtInt(data.summary.windowTotals.totalUnits)}</td>
                  <CategoryCell
                    qty={data.summary.windowTotals.tinQty}
                    unitProfit={data.summary.windowTotals.tinAvgProfit}
                    profit={data.summary.windowTotals.tinProfit}
                    unitLabel="均利"
                  />
                  <CategoryCell
                    qty={data.summary.windowTotals.brassQty}
                    unitProfit={data.summary.windowTotals.brassAvgProfit}
                    profit={data.summary.windowTotals.brassProfit}
                    unitLabel="均利"
                  />
                  <CategoryCell
                    qty={data.summary.windowTotals.clockQty}
                    unitProfit={data.summary.windowTotals.clockAvgProfit}
                    profit={data.summary.windowTotals.clockProfit}
                    unitLabel="均利"
                  />
                  <td>{fmtInt(data.summary.windowTotals.otherQty)}</td>
                  <td className="profit">{fmtMoney(data.summary.windowTotals.dayProfit)}</td>
                  <td className="muted">—</td>
                  <td className="muted">—</td>
                  <td className="remark">
                    {data.windowStart} ~ {data.windowEnd}
                  </td>
                  {canEdit && <td />}
                </tr>
                <tr className="tk-row-total">
                  <td className="day">历史累计合计</td>
                  <td>{fmtInt(data.summary.allTotals.orders)}</td>
                  <td>{fmtInt(data.summary.allTotals.totalUnits)}</td>
                  <CategoryCell
                    qty={data.summary.allTotals.tinQty}
                    unitProfit={data.summary.allTotals.tinAvgProfit}
                    profit={data.summary.allTotals.tinProfit}
                    unitLabel="均利"
                  />
                  <CategoryCell
                    qty={data.summary.allTotals.brassQty}
                    unitProfit={data.summary.allTotals.brassAvgProfit}
                    profit={data.summary.allTotals.brassProfit}
                    unitLabel="均利"
                  />
                  <CategoryCell
                    qty={data.summary.allTotals.clockQty}
                    unitProfit={data.summary.allTotals.clockAvgProfit}
                    profit={data.summary.allTotals.clockProfit}
                    unitLabel="均利"
                  />
                  <td>{fmtInt(data.summary.allTotals.otherQty)}</td>
                  <td className="profit">{fmtMoney(data.summary.allTotals.dayProfit)}</td>
                  <td className="muted">—</td>
                  <td className="profit">{fmtMoney(data.summary.allTotals.cumProfit)}</td>
                  <td className="remark">自 {data.startDay} 起全量汇总</td>
                  {canEdit && <td />}
                </tr>
              </tbody>
            </table>
          ) : (
            activeShop && (
              <table className="tk-table">
                <thead>
                  <tr>
                    <th className="left">日期</th>
                    <th>总单量</th>
                    <th>总件数</th>
                    <th>铁皮画</th>
                    <th>{activeShop.meta.secondaryLabel}</th>
                    <th>其他产品</th>
                    <th>单日利润</th>
                    <th>月度利润</th>
                    <th>累计利润</th>
                    <th className="left">备注</th>
                    {canEdit && <th className="left">操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {activeShop.rows.map((row) => (
                    <tr key={row.day}>
                      <td className="day">{row.day}</td>
                      <td>{fmtInt(row.orders)}</td>
                      <td>{fmtInt(row.totalUnits)}</td>
                      <CategoryCell
                        qty={row.tinQty}
                        unitProfit={row.tinUnitProfit}
                        profit={row.tinProfit}
                      />
                      <CategoryCell
                        qty={row.secQty}
                        unitProfit={row.secUnitProfit}
                        profit={row.secProfit}
                      />
                      <td>{row.source === 'empty' ? '—' : fmtInt(row.otherQty)}</td>
                      <td className={`profit${(row.dayProfit ?? 0) < 0 ? ' neg' : ''}`}>
                        {fmtMoney(row.dayProfit)}
                      </td>
                      <td className={`profit${(row.monthProfit ?? 0) < 0 ? ' neg' : ''}`}>
                        {fmtMoney(row.monthProfit)}
                      </td>
                      <td className={`profit${(row.cumProfit ?? 0) < 0 ? ' neg' : ''}`}>
                        {fmtMoney(row.cumProfit)}
                      </td>
                      <td className="remark" title={row.remark ?? ''}>
                        {row.remark ?? ''}
                      </td>
                      {canEdit && (
                        <td className="left">
                          <button
                            type="button"
                            className="tk-edit-btn"
                            onClick={() =>
                              setEditing({
                                target: 'shop',
                                shop: activeShop.meta.shop,
                                shopLabel: activeShop.meta.shortLabel,
                                secondary: activeShop.meta.secondary,
                                secondaryLabel: activeShop.meta.secondaryLabel,
                                day: row.day,
                                tinUnitProfit:
                                  row.tinUnitProfit !== null ? String(row.tinUnitProfit) : '',
                                secUnitProfit:
                                  row.secUnitProfit !== null ? String(row.secUnitProfit) : '',
                                remark: row.manualRemark ?? '',
                                autoOtherRemark: row.autoOtherRemark ?? null,
                                applyForward: false,
                              })
                            }
                          >
                            <Pencil />
                            利润/备注
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  <tr className="tk-row-window">
                    <td className="day">近 {data.windowDays} 天小计</td>
                    <td>{fmtInt(activeShop.windowTotals.orders)}</td>
                    <td>{fmtInt(activeShop.windowTotals.totalUnits)}</td>
                    <CategoryCell
                      qty={activeShop.windowTotals.tinQty}
                      unitProfit={activeShop.windowTotals.tinAvgProfit}
                      profit={activeShop.windowTotals.tinProfit}
                      unitLabel="均利"
                    />
                    <CategoryCell
                      qty={activeShop.windowTotals.secQty}
                      unitProfit={activeShop.windowTotals.secAvgProfit}
                      profit={activeShop.windowTotals.secProfit}
                      unitLabel="均利"
                    />
                    <td>{fmtInt(activeShop.windowTotals.otherQty)}</td>
                    <td className="profit">{fmtMoney(activeShop.windowTotals.dayProfit)}</td>
                    <td className="muted">—</td>
                    <td className="muted">—</td>
                    <td className="remark">
                      {data.windowStart} ~ {data.windowEnd}
                    </td>
                    {canEdit && <td />}
                  </tr>
                  <tr className="tk-row-total">
                    <td className="day">历史累计合计</td>
                    <td>{fmtInt(activeShop.allTotals.orders)}</td>
                    <td>{fmtInt(activeShop.allTotals.totalUnits)}</td>
                    <CategoryCell
                      qty={activeShop.allTotals.tinQty}
                      unitProfit={activeShop.allTotals.tinAvgProfit}
                      profit={activeShop.allTotals.tinProfit}
                      unitLabel="均利"
                    />
                    <CategoryCell
                      qty={activeShop.allTotals.secQty}
                      unitProfit={activeShop.allTotals.secAvgProfit}
                      profit={activeShop.allTotals.secProfit}
                      unitLabel="均利"
                    />
                    <td>{fmtInt(activeShop.allTotals.otherQty)}</td>
                    <td className="profit">{fmtMoney(activeShop.allTotals.dayProfit)}</td>
                    <td className="muted">—</td>
                    <td className="profit">{fmtMoney(activeShop.allTotals.cumProfit)}</td>
                    <td className="remark">自 {data.startDay} 起全量累计</td>
                    {canEdit && <td />}
                  </tr>
                </tbody>
              </table>
            )
          )}
        </div>
      </Panel>

      <div className="tk-two-col">
        <Panel title="企业微信 4 图自动推送">
          <div className="panel-body stack">
            <p className="muted" style={{ margin: 0 }}>
              每天 17:00 由采集插件抓三店订单回传 ERP；ERP 收到该轮结果后自动生成主表 + 三店附表共 4 张
              PNG 表格图发群（每 5 分钟自动兜底）。若到 17:15 仍未收到回传或采集失败，ERP 会自动在群里
              @peter 提醒处理。
            </p>
            {data.push.group ? (
              <div className="tk-row-inline">
                <strong>目标群：{data.push.group.name}</strong>
                {data.push.group.webhookHint && (
                  <span className="muted">尾号 {data.push.group.webhookHint}</span>
                )}
                <Badge tone={data.push.settings.autoPush ? 'blue' : 'neutral'}>
                  {data.push.settings.autoPush ? '同步后自动推' : '仅手动'}
                </Badge>
              </div>
            ) : (
              <Notice>尚未绑定企业微信群，请选择已有群或新增 Webhook。</Notice>
            )}

            {isAdmin && (
              <>
                <div className="tk-row-inline">
                  <select
                    aria-label="选择企业微信群"
                    className="tk-select"
                    value={activeGroupId}
                    onChange={(event) => {
                      const nextId = event.target.value
                      setSelectedGroupId(nextId)
                      setPushNotice('')
                      savePushConfig.mutate({
                        path: '/tk-sales/push/config',
                        body: { groupId: nextId || null },
                      })
                    }}
                  >
                    <option value="">不绑定企微群</option>
                    {data.push.availableGroups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                        {group.webhookHint ? `（尾号 ${group.webhookHint}）` : ''}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => setAddingGroup(true)}>
                    <Plus />
                    新增 Webhook
                  </button>
                </div>

                <label className="tk-checkbox">
                  <input
                    type="checkbox"
                    checked={data.push.settings.autoPush}
                    disabled={savePushConfig.isPending}
                    onChange={(event) => {
                      setPushNotice('')
                      savePushConfig.mutate({
                        path: '/tk-sales/push/config',
                        body: { autoPush: event.target.checked },
                      })
                    }}
                  />
                  每日 17:00 采集回传后自动发 4 张报表图到群，17:15 未回传自动 @peter 提醒
                </label>

                <div className="tk-row-inline">
                  <button
                    type="button"
                    disabled={!activeGroupId || sendPush.isPending}
                    onClick={() => {
                      setPushNotice('')
                      sendPush.mutate({
                        path: '/tk-sales/push/send',
                        body: {
                          groupId: activeGroupId,
                          trial: true,
                          endDay: effectiveEndDay,
                          windowDays: data.windowDays,
                        },
                      })
                    }}
                  >
                    <Send />
                    {sendPush.isPending ? '正在发送…' : '试发 4 张图'}
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!activeGroupId || sendPush.isPending}
                    onClick={() => {
                      setPushNotice('')
                      sendPush.mutate({
                        path: '/tk-sales/push/send',
                        body: {
                          groupId: activeGroupId,
                          trial: false,
                          endDay: effectiveEndDay,
                          windowDays: data.windowDays,
                        },
                      })
                    }}
                  >
                    <Send />
                    {sendPush.isPending ? '发送中…' : '立即推送 4 张图'}
                  </button>
                </div>
              </>
            )}

            {pushNotice && <Notice success>{pushNotice}</Notice>}
            {(savePushConfig.isError || sendPush.isError) && (
              <ErrorBox error={savePushConfig.error || sendPush.error} />
            )}

            {data.push.recentDeliveries.length > 0 && (
              <div className="tk-deliveries">
                <strong>最近发送记录</strong>
                {data.push.recentDeliveries.map((item) => (
                  <div key={item.id} className="tk-delivery-item">
                    <Badge
                      tone={
                        item.status === 'sent' ? 'green' : item.status === 'failed' ? 'red' : 'neutral'
                      }
                    >
                      {item.id.startsWith('tk-sales-missing-alert-')
                        ? '未回传告警 · '
                        : item.trial
                          ? '试发 · '
                          : ''}
                      {deliveryLabels[item.status] ?? item.status}
                    </Badge>
                    <span>{fmtTime(item.updatedAt)}</span>
                    {item.error && <span style={{ color: '#b43c35' }}>{item.error}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>

        <Panel title="采集设备">
          <div className="panel-body stack">
            <p className="muted" style={{ margin: 0 }}>
              TK 采集插件安装包已统一归入{' '}
              <PageLink href="/download-center?tab=plugins">下载专区</PageLink>。
            </p>
            <div className="tk-row-inline">
              <span>{data.collector.pairedAt ? '已配对' : '等待配对'}</span>
              {data.collector.extensionVersion && (
                <Badge tone="neutral">v{data.collector.extensionVersion}</Badge>
              )}
              {data.collector.syncedAt && (
                <span className="muted">最近同步 {fmtTime(data.collector.syncedAt)}</span>
              )}
            </div>
            {data.collector.lastState === 'failed' && (
              <div className="stack">
                <strong style={{ color: '#923a33', fontSize: 12.5 }}>
                  上次采集未完成（{data.collector.lastErrorCode || 'unknown'}）
                </strong>
                <pre className="tk-diag-box">
                  {data.collector.lastErrorDetail || '旧版插件未上报详情，请升级到 v0.3.2 后再试。'}
                </pre>
              </div>
            )}

            {isAdmin && (
              <>
                <div className="tk-row-inline">
                  <button
                    type="button"
                    disabled={pair.isPending || revoke.isPending}
                    onClick={() => pair.mutate({ path: '/tk-sales/pair', body: {} })}
                  >
                    生成配对码
                  </button>
                  {(data.collector.pairedAt || code) && (
                    <button
                      type="button"
                      disabled={pair.isPending || revoke.isPending}
                      onClick={() => revoke.mutate({ path: '/tk-sales/revoke', body: {} })}
                    >
                      撤销配对
                    </button>
                  )}
                </div>
                {code && (
                  <div className="stack">
                    <Field label="一次性配对码（10 分钟内有效）">
                      <input value={code} readOnly onFocus={(event) => event.target.select()} />
                    </Field>
                    <div className="tk-row-inline">
                      <button type="button" onClick={() => void copyCode()}>
                        复制配对码
                      </button>
                      <span role="status" className="muted">
                        {copyStatus}
                      </span>
                    </div>
                  </div>
                )}
                {(pair.isError || revoke.isError) && <ErrorBox error={pair.error || revoke.error} />}
              </>
            )}
          </div>
        </Panel>
      </div>

      {editing && (
        <Dialog
          title={
            editing.target === 'summary'
              ? `编辑主表备注 · ${editing.day}`
              : `编辑利润与备注 · ${editing.shopLabel} · ${editing.day}`
          }
          onClose={() => {
            if (!saveEntry.isPending) setEditing(null)
          }}
        >
          <Form className="panel-body stack" onSubmit={submitEdit}>
            {editing.target === 'shop' && (
              <>
                <Field label="铁皮画单件利润（元，留空则按 0 计算）">
                  <input
                    type="number"
                    step="0.01"
                    value={editing.tinUnitProfit}
                    onChange={(event) => setEditing({ ...editing, tinUnitProfit: event.target.value })}
                    placeholder="例如：8 或 -2.4"
                  />
                </Field>
                <Field label={`${editing.secondaryLabel}单件利润（元，留空则按 0 计算）`}>
                  <input
                    type="number"
                    step="0.01"
                    value={editing.secUnitProfit}
                    onChange={(event) => setEditing({ ...editing, secUnitProfit: event.target.value })}
                    placeholder="例如：12"
                  />
                </Field>
                <label className="tk-checkbox">
                  <input
                    type="checkbox"
                    checked={editing.applyForward}
                    onChange={(event) => setEditing({ ...editing, applyForward: event.target.checked })}
                  />
                  同时更新该日期之后已有记录的单件利润（调价时推荐勾选）
                </label>
              </>
            )}
            <Field
              label="手工备注"
              hint={
                editing.autoOtherRemark
                  ? `当日系统已自动附加「${editing.autoOtherRemark}」，无需重复填写。`
                  : undefined
              }
            >
              <input
                value={editing.remark}
                onChange={(event) => setEditing({ ...editing, remark: event.target.value })}
                maxLength={200}
                placeholder="例如：定价2.99美金"
              />
            </Field>
            {saveEntry.isError && <ErrorBox error={saveEntry.error} />}
            <div className="tk-row-inline" style={{ justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setEditing(null)} disabled={saveEntry.isPending}>
                取消
              </button>
              <button type="submit" className="primary" disabled={saveEntry.isPending}>
                {saveEntry.isPending ? '保存中…' : '保存'}
              </button>
            </div>
          </Form>
        </Dialog>
      )}

      {addingGroup && (
        <AddWecomGroupDialog
          onClose={() => setAddingGroup(false)}
          onAdded={(groupId) => {
            setAddingGroup(false)
            setSelectedGroupId(groupId)
            savePushConfig.mutate({
              path: '/tk-sales/push/config',
              body: { groupId },
            })
          }}
        />
      )}
    </div>
  )
}
