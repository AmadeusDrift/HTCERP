import { Boxes, CircleDollarSign, ClipboardList, List, RefreshCw } from 'lucide-react'
import { useEffect } from 'react'
import { daysBefore, salesDay } from '../../../packages/store-sales/report'
import {
  captainApi,
  captainPerformanceUrl,
  captainSettingsUrl,
  captainStoreAvailable,
  captainStoreLabel,
  useCaptainAction,
} from './captainbi'
import { Metric } from './catalog'
import type { CaptainReport, CaptainStatus, CaptainStore } from './models'
import { Select } from './select'
import {
  amount,
  Badge,
  date,
  Empty,
  ErrorBox,
  Loading,
  money,
  Notice,
  PageLink,
  Panel,
  useData,
  useGo,
  useLocation,
} from './ui'

export function PerformanceSource({ captain = false, day }: { captain?: boolean; day?: string | null }) {
  const go = useGo()
  return (
    <Select
      variant="filter"
      prefix="数据来源"
      aria-label="业绩数据来源"
      value={captain ? 'captainbi' : 'amazon'}
      options={[
        { value: 'amazon', label: 'Amazon SP-API · Haul' },
        { value: 'captainbi', label: '船长 BI · 全店订单' },
      ]}
      onValueChange={(source) =>
        go(
          source === 'captainbi'
            ? captainPerformanceUrl(undefined, day)
            : '/performance' + (day ? '?date=' + encodeURIComponent(day) : ''),
        )
      }
    />
  )
}

