import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { Select, selectOptions } from './select'
import {
  Badge,
  date,
  ErrorBox,
  Field,
  Form,
  Loading,
  money,
  Panel,
  request,
  useData,
  useWrite,
} from './ui'

const path = '/connections/amazon/prices'
const channels = { BZR: 'Haul U2', ALL: '普通 Amazon' } as const
type Audience = keyof typeof channels
type ChangeInput = { id: string; sku: string; audience: Audience; expectedCents: number; cents: number }
type Quote = { sku: string; price: number | null }
type Change = ChangeInput & {
  createdAt: number
  status: 'SENDING' | 'CONFIRMED' | 'REJECTED' | 'ACCEPTED' | 'UNKNOWN'
  outcome: string | null
  reference: string | null
  configuredCents?: number | null
  observedCents?: number | null
  pricingIssues?: { code: string; message: string }[]
}
const labels = {
  SENDING: '处理中',
  CONFIRMED: '已生效',
  REJECTED: '未改价',
  ACCEPTED: '待生效',
  UNKNOWN: '待核对',
}
const needsCheck = (row: Change) => ['SENDING', 'ACCEPTED', 'UNKNOWN'].includes(row.status)
const usd = (cents: number | null | undefined) => money(cents == null ? null : cents / 100, 'USD')
const readCents = (value: string) =>
  /^\d{1,5}(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : 0

type ShirtBatchStatus =
  | 'QUEUED'
  | 'SCANNING'
  | 'SUBMITTING'
  | 'PROCESSING'
  | 'VERIFYING'
  | 'COMPLETE'
  | 'FAILED'
  | 'UNKNOWN'
type ShirtBatch = {
  id: string
  status: ShirtBatchStatus
  error: string | null
  expectedCents: number
  cents: number
  counts: Record<string, number>
  feeds: { id: string | null; status: string }[]
}
const batchLabels: Record<ShirtBatchStatus, string> = {
  QUEUED: '等待扫描',
  SCANNING: '核对刊登和原价',
  SUBMITTING: '提交 Amazon',
  PROCESSING: 'Amazon 正在处理',
  VERIFYING: '回读实时报价',
  COMPLETE: '处理结束',
  FAILED: '任务未完成',
  UNKNOWN: '提交结果待核对',
}

function ShirtPriceBatchPanel() {
  const [original, setOriginal] = useState('')
  const [newPrice, setNewPrice] = useState('')
  const query = useData<{ batch: ShirtBatch | null }>(path + '/shirt-batches', true, 8000)
  const start = useWrite()
  const batch = query.data?.batch
  const blocked = !!batch && !['COMPLETE', 'FAILED'].includes(batch.status)
  const expectedCents = readCents(original),
    cents = readCents(newPrice)
  const valid = cents > 0 && expectedCents > cents && expectedCents <= 1_000_000
  const counts = batch?.counts ?? {}
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0)
  return (
    <Panel title="C 组 T 恤批量改价">
      <Form
        className="panel-body stack"
        onSubmit={() => {
          if (valid && !blocked && !start.isPending)
            start.mutate({ path: path + '/shirt-batches', body: { expectedCents, cents } })
        }}
      >
        <p>核对 ERP 刊登缓存中的全部 C 组 T 恤。仅调整美国站 Haul U2 实时原价匹配的 SKU。</p>
        <div className="fields-2">
          <Field label="批量原价（USD）">
            <input
              inputMode="decimal"
              value={original}
              disabled={blocked}
              onChange={(event) => setOriginal(event.target.value)}
            />
          </Field>
          <Field label="批量目标价（USD）">
            <input
              inputMode="decimal"
              value={newPrice}
              disabled={blocked}
              onChange={(event) => setNewPrice(event.target.value)}
            />
          </Field>
        </div>
        <div className="dialog-actions">
          <button
            type="submit"
            className="primary"
            disabled={!valid || blocked || start.isPending || query.isPending}
          >
            核对并提交整批改价
          </button>
        </div>
        <ErrorBox error={query.error || start.error} />
        {batch && (
          <div className="stack" role="status">
            <div>
              <Badge tone={batch.status === 'FAILED' || batch.status === 'UNKNOWN' ? 'red' : 'blue'}>
                {batchLabels[batch.status]}
              </Badge>{' '}
              {usd(batch.expectedCents)} → {usd(batch.cents)}
            </div>
            <div>
              刊登候选 {total} · 已扫描 {total - (counts.QUEUED ?? 0)} · 实时报价已生效{' '}
              {counts.CONFIRMED ?? 0}
            </div>
            <div>
              Amazon 已接收待生效 {counts.ACCEPTED ?? 0} · 既有提交待回读 {counts.PRIOR_SUBMISSION ?? 0}{' '}
              · 被拒绝 {counts.REJECTED ?? 0}
            </div>
            {batch.feeds.some((feed) => feed.id) && (
              <small>
                Amazon Feed {batch.feeds.flatMap((feed) => (feed.id ? [feed.id] : [])).join('、')}
              </small>
            )}
            {batch.error && <ErrorBox error={new Error(batch.error)} />}
          </div>
        )}
      </Form>
    </Panel>
  )
}

