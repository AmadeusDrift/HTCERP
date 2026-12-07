import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Button } from './button'
import { Checkbox } from './checkbox'
import { EmptyState, SkeletonRows } from './feedback'
import { SelectField } from './select'

export type DataTableSort = {
  columnId: string
  direction: 'asc' | 'desc'
}

export type DataTableColumn<T> = {
  id: string
  header: string
  width?: number
  minWidth?: number
  sticky?: 'left' | 'right'
  numeric?: boolean
  sortable?: boolean
  headerClassName?: string
  cellClassName?: string
  render: (row: T) => ReactNode
}

export type DataTableDensity = 'compact' | 'comfortable'

export type DataTableProps<T> = {
  ariaLabel: string
  rows: readonly T[]
  columns: readonly DataTableColumn<T>[]
  getRowId: (row: T) => string
  loading?: boolean
  density?: DataTableDensity
  wrapClassName?: string
  sort?: DataTableSort | null
  onSortChange?: (next: DataTableSort | null) => void
  selectable?: boolean
  selectedIds?: ReadonlySet<string>
  onToggleRow?: (id: string, checked: boolean) => void
  onTogglePage?: (ids: string[], checked: boolean) => void
  empty?: {
    kind?: 'empty' | 'filtered' | 'restricted'
    title: string
    description?: string
    action?: ReactNode
  }
  pagination?: {
    page: number
    pageSize: number
    total: number
    pageSizes?: readonly number[]
    onPageChange: (page: number) => void
    onPageSizeChange?: (pageSize: number) => void
    metaLeft?: ReactNode
  }
}

const SELECTION_COL_WIDTH = 36

