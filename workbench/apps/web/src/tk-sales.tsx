import { useState } from 'react'
import type { Session } from './models'
import { Panel, useData, useWrite } from './ui'

type Summary = {
  shops: { name: string; orders: number; units: number; aluminum2030: number; aluminum1040: number }[]
  collector: { pairedAt: number | null; syncedAt: number | null }
}
const hongKongDay = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())

export function TkSales() {
  const [day, setDay] = useState(hongKongDay)
  const [code, setCode] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const session = useData<Session>('/session')
  const summary = useData<Summary>(`/tk-sales/summary?day=${day}`, Boolean(day), 30_000)
  const pair = useWrite<{ code: string }>(({ code: next }) => {
    setCode(next)
    setCopyStatus('')
  })
  const revoke = useWrite<{ ok: true }>(() => setCode(''))
  const collector = summary.data?.collector
  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopyStatus('已复制，回插件粘贴后点「连接 ERP」。')
    } catch {
      setCopyStatus('请点击上方的配对码，再手动复制。')
    }
  }
  return (
    <div className="stack">
      <header className="page-title">
        <h1>TK 销量汇总</h1>
      </header>
      <Panel title="三店销量">
        <label>
          订单日期 <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
        </label>
        {summary.isError && <p role="alert">暂时无法读取三店销量。</p>}
        {summary.isLoading && <p role="status">正在读取三店销量…</p>}
        {summary.data && !collector?.syncedAt && <p>等待采集设备首次同步。</p>}
        {summary.data && collector?.syncedAt && (
          <div className="table-scroll">
            <table className="sales-table">
              <thead>
                <tr>
                  <th>店铺</th>
                  <th>总单量</th>
                  <th>总件数</th>
                  <th>2030 铝皮画（件）</th>
                  <th>1040 铝皮画（件）</th>
                </tr>
              </thead>
              <tbody>
                {summary.data.shops.map((shop) => (
                  <tr key={shop.name}>
                    <th scope="row">{shop.name}</th>
                    <td>{shop.orders}</td>
                    <td>{shop.units}</td>
                    <td>{shop.aluminum2030}</td>
                    <td>{shop.aluminum1040}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Panel title="采集设备">
        <p>
          <a className="btn" href="/downloads/TK-Order-Collector-v0.1.3.zip" download>
            下载 TK 采集插件
          </a>
        </p>
        <p>
          {collector?.pairedAt ? '已配对' : '等待配对'}
          {collector?.syncedAt
            ? ` · 最近同步 ${new Date(collector.syncedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong' })}`
            : ''}
        </p>
        {session.data?.role === 'admin' && (
          <>
            <div className="actions">
              <button
                type="button"
                className="btn"
                disabled={pair.isPending || revoke.isPending}
                onClick={() => pair.mutate({ path: '/tk-sales/pair', body: {} })}
              >
                生成配对码
              </button>
              {(collector?.pairedAt || code) && (
                <button
                  type="button"
                  className="btn"
                  disabled={pair.isPending || revoke.isPending}
                  onClick={() => revoke.mutate({ path: '/tk-sales/revoke', body: {} })}
                >
                  撤销配对
                </button>
              )}
            </div>
            {code && (
              <div className="stack">
                <label>
                  一次性配对码（10 分钟内有效）{' '}
                  <input value={code} readOnly onFocus={(event) => event.target.select()} />
                </label>
                <div className="actions">
                  <button type="button" className="btn" onClick={() => void copyCode()}>
                    复制配对码
                  </button>
                  <span role="status">{copyStatus}</span>
                </div>
              </div>
            )}
            {(pair.isError || revoke.isError) && <p role="alert">设备配对操作失败，请重试。</p>}
          </>
        )}
      </Panel>
    </div>
  )
}
