import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Cable, RefreshCw, ShieldCheck } from 'lucide-react'
import { ConnectionCredentials } from './connection-credentials'
import { Facts } from './detail'
import type { CaptainStatus, CaptainStore } from './models'
import {
  amount,
  Badge,
  date,
  Empty,
  ErrorBox,
  Loading,
  Notice,
  PageLink,
  Panel,
  request,
  useData,
} from './ui'
import './captainbi.css'

export const captainApi = '/connections/captainbi'
export const captainSettingsUrl = '/settings?tab=captainbi'

export function captainPerformanceUrl(storeId?: number, day?: string | null) {
  const params = new URLSearchParams({ source: 'captainbi' })
  if (storeId !== undefined) params.set('store', String(storeId))
  if (day) params.set('date', day)
  return '/performance?' + params
}

export function captainStoreAvailable(store: CaptainStore) {
  return store.active && store.country === 'US' && store.currency === 'USD'
}

export function captainStoreLabel(store: CaptainStore) {
  return (store.title || '店铺') + ' · #' + store.id
}

export function useCaptainAction<T>(path: string, reportPath?: string) {
  const cache = useQueryClient()
  return useMutation({
    mutationFn: (body: { enabled?: boolean; date?: string }) => request<T>(captainApi + path, body),
    onSettled: async () => {
      const paths = reportPath ? [captainApi, reportPath] : [captainApi]
      await Promise.all(paths.map((path) => cache.invalidateQueries({ queryKey: [path], exact: true })))
    },
  })
}

function AuthorizedStore({ store }: { store: CaptainStore }) {
  const automatic = useCaptainAction<{ ok: true }>('/stores/' + store.id + '/automatic')
  const available = captainStoreAvailable(store)
  const enabled = automatic.isPending
    ? (automatic.variables?.enabled ?? store.automatic)
    : store.automatic
  return (
    <tr>
      <th scope="row">
        {captainStoreLabel(store)}
        {store.seller && <small>Seller ID · {store.seller}</small>}
      </th>
      <td data-label="站点 / 币种">
        {store.country || '—'} / {store.currency || '—'}
      </td>
      <td data-label="授权状态">
        {store.active ? '已授权' : '已停用'}
        {store.overlap && <small>与 Haul 直连店铺重合</small>}
      </td>
      <td data-label="自动同步">
        {available ? (
          <label className="captain-automatic">
            <input
              type="checkbox"
              role="switch"
              aria-label={captainStoreLabel(store) + ' 自动同步'}
              aria-checked={enabled}
              checked={enabled}
              disabled={automatic.isPending}
              onChange={(event) => automatic.mutate({ enabled: event.target.checked })}
            />
            {automatic.isPending ? '保存中…' : store.automatic ? '已开启' : '已关闭'}
          </label>
        ) : (
          '不可用'
        )}
        {store.lastAutoDay && <small>上次完成 {store.lastAutoDay}（美西）</small>}
        {store.autoError && <small>上次自动同步中断 · {store.autoError}</small>}
        <ErrorBox error={automatic.error} />
      </td>
      <td data-label="业绩表">
        {available ? <PageLink href={captainPerformanceUrl(store.id)}>查看业绩</PageLink> : '—'}
      </td>
    </tr>
  )
}

