import { useQueryClient } from '@tanstack/react-query'
import { Plus, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ProductSkuIdentity } from '../../../packages/product-data/sales-identities'
import { Button, DataTable, type DataTableColumn, Input } from './components/ui'
import { ErrorBox, Notice, request, useData } from './ui'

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
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(50)

  const term = search.trim().toUpperCase()
  const products = useMemo(
    () =>
      (data.data ?? []).filter(
        (product) =>
          !term ||
          [product.code, product.name, ...product.skus, ...product.prefixes].some((value) =>
            value.toUpperCase().includes(term),
          ),
      ),
    [data.data, term],
  )

  const pageCount = Math.max(1, Math.ceil(products.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = products.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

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

  const tableColumns: DataTableColumn<ProductSkuIdentity>[] = [
    {
      id: 'code',
      header: '产品编码',
      sticky: 'left',
      width: 170,
      render: (product) => <span className="product-code">{product.code}</span>,
    },
    {
      id: 'name',
      header: '统一产品名称',
      minWidth: 160,
      render: (product) => product.name,
    },
    {
      id: 'skus',
      header: '完整 SKU',
      numeric: true,
      minWidth: 90,
      render: (product) => `${product.skus.length} 条`,
    },
    {
      id: 'prefixes',
      header: 'SKU 前缀',
      numeric: true,
      minWidth: 90,
      render: (product) => `${product.prefixes.length} 条`,
    },
    {
      id: 'preview',
      header: '规则样本预览',
      minWidth: 220,
      render: (product) => {
        const samples = [...product.skus.slice(0, 2), ...product.prefixes.slice(0, 2)]
        return samples.length ? (
          <span
            className="product-sku-preview"
            title={[...product.skus, ...product.prefixes].join(', ')}
          >
            {samples.join(' · ')}
          </span>
        ) : (
          <span className="muted">—</span>
        )
      },
    },
    {
      id: 'actions',
      header: '操作',
      sticky: 'right',
      minWidth: 96,
      render: (product) => (
        <Button
          size="xs"
          disabled={!!draft}
          aria-label={`编辑 ${product.name}`}
          onClick={() => edit(product)}
        >
          编辑关系
        </Button>
      ),
    },
  ]

  return (
    <section className="product-workspace-card" aria-label="同品 SKU 工作区">
      <ErrorBox
        error={data.error}
        retry={() => {
          void data.refetch()
        }}
      />
      {saved && <Notice success>{saved}</Notice>}

      <div className="product-filter-card">
        <div className="product-filter-strip">
          <div className="product-filter-strip-search">
            <Input
              size="sm"
              type="search"
              aria-label="搜索产品、编码或 SKU"
              icon={<Search size={13} aria-hidden="true" />}
              placeholder="搜索产品编码、统一名称、完整 SKU 或前缀"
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
          <div className="product-filter-strip-end">
            <span className="product-results" aria-live="polite">
              <strong>{products.length}</strong> 条同品关系
            </span>
            {!draft && (
              <Button variant="primary" size="sm" onClick={() => edit()}>
                <Plus size={13} aria-hidden="true" /> 新增同品关系
              </Button>
            )}
          </div>
        </div>
      </div>

      {draft && (
        <form
          className="stack product-sku-identity-form product-inline-form-card"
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
          <div className="actions">
            <Button type="submit" variant="primary" size="sm" disabled={busy}>
              {busy ? '正在保存…' : '保存关系'}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => setDraft(null)}>
              取消
            </Button>
          </div>
        </form>
      )}

      <DataTable
        ariaLabel="同品 SKU 关系"
        rows={visible}
        columns={tableColumns}
        getRowId={(product) => product.code}
        loading={data.isLoading}
        density="compact"
        empty={{
          kind: term ? 'filtered' : 'empty',
          title: term ? '没有匹配的产品关系。' : '暂无同品 SKU 关系。',
          description: term
            ? '可以尝试输入更短的产品编码或 SKU 关键词。'
            : '点击右侧「新增同品关系」将跨店铺/变体 SKU 归并到统一产品名。',
          action: term ? (
            <Button size="sm" onClick={() => setSearch('')}>
              清除搜索
            </Button>
          ) : undefined,
        }}
        pagination={
          products.length > pageSize
            ? {
                page: currentPage,
                pageSize,
                total: products.length,
                pageSizes: [25, 50, 100],
                onPageChange: setPage,
                onPageSizeChange: (nextSize) => {
                  setPageSize(nextSize)
                  setPage(0)
                },
              }
            : undefined
        }
      />
    </section>
  )
}