export function AmazonPriceSettings({ requestId }: { requestId: string | null }) {
  const [skuText, setSkuText] = useState('')
  const [audience, setAudience] = useState<Audience>('BZR')
  const [expected, setExpected] = useState('')
  const [target, setTarget] = useState('')
  const [pending, setPending] = useState<ChangeInput[]>([])
  const [checks, setChecks] = useState<Record<string, Change>>({})
  const [submitted, setSubmitted] = useState(0)
  const history = useData<{ items: Change[] }>(path)
  const lookup = useData<Change>(
    path + '/' + requestId,
    !!requestId && /^[\da-f-]{36}$/i.test(requestId),
  )
  const skus = [...new Set(skuText.trim().split(/\s+/).filter(Boolean))]
  const expectedCents = readCents(expected),
    cents = readCents(target)
  const valid =
    skus.length > 0 &&
    skus.length <= 200 &&
    expectedCents > 0 &&
    cents > 0 &&
    cents !== expectedCents &&
    expectedCents <= 1_000_000 &&
    cents <= 1_000_000
  const matches = useMutation({
    mutationFn: async () => {
      const prices = new Map<string, number>()
      for (let offset = 0; offset < skus.length; offset += 20) {
        const { quotes } = await request<{ quotes: Quote[] }>(path + '/quotes', {
          skus: skus.slice(offset, offset + 20),
          audience,
        })
        for (const { sku, price } of quotes) if (price !== null) prices.set(sku, Math.round(price * 100))
      }
      return skus.map((sku) => ({ sku, cents: prices.get(sku) ?? null }))
    },
    onSuccess: (rows) =>
      setPending(
        rows
          .filter((row) => row.cents === expectedCents)
          .map(({ sku }) => ({
            id: crypto.randomUUID(),
            sku,
            audience,
            expectedCents,
            cents,
          })),
      ),
  })
  const apply = useMutation({
    mutationFn: async () => {
      for (const [index, input] of pending.entries()) {
        const row = await request<Change>(path, input)
        setPending(pending.slice(index + 1))
        setChecks((previous) => ({ ...previous, [row.id]: row }))
        setSubmitted((count) => count + 1)
        if (row.status === 'UNKNOWN' || row.outcome?.startsWith('VALIDATION_AMAZON_HTTP_')) break
      }
    },
    onSettled: () => void history.refetch(),
  })
  const reconcile = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        const row = await request<Change>(path + '/' + id + '/reconcile', {})
        setChecks((previous) => ({ ...previous, [row.id]: row }))
      }
    },
    onSettled: () => void history.refetch(),
  })
  const busy = matches.isPending || apply.isPending || reconcile.isPending
  const records = history.data?.items ?? []
  const rows = (
    lookup.data ? [lookup.data, ...records.filter((row) => row.id !== lookup.data?.id)] : records
  ).map((row) => checks[row.id] ?? row)
  const awaiting = rows.filter(needsCheck)
  function resetPreview() {
    matches.reset()
    apply.reset()
    setPending([])
    setSubmitted(0)
  }

  return (
    <div className="stack">
      <ShirtPriceBatchPanel />
      <Panel title="美国站 SKU 改价">
        <Form
          className="panel-body stack"
          onSubmit={() => {
            if (valid && !busy) {
              resetPreview()
              matches.mutate()
            }
          }}
        >
          <Field label="报价渠道">
            <Select
              value={audience}
              options={selectOptions(channels)}
              disabled={busy}
              onValueChange={(value) => {
                setAudience(value === 'ALL' ? 'ALL' : 'BZR')
                resetPreview()
              }}
            />
          </Field>
          <Field label="SKU" hint="每行一个，可一次核对最多 200 个。">
            <textarea
              value={skuText}
              rows={5}
              spellCheck={false}
              disabled={busy}
              onChange={(event) => {
                setSkuText(event.target.value)
                resetPreview()
              }}
            />
          </Field>
          <div className="fields-2">
            <Field label="当前价格（USD）">
              <input
                inputMode="decimal"
                value={expected}
                disabled={busy}
                onChange={(event) => {
                  setExpected(event.target.value)
                  resetPreview()
                }}
              />
            </Field>
            <Field label="目标价格（USD）">
              <input
                inputMode="decimal"
                value={target}
                disabled={busy}
                onChange={(event) => {
                  setTarget(event.target.value)
                  resetPreview()
                }}
              />
            </Field>
          </div>
          <div className="dialog-actions">
            <button
              type="submit"
              className={matches.data ? undefined : 'primary'}
              disabled={!valid || busy}
            >
              {matches.isPending ? '正在核对…' : '核对实时报价'}
            </button>
            {matches.data && (
              <button
                type="button"
                className="primary"
                disabled={!pending.length || busy}
                onClick={() => apply.mutate()}
              >
                {apply.isPending ? '正在提交…' : `提交 ${pending.length} 个 SKU 改价`}
              </button>
            )}
          </div>
          <ErrorBox error={matches.error || apply.error} />
          {matches.data && (
            <>
              <p role="status">
                已核对 {matches.data.length} 个 SKU，待提交 {pending.length} 个，已处理 {submitted} 个。
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>实时报价</th>
                      <th>原价核对</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matches.data.map((row) => (
                      <tr key={row.sku}>
                        <td>
                          <code>{row.sku}</code>
                        </td>
                        <td>{usd(row.cents)}</td>
                        <td>
                          {row.cents === null
                            ? '暂无有效报价'
                            : row.cents === expectedCents
                              ? '匹配'
                              : '价格不同'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Form>
      </Panel>
      <Panel
        title="最近改价记录"
        extra={
          <button
            type="button"
            disabled={busy || !awaiting.length}
            onClick={() => reconcile.mutate(awaiting.map((row) => row.id))}
          >
            {reconcile.isPending ? '正在回读…' : '回读待生效报价'}
          </button>
        }
      >
        <div className="panel-body stack">
          <ErrorBox error={history.error || lookup.error || reconcile.error} />
          {history.isPending ? (
            <Loading />
          ) : !rows.length ? (
            <p className="muted">暂无改价记录。</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>渠道</th>
                    <th>原价 → 目标价</th>
                    <th>Amazon 状态</th>
                    <th>提交时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <code>{row.sku}</code>
                      </td>
                      <td>{channels[row.audience]}</td>
                      <td>
                        {usd(row.expectedCents)} → {usd(row.cents)}
                      </td>
                      <td>
                        <Badge
                          tone={
                            row.status === 'CONFIRMED'
                              ? 'green'
                              : row.status === 'REJECTED'
                                ? 'red'
                                : 'neutral'
                          }
                        >
                          {labels[row.status]}
                        </Badge>
                        {row.observedCents !== undefined && (
                          <div>
                            实时报价 {usd(row.observedCents)} · 设置价 {usd(row.configuredCents)}
                          </div>
                        )}
                        {row.pricingIssues?.map((issue) => (
                          <small key={issue.code}>{issue.message}</small>
                        ))}
                        {row.reference && (
                          <div>
                            <small>
                              Amazon 提交编号 <code>{row.reference}</code>
                            </small>
                          </div>
                        )}
                        {row.status === 'REJECTED' && row.outcome && (
                          <div>
                            <small>{row.outcome}</small>
                          </div>
                        )}
                      </td>
                      <td>{date(new Date(row.createdAt).toISOString(), true)}</td>
                      <td>
                        {needsCheck(row) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => reconcile.mutate([row.id])}
                          >
                            回读
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  )
}
