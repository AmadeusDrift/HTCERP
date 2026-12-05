import { Search } from 'lucide-react'
import { useState } from 'react'
import type { SkuTeamPrefix } from '../../../packages/product-data/team-prefixes'
import { ErrorBox, Loading, Panel } from './ui'

export const salesPrefixesPath = '/order-sorting/product-data/team-prefixes'
const groupNames = { a: 'A组', b: 'B组', c: 'C组' } as const
export type ProductSalesRow = SkuTeamPrefix & { name?: string; operator?: string }

export function ProductSalesPrefixes({
  rows,
  loading,
  error,
  onMaintain,
}: {
  rows: ProductSalesRow[]
  loading: boolean
  error: Error | null
  onMaintain: (item: SkuTeamPrefix) => void
}) {
  const [search, setSearch] = useState('')
  const [teamFilter, setTeamFilter] = useState('')
  const term = search.trim().toUpperCase()
  const filtered = rows.filter(
    (item) =>
      (!teamFilter || teamFilter === item.team) &&
      [item.prefix, item.name, item.operator].some((value) => value?.toUpperCase().includes(term)),
  )

  return (
    <Panel title="销量归属">
      <div className="panel-body stack">
        <ErrorBox error={error} />
        <fieldset className="product-filter-bar" aria-label="销量归属筛选">
          <label className="product-filter-search">
            搜索产品、SKU 前缀或运营{' '}
            <span>
              <Search size={16} aria-hidden="true" />
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </span>
          </label>
          <label>
            运营组{' '}
            <select value={teamFilter} onChange={(event) => setTeamFilter(event.target.value)}>
              <option value="">全部运营组</option>
              <option value="a">A组</option>
              <option value="b">B组</option>
              <option value="c">C组</option>
            </select>
          </label>
        </fieldset>
        {loading ? (
          <Loading />
        ) : (
          <>
            <div className="product-results" aria-live="polite">
              <strong>{filtered.length}</strong> 条归属
            </div>
            {filtered.length ? (
              <div className="table-wrap product-sales-table">
                <table aria-label="销量归属">
                  <thead>
                    <tr>
                      <th>产品代码 / SKU 前缀</th>
                      <th>品名</th>
                      <th>运营组</th>
                      <th>归属运营</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((item) => (
                      <tr key={item.prefix}>
                        <td className="product-code">{item.prefix}</td>
                        <td>{item.name || '—'}</td>
                        <td>{groupNames[item.team]}</td>
                        <td>{item.operator || '待分配'}</td>
                        <td>
                          <button type="button" className="secondary" onClick={() => onMaintain(item)}>
                            维护产品资料
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="sorting-empty">
                {term || teamFilter ? '当前筛选下没有销量归属' : '暂无销量归属'}
              </p>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}