function OrderComparison({ comparison }: { comparison: CaptainReport['comparison'] }) {
  const counts: [string, number][] = comparison
    ? [
        ['SP-API Haul 行', comparison.amazonLines],
        ['两侧匹配行', comparison.matchedLines],
        ['仅 SP-API', comparison.amazonOnlyLines],
        ['仅船长 BI（未分类）', comparison.captainOnlyLines],
        ['匹配行有字段差异', comparison.differentLines],
        ['匹配行缺金额', comparison.missingAmountLines],
      ]
    : []
  return (
    <Panel
      title="Haul 订单行核对"
      extra={
        comparison && (
          <Badge tone={comparison.amazonComplete ? 'teal' : 'amber'}>
            {comparison.amazonComplete ? 'Haul 同步完整' : 'Haul 同步未完整'}
          </Badge>
        )
      }
    >
      <div className="panel-body stack">
        <p className="muted">
          按 Amazon 订单号和订单行 ID 对照。SP-API 提供 Haul 订单，船长 BI 提供整店订单。仅在船长 BI
          出现的行标记为「未分类」。
        </p>
        {comparison ? (
          <>
            <dl className="captain-counts">
              {counts.map(([label, count]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{amount(count)}</dd>
                </div>
              ))}
            </dl>
            {comparison.matchedOrders !== undefined && (
              <p>
                匹配到 {amount(comparison.matchedOrders)} 笔订单，匹配行的订购件数为 Haul{' '}
                {amount(comparison.matchedAmazonUnits)} 件、船长 BI{' '}
                {amount(comparison.matchedCaptainUnits)} 件。
              </p>
            )}
            {comparison.skuDifferenceLines !== undefined && (
              <p className="muted">
                SKU 差异 {amount(comparison.skuDifferenceLines)} 行，件数差异{' '}
                {amount(comparison.quantityDifferenceLines)} 行，商品金额差异{' '}
                {amount(comparison.amountDifferenceLines)} 行。同一行可有多项差异。
              </p>
            )}
            {!!comparison.samples.length && (
              <details className="sales-rules">
                <summary>查看核对样本（{amount(comparison.samples.length)}）</summary>
                <div className="table-scroll">
                  <table className="sales-table">
                    <thead>
                      <tr>
                        <th>Amazon 订单号</th>
                        <th>订单行 ID</th>
                        <th>核对结果</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.samples.map((sample) => (
                        <tr key={JSON.stringify([sample.orderId, sample.itemId, sample.reason])}>
                          <td>{sample.orderId}</td>
                          <td>{sample.itemId}</td>
                          <td>{sample.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </>
        ) : (
          <p>该经营日暂无可核对的数据。完成船长 BI 当天的订单同步，并确认同店的 Amazon SP-API 连接。</p>
        )}
      </div>
    </Panel>
  )
}

function CaptainDay({
  store,
  day,
  exhausted,
}: {
  store: CaptainStore
  day: string
  exhausted: boolean
}) {
  const storePath = '/stores/' + store.id
  const reportPath = captainApi + storePath + '/report?date=' + day
  const query = useData<CaptainReport>(reportPath)
  const sync = useCaptainAction<{
    complete: boolean
    page: number
    rows: number
    checkedAt: string
    busy?: boolean
  }>(storePath + '/sync', reportPath)
  if (query.isPending) return <Loading />
  if (query.isError) return <ErrorBox error={query.error} retry={() => void query.refetch()} />
  const { report, progress, comparison } = query.data
  const nextPage = progress?.nextPage ?? 1
  return (
    <>
      <section className="sales-sync" aria-label="船长 BI 订单同步">
        <div className="sales-sync-main">
          <div>
            <Badge tone={progress ? 'amber' : report ? 'teal' : 'neutral'}>
              {progress ? '同步未完成' : report ? '已有业绩快照' : '尚未同步'}
            </Badge>
            <strong>{captainStoreLabel(store)}</strong>
            <span>{day} · 美西经营日</span>
          </div>
          <button
            type="button"
            disabled={sync.isPending || query.isFetching || exhausted}
            onClick={() => sync.mutate({ date: day })}
          >
            <RefreshCw className={sync.isPending ? 'spin' : undefined} />
            {sync.isPending
              ? '正在同步…'
              : progress
                ? '继续同步第 ' + nextPage + ' 页'
                : report
                  ? '重新同步第 1 页'
                  : '同步第 1 页'}
          </button>
        </div>
        <p>每次点击读取一页订单，全部页面读完后更新本经营日的整店业绩。</p>
        {report && <p>当前快照的数据截止时间为 {date(report.asOf, true)}（北京时间）。</p>}
        {exhausted && <Notice>今日 ERP 请求预算已用完，预算按北京时间次日重置。</Notice>}
        {sync.data?.busy ? (
          <Notice>该店当天的订单页正在由另一项任务同步，稍后可继续。</Notice>
        ) : (
          sync.data && (
            <Notice success>
              第 {sync.data.page} 页已读，本页命中该经营日 {amount(sync.data.rows)} 行订单。
              {sync.data.complete ? '该日同步完成。' : '可以继续读取下一页。'}
            </Notice>
          )
        )}
        <ErrorBox error={sync.error} />
      </section>
      {report ? (
        <section className="metrics sales-metrics" aria-label="船长 BI 整店业绩">
          <Metric
            label="整店订单数"
            value={amount(report.orders)}
            sub="按订单号统计"
            icon={ClipboardList}
          />
          <Metric label="订单行数" value={amount(report.lines)} sub="商品明细行" icon={List} />
          <Metric label="订购件数" value={amount(report.units)} sub="按行累计" icon={Boxes} />
          <Metric
            label="商品金额合计"
            value={money(report.itemCents === null ? null : report.itemCents / 100, store.currency)}
            sub={
              report.missingAmounts
                ? amount(report.missingAmounts) + ' 行金额待补 · ' + store.currency
                : store.currency
            }
            icon={CircleDollarSign}
          />
        </section>
      ) : (
        <Panel title="整店业绩">
          <Empty
            title="该经营日暂无业绩快照"
            detail="完成本店当天的订单同步后，可查看订单数、订购件数和商品金额。"
          />
        </Panel>
      )}
      {store.overlap && <OrderComparison comparison={comparison} />}
    </>
  )
}

export function CaptainPerformance() {
  const query = useData<CaptainStatus>(captainApi)
  const { params } = useLocation()
  const go = useGo()
  const today = salesDay(new Date())
  const days = Array.from({ length: 7 }, (_, index) => daysBefore(today, index + 1))
  const requestedDate = params.get('date')
  const day = requestedDate && days.includes(requestedDate) ? requestedDate : days[0]
  const stores =
    query.isSuccess && query.data.configured ? query.data.stores.filter(captainStoreAvailable) : []
  const requestedId = params.get('store')
  const store =
    requestedId === null
      ? (stores.find((candidate) => candidate.overlap) ?? stores[0])
      : stores.find((candidate) => String(candidate.id) === requestedId)
  const selectedId = store?.id
  useEffect(() => {
    if (
      selectedId !== undefined &&
      !query.isFetching &&
      (requestedId === null || requestedDate === null)
    ) {
      go(captainPerformanceUrl(selectedId, requestedDate ?? day), true)
    }
  }, [selectedId, query.isFetching, requestedId, requestedDate, day, go])
  return (
    <>
      <div className="captain-filters">
        <PerformanceSource captain day={day} />
        {stores.length > 0 && (
          <>
            <Select
              variant="filter"
              prefix="店铺"
              aria-label="船长 BI 店铺"
              value={store ? String(store.id) : ''}
              options={[
                ...(!store ? [{ value: '', label: '请选择店铺', disabled: true }] : []),
                ...stores.map((candidate) => ({
                  value: String(candidate.id),
                  label: captainStoreLabel(candidate),
                })),
              ]}
              onValueChange={(id) => go(captainPerformanceUrl(Number(id), day))}
            />
            <Select
              variant="filter"
              prefix="美西经营日"
              aria-label="船长 BI 经营日"
              value={day}
              disabled={!store}
              options={days.map((value) => ({ value, label: value }))}
              onValueChange={(value) => go(captainPerformanceUrl(store?.id, value))}
            />
          </>
        )}
        <PageLink href={captainSettingsUrl}>管理船长 BI 连接</PageLink>
      </div>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <ErrorBox error={query.error} retry={() => void query.refetch()} />
      ) : !query.data.configured ? (
        <Empty title="船长 BI 尚未配置" detail="前往连接设置保存应用凭据，并读取授权店铺。" />
      ) : requestedId !== null && !store ? (
        <Notice>链接中的店铺当前不可用，请在连接设置核对店铺授权或选择其他美国站美元店铺。</Notice>
      ) : !store ? (
        <Empty
          title="暂无可查看业绩的店铺"
          detail="在连接设置中读取授权店铺，确认至少有一家启用中的美国站美元店铺。"
        />
      ) : (
        <>
          {requestedDate && requestedDate !== day && (
            <Notice>链接中的日期超出最近 7 个已结束的美西经营日，当前显示 {day}。</Notice>
          )}
          <CaptainDay
            key={store.id + '/' + day}
            store={store}
            day={day}
            exhausted={query.data.usedToday >= query.data.dailyLimit}
          />
        </>
      )}
    </>
  )
}
