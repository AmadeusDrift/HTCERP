import { useState } from 'react'
import type { SalesDay, StoreSales } from '../../../packages/store-sales/report'
import { Select } from './select'
import {
  knownAmount,
  OwnerManager,
  performanceUrl,
  Quality,
  Rules,
  SalesStatusBanner,
  SyncStatus,
  Totals,
  usd,
} from './store-sales-shared'
import {
  amount,
  Empty,
  ErrorBox,
  Loading,
  Notice,
  PageLink,
  Panel,
  Title,
  useAccess,
  useData,
  useLocation,
} from './ui'

function HotProducts({ day }: { day?: SalesDay }) {
  const [operator, setOperator] = useState('*')
  const [order, setOrder] = useState('units')
  const rows = (day?.products ?? [])
    .filter((p) => operator === '*' || (p.operator ?? '') === operator)
    .sort(
      (a, b) =>
        (order === 'units' ? b.units - a.units : (b.cents ?? -1) - (a.cents ?? -1)) ||
        a.title.localeCompare(b.title, 'zh-CN'),
    )
  return (
    <Panel title="昨日热销商品" extra={<span className="sales-tag">按 SKU 排名</span>}>
      <div className="sales-filters">
        <Select
          aria-label="筛选运营"
          variant="filter"
          prefix="运营"
          disabled={!day}
          value={operator}
          onValueChange={setOperator}
          options={[
            { value: '*', label: '全部' },
            ...(day?.operators ?? []).map(({ name }) => ({
              value: name ?? '',
              label: name ?? '待归属',
            })),
          ]}
        />
        <Select
          aria-label="热销排序"
          variant="filter"
          prefix="排序"
          disabled={!day}
          value={order}
          onValueChange={setOrder}
          options={[
            { value: 'units', label: '销量从高到低' },
            { value: 'amount', label: '销售额从高到低' },
          ]}
        />
      </div>
      {rows.length ? (
        <div className="table-scroll">
          <table className="sales-table">
            <thead>
              <tr>
                {['排名', '商品 / SKU', '运营', '销量', '销售额'].map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.sku}>
                  <td>
                    <span className="sales-rank">{index + 1}</span>
                  </td>
                  <td>
                    <b className="product-title-preview" title={row.title}>
                      {row.title}
                    </b>
                    <small>{row.sku}</small>
                  </td>
                  <td>{row.operator ?? '待归属'}</td>
                  <td>{amount(row.units)}</td>
                  <td>{usd(row.cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="暂无热销排名"
          detail={
            day
              ? '所选运营当天没有可排名的商品。'
              : '店铺订单按美西经营日入库后，即可按运营查看昨日排行。'
          }
        />
      )}
      {day && (
        <p className="sales-footnote">
          缺 SKU 的销售行计入团队汇总，并在业绩表单列。金额待补的商品显示为「—」。
        </p>
      )}
    </Panel>
  )
}

function History({ days, simulation }: { days: SalesDay[]; simulation: boolean }) {
  return (
    <Panel title="历史销售" extra={<span className="sales-tag">近 7 个美西经营日</span>}>
      {days.length ? (
        <div className="table-scroll">
          <table className="sales-table">
            <thead>
              <tr>
                <th>经营日</th>
                <th>销量</th>
                <th>已知销售额</th>
                <th>业绩表</th>
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.date}>
                  <th scope="row">
                    {day.date}
                    {day.coverage === 'partial' && <small>同步未完整</small>}
                  </th>
                  <td>{amount(day.team.units)}</td>
                  <td>
                    {knownAmount(day.team)}
                    {day.team.review.missingAmount > 0 && <small>部分金额待补</small>}
                  </td>
                  <td>
                    <PageLink href={performanceUrl(day.date, simulation)}>
                      {simulation ? '查看样张' : '查看业绩'}
                    </PageLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="暂无历史销售记录" detail="同步当前店铺订单后，这里会按天显示销量和已知销售额。" />
      )}
    </Panel>
  )
}

export function StoreHome() {
  const { admin, session } = useAccess()
  const { path, params } = useLocation()
  const [ownersOpen, setOwnersOpen] = useState(false)
  const preview = admin && params.get('view') === 'preview'
  const endpoint = '/store-sales'
  const result = useData<StoreSales>(
    endpoint + (preview ? '?view=preview' : ''),
    !!session,
    preview
      ? false
      : (data) => (data?.sync?.status === 'running' || data?.sync?.status === 'queued' ? 15_000 : false),
  )
  const report = result.data
  const simulation = preview && report?.source === 'simulation'
  const days = report?.days ?? []
  const day = days.find((d) => d.date === report?.yesterday)
  const listingsPending = !simulation && report?.listingsStatus === 'pending'
  return (
    <div className="store-sales">
      <Title eyebrow="STORE OVERVIEW" title="首页" desc="查看自家 Haul 店铺的昨日热销商品和历史销售。">
        {admin && (
          <PageLink className="btn" href={preview ? path : path + '?view=preview'}>
            {preview ? '返回店铺数据' : '查看模拟样张'}
          </PageLink>
        )}
        {admin && (
          <PageLink className="btn" href="/daily?view=preview">
            管理员日报档案
          </PageLink>
        )}
      </Title>
      {result.isPending ? (
        <Loading />
      ) : result.isError ? (
        <ErrorBox error={result.error} retry={() => void result.refetch()} />
      ) : (
        <>
          <SalesStatusBanner
            simulation={!!simulation}
            shop="U2"
            dateLabel={day?.date ?? report?.yesterday}
          />
          {!simulation && (
            <SyncStatus key={endpoint} sync={report?.sync} admin={admin} endpoint={endpoint} />
          )}
          {day?.coverage === 'partial' && (
            <Notice>该经营日尚未同步完整，以下为已读取订单的试算结果。</Notice>
          )}
          <Totals summary={day?.team} listingsPending={listingsPending} simulation={!!simulation} />
          <HotProducts key={preview ? 'preview' : 'store'} day={day} />
          <History days={days} simulation={!!simulation} />
          {!simulation && <Quality day={day} />}
          {!simulation && admin && (
            <div className="sales-owner-manager">
              <button
                type="button"
                aria-expanded={ownersOpen}
                aria-controls="sales-owners"
                onClick={() => setOwnersOpen(!ownersOpen)}
              >
                管理 SKU 负责人
              </button>
              {ownersOpen && (
                <div id="sales-owners">
                  <OwnerManager key={endpoint} endpoint={endpoint} />
                </div>
              )}
            </div>
          )}
          <Rules simulation={!!simulation} />
        </>
      )}
    </div>
  )
}
