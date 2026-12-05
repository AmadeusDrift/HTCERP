import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, Plus, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import { type AttributeRow, matchAttribute } from '../../../packages/order-sorting/rules'
import type { SortingState } from '../../../packages/order-sorting/service'
import type { ProductSalesAttributions } from '../../../packages/product-data/effective-sales'
import { productFactories, resolvedProductFactory } from '../../../packages/product-data/factory'
import {
  productMeasurements,
  splitLegacyProductMeasurements,
} from '../../../packages/product-data/measurements'
import type { PendingSalesProduct } from '../../../packages/product-data/sales-gaps'
import { isCGroupProduct, isSkuInProductCode } from '../../../packages/product-data/sku'
import {
  individualSalesOperator,
  matchSkuTeam,
  type ProductTeamOwners,
  type SalesSkuTeamChange,
  type SkuTeamPrefix,
  skuTeamNames,
} from '../../../packages/product-data/team-prefixes'
import { FulfillmentRulesPanel, fulfillmentRulePath } from './fulfillment-pack'
import { asset, download, downloadProductAttributes } from './order-sorting-files'
import { invalidatePackClassification } from './order-sorting-queries'
import { ProductDataEditor } from './product-data-editor'
import {
  currentCostMonth,
  type MonthlyCostTarget,
  monthlyCostQueryKey,
  type ProductMonthlyCost,
  ProductMonthlyCostEditor,
  productMonthlyCostValue,
  useProductMonthlyCosts,
} from './product-monthly-cost'
import { downloadMonthlyCostTemplate, ProductMonthlyCostImport } from './product-monthly-cost-import'
import { ProductSalesPrefixes, type ProductSalesRow, salesPrefixesPath } from './product-sales-prefixes'
import { ProductSkuIdentities } from './product-sku-identities'
import {
  ErrorBox,
  Loading,
  Notice,
  PageLink,
  Panel,
  request,
  useAccess,
  useData,
  useGo,
  useLocation,
} from './ui'
import './order-sorting.css'
import './product-data.css'

const views = [
  { id: 'products', label: '产品资料' },
  { id: 'sku-identities', label: '同品 SKU' },
  { id: 'rules', label: 'C 组分拣规则' },
  { id: 'sales', label: '销量归属' },
  { id: 'import', label: '导入清单与模板' },
] as const

const columns = [
  { index: 2, label: '产品代码', kind: 'code' },
  { index: 4, label: '名称', kind: 'name' },
  { index: 'purchasePrice', label: '采购单价', kind: 'monthly-cost' },
  { index: 'unitFreight', label: '单件运费', kind: 'monthly-cost' },
  { index: 'total', label: '单件成本', kind: 'monthly-cost' },
  { index: 'rule-factory', label: '生产工厂', kind: 'rule-factory' },
  { index: 'actions', label: '操作', kind: 'actions' },
  { index: 'sales-team', label: '运营组', kind: 'group' },
  { index: 'rule-craft', label: '工艺', kind: 'rule-craft' },
  { index: 'rule-quantity', label: '每售采购件数', kind: 'rule-quantity' },
  { index: 0, label: '分组键', kind: 'group' },
  { index: 1, label: '归属运营', kind: 'group' },
  { index: 6, label: '材质', kind: 'material' },
  ...productMeasurements.map(({ index, label }) => ({ index, label: label + '（mm）', kind: 'number' })),
  { index: 7, label: '含贴标单价', kind: 'number' },
] as const
const noProducts: AttributeRow[] = []
const statePath = '/order-sorting/state'
const productFilters = [
  { key: 'group', index: 0, label: '分组键', all: '全部分组' },
  { key: 'owner', index: 1, label: '运营', all: '全部运营' },
  { key: 'material', index: 6, label: '材质', all: '全部材质' },
] as const
const emptyFilters = { group: '', owner: '', material: '' }
const pageSize = 25
const pendingSalesPath = '/order-sorting/product-data/pending-sales'
const salesTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
async function bytes(file: File) {
  if (!file.name.toLowerCase().endsWith('.xlsx') || file.size > 6_000_000)
    throw Error('请选择不超过 6 MB 的 .xlsx 文件。')
  return new Uint8Array(await file.arrayBuffer())
}
function encoded(value: Uint8Array) {
  let text = ''
  for (let i = 0; i < value.length; i += 32768)
    text += String.fromCharCode(...value.subarray(i, i + 32768))
  return btoa(text)
}

