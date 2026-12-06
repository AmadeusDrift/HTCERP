import { Download } from 'lucide-react'
import { useState } from 'react'
import type { SalesDay, StoreSales } from '../../../packages/store-sales/report'
import { CaptainPerformance, PerformanceSource } from './captainbi-performance'
import { PerformanceWorkbenchPage } from './performance-workbench'
import { Select } from './select'
import {
  knownAmount,
  OwnerManager,
  percent,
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
  useGo,
  useLocation,
} from './ui'
import './performance.css'

function PerformanceBreakdown({
  day,
  admin,
  listingsPending,
}: {
  day?: SalesDay
  admin: boolean
  listingsPending: boolean
}) {
  const s = day?.team
  return (
    <>
      <Panel title="团队备货占比" extra={<span className="sales-tag">Haul 订单 · 按商品行统计</span>}>
        {s ? (
          <div className="table-scroll">
            <table className="sales-table">
              <thead>
                <tr>
                  <th>备货类型</th>
                  <th>销量</th>
                  <th>销量占比</th>
                  <th>已知销售额</th>
                  <th>已知销售额占比</th>
                </tr>
              </thead>
              <tbody>
                {(['jit', 'standard'] as const).map((group) => (
                  <tr key={group}>
                    <th scope="row">{group === 'jit' ? 'JIT' : '标准备货'}</th>
                    <td>{amount(s[group].units)}</td>
                    <td>{percent(s[group].units, s.jit.units + s.standard.units)}</td>
                    <td>{usd(s[group].cents)}</td>
                    <td>{percent(s[group].cents, s.jit.cents + s.standard.cents)}</td>
                  </tr>
                ))}
                <tr>
                  <th scope="row">待核对</th>
                  <td>{amount(s.review.units)}</td>
                  <td>—</td>
                  <td>
                    {usd(s.review.missingAmount && s.review.cents === 0 ? null : s.review.cents)}
                    （已知部分）
                  </td>
                  <td>—</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="暂无团队业绩" detail="该经营日还没有可汇总的店铺订单。" />
        )}
        <p className="sales-footnote">
          {s && (
            <>
              占比分母为 {s.jit.units + s.standard.units} 件、{usd(s.jit.cents + s.standard.cents)}。
            </>
          )}
          缺 SKU 或缺金额的销售行排除在两项占比之外。
        </p>
      </Panel>
      <Panel
        title={admin ? '运营业绩' : '我的业绩'}
        extra={<span className="sales-tag">{admin ? '管理员可查看全部' : '仅本人明细'}</span>}
      >
        {day && day.operators.length > 0 ? (
          <div className="table-scroll">
            <table className="sales-table">
              <thead>
                <tr>
                  {[
                    '运营',
                    '销量',
                    '已知销售额',
                    'JIT 件数 / 金额',
                    '标准件数 / 金额',
                    '新增刊登',
                    '待核对销售行',
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {day.operators.map(({ name, summary }) => (
                  <tr key={name ?? 'unassigned'}>
                    <th scope="row">{name ?? '待归属'}</th>
                    <td>{summary.units}</td>
                    <td>
                      {knownAmount(summary)}
                      {summary.review.missingAmount > 0 && (
                        <small>{summary.review.missingAmount} 行金额待补</small>
                      )}
                    </td>
                    <td>
                      {summary.jit.units} / {usd(summary.jit.cents)}
                    </td>
                    <td>
                      {summary.standard.units} / {usd(summary.standard.cents)}
                    </td>
                    <td>{listingsPending ? '—' : summary.newListings}</td>
                    <td>{summary.review.lines}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title="暂无已归属业绩"
            detail={
              admin
                ? '该经营日还没有可展示的运营业绩。'
                : '该经营日暂无归属到你账号的订单；由管理员核对 SKU 负责人后会自动更新。'
            }
          />
        )}
        {s && (
          <p className="sales-footnote">
            {listingsPending ? (
              '刊登数据尚未接入，新增刊登显示为「—」。'
            ) : (
              <>另有 {s.unknownListings} 条刊登关系待核对。父体不计入新增刊登。</>
            )}
          </p>
        )}
      </Panel>
    </>
  )
}

function LegacyStorePerformance() {
  const { admin, edit, session } = useAccess()
  const { path, params } = useLocation()
  const go = useGo()
  const [ownersOpen, setOwnersOpen] = useState(false)
  const captain = admin && params.get('source') === 'captainbi'
  const preview =
    admin && !captain && (params.get('preview') === '1' || params.get('view') === 'preview')
  const remote = !preview && !captain && params.get('shop') === 'U4'
  const endpoint = remote ? '/operations-exports/u4/performance' : '/store-sales'
  const result = useData<StoreSales>(
    endpoint + (preview ? '?view=preview' : ''),
    !!session && !captain,
    preview || captain
      ? false
      : (data) => (data?.sync?.status === 'running' || data?.sync?.status === 'queued' ? 15_000 : false),
  )
  const report = result.data
  const simulation = preview && report?.source === 'simulation'
  const days = report?.days ?? []
  const day = days.find((d) => d.date === params.get('date')) ?? days[0]
  const listingsPending = !simulation && report?.listingsStatus === 'pending'

  function switchShop(shop: 'U2' | 'U4') {
    if ((shop === 'U4') === remote) return
    setOwnersOpen(false)
    const next = new URLSearchParams()
    next.set('view', 'legacy')
    const selected = params.get('date')
    if (shop === 'U4') next.set('shop', 'U4')
    if (selected) next.set('date', selected)
    go('/performance?' + next.toString())
  }

  return (
    <div className="store-sales">
      <Title
        eyebrow="TEAM PERFORMANCE"
        title="业绩表"
        desc={
          captain
            ? '按授权店铺和美西经营日查看船长 BI 订单，核对重合店铺的 Haul 数据。'
            : '按店铺与美西经营日查看团队汇总、备货占比与运营业绩。'
        }
      >
        <PageLink className="btn" href="/performance">
          返回业绩工作台
        </PageLink>
        {!preview && edit && (
          <PageLink
            className="btn"
            href={captain ? '/download-center?source=captain' : '/download-center'}
          >
            <Download aria-hidden="true" />
            前往下载专区
          </PageLink>
        )}
        {admin && !captain && (
          <PageLink
            className="btn"
            href={preview ? path + '?view=legacy' : path + '?view=legacy&preview=1'}
          >
            {preview ? '返回店铺数据' : '查看模拟样张'}
          </PageLink>
        )}
      </Title>
      {captain ? (
        <CaptainPerformance />
      ) : (
        <>
          {(!preview || days.length > 0) && (
            <section className="perf-toolbar" aria-label="业绩筛选">
              {!preview && (
                <fieldset className="perf-shop-switch" aria-label="业绩店铺">
                  <span className="perf-switch-prefix">店铺</span>
                  {(['U2', 'U4'] as const).map((shop) => {
                    const active = (shop === 'U4') === remote
                    return (
                      <button
                        key={shop}
                        type="button"
                        aria-pressed={active}
                        title={shop === 'U2' ? 'U2 · 亚马逊直连店铺' : 'U4 · 异地采集店铺'}
                        onClick={() => switchShop(shop)}
                      >
                        {shop}
                      </button>
                    )
                  })}
                </fieldset>
              )}
              {days.length > 0 && (
                <Select
                  variant="filter"
                  prefix="经营日"
                  aria-label="业绩经营日"
                  value={day?.date}
                  options={days.map((d) => ({ value: d.date, label: d.date }))}
                  onValueChange={(date) => go(performanceUrl(date, !!simulation, remote))}
                />
              )}
              {admin && !preview && (
                <div className="perf-toolbar-end">
                  <PerformanceSource day={params.get('date')} />
                </div>
              )}
            </section>
          )}
          {result.isPending ? (
            <Loading />
          ) : result.isError ? (
            <ErrorBox error={result.error} retry={() => void result.refetch()} />
          ) : (
            <>
              <SalesStatusBanner
                simulation={!!simulation}
                shop={remote ? 'U4' : 'U2'}
                dateLabel={day?.date ?? report?.yesterday}
              />
              {!simulation && (
                <SyncStatus key={endpoint} sync={report?.sync} admin={admin} endpoint={endpoint} />
              )}
              {day?.coverage === 'partial' && (
                <Notice>该经营日尚未同步完整，以下为已读取订单的试算结果。</Notice>
              )}
              <Totals summary={day?.team} listingsPending={listingsPending} simulation={!!simulation} />
              <PerformanceBreakdown day={day} admin={admin} listingsPending={listingsPending} />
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
        </>
      )}
    </div>
  )
}

export function StorePerformance() {
  const { admin } = useAccess()
  const { params } = useLocation()
  const captain = admin && params.get('source') === 'captainbi'
  const legacy = params.get('view') === 'legacy'
  if (captain || legacy) return <LegacyStorePerformance />
  return <PerformanceWorkbenchPage />
}