export function CaptainSettings() {
  const query = useData<CaptainStatus>(captainApi)
  const cache = useQueryClient()
  const network = useCaptainAction<{ reachable: true; httpStatus: number; checkedAt: string }>(
    '/network',
  )
  const auth = useCaptainAction<{ authenticated: true; checkedAt: string }>('/test')
  const discover = useCaptainAction<{ stores: number; checkedAt: string }>('/discover')
  if (query.isPending) return <Loading />
  if (query.isError) return <ErrorBox error={query.error} retry={() => void query.refetch()} />
  const status = query.data
  const busy = network.isPending || auth.isPending || discover.isPending
  const exhausted = status.usedToday >= status.dailyLimit

  function savedCredentials() {
    auth.reset()
    discover.reset()
    cache.removeQueries({
      predicate: ({ queryKey }) =>
        typeof queryKey[0] === 'string' && queryKey[0].startsWith(captainApi + '/stores/'),
    })
    cache.setQueryData<CaptainStatus>([captainApi], {
      ...status,
      configured: true,
      lastAuthAt: null,
      lastDiscoveredAt: null,
      stores: [],
    })
    void query.refetch()
  }

  return (
    <div className="stack">
      <div className="captain-settings-grid">
        <Panel
          title="船长 BI 开放平台"
          extra={
            <Badge tone={status.configured ? 'teal' : 'amber'}>
              {status.configured ? '已配置' : '待配置'}
            </Badge>
          }
        >
          <div className="panel-body stack">
            <p>填写船长 BI 开放平台分配给本应用的 App ID 和 App Secret。</p>
            <div className="inline">
              <ConnectionCredentials
                provider="captainbi"
                configured={status.configured}
                available={status.credentialEditing}
                disabled={busy}
                onSaved={savedCredentials}
              />
            </div>
            {!status.credentialEditing && <p className="muted">请联系部署管理员启用凭据加密保存。</p>}
          </div>
          <Facts
            rows={[
              [
                '今日 ERP 请求预算',
                `${amount(status.usedToday)} / ${amount(status.dailyLimit)} 次（北京时间）`,
              ],
              [
                '最近认证成功',
                status.lastAuthAt ? date(status.lastAuthAt, true) + '（北京时间）' : '尚未认证',
              ],
            ]}
          />
        </Panel>
        <Panel title="连接检查">
          <div className="panel-body stack">
            <div className="captain-check">
              <div>
                <h3>网络连通性</h3>
                <p>从 ERP 服务器访问船长 BI，检查 HTTP 响应。</p>
              </div>
              <button type="button" disabled={busy} onClick={() => network.mutate({})}>
                <Cable />
                {network.isPending ? '检测中…' : '检测网络'}
              </button>
            </div>
            {network.data && (
              <Notice success>
                网络可达，已收到预期的 HTTP {network.data.httpStatus} 响应。
                {date(network.data.checkedAt, true)}（北京时间）
              </Notice>
            )}
            <ErrorBox error={network.error} />
            <div className="captain-check">
              <div>
                <h3>应用认证</h3>
                <p>使用已保存的凭据向船长 BI 验证访问权限。</p>
              </div>
              <button
                type="button"
                disabled={busy || !status.configured || exhausted}
                onClick={() => auth.mutate({})}
              >
                <ShieldCheck />
                {auth.isPending ? '验证中…' : '验证凭据'}
              </button>
            </div>
            {auth.data && (
              <Notice success>凭据验证成功 · {date(auth.data.checkedAt, true)}（北京时间）</Notice>
            )}
            <ErrorBox error={auth.error} />
            {exhausted && <Notice>今日 ERP 请求预算已用完，预算按北京时间次日重置。</Notice>}
          </div>
        </Panel>
      </div>
      {status.configured && (
        <Panel
          title="授权店铺"
          extra={
            <button type="button" disabled={busy || exhausted} onClick={() => discover.mutate({})}>
              <RefreshCw />
              {discover.isPending ? '正在读取…' : '读取授权店铺'}
            </button>
          }
        >
          <div className="panel-body stack">
            <p className="muted">
              启用中的美国站美元店铺可查看业绩。开启自动同步后，ERP
              会读取该店最近一个已结束的美西经营日订单。
            </p>
            {status.lastDiscoveredAt && (
              <small>店铺列表更新于 {date(status.lastDiscoveredAt, true)}（北京时间）</small>
            )}
            {discover.data && <Notice success>已读取 {amount(discover.data.stores)} 家店铺。</Notice>}
            <ErrorBox error={discover.error} />
          </div>
          {status.stores.length ? (
            <div className="table-scroll">
              <table className="captain-store-table">
                <thead>
                  <tr>
                    <th>店铺</th>
                    <th>站点 / 币种</th>
                    <th>授权状态</th>
                    <th>自动同步</th>
                    <th>业绩表</th>
                  </tr>
                </thead>
                <tbody>
                  {status.stores.map((store) => (
                    <AuthorizedStore key={store.id} store={store} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title={status.lastDiscoveredAt ? '未找到授权店铺' : '尚未读取店铺列表'}
              detail={
                status.lastDiscoveredAt
                  ? '请在船长 BI 确认应用的店铺授权，然后重新读取。'
                  : '点击「读取授权店铺」查看这组凭据可用的店铺。'
              }
            />
          )}
        </Panel>
      )}
    </div>
  )
}