export function DataTable<T>({
  ariaLabel,
  rows,
  columns,
  getRowId,
  loading = false,
  density = 'compact',
  wrapClassName = '',
  sort = null,
  onSortChange,
  selectable = false,
  selectedIds,
  onToggleRow,
  onTogglePage,
  empty,
  pagination,
}: DataTableProps<T>) {
  const rowIds = rows.map(getRowId)
  const selectedOnPage = selectedIds ? rowIds.filter((id) => selectedIds.has(id)).length : 0
  const allOnPageSelected = rowIds.length > 0 && selectedOnPage === rowIds.length
  const someOnPageSelected = selectedOnPage > 0 && selectedOnPage < rowIds.length

  // Precompute sticky left offsets for frozen columns
  const stickyLeftOffsets = new Map<string, number>()
  let leftCursor = selectable ? SELECTION_COL_WIDTH : 0
  let lastStickyLeftId: string | null = selectable ? '__select__' : null

  for (const col of columns) {
    if (col.sticky === 'left') {
      stickyLeftOffsets.set(col.id, leftCursor)
      leftCursor += col.width ?? col.minWidth ?? 140
      lastStickyLeftId = col.id
    }
  }

  function cycleSort(columnId: string) {
    if (!onSortChange) return
    if (!sort || sort.columnId !== columnId) {
      onSortChange({ columnId, direction: 'asc' })
    } else if (sort.direction === 'asc') {
      onSortChange({ columnId, direction: 'desc' })
    } else {
      onSortChange(null)
    }
  }

  const pageCount = pagination ? Math.max(1, Math.ceil(pagination.total / pagination.pageSize)) : 1
  const currentPage = pagination ? Math.min(pagination.page, pageCount - 1) : 0

  return (
    <div className="erp-table-shell">
      <div className={`erp-table-scroll ${wrapClassName}`.trim()}>
        {loading ? (
          <SkeletonRows rows={8} />
        ) : (
          <table aria-label={ariaLabel} className={`erp-table erp-table--${density}`}>
            <thead>
              <tr>
                {selectable && (
                  <th
                    scope="col"
                    className={`is-sticky-left ${lastStickyLeftId === '__select__' ? 'is-sticky-left-edge' : ''}`.trim()}
                    style={{
                      left: 0,
                      width: SELECTION_COL_WIDTH,
                      minWidth: SELECTION_COL_WIDTH,
                      maxWidth: SELECTION_COL_WIDTH,
                    }}
                  >
                    <Checkbox
                      checked={allOnPageSelected}
                      indeterminate={someOnPageSelected}
                      ariaLabel="全选当前页"
                      disabled={!rowIds.length}
                      onChange={(checked) => onTogglePage?.(rowIds, checked)}
                    />
                  </th>
                )}
                {columns.map((col) => {
                  const isLeft = col.sticky === 'left'
                  const isRight = col.sticky === 'right'
                  const style: CSSProperties = {}
                  if (col.width) {
                    style.width = col.width
                    if (isLeft) style.maxWidth = col.width
                  }
                  if (col.minWidth) style.minWidth = col.minWidth
                  if (isLeft) style.left = stickyLeftOffsets.get(col.id) ?? 0
                  const activeSort = sort?.columnId === col.id ? sort.direction : null

                  const thClasses = [
                    col.headerClassName ?? '',
                    col.numeric ? 'is-numeric' : '',
                    isLeft ? 'is-sticky-left' : '',
                    isLeft && lastStickyLeftId === col.id ? 'is-sticky-left-edge' : '',
                    isRight ? 'is-sticky-right' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')

                  return (
                    <th
                      key={col.id}
                      scope="col"
                      className={thClasses}
                      style={style}
                      aria-sort={
                        activeSort === 'asc'
                          ? 'ascending'
                          : activeSort === 'desc'
                            ? 'descending'
                            : undefined
                      }
                    >
                      {col.sortable && onSortChange ? (
                        <button type="button" className="erp-sort-btn" onClick={() => cycleSort(col.id)}>
                          <span>{col.header}</span>
                          {activeSort === 'asc' ? (
                            <ArrowUp size={12} aria-hidden="true" />
                          ) : activeSort === 'desc' ? (
                            <ArrowDown size={12} aria-hidden="true" />
                          ) : (
                            <ArrowUpDown size={11} aria-hidden="true" style={{ opacity: 0.45 }} />
                          )}
                        </button>
                      ) : (
                        col.header
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const id = getRowId(row)
                const isSelected = Boolean(selectedIds?.has(id))
                return (
                  <tr key={id} className={isSelected ? 'is-selected' : undefined}>
                    {selectable && (
                      <td
                        className={`is-sticky-left ${lastStickyLeftId === '__select__' ? 'is-sticky-left-edge' : ''}`.trim()}
                        style={{
                          left: 0,
                          width: SELECTION_COL_WIDTH,
                          minWidth: SELECTION_COL_WIDTH,
                          maxWidth: SELECTION_COL_WIDTH,
                        }}
                      >
                        <Checkbox
                          checked={isSelected}
                          ariaLabel={`选择行 ${id}`}
                          onChange={(checked) => onToggleRow?.(id, checked)}
                        />
                      </td>
                    )}
                    {columns.map((col) => {
                      const isLeft = col.sticky === 'left'
                      const isRight = col.sticky === 'right'
                      const style: CSSProperties = {}
                      if (col.width) style.width = col.width
                      if (col.minWidth) style.minWidth = col.minWidth
                      if (isLeft) style.left = stickyLeftOffsets.get(col.id) ?? 0

                      const tdClasses = [
                        col.cellClassName ?? '',
                        col.numeric ? 'is-numeric' : '',
                        isLeft ? 'is-sticky-left' : '',
                        isLeft && lastStickyLeftId === col.id ? 'is-sticky-left-edge' : '',
                        isRight ? 'is-sticky-right' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')

                      return (
                        <td key={col.id} className={tdClasses} style={style}>
                          {col.render(row)}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
              {!rows.length && (
                <tr>
                  <td
                    className="product-empty"
                    colSpan={columns.length + (selectable ? 1 : 0)}
                    style={{ whiteSpace: 'normal', padding: 0 }}
                  >
                    <EmptyState
                      kind={empty?.kind ?? 'empty'}
                      title={empty?.title ?? '暂无数据'}
                      description={empty?.description}
                      action={empty?.action}
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {pagination && (
        <div className="erp-table-foot">
          <div className="actions">
            {pagination.metaLeft}
            <span>
              {pagination.total > 0
                ? `第 ${currentPage * pagination.pageSize + 1}–${Math.min(pagination.total, (currentPage + 1) * pagination.pageSize)} 条 / 共 ${pagination.total} 条`
                : '共 0 条'}
            </span>
          </div>
          <div className="erp-table-pager">
            {pagination.onPageSizeChange && (
              <SelectField
                size="sm"
                aria-label="每页显示条数"
                value={String(pagination.pageSize)}
                onChange={(event) => pagination.onPageSizeChange?.(Number(event.target.value))}
                options={(pagination.pageSizes ?? [25, 50, 100, 200]).map((n) => ({
                  value: String(n),
                  label: `${n} 条 / 页`,
                }))}
              />
            )}
            <Button
              size="sm"
              disabled={currentPage <= 0}
              onClick={() => pagination.onPageChange(currentPage - 1)}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              上一页
            </Button>
            <span>
              {currentPage + 1} / {pageCount}
            </span>
            <Button
              size="sm"
              disabled={currentPage + 1 >= pageCount}
              onClick={() => pagination.onPageChange(currentPage + 1)}
            >
              下一页
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
