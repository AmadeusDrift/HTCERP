import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { ProductSkuIdentity } from '../../../packages/product-data/sales-identities'
import { ErrorBox, Loading, Notice, Panel, request, useData } from './ui'

const path = '/order-sorting/product-data/sku-identities'
const blank = { code: '', name: '', revision: 0, skus: '', prefixes: '' }
const lines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean)

export function ProductSkuIdentities() {
  const data = useData<ProductSkuIdentity[]>(path)
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<typeof blank | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [saved, setSaved] = useState('')
  const term = search.trim().toUpperCase()
  const products = (data.data ?? []).filter(
    (product) =>
      !term ||
      [product.code, product.name, ...product.skus, ...product.prefixes].some((value) =>
        value.toUpperCase().includes(term),
      ),
  )

  function edit(product?: ProductSkuIdentity) {
    setError(null)
    setSaved('')
    setDraft(
      product
        ? { ...product, skus: product.skus.join('\n'), prefixes: product.prefixes.join('\n') }
        : blank,
    )
  }

  async function save() {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      const product = await request<ProductSkuIdentity>(path, {
        ...draft,
        skus: lines(draft.skus),
        prefixes: lines(draft.prefixes),
      })
      queryClient.setQueryData<ProductSkuIdentity[]>([path], (old) =>
        [...(old ?? []).filter((row) => row.code !== product.code), product].sort((a, b) =>
          a.code.localeCompare(b.code),
        ),
      )
      void queryClient.invalidateQueries({ queryKey: ['/order-sorting/product-data/pending-sales'] })
      setDraft(null)
      setSaved(`${product.name} 的 SKU 关系已保存。`)
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('保存失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="同品 SKU">
      <div className="panel-body stack">
        <ErrorBox
          error={data.error}
          retry={() => {
            void data.refetch()
          }}
        />
        {saved && <Notice success>{saved}</Notice>}
        <div className="product-filter-bar">
          <label className="product-filter-search">
            搜索产品、编码或 SKU
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          {!draft && (
            <button type="button" onClick={() => edit()}>
              新增同品关系
            </button>
          )}
        </div>
        {draft && (
          <form
            className="stack product-sku-identity-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <h3>{draft.revision ? '编辑同品关系' : '新增同品关系'}</h3>
            <ErrorBox error={error} />
            <fieldset disabled={busy} className="product-sku-identity-fields">
              <label>
                产品编码
                <input
                  required
                  maxLength={80}
                  readOnly={draft.revision > 0}
                  value={draft.code}
                  onChange={(event) => setDraft({ ...draft, code: event.target.value })}
                />
              </label>
              <label>
                统一产品名称
                <input
                  required
                  maxLength={100}
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </label>
              <label>
                完整 SKU（每行一条）
                <textarea
                  rows={4}
                  value={draft.skus}
                  onChange={(event) => setDraft({ ...draft, skus: event.target.value })}
                />
              </label>
              <label>
                SKU 前缀（每行一条）
                <textarea
                  rows={4}
                  value={draft.prefixes}
                  onChange={(event) => setDraft({ ...draft, prefixes: event.target.value })}
                />
              </label>
            </fieldset>
            <p className="muted">完整 SKU 优先。没有完整 SKU 规则时，取匹配的最长前缀。</p>
            <div className="product-filter-bar">
              <button type="submit" disabled={busy}>
                {busy ? '正在保存…' : '保存关系'}
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setDraft(null)}>
                取消
              </button>
            </div>
          </form>
        )}
        {data.isLoading ? (
          <Loading />
        ) : products.length ? (
          <div className="table-wrap product-sales-table">
            <table aria-label="同品 SKU 关系">
              <thead>
                <tr>
                  <th>产品编码</th>
                  <th>统一产品名称</th>
                  <th>完整 SKU</th>
                  <th>SKU 前缀</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {products.map((product) => (
                  <tr key={product.code}>
                    <td className="product-code">{product.code}</td>
                    <td>{product.name}</td>
                    <td>{product.skus.length} 条</td>
                    <td>{product.prefixes.length} 条</td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!!draft}
                        aria-label={`编辑 ${product.name}`}
                        onClick={() => edit(product)}
                      >
                        编辑关系
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !data.error && (
            <p className="sorting-empty">{term ? '没有匹配的产品关系。' : '暂无同品 SKU 关系。'}</p>
          )
        )}
      </div>
    </Panel>
  )
}