export function ProductDataPage() {
  const { admin, edit } = useAccess()
  const { params } = useLocation()
  const go = useGo()
  const queryClient = useQueryClient()
  const packDate = params.get('packDate')
  const visibleViews = edit ? views : views.slice(0, 1)
  const view = visibleViews.find(({ id }) => id === params.get('view'))?.id ?? 'products'
  const visibleColumns = columns.filter((column) =>
    column.kind === 'monthly-cost' ? admin : edit || typeof column.index === 'number',
  )
  const [costMonth, setCostMonth] = useState(currentCostMonth)
  const [costStore, setCostStore] = useState('U2')
  const [costTarget, setCostTarget] = useState<MonthlyCostTarget | null>(null)
  const [costImportOpen, setCostImportOpen] = useState(false)
  function viewHref(id: (typeof views)[number]['id']) {
    const query = new URLSearchParams()
    if (id !== 'products') query.set('view', id)
    if (packDate) query.set('packDate', packDate)
    return '/product-data' + (query.size ? '?' + query : '')
  }
  const state = useData<SortingState>(statePath)
  const config = state.data?.config
  const savedRows = config?.rows ?? noProducts
  const fulfillmentRules = useData<FulfillmentRule[]>(fulfillmentRulePath, edit && view !== 'import')
  const pendingSales = useData<PendingSalesProduct[]>(pendingSalesPath, edit && view === 'products')
  const salesPrefixes = useData<SkuTeamPrefix[]>(salesPrefixesPath, edit && view !== 'import')
  const teamOwners = useData<ProductTeamOwners>(
    '/order-sorting/product-data/team-owners',
    edit && view !== 'import',
  )
  const attributions = useData<ProductSalesAttributions>(
    '/order-sorting/product-data/sales-attributions',
    edit && view !== 'import',
  )
  const editorLoading =
    fulfillmentRules.isLoading ||
    salesPrefixes.isLoading ||
    teamOwners.isLoading ||
    attributions.isLoading
  const matchingRules = useMemo(
    () => [...(fulfillmentRules.data ?? [])].sort((a, b) => b.code.length - a.code.length),
    [fulfillmentRules.data],
  )
  const ruleByProductCode = new Map(fulfillmentRules.data?.map((rule) => [rule.code, rule]))
  const [busy, setBusy] = useState('')
  const [feedbackView, setFeedbackView] = useState(view)
  const [error, setError] = useState<Error | null>(null)
  const [message, setMessage] = useState('')
  const [attrFile, setAttrFile] = useState<File | null>(null)
  const [templateFile, setTemplateFile] = useState<File | null>(null)
  const [importKey, setImportKey] = useState(0)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(emptyFilters)
  const [teamFilter, setTeamFilter] = useState('')
  const [factoryFilter, setFactoryFilter] = useState('')
  const [page, setPage] = useState(0)
  const [productList, setProductList] = useState<'catalog' | 'pending'>('catalog')
  const [editor, setEditor] = useState<{
    index: number | null
    row: AttributeRow
    revision: number
    pending?: PendingSalesProduct
    focusFactory?: boolean
    suggestion?: Pick<FulfillmentRule, 'factory' | 'craft' | 'pod'>
    sales?: SkuTeamPrefix
    salesOnly?: boolean
  } | null>(null)
  useEffect(() => {
    if (view !== 'import') {
      setAttrFile(null)
      setTemplateFile(null)
    }
  }, [view])
  async function perform(label: string, fn: () => Promise<void>) {
    setBusy(label)
    setFeedbackView(view)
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
  async function importFiles() {
    await perform('正在保存清单和模板', async () => {
      if (!config && (!attrFile || !templateFile))
        throw Error('首次使用请同时选择产品属性清单和分拣模板。')
      if (!attrFile && !templateFile) throw Error('请先选择需要导入的工作簿。')
      const io = await import('../../../packages/order-sorting/workbook')
      const attr = attrFile ? await bytes(attrFile) : null,
        template = templateFile ? await bytes(templateFile) : null
      if (template) await io.validateTemplate(template)
      const attributes = attr ? await io.parseAttributes(attr) : null
      await request('/order-sorting/config', {
        revision: config?.revision ?? 0,
        rows: attributes?.rows ?? config!.rows,
        ...(attr && attrFile
          ? {
              attributeFile: { name: attrFile.name, base64: encoded(attr) },
              attributeColumns: attributes?.columns,
            }
          : {}),
        ...(template && templateFile
          ? { templateFile: { name: templateFile.name, base64: encoded(template) } }
          : {}),
      })
      setAttrFile(null)
      setTemplateFile(null)
      setImportKey((key) => key + 1)
      await Promise.all([
        state.refetch(),
        invalidatePackClassification(queryClient),
        queryClient.invalidateQueries({ queryKey: [pendingSalesPath] }),
      ])
      setMessage('清单和模板已保存。之后的分拣将使用这个版本。')
    })
  }
  async function exportRows() {
    if (!config) return
    await perform('正在导出属性清单', () => downloadProductAttributes(config.attributeKey, config.rows))
  }
  function openProduct(
    index: number | null,
    row: AttributeRow,
    options?: Omit<NonNullable<typeof editor>, 'index' | 'row' | 'revision'>,
  ) {
    if (!config && !options?.salesOnly) return
    setFeedbackView('products')
    setError(null)
    setMessage('')
    const code = String(row[2] ?? '')
      .trim()
      .toUpperCase()
    const sales = salesPrefixes.data?.find((item) => item.prefix === code)
    const draft =
      index === null ? row : row.map((value, i) => (i === 1 ? (productOperator(row) ?? null) : value))
    setEditor({ index, row: draft, revision: config?.revision ?? 0, sales, ...options })
  }
  async function saveProduct(
    next: AttributeRow | null | undefined,
    fulfillmentRule?: FulfillmentRule,
    salesPrefix?: SalesSkuTeamChange,
  ) {
    if (!editor || (config?.revision ?? 0) !== editor.revision)
      throw Error('产品清单已有更新，请重新打开该产品。')
    if (next === undefined) {
      if (!salesPrefix) throw Error('请填写归属 SKU 前缀并选择销量运营组。')
      await request(salesPrefixesPath, salesPrefix)
    } else {
      const rows = next
        ? editor.index === null
          ? [...savedRows, next]
          : savedRows.map((row, index) => (index === editor.index ? next : row))
        : savedRows.filter((_, index) => index !== editor.index)
      const saved = await request<SortingState>('/order-sorting/config', {
        revision: editor.revision,
        rows,
        fulfillmentRule,
        salesPrefix,
      })
      queryClient.setQueryData([statePath], saved)
    }
    if (next && editor.index === null && productList === 'catalog') {
      clearFilters()
      setPage(Math.floor(savedRows.length / pageSize))
    }
    await Promise.all([
      fulfillmentRules.refetch(),
      salesPrefixes.refetch(),
      attributions.refetch(),
      invalidatePackClassification(queryClient),
      pendingSales.refetch(),
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => String(queryKey[0]).startsWith(fulfillmentRulePath + '/pending/'),
      }),
    ])
    setMessage(next === undefined ? '销量归属已保存。' : next ? '属性清单已保存。' : '产品资料已移除。')
    setEditor(null)
  }
  function maintainRuleProduct(
    code: string,
    sample?: string,
    suggestion?: Pick<FulfillmentRule, 'factory' | 'craft' | 'pod'>,
  ) {
    const matches = savedRows.flatMap((row, index) =>
      String(row[2] ?? '')
        .trim()
        .toUpperCase() === code
        ? [{ row, index }]
        : [],
    )
    const exact =
      matches.find(
        ({ row }) =>
          sample &&
          String(row[3] ?? '')
            .trim()
            .toUpperCase() === sample.trim().toUpperCase(),
      ) ?? matches[0]
    setProductList('catalog')
    clearFilters()
    setSearch(code)
    openProduct(exact?.index ?? null, exact?.row ?? ['HUC', null, code, sample ?? null], {
      focusFactory: true,
      suggestion,
    })
    go(viewHref('products'))
  }
  function maintainSalesPrefix(item?: SkuTeamPrefix) {
    const index = item
      ? savedRows.findIndex(
          (row) =>
            String(row[2] ?? '')
              .trim()
              .toUpperCase() === item.prefix,
        )
      : -1
    setProductList('catalog')
    clearFilters()
    if (index >= 0) setSearch(item!.prefix)
    openProduct(index < 0 ? null : index, index < 0 ? [] : savedRows[index], {
      ...(index < 0 ? { sales: item } : {}),
      salesOnly: index < 0,
    })
    go(viewHref('products'))
  }
  function editPendingProduct(item: PendingSalesProduct) {
    setFeedbackView('products')
    setError(null)
    try {
      const existing = matchAttribute(item.sku, savedRows)
      openProduct(
        existing ? savedRows.indexOf(existing) : null,
        existing ?? [null, null, item.code, item.sku, item.name],
        { pending: item },
      )
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('请先核对清单中相同 SKU 的产品资料。'))
    }
  }
  function clearFilters() {
    setSearch('')
    setFilters(emptyFilters)
    setTeamFilter('')
    setFactoryFilter('')
    setPage(0)
  }
  function assignedTeam(row: AttributeRow) {
    const sku = String(row[3] || row[2] || '').trim()
    return matchSkuTeam(sku, salesPrefixes.data ?? []) ?? attributions.data?.[sku.toUpperCase()]?.team
  }
  function productOperator(row: AttributeRow) {
    const sku = String(row[3] || row[2] || '')
      .trim()
      .toUpperCase()
    return (
      individualSalesOperator(typeof row[1] === 'string' ? row[1] : undefined) ??
      attributions.data?.[sku]?.operator
    )
  }
  function matchedRule(row: AttributeRow) {
    const code = String(row[2] ?? '')
      .trim()
      .toUpperCase()
    const sample = String(row[3] ?? '')
      .trim()
      .toUpperCase()
    return (
      ruleByProductCode.get(code) ??
      matchingRules.find(
        (rule) => isSkuInProductCode(code, rule.code) || isSkuInProductCode(sample, rule.code),
      )
    )
  }
  function displayTeam(row: AttributeRow) {
    const code = String(row[2] ?? '')
      .trim()
      .toUpperCase()
    const group = String(row[0] ?? '')
      .trim()
      .toUpperCase()
    return (
      assignedTeam(row) ?? (code.startsWith('HUJM') || isCGroupProduct(code, group) ? 'c' : undefined)
    )
  }
  const products = useMemo(
    () => savedRows.map((row, index) => ({ row, index, detail: splitLegacyProductMeasurements(row) })),
    [savedRows],
  )
  function filterValue(row: AttributeRow, index: number) {
    return index === 1 && edit ? (productOperator(row) ?? '') : String(row[index] ?? '').trim()
  }
  const options = productFilters.map(({ index }) =>
    [...new Set(products.map(({ detail }) => filterValue(detail, index)).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN', { numeric: true }),
    ),
  )
  const salesRows = new Map<string, ProductSalesRow>()
  if (view === 'sales') {
    for (const { detail } of products) {
      const prefix = String(detail[2] ?? '')
        .trim()
        .toUpperCase()
      const team = displayTeam(detail)
      if (prefix && team)
        salesRows.set(prefix, {
          prefix,
          team,
          name: String(detail[4] ?? '').trim(),
          operator: productOperator(detail),
        })
    }
    for (const item of salesPrefixes.data ?? [])
      if (!salesRows.has(item.prefix)) salesRows.set(item.prefix, item)
  }
  const term = search.trim().toLowerCase()
  const activeFilters = Boolean(
    term || teamFilter || factoryFilter || Object.values(filters).some(Boolean),
  )
  const filtered = products.filter(
    ({ detail }) =>
      productFilters.every(
        ({ key, index }) => !filters[key] || filterValue(detail, index) === filters[key],
      ) &&
      (!teamFilter || displayTeam(detail) === teamFilter) &&
      (!factoryFilter ||
        (resolvedProductFactory(detail, matchedRule(detail)) ?? 'unassigned') === factoryFilter) &&
      (!term ||
        detail.some((value) =>
          String(value ?? '')
            .toLowerCase()
            .includes(term),
        ) ||
        productOperator(detail)?.toLowerCase().includes(term)),
  )
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const registeredStore = costStore.trim().toUpperCase()
  const validCostMonth = /^\d{4}-\d{2}$/.test(costMonth)
  const visibleCodes = [
    ...new Set(
      visible
        .map(({ detail }) =>
          String(detail[2] ?? '')
            .trim()
            .toUpperCase(),
        )
        .filter(Boolean),
    ),
  ]
  const monthlyCosts = useProductMonthlyCosts(
    registeredStore,
    costMonth,
    visibleCodes,
    admin && view === 'products' && productList === 'catalog',
  )
  const costsByCode = new Map<string, ProductMonthlyCost[]>()
  for (const record of monthlyCosts.data?.rows ?? []) {
    if (!record.productCode) continue
    const rows = costsByCode.get(record.productCode) ?? []
    rows.push(record)
    costsByCode.set(record.productCode, rows)
  }

  return (
    <div className="product-data-page">
      <header className="product-data-header">
        <div className="product-data-title">
          <h1>产品资料管理</h1>
          {packDate && (
            <PageLink
              className="btn secondary"
              href={'/order-sorting?packDate=' + encodeURIComponent(packDate)}
            >
              <ArrowLeft size={16} aria-hidden="true" /> 返回订单分拣
            </PageLink>
          )}
        </div>
        <nav className="sorting-tabs" aria-label="产品资料管理视图">
          {visibleViews.map(({ id, label }) => (
            <PageLink
              key={id}
              href={viewHref(id)}
              className={id === view ? 'active' : ''}
              aria-current={id === view ? 'page' : undefined}
            >
              {label}
            </PageLink>
          ))}
        </nav>
      </header>
      <ErrorBox error={(view === feedbackView && error) || state.error} />
      {message && view === feedbackView && <Notice success>{message}</Notice>}
      {busy && (
        <p className="muted" aria-live="polite">
          {busy}…
        </p>
      )}
      {state.isLoading ? (
        <Loading />
      ) : (
        <>
          {!config && view === 'products' && (
            <Notice>
              {edit ? (
                <PageLink href={viewHref('import')}>首次使用请导入产品属性清单和分拣模板。</PageLink>
              ) : (
                '尚未导入产品属性清单和分拣模板，请联系管理员。'
              )}
            </Notice>
          )}
          {view === 'products' && (
            <Panel
              title="产品资料"
              className="product-list"
              extra={
                <div className="actions product-primary-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={!config || !!busy}
                    onClick={() => void exportRows()}
                  >
                    <Download size={15} aria-hidden="true" /> 导出清单
                  </button>
                  {edit && (
                    <>
                      <button
                        type="button"
                        className="secondary"
                        disabled={!!busy || editorLoading}
                        onClick={() => maintainSalesPrefix()}
                      >
                        新增销量归属
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={!config || !!busy || editorLoading}
                        onClick={() => {
                          setProductList('catalog')
                          openProduct(null, [])
                        }}
                      >
                        <Plus size={15} aria-hidden="true" /> 新增产品
                      </button>
                    </>
                  )}
                </div>
              }
            >
              <div className="panel-body product-list-body">
                {edit && (
                  <fieldset className="product-segment" aria-label="产品资料列表">
                    <button
                      type="button"
                      aria-pressed={productList === 'catalog'}
                      onClick={() => setProductList('catalog')}
                    >
                      全部产品
                    </button>
                    <button
                      type="button"
                      aria-pressed={productList === 'pending'}
                      onClick={() => {
                        setProductList('pending')
                        void pendingSales.refetch()
                      }}
                    >
                      待补销量资料
                      {pendingSales.data && (
                        <span className={pendingSales.data.length ? 'product-gap-tag' : undefined}>
                          {pendingSales.data.length}
                        </span>
                      )}
                    </button>
                  </fieldset>
                )}
                {productList === 'pending' && edit ? (
                  <>
                    {pendingSales.error && (
                      <ErrorBox
                        error={pendingSales.error}
                        retry={() => {
                          void pendingSales.refetch()
                        }}
                      />
                    )}
                    {pendingSales.isLoading && <Loading />}
                    {pendingSales.data && (
                      <PendingSalesList
                        products={pendingSales.data}
                        canEdit={!!config && !busy && !editorLoading}
                        onEdit={editPendingProduct}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <fieldset className="product-filter-bar" aria-label="产品筛选">
                      <label className="product-filter-search">
                        搜索产品
                        <span>
                          <Search size={16} aria-hidden="true" />
                          <input
                            type="search"
                            value={search}
                            placeholder="产品代码、SKU 或名称"
                            onChange={(event) => {
                              setSearch(event.target.value)
                              setPage(0)
                            }}
                          />
                        </span>
                      </label>
                      {productFilters.map(({ key, label, all }, index) => (
                        <label key={key}>
                          {label}
                          <select
                            aria-label={label + '筛选'}
                            value={filters[key]}
                            onChange={(event) => {
                              setFilters({ ...filters, [key]: event.target.value })
                              setPage(0)
                            }}
                          >
                            <option value="">{all}</option>
                            {filters[key] && !options[index].includes(filters[key]) && (
                              <option>{filters[key]}</option>
                            )}
                            {options[index].map((value) => (
                              <option key={value}>{value}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                      {edit && (
                        <label>
                          运营组{' '}
                          <select
                            aria-label="运营组筛选"
                            value={teamFilter}
                            onChange={(event) => {
                              setTeamFilter(event.target.value)
                              setPage(0)
                            }}
                          >
                            <option value="">全部运营组</option>
                            <option value="a">A组</option>
                            <option value="b">B组</option>
                            <option value="c">C组</option>
                          </select>
                        </label>
                      )}
                      {edit && (
                        <label>
                          生产工厂{' '}
                          <select
                            aria-label="生产工厂筛选"
                            value={factoryFilter}
                            onChange={(event) => {
                              setFactoryFilter(event.target.value)
                              setPage(0)
                            }}
                          >
                            <option value="">全部工厂</option>
                            {productFactories.map((factory) => (
                              <option key={factory}>{factory}</option>
                            ))}
                            <option value="unassigned">未设置工厂</option>
                          </select>
                        </label>
                      )}
                      {activeFilters && (
                        <button
                          type="button"
                          className="secondary"
                          aria-label="清除产品筛选"
                          onClick={clearFilters}
                        >
                          清除筛选
                        </button>
                      )}
                    </fieldset>
                    {admin && (
                      <fieldset
                        className="product-filter-bar product-monthly-cost-filters"
                        aria-label="月度成本筛选"
                      >
                        <label>
                          成本月份
                          <input
                            type="month"
                            value={costMonth}
                            onChange={(event) => setCostMonth(event.target.value)}
                          />
                        </label>
                        <label>
                          成本店铺
                          <input
                            type="text"
                            maxLength={80}
                            defaultValue={costStore}
                            onBlur={(event) => setCostStore(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') event.currentTarget.blur()
                            }}
                          />
                        </label>
                        <div className="actions">
                          <button
                            type="button"
                            className="secondary"
                            disabled={!!busy || !registeredStore || !validCostMonth}
                            onClick={() =>
                              void perform('正在生成成本模板', () =>
                                downloadMonthlyCostTemplate(registeredStore, costMonth),
                              )
                            }
                          >
                            <Download size={15} aria-hidden="true" /> 下载成本模板
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            disabled={!!busy}
                            onClick={() => setCostImportOpen(true)}
                          >
                            批量导入成本
                          </button>
                        </div>
                      </fieldset>
                    )}
                    <div className="product-results" aria-live="polite">
                      <strong>
                        {activeFilters ? `${filtered.length} / ${products.length}` : products.length}
                      </strong>{' '}
                      个产品
                    </div>
                    {edit && fulfillmentRules.error && (
                      <ErrorBox
                        error={fulfillmentRules.error}
                        retry={() => {
                          void fulfillmentRules.refetch()
                        }}
                      />
                    )}
                    {edit && attributions.error && (
                      <ErrorBox
                        error={attributions.error}
                        retry={() => {
                          void attributions.refetch()
                        }}
                      />
                    )}
                    {edit && teamOwners.error && (
                      <ErrorBox
                        error={teamOwners.error}
                        retry={() => {
                          void teamOwners.refetch()
                        }}
                      />
                    )}
                    {admin && (
                      <ErrorBox
                        error={monthlyCosts.error}
                        retry={() => {
                          void monthlyCosts.refetch()
                        }}
                      />
                    )}
                    <div className="table-wrap sorting-attributes">
                      <table aria-label="产品资料清单">
                        <thead>
                          <tr>
                            {visibleColumns.map(({ index, label, kind }) => (
                              <th key={index} scope="col" className={'product-column-' + kind}>
                                {label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map(({ row, index, detail }) => {
                            const code = String(detail[2] ?? '')
                              .trim()
                              .toUpperCase()
                            const group = String(detail[0] ?? '')
                              .trim()
                              .toUpperCase()
                            const team = assignedTeam(detail)
                            const cGroup = isCGroupProduct(code, group, team)
                            const rule = matchedRule(detail)
                            const factory = resolvedProductFactory(detail, rule)
                            const needsCraft =
                              cGroup && !rule?.excluded && !rule?.craft && fulfillmentRules.isSuccess
                            const sortingFields = {
                              'sales-team':
                                code.startsWith('HUJM') && (!team || team === 'c')
                                  ? 'C组 · 集美'
                                  : team
                                    ? skuTeamNames[team]
                                    : cGroup
                                      ? skuTeamNames.c
                                      : '—',
                              'rule-factory':
                                factory ??
                                (fulfillmentRules.isSuccess ? (
                                  <span className="muted">未设置</span>
                                ) : (
                                  '—'
                                )),
                              'rule-craft': rule?.excluded ? (
                                <span className="dispatch-state">已排除</span>
                              ) : (
                                (rule?.craft ??
                                (needsCraft ? <span className="product-gap-tag">待补工艺</span> : '—'))
                              ),
                              'rule-quantity': rule && !rule.excluded ? (rule.piecesPerSale ?? 1) : '—',
                            }
                            return (
                              <tr key={index}>
                                {visibleColumns.map(({ index: column, kind }) =>
                                  column === 'purchasePrice' ||
                                  column === 'unitFreight' ||
                                  column === 'total' ? (
                                    <td key={column} className="product-column-monthly-cost">
                                      {monthlyCosts.isSuccess
                                        ? productMonthlyCostValue(costsByCode.get(code) ?? [], column)
                                        : '—'}
                                    </td>
                                  ) : column === 'actions' ? (
                                    <td key={column} className="product-column-actions">
                                      <div className="product-row-actions">
                                        <button
                                          type="button"
                                          className="secondary"
                                          disabled={!!busy || editorLoading}
                                          aria-label={`编辑资料 ${code || '第' + (index + 2) + '行'}`}
                                          onClick={() => openProduct(index, row)}
                                        >
                                          编辑
                                        </button>
                                        {admin && (
                                          <button
                                            type="button"
                                            className="secondary"
                                            disabled={!code || !registeredStore || !validCostMonth}
                                            aria-label={`登记月度成本 ${code}`}
                                            onClick={() => {
                                              const sample = String(detail[3] ?? '')
                                                .trim()
                                                .toUpperCase()
                                              setCostTarget({
                                                code,
                                                name: String(detail[4] ?? '').trim(),
                                                sample: sample === code ? '' : sample,
                                              })
                                            }}
                                          >
                                            登记成本
                                          </button>
                                        )}
                                        {!factory && fulfillmentRules.isSuccess && (
                                          <button
                                            type="button"
                                            className="secondary"
                                            disabled={!!busy || editorLoading}
                                            aria-label={`设置工厂 ${code}`}
                                            onClick={() =>
                                              openProduct(index, row, { focusFactory: true })
                                            }
                                          >
                                            设置工厂
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                  ) : typeof column === 'string' ? (
                                    <td key={column} className={'product-column-' + kind}>
                                      {sortingFields[column]}
                                    </td>
                                  ) : (
                                    <td key={column} className={'product-column-' + kind}>
                                      <span title={filterValue(detail, column)}>
                                        {filterValue(detail, column) || '—'}
                                      </span>
                                    </td>
                                  ),
                                )}
                              </tr>
                            )
                          })}
                          {!visible.length && (
                            <tr>
                              <td className="product-empty" colSpan={visibleColumns.length}>
                                {activeFilters ? '当前筛选下没有产品' : '暂无产品资料'}
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    <div className="product-list-toolbar product-list-footer">
                      <span>{config && `清单版本 v${config.revision}`}</span>
                      <div className="actions">
                        <button
                          type="button"
                          className="secondary"
                          disabled={!currentPage}
                          onClick={() => setPage(currentPage - 1)}
                        >
                          上一页
                        </button>
                        <span>
                          {currentPage + 1} / {pageCount}
                        </span>
                        <button
                          type="button"
                          className="secondary"
                          disabled={currentPage + 1 >= pageCount}
                          onClick={() => setPage(currentPage + 1)}
                        >
                          下一页
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </Panel>
          )}
          {admin && costTarget && (
            <ProductMonthlyCostEditor
              target={costTarget}
              store={registeredStore}
              month={costMonth}
              records={costsByCode.get(costTarget.code) ?? []}
              onClose={() => setCostTarget(null)}
              onSaved={() => {
                setCostTarget(null)
                setFeedbackView('products')
                setError(null)
                setMessage('月度成本已保存。')
                void queryClient.invalidateQueries({ queryKey: monthlyCostQueryKey })
              }}
            />
          )}
          {admin && costImportOpen && (
            <ProductMonthlyCostImport
              onClose={() => setCostImportOpen(false)}
              onSaved={({ inserted, updated, unchanged }) => {
                setCostImportOpen(false)
                setFeedbackView('products')
                setError(null)
                setMessage(
                  `成本导入完成，新增 ${inserted} 条、更新 ${updated} 条、无变化 ${unchanged} 条。`,
                )
                void queryClient.invalidateQueries({ queryKey: monthlyCostQueryKey })
              }}
            />
          )}
          {edit && editor && (
            <ProductDataEditor
              row={editor.row}
              isNew={editor.index === null}
              onSave={saveProduct}
              pending={editor.pending}
              initialSales={editor.sales}
              salesOnly={editor.salesOnly}
              inferredTeam={assignedTeam(editor.row)}
              teamOwners={teamOwners.data}
              focusFactory={editor.focusFactory}
              suggestedRule={editor.suggestion}
              inheritedRule={matchedRule(editor.row)}
              currentRule={ruleByProductCode.get(
                String(editor.row[2] ?? '')
                  .trim()
                  .toUpperCase(),
              )}
              ruleCodes={[...ruleByProductCode.keys()]}
              onClose={() => setEditor(null)}
              onRemove={() => saveProduct(null)}
            />
          )}
          {view === 'sku-identities' && <ProductSkuIdentities />}
          {view === 'rules' && (
            <FulfillmentRulesPanel
              products={savedRows}
              prefixes={salesPrefixes.data}
              rules={fulfillmentRules}
              canMaintain={!!config && !!fulfillmentRules.data && !editorLoading}
              onMaintain={maintainRuleProduct}
            />
          )}
          {view === 'sales' && (
            <ProductSalesPrefixes
              rows={[...salesRows.values()]}
              loading={editorLoading}
              error={
                salesPrefixes.error ?? attributions.error ?? fulfillmentRules.error ?? teamOwners.error
              }
              onMaintain={maintainSalesPrefix}
            />
          )}
          {edit && (
            <div hidden={view !== 'import'}>
              <Panel title="导入清单与模板">
                <div className="panel-body stack">
                  <p className="muted">
                    选择文件后保存。导入清单会替换 ERP 当前清单；仅更换模板时，已有属性不变。清单由 ERP
                    维护，不自动写回共享盘。
                  </p>
                  <div className="sorting-imports" key={importKey}>
                    <label>
                      导入产品属性清单
                      <input
                        aria-label="导入产品属性清单"
                        type="file"
                        accept=".xlsx"
                        disabled={!!busy}
                        onChange={(e) => setAttrFile(e.target.files?.[0] ?? null)}
                      />
                    </label>
                    <label>
                      导入分拣模板
                      <input
                        aria-label="导入分拣模板"
                        type="file"
                        accept=".xlsx"
                        disabled={!!busy}
                        onChange={(e) => setTemplateFile(e.target.files?.[0] ?? null)}
                      />
                    </label>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={!!busy || (!attrFile && !templateFile)}
                      onClick={() => void importFiles()}
                    >
                      保存导入文件
                    </button>
                    {config && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={!!busy}
                        onClick={() =>
                          void perform('正在下载模板', async () =>
                            download(await asset(config.templateKey), '分拣模板.xlsx'),
                          )
                        }
                      >
                        下载当前模板
                      </button>
                    )}
                  </div>
                </div>
              </Panel>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function PendingSalesList({
  products,
  canEdit,
  onEdit,
}: {
  products: PendingSalesProduct[]
  canEdit: boolean
  onEdit: (product: PendingSalesProduct) => void
}) {
  const [search, setSearch] = useState('')
  const [gap, setGap] = useState('')
  const [page, setPage] = useState(0)
  const term = search.trim().toLowerCase()
  const filtered = products.filter(
    (item) =>
      (!term || [item.sku, item.code, item.name].some((value) => value?.toLowerCase().includes(term))) &&
      (!gap || (gap === 'name' ? item.missingName : item.missingOwner)),
  )
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  return (
    <>
      <p className="product-results" aria-live="polite">
        <strong>{filtered.length}</strong> 个待补 SKU · 来自定时销量统计
      </p>
      <fieldset className="product-filter-bar" aria-label="待补销量资料筛选">
        <label className="product-filter-search">
          搜索待补 SKU{' '}
          <span>
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              placeholder="SKU、产品代码或名称"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(0)
              }}
            />
          </span>
        </label>
        <label>
          缺失资料{' '}
          <select
            value={gap}
            onChange={(event) => {
              setGap(event.target.value)
              setPage(0)
            }}
          >
            <option value="">全部缺项</option>
            <option value="name">缺品名</option>
            <option value="owner">缺运营</option>
          </select>
        </label>
      </fieldset>
      {filtered.length ? (
        <div className="table-wrap product-rule-table">
          <table aria-label="待补销量资料">
            <thead>
              <tr>
                <th>SKU / 产品代码</th>
                <th>品名</th>
                <th>缺失资料</th>
                <th>最近统计销量</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((item) => (
                <tr key={item.sku}>
                  <td>
                    <strong className="product-code">{item.sku}</strong>
                    {item.sku !== item.code && <small className="sorting-filename">{item.code}</small>}
                  </td>
                  <td>{item.name || '—'}</td>
                  <td>
                    <div className="product-gap-tags">
                      {item.missingName && <span className="product-gap-tag">缺品名</span>}
                      {item.missingOwner && <span className="product-gap-tag">缺运营</span>}
                    </div>
                  </td>
                  <td>
                    {item.units} 件{' '}
                    <small className="sorting-filename">{salesTime.format(new Date(item.seenAt))}</small>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!canEdit}
                      onClick={() => onEdit(item)}
                    >
                      补资料
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sorting-empty">
          {products.length ? '当前筛选下没有待补 SKU' : '暂无待补销量资料'}
        </p>
      )}
      {pageCount > 1 && (
        <div className="actions product-rule-actions product-list-footer">
          <button
            type="button"
            className="secondary"
            disabled={!currentPage}
            onClick={() => setPage(currentPage - 1)}
          >
            上一页
          </button>
          <span>
            {currentPage + 1} / {pageCount}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={currentPage + 1 >= pageCount}
            onClick={() => setPage(currentPage + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </>
  )
}
