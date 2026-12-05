import { Download, FolderOpen, PackageCheck, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ManualFactoryStatus } from '../../../packages/order-sorting/manual-factory'
import type {
  RunPage,
  RunResult,
  RunSummary,
  SortingState,
} from '../../../packages/order-sorting/service'
import { ErrorBox, Loading, Notice, PageLink, Panel, request, useAccess, useData } from './ui'
import './order-sorting.css'
import { FulfillmentPackPanel } from './fulfillment-pack'
import { asset, download, downloadProductAttributes } from './order-sorting-files'
import { PackOrdersPanel } from './pack-orders'

const stamp = (time: number) => new Date(time).toLocaleString('zh-CN')
const runPath = (id: string) => '/order-sorting/runs/' + encodeURIComponent(id)
type GroupFileKind = 'labels' | 'picking'
const groupFileName = { labels: 'SKU 标签', picking: '带图备货单' } as const
const groupFilePath = (runId: string, group: string, kind: GroupFileKind) =>
  runPath(runId) + '/group-' + kind + '/' + encodeURIComponent(group)
function groupFileReady(files: ManualFactoryStatus | null, name: string, kind: GroupFileKind) {
  const groups = kind === 'picking' ? files?.pickingGroups : files?.labelGroups
  return groups?.some((group) => group.group === name && group.ready) ?? false
}
async function readGroup(runId: string, group: string, kind: GroupFileKind) {
  const response = await fetch('/api' + groupFilePath(runId, group, kind))
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { message?: string } | null
    throw Error(data?.message ?? `无法读取 ${group} 的文件，请刷新后重试。`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

export function OrderSortingPage() {
  const { admin, edit } = useAccess(),
    state = useData<SortingState>('/order-sorting/state')
  const config = state.data?.config
  const [tab, setTab] = useState<'sort' | 'pack'>('pack')
  const [result, setResult] = useState<RunResult | null>(null)
  const [files, setFiles] = useState<ManualFactoryStatus | null>(null)
  const [activeFile, setActiveFile] = useState<{ group: string; kind: GroupFileKind } | null>(null)
  const [busy, setBusy] = useState(''),
    [error, setError] = useState<Error | null>(null),
    [message, setMessage] = useState('')
  const [olderRuns, setOlderRuns] = useState<RunSummary[]>([])
  const [historyEnd, setHistoryEnd] = useState(false)
  const latestRun = state.data?.runs[0]?.id
  useEffect(() => {
    void latestRun
    setOlderRuns([])
    setHistoryEnd(false)
  }, [latestRun])
  async function perform(label: string, fn: () => Promise<void>) {
    setBusy(label)
    setError(null)
    setMessage('')
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e : new Error('操作失败，请重试。'))
    } finally {
      setBusy('')
    }
  }
  function updateGroupFiles(run: RunResult, name: string, update: ManualFactoryStatus) {
    setFiles((current) => {
      const merge = (
        existing: ManualFactoryStatus['labelGroups'],
        changes: ManualFactoryStatus['labelGroups'],
      ) => (changes ? [...(existing ?? []).filter((g) => g.group !== name), ...changes] : existing)
      const next: ManualFactoryStatus = {
        state: 'LABELS_PENDING',
        labelGroups: merge(current?.labelGroups, update.labelGroups),
        pickingGroups: merge(current?.pickingGroups, update.pickingGroups),
      }
      if (
        run.plan.groups.every(
          (g) => groupFileReady(next, g.name, 'labels') && groupFileReady(next, g.name, 'picking'),
        )
      )
        next.state = 'READY'
      return next
    })
  }
  async function prepareFiles(run: RunResult) {
    const path = runPath(run.id) + '/files'
    const before = await request<ManualFactoryStatus>(path)
    setFiles(before)
    const pending = run.plan.groups.filter(
      ({ name }) => !groupFileReady(before, name, 'labels') || !groupFileReady(before, name, 'picking'),
    )
    const errors: string[] = []
    for (const [index, group] of pending.entries()) {
      setBusy(`正在生成备货单和标签（${index + 1}/${pending.length}）· ${group.name}`)
      try {
        const update = await request<ManualFactoryStatus>(
          path + '/' + encodeURIComponent(group.name),
          {},
        )
        updateGroupFiles(run, group.name, update)
        if (update.labelError) errors.push(`${group.name} · ${update.labelError}`)
        if (update.pickingError) errors.push(`${group.name} · ${update.pickingError}`)
      } catch (error) {
        errors.push(`${group.name} · ${error instanceof Error ? error.message : '生成失败，请重试。'}`)
      }
    }
    const status = await request<ManualFactoryStatus>(path)
    setFiles(status)
    if (status.state === 'READY') setMessage('带图备货单和 SKU 标签已生成，可以分别下载或下载工厂包。')
    else if (errors.length) throw Error(errors.join('\n'))
  }
  async function downloadFactory(run: RunResult, status: ManualFactoryStatus) {
    await perform('正在整理工厂包', async () => {
      const { exportPackBundle } = await import('../../../packages/order-sorting/pack-output')
      const date = run.plan.date
      const zip = await exportPackBundle(
        {
          ...status,
          id: run.id,
          date,
          plan: run.plan,
          labelSource: 'AMAZON_API',
          labels: [],
          conflicts: [],
          exportScope: 'MANUAL_EXCEL',
          attributeRevision: run.revision,
        },
        await asset(run.templateKey),
        null,
        (group) => readGroup(run.id, group, 'labels'),
        (group) => readGroup(run.id, group, 'picking'),
      )
      download(zip, date + '-手动分拣工厂包.zip', true)
    })
  }
  async function downloadGroup(run: RunResult, index: number, kind: GroupFileKind) {
    const group = run.plan.groups[index]
    const ready = groupFileReady(files, group.name, kind)
    setActiveFile({ group: group.name, kind })
    await perform(
      `${ready ? '正在下载' : '正在生成'} ${group.name} 的${groupFileName[kind]}`,
      async () => {
        if (!ready) {
          const update = await request<ManualFactoryStatus>(groupFilePath(run.id, group.name, kind), {})
          updateGroupFiles(run, group.name, update)
          if (!groupFileReady(update, group.name, kind))
            throw Error(
              (kind === 'picking' ? update.pickingError : update.labelError) ??
                `${groupFileName[kind]}暂未生成，请重试。`,
            )
        }
        const name =
          kind === 'picking'
            ? group.filename.replace(/\.xlsx$/i, '-带图备货单.xlsx')
            : `${group.name}-${run.plan.date.replaceAll('-', '')}-SKU标签.pdf`
        download(await readGroup(run.id, group.name, kind), name)
      },
    )
    setActiveFile(null)
  }
  async function exportRows() {
    if (!config) return
    await perform('正在导出属性清单', () => downloadProductAttributes(config.attributeKey, config.rows))
  }
  async function exportResult(index?: number) {
    if (!result) return
    await perform('正在生成下载文件', async () => {
      const io = await import('../../../packages/order-sorting/workbook'),
        template = await asset(result.templateKey)
      if (index === undefined)
        download(
          await io.exportZip(template, result.plan),
          '分拣订单_' + result.plan.date + '.zip',
          true,
        )
      else {
        const group = result.plan.groups[index]
        download(await io.exportGroup(template, group, result.plan.date), group.filename)
      }
    })
  }
  const plan = result?.plan
  const history = [...(state.data?.runs ?? []), ...olderRuns]
  async function loadOlderRuns() {
    const last = history.at(-1)
    if (!last) return
    await perform('正在读取历史记录', async () => {
      const next = await request<RunPage>(
        `/order-sorting/history?time=${last.createdAt}&id=${encodeURIComponent(last.id)}`,
      )
      setOlderRuns((previous) => [...previous, ...next.runs])
      setHistoryEnd(!next.next)
    })
  }
  const setupHelp = (
    <>
      尚未导入产品属性清单和分拣模板。
      {admin ? (
        <PageLink href="/product-data?view=import">前往产品资料管理完成首次导入</PageLink>
      ) : (
        '请联系管理员完成首次导入。'
      )}
    </>
  )
  return (
    <div className="order-sorting-page">
      <header className="sorting-header">
        <h1>订单分拣</h1>
        <nav className="sorting-tabs" aria-label="订单分拣视图">
          <button
            type="button"
            className={tab === 'pack' ? 'active' : ''}
            aria-pressed={tab === 'pack'}
            onClick={() => setTab('pack')}
          >
            Pack 订单
          </button>
          <button
            type="button"
            className={tab === 'sort' ? 'active' : ''}
            aria-pressed={tab === 'sort'}
            onClick={() => setTab('sort')}
          >
            <PackageCheck size={16} aria-hidden="true" />
            旧版分拣记录
          </button>
        </nav>
        <div className="sorting-header-actions">
          <a
            className="btn secondary"
            href="/downloads/SellerFlex-Batch-Inventory-v0.8.2.zip"
            download
            title="下载分拣插件 v0.8.2"
          >
            <Download size={16} aria-hidden="true" />
            下载分拣插件
          </a>
          <button
            type="button"
            className="secondary"
            aria-label="刷新分拣配置"
            title="刷新分拣配置"
            disabled={!!busy}
            onClick={() => void state.refetch()}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <ErrorBox error={error || state.error} />
      {message && <Notice success>{message}</Notice>}
      {busy && (
        <p className="muted" aria-live="polite">
          {busy}…
        </p>
      )}
      {state.isLoading ? (
        <Loading />
      ) : (
        <>
          {!config &&
            (tab === 'pack' ? (
              <p className="sorting-setup-note" role="status">
                {setupHelp}
              </p>
            ) : (
              <Notice>{setupHelp}</Notice>
            ))}
          {tab === 'pack' ? (
            <>
              <FulfillmentPackPanel />
              <details>
                <summary>查看旧版 Pack 批次</summary>
                <PackOrdersPanel historyOnly />
              </details>
            </>
          ) : (
            <>
              {plan && (
                <Panel title="已生成的分拣结果">
                  <div className="panel-body stack">
                    <div className="sorting-stats">
                      <div>
                        <small>订单日期</small>
                        <strong>{plan.date}</strong>
                      </div>
                      <div>
                        <small>分组</small>
                        <strong>{plan.groups.length}</strong>
                      </div>
                      <div>
                        <small>原始记录</small>
                        <strong>{plan.totalRows}</strong>
                      </div>
                      <div>
                        <small>数量合计</small>
                        <strong>{plan.totalUnits}</strong>
                      </div>
                    </div>
                    <p className="muted">
                      新增产品代码 {plan.additions.length} 个，填写分类 {plan.filled} 处。
                      {`生成于 ${stamp(result!.createdAt)}，使用清单 v${result!.revision}。`}
                    </p>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>分组 / 文件名</th>
                            <th>订单记录</th>
                            <th>合并后明细</th>
                            <th>数量</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {plan.groups.map((g, i) => (
                            <tr key={g.name}>
                              <td>
                                <strong>{g.name}</strong>
                                <small className="sorting-filename">{g.filename}</small>
                              </td>
                              <td>{g.raw.length}</td>
                              <td>{g.detail.length}</td>
                              <td>{g.units}</td>
                              <td>
                                {result ? (
                                  <div className="actions">
                                    <button
                                      type="button"
                                      className="secondary"
                                      disabled={!!busy}
                                      aria-label={'下载 ' + g.filename}
                                      onClick={() => void exportResult(i)}
                                    >
                                      分拣表
                                    </button>
                                    {(['picking', 'labels'] as const).map((kind) => {
                                      const ready = groupFileReady(files, g.name, kind)
                                      const active =
                                        activeFile?.group === g.name && activeFile.kind === kind
                                      return (
                                        <button
                                          key={kind}
                                          type="button"
                                          className="secondary"
                                          disabled={!!busy || (!ready && !edit)}
                                          onClick={() => void downloadGroup(result, i, kind)}
                                        >
                                          {active
                                            ? `正在处理${groupFileName[kind]}…`
                                            : `${ready ? '下载' : '生成并下载'}${groupFileName[kind]}`}
                                        </button>
                                      )
                                    })}
                                  </div>
                                ) : g.name === '待确认' ? (
                                  '待确认分类'
                                ) : (
                                  '待生成'
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {plan.additions.length > 0 && (
                      <details>
                        <summary>查看新增产品代码</summary>
                        <div className="sorting-additions">
                          {plan.additions.map((a) => (
                            <p key={a.code}>
                              <b>{a.code}</b> · {a.group ?? '分类留空'} <small>{a.sku}</small>
                            </p>
                          ))}
                        </div>
                      </details>
                    )}
                    <div className="actions">
                      {result &&
                        (files?.state === 'READY' ? (
                          <button
                            type="button"
                            disabled={!!busy}
                            onClick={() => void downloadFactory(result, files)}
                          >
                            <Download size={16} />
                            下载整批工厂包
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!edit || !!busy}
                            onClick={() =>
                              void perform('正在生成备货单和标签', () => prepareFiles(result))
                            }
                          >
                            生成／重试整批备货单和标签
                          </button>
                        ))}
                      {result && (
                        <button type="button" disabled={!!busy} onClick={() => void exportResult()}>
                          <Download size={16} />
                          下载全部分拣表 ZIP
                        </button>
                      )}
                      {result && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={!!busy}
                          onClick={() => void exportRows()}
                        >
                          下载当前属性清单
                        </button>
                      )}
                    </div>
                  </div>
                </Panel>
              )}
              <Panel title="分拣记录">
                <div className="panel-body">
                  {!history.length ? (
                    <div className="sorting-empty">
                      <FolderOpen size={28} />
                      <p>生成后会在这里保存记录，可随时重新下载。</p>
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>原始文件</th>
                            <th>订单日期</th>
                            <th>分组 / 记录 / 数量</th>
                            <th>生成时间</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {history.map((r) => (
                            <tr key={r.id}>
                              <td>{r.filename}</td>
                              <td>{r.date}</td>
                              <td>
                                {r.groups} / {r.rows} / {r.units}
                              </td>
                              <td>{stamp(r.createdAt)}</td>
                              <td>
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={!!busy}
                                  onClick={() =>
                                    void perform('正在读取历史结果', async () => {
                                      setResult(await request<RunResult>(runPath(r.id)))
                                      setFiles(null)
                                      setFiles(
                                        await request<ManualFactoryStatus>(runPath(r.id) + '/files'),
                                      )
                                    })
                                  }
                                >
                                  查看分拣结果
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {!historyEnd && history.length >= 30 && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={!!busy}
                      onClick={() => void loadOlderRuns()}
                    >
                      加载更早记录
                    </button>
                  )}
                </div>
              </Panel>
            </>
          )}
        </>
      )}
    </div>
  )
}
