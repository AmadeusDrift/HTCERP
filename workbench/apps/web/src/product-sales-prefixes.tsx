import { Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  type ProductTeam,
  type ProductTeamOwners,
  type SkuTeamPrefix,
  skuTeamNames,
} from '../../../packages/product-data/team-prefixes'
import {
  Button,
  DataTable,
  type DataTableColumn,
  type DataTableSort,
  Input,
  SelectField,
  StatusBadge,
  type StatusTone,
} from './components/ui'
import { ErrorBox, Notice, PageLink } from './ui'

export const salesPrefixesPath = '/order-sorting/product-data/team-prefixes'

const groupMeta: Record<ProductTeam, { label: string; tone: StatusTone }> = {
  a: { label: 'A组', tone: 'neutral' },
  b: { label: 'B组', tone: 'neutral' },
  c: { label: 'C组', tone: 'info' },
  jimei: { label: '集美', tone: 'teal' },
}

export type ProductSalesRow = SkuTeamPrefix & {
  name?: string
  operator?: string
  matchedCount?: number
  rowIndex?: number | null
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
  const [teamFilter, setTeamFilter] = useState<'' | ProductTeam>('')
  const [assignFilter, setAssignFilter] = useState<'' | 'assigned' | 'unassigned'>('')
  const [sort, setSort] = useState<DataTableSort | null>(null)
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(50)
  const [savingPrefix, setSavingPrefix] = useState<string | null>(null)
  const [quickError, setQuickError] = useState<Error | null>(null)
  const [quickMsg, setQuickMsg] = useState('')

  const term = search.trim().toUpperCase()
  const counts = useMemo(
    () => ({
      all: rows.length,
      a: rows.filter((r) => r.team === 'a').length,
      b: rows.filter((r) => r.team === 'b').length,
      c: rows.filter((r) => r.team === 'c').length,
      jimei: rows.filter((r) => r.team === 'jimei').length,
      unassigned: rows.filter((r) => !r.operator?.trim()).length,
    }),
    [rows],
  )

  const existingOwnersByTeam = useMemo(() => {
    const byTeam: Record<ProductTeam, Set<string>> = {
      a: new Set(teamOwners?.a ?? []),
      b: new Set(teamOwners?.b ?? []),
      c: new Set(teamOwners?.c ?? []),
      jimei: new Set(teamOwners?.jimei ?? []),
    }
    for (const r of rows) {
      const op = r.operator?.trim()
      if (op && op !== '集美') byTeam[r.team].add(op)
    }
    return {
      a: [...byTeam.a].sort((a, b) => a.localeCompare(b, 'zh-CN')),
      b: [...byTeam.b].sort((a, b) => a.localeCompare(b, 'zh-CN')),
      c: [...byTeam.c].sort((a, b) => a.localeCompare(b, 'zh-CN')),
      jimei: [...byTeam.jimei].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    }
  }, [rows, teamOwners])

  const filtered = useMemo(() => {
    const matched = rows.filter((item) => {
      if (teamFilter && item.team !== teamFilter) return false
      if (assignFilter === 'assigned' && !item.operator?.trim()) return false
      if (assignFilter === 'unassigned' && item.operator?.trim()) return false
      if (!term) return true
      return [item.prefix, item.name, item.operator].some((value) => value?.toUpperCase().includes(term))
    })
    if (!sort) {
      return matched.sort(
        (a, b) => Number(!b.operator) - Number(!a.operator) || a.prefix.localeCompare(b.prefix),
      )
    }
    const dir = sort.direction === 'asc' ? 1 : -1
    return [...matched].sort((a, b) => {
      if (sort.columnId === 'team') return a.team.localeCompare(b.team) * dir
      if (sort.columnId === 'matchedCount') return ((a.matchedCount ?? 0) - (b.matchedCount ?? 0)) * dir
      if (sort.columnId === 'operator')
        return (a.operator ?? '').localeCompare(b.operator ?? '', 'zh-CN') * dir
      return a.prefix.localeCompare(b.prefix) * dir
    })
  }, [rows, teamFilter, assignFilter, term, sort])

  const hasFilter = Boolean(term || teamFilter || assignFilter)
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visibleRows = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const teamsMissingOwnerAccounts = useMemo(() => {
    const seen = new Set<ProductTeam>()
    for (const item of filtered) {
      if (!item.operator?.trim() && existingOwnersByTeam[item.team].length === 0) seen.add(item.team)
    }
    return [...seen]
  }, [filtered, existingOwnersByTeam])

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

  function clearFilters() {
    setSearch('')
    setTeamFilter('')
    setAssignFilter('')
    setPage(0)
  }

  const tableColumns: DataTableColumn<ProductSalesRow>[] = [
    {
      id: 'prefix',
      header: '产品代码 / SKU 前缀',
      sticky: 'left',
      width: 200,
      sortable: true,
      render: (item) => <span className="product-code">{item.prefix}</span>,
    },
    {
      id: 'name',
      header: '品名',
      minWidth: 160,
      render: (item) => item.name || <span className="muted">未填品名</span>,
    },
    {
      id: 'team',
      header: '运营组',
      minWidth: 84,
      sortable: true,
      render: (item) => (
        <StatusBadge tone={groupMeta[item.team].tone} dot>
          {groupMeta[item.team].label}
        </StatusBadge>
      ),
    },
    {
      id: 'matchedCount',
      header: '关联档案',
      numeric: true,
      sortable: true,
      minWidth: 100,
      render: (item) =>
        item.matchedCount ? (
          <span>{item.matchedCount} 条产品</span>
        ) : (
          <span className="muted">仅前缀规则</span>
        ),
    },
    {
      id: 'operator',
      header: '归属运营（可直接切换）',
      sortable: true,
      minWidth: 185,
      render: (item) => {
        const ownerOptions = existingOwnersByTeam[item.team]
        const currentOwner = item.operator?.trim() ?? ''
        const canQuickAssign = !!onQuickAssignOperator && item.rowIndex != null && item.rowIndex >= 0
        const busy = savingPrefix === item.prefix
        if (canQuickAssign && ownerOptions.length > 0) {
          return (
            <select
              className="erp-select erp-select--sm inline-owner-select"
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
          )
        }
        if (canQuickAssign && ownerOptions.length === 0) {
          return (
            <div className="product-owner-empty-cell">
              <StatusBadge tone={currentOwner ? 'neutral' : 'warning'}>
                {currentOwner || '待分配'}
              </StatusBadge>
              <PageLink
                className="product-owner-setup-link"
                href="/settings?tab=product-owners"
                title={`${skuTeamNames[item.team]} 尚未配置个人运营账号`}
              >
                去配账号
              </PageLink>
            </div>
          )
        }
        return (
          <StatusBadge tone={currentOwner ? 'neutral' : 'warning'}>
            {currentOwner || '待分配'}
          </StatusBadge>
        )
      },
    },
    {
      id: 'actions',
      header: '操作',
      sticky: 'right',
      minWidth: 96,
      render: (item) => (
        <Button size="xs" disabled={savingPrefix === item.prefix} onClick={() => onMaintain(item)}>
          维护资料
        </Button>
      ),
    },
  ]

  return (
    <section className="product-workspace-card" aria-label="销量归属工作区">
      <ErrorBox error={quickError || error} />
      {quickMsg && <Notice success>{quickMsg}</Notice>}

      <div className="product-top-strip">
        <fieldset className="unified-pill-strip" aria-label="按运营组快速筛选">
          <button
            type="button"
            aria-pressed={!teamFilter && !assignFilter}
            onClick={() => {
              setTeamFilter('')
              setAssignFilter('')
              setPage(0)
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
              setPage(0)
            }}
          >
            待分配运营 <strong>{counts.unassigned}</strong>
          </button>
          {(
            [
              ['a', 'A组'],
              ['b', 'B组'],
              ['c', 'C组'],
              ['jimei', '集美'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={teamFilter === key}
              onClick={() => {
                setTeamFilter(teamFilter === key ? '' : key)
                setPage(0)
              }}
            >
              {label} <strong>{counts[key]}</strong>
            </button>
          ))}
        </fieldset>

        <span className="product-results" aria-live="polite">
          <strong>{filtered.length}</strong> 条归属
          {hasFilter && ` / 共 ${rows.length} 条`}
        </span>
      </div>

      <div className="product-filter-card">
        <fieldset className="product-filter-strip" aria-label="销量归属筛选">
          <div className="product-filter-strip-search">
            <Input
              size="sm"
              type="search"
              aria-label="搜索前缀、品名或运营"
              icon={<Search size={13} aria-hidden="true" />}
              placeholder="搜索产品代码、SKU 前缀、品名或负责人"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(0)
              }}
              onClear={() => {
                setSearch('')
                setPage(0)
              }}
            />
          </div>
          <SelectField
            size="sm"
            aria-label="运营组筛选"
            value={teamFilter}
            onChange={(event) => {
              setTeamFilter(event.target.value as '' | ProductTeam)
              setPage(0)
            }}
            options={[
              { value: '', label: '全部运营组' },
              { value: 'a', label: 'A组' },
              { value: 'b', label: 'B组' },
              { value: 'c', label: 'C组' },
              { value: 'jimei', label: '集美' },
            ]}
          />
          <SelectField
            size="sm"
            aria-label="分配状态筛选"
            value={assignFilter}
            onChange={(event) => {
              setAssignFilter(event.target.value as '' | 'assigned' | 'unassigned')
              setPage(0)
            }}
            options={[
              { value: '', label: '全部状态' },
              { value: 'unassigned', label: '待分配运营' },
              { value: 'assigned', label: '已分配运营' },
            ]}
          />
          {hasFilter && (
            <Button size="sm" variant="ghost" onClick={clearFilters}>
              清除筛选
            </Button>
          )}
        </fieldset>
      </div>

      {teamsMissingOwnerAccounts.length > 0 && (
        <div className="product-owner-setup-banner">
          <span>
            「{teamsMissingOwnerAccounts.map((t) => skuTeamNames[t]).join('、')}
            」尚未在系统中配置个人运营账号，表格内暂无法下拉分配。
          </span>
          <PageLink className="product-owner-setup-link" href="/settings?tab=product-owners">
            前往设置配置运营账号 →
          </PageLink>
        </div>
      )}

      <DataTable
        ariaLabel="销量归属"
        rows={visibleRows}
        columns={tableColumns}
        getRowId={(item) => item.prefix}
        loading={loading}
        density="compact"
        sort={sort}
        onSortChange={(next) => {
          setSort(next)
          setPage(0)
        }}
        empty={{
          kind: hasFilter ? 'filtered' : 'empty',
          title: hasFilter ? '当前筛选下没有销量归属' : '暂无销量归属',
          description: hasFilter
            ? '可以放宽筛选条件或一键重置当前筛选。'
            : '点击右上角「新增销量归属」建立前缀归属规则。',
          action: hasFilter ? (
            <Button size="sm" onClick={clearFilters}>
              清除筛选
            </Button>
          ) : undefined,
        }}
        pagination={{
          page: currentPage,
          pageSize,
          total: filtered.length,
          pageSizes: [25, 50, 100],
          onPageChange: setPage,
          onPageSizeChange: (nextSize) => {
            setPageSize(nextSize)
            setPage(0)
          },
        }}
      />
    </section>
  )
}
