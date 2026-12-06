import { Search } from 'lucide-react'
import { useState } from 'react'
import type { ProductTeamOwners, SkuTeamPrefix } from '../../../packages/product-data/team-prefixes'
import { ErrorBox, Loading, Notice, Panel } from './ui'

export const salesPrefixesPath = '/order-sorting/product-data/team-prefixes'
export type DisplayGroupKey = 'a' | 'b' | 'c' | 'jimei'

const groupMeta: Record<DisplayGroupKey, { label: string; tone: string }> = {
  a: { label: 'A组', tone: 'slate' },
  b: { label: 'B组', tone: 'slate' },
  c: { label: 'C组', tone: 'blue' },
  jimei: { label: '集美', tone: 'teal' },
}

export type ProductSalesRow = SkuTeamPrefix & {
  name?: string
  operator?: string
  isJimei?: boolean
  matchedCount?: number
  rowIndex?: number | null
}

function rowGroup(item: ProductSalesRow): DisplayGroupKey {
  if (item.isJimei || item.prefix.toUpperCase().startsWith('HUJM') || /J1T/i.test(item.prefix)) {
    return 'jimei'
  }
  return item.team
}

export function ProductSalesPrefixes({
  rows,
  teamOwners,
  loading,
  error,
  onMaintain,
  onQuickAssignOperator,
}: {
  rows: ProductSalesRow[]
  teamOwners?: ProductTeamOwners
  loading: boolean
  error: Error | null
  onMaintain: (item: SkuTeamPrefix) => void
  onQuickAssignOperator?: (item: ProductSalesRow, operator: string) => Promise<void>
}) {
  const [search, setSearch] = useState('')
  const [teamFilter, setTeamFilter] = useState<'' | DisplayGroupKey>('')
  const [assignFilter, setAssignFilter] = useState<'' | 'assigned' | 'unassigned'>('')
  const [savingPrefix, setSavingPrefix] = useState<string | null>(null)
  const [quickError, setQuickError] = useState<Error | null>(null)
  const [quickMsg, setQuickMsg] = useState('')

  const term = search.trim().toUpperCase()
  const counts = {
    all: rows.length,
    a: rows.filter((r) => rowGroup(r) === 'a').length,
    b: rows.filter((r) => rowGroup(r) === 'b').length,
    c: rows.filter((r) => rowGroup(r) === 'c').length,
    jimei: rows.filter((r) => rowGroup(r) === 'jimei').length,
    unassigned: rows.filter((r) => !r.operator?.trim()).length,
  }

  const filtered = rows
    .filter((item) => {
      const grp = rowGroup(item)
      if (teamFilter && grp !== teamFilter) return false
      if (assignFilter === 'assigned' && !item.operator?.trim()) return false
      if (assignFilter === 'unassigned' && item.operator?.trim()) return false
      if (!term) return true
      return [item.prefix, item.name, item.operator].some((value) => value?.toUpperCase().includes(term))
    })
    .sort((a, b) => Number(!b.operator) - Number(!a.operator) || a.prefix.localeCompare(b.prefix))

  const hasFilter = Boolean(term || teamFilter || assignFilter)

  async function assignOperator(item: ProductSalesRow, nextOperator: string) {
    if (!onQuickAssignOperator) return
    setSavingPrefix(item.prefix)
    setQuickError(null)
    setQuickMsg('')
    try {
      await onQuickAssignOperator(item, nextOperator)
      setQuickMsg(`${item.prefix} 的归属运营已更新为「${nextOperator || '待分配'}」。`)
    } catch (failure) {
      setQuickError(failure instanceof Error ? failure : new Error('更新归属运营失败。'))
    } finally {
      setSavingPrefix(null)
    }
  }

  return (
    <Panel title="销量归属">
      <div className="panel-body stack">
        <ErrorBox error={quickError || error} />
        {quickMsg && <Notice success>{quickMsg}</Notice>}

        <div className="unified-filter-header">
          <fieldset className="unified-pill-strip" aria-label="按运营组快速筛选">
            <button
              type="button"
              aria-pressed={!teamFilter && !assignFilter}
              onClick={() => {
                setTeamFilter('')
                setAssignFilter('')
              }}
            >
              全部 <strong>{counts.all}</strong>
            </button>
            <button
              type="button"
              className="tone-warn"
              aria-pressed={assignFilter === 'unassigned'}
              onClick={() => {
                setAssignFilter(assignFilter === 'unassigned' ? '' : 'unassigned')
              }}
            >
              待分配运营 <strong>{counts.unassigned}</strong>
            </button>
            {(
              [
                ['c', 'C组'],
                ['jimei', '集美'],
                ['a', 'A组'],
                ['b', 'B组'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={teamFilter === key}
                onClick={() => setTeamFilter(teamFilter === key ? '' : key)}
              >
                {label} <strong>{counts[key]}</strong>
              </button>
            ))}
          </fieldset>
        </div>

        <fieldset className="product-filter-bar unified-inline-bar" aria-label="销量归属筛选">
          <label className="product-filter-search">
            搜索前缀、品名或运营{' '}
            <span>
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                placeholder="产品代码、SKU 前缀、品名或负责人"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </span>
          </label>
          <label>
            运营组{' '}
            <select
              value={teamFilter}
              onChange={(event) => setTeamFilter(event.target.value as '' | DisplayGroupKey)}
            >
              <option value="">全部运营组</option>
              <option value="a">A组</option>
              <option value="b">B组</option>
              <option value="c">C组</option>
              <option value="jimei">集美</option>
            </select>
          </label>
          <label>
            分配状态{' '}
            <select
              value={assignFilter}
              onChange={(event) => setAssignFilter(event.target.value as '' | 'assigned' | 'unassigned')}
            >
              <option value="">全部状态</option>
              <option value="unassigned">待分配运营</option>
              <option value="assigned">已分配运营</option>
            </select>
          </label>
          {hasFilter && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setSearch('')
                setTeamFilter('')
                setAssignFilter('')
              }}
            >
              清除筛选
            </button>
          )}
        </fieldset>

        {loading ? (
          <Loading />
        ) : (
          <>
            <div className="product-results" aria-live="polite">
              <strong>{filtered.length}</strong> 条归属
              {hasFilter && ` / 共 ${rows.length} 条`}
            </div>
            {filtered.length ? (
              <div className="table-wrap product-sales-table">
                <table aria-label="销量归属">
                  <thead>
                    <tr>
                      <th>产品代码 / SKU 前缀</th>
                      <th>品名</th>
                      <th>运营组</th>
                      <th>关联档案</th>
                      <th>归属运营（可直接切换）</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((item) => {
                      const grp = rowGroup(item)
                      const existingTeamOwners = rows
                        .filter(
                          (r) =>
                            r.team === item.team && r.operator?.trim() && r.operator.trim() !== '集美',
                        )
                        .map((r) => r.operator!.trim())
                      const ownerOptions = [
                        ...new Set([...(teamOwners?.[item.team] ?? []), ...existingTeamOwners]),
                      ].sort((a, b) => a.localeCompare(b, 'zh-CN'))
                      const currentOwner = item.operator?.trim() ?? ''
                      const canQuickAssign =
                        !!onQuickAssignOperator && item.rowIndex != null && item.rowIndex >= 0
                      const busy = savingPrefix === item.prefix
                      return (
                        <tr key={item.prefix}>
                          <td className="product-code">{item.prefix}</td>
                          <td>{item.name || <span className="muted">未填品名</span>}</td>
                          <td>
                            <span className={`sales-team-pill tone-${groupMeta[grp].tone}`}>
                              {groupMeta[grp].label}
                            </span>
                          </td>
                          <td>
                            {item.matchedCount ? (
                              <span>{item.matchedCount} 条产品</span>
                            ) : (
                              <span className="muted">仅前缀规则</span>
                            )}
                          </td>
                          <td>
                            {canQuickAssign && ownerOptions.length > 0 ? (
                              <select
                                className="inline-owner-select"
                                aria-label={`指定 ${item.prefix} 归属运营`}
                                disabled={busy}
                                value={currentOwner}
                                onChange={(event) => void assignOperator(item, event.target.value)}
                              >
                                <option value="">待分配</option>
                                {currentOwner && !ownerOptions.includes(currentOwner) && (
                                  <option value={currentOwner}>{currentOwner}</option>
                                )}
                                {ownerOptions.map((name) => (
                                  <option key={name} value={name}>
                                    {name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className={`sales-owner-chip${currentOwner ? '' : ' pending'}`}>
                                {currentOwner || '待分配'}
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy}
                              onClick={() => onMaintain(item)}
                            >
                              维护资料
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="sorting-empty">{hasFilter ? '当前筛选下没有销量归属' : '暂无销量归属'}</p>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}
