import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Columns3,
  Download,
  Eye,
  Layers,
  List,
  Plus,
  Rows3,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import { type AttributeRow, matchAttribute } from '../../../packages/order-sorting/rules'
import type { SortingState } from '../../../packages/order-sorting/service'
import type { ProductSalesAttributions } from '../../../packages/product-data/effective-sales'
import {
  type ProductFactory,
  productFactories,
  productFactoryColumn,
  resolvedProductFactory,
} from '../../../packages/product-data/factory'
import {
  productAttributeColumns,
  productMeasurements,
  productWeightColumn,
  splitLegacyProductMeasurements,
  weightGrams,
} from '../../../packages/product-data/measurements'
import { deriveSeriesKey, type PendingSalesProduct } from '../../../packages/product-data/sales-gaps'
import { isCGroupProduct, isSkuInProductCode } from '../../../packages/product-data/sku'
import {
  individualSalesOperator,
  matchSkuTeam,
  type ProductTeamOwners,
  type SalesSkuTeamChange,
  type SkuTeamPrefix,
  skuTeamNames,
} from '../../../packages/product-data/team-prefixes'
import {
  Button,
  Checkbox,
  DataTable,
  type DataTableColumn,
  type DataTableDensity,
  type DataTableSort,
  Input,
  SelectField,
  StatusBadge,
  ToastStack,
  Tooltip,
  useToastList,
} from './components/ui'
import { FileDropZone } from './file-drop-zone'
import { FulfillmentRulesPanel, fulfillmentRulePath } from './fulfillment-pack'
import { asset, download, downloadProductAttributes } from './order-sorting-files'
import { invalidatePackClassification } from './order-sorting-queries'
import { ProductBatchPasteDialog } from './product-batch-paste-dialog'
import { ProductDataEditor } from './product-data-editor'
import { serializeProductRowsToTsv } from './product-data-paste'
import { ProductDetailSheet } from './product-detail-sheet'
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

const crafts = ['UV', '水晶标', '烫画', '帆布画'] as const
const knownCostStores = ['U2', 'U4'] as const

type ColumnPreset = 'ops' | 'specs' | 'all'
type ColumnDef = {
  id: string
  index: number | string
  label: string
  kind: string
  presets: readonly ColumnPreset[]
  sticky?: 'left' | 'right'
  width?: number
  minWidth?: number
  numeric?: boolean
  sortable?: boolean
  lockVisible?: boolean
}

const columns: readonly ColumnDef[] = [
  {
    id: 'code',
    index: 2,
    label: '产品代码',
    kind: 'code',
    presets: ['ops', 'specs', 'all'],
    sticky: 'left',
    width: 158,
    sortable: true,
    lockVisible: true,
  },
  {
    id: 'name',
    index: 4,
    label: '名称',
    kind: 'name',
    presets: ['ops', 'specs', 'all'],
    sticky: 'left',
    width: 185,
    sortable: true,
    lockVisible: true,
  },
  {
    id: 'sales-team',
    index: 'sales-team',
    label: '运营组',
    kind: 'group',
    presets: ['ops', 'all'],
    minWidth: 84,
    sortable: true,
  },
  {
    id: 'owner',
    index: 1,
    label: '归属运营',
    kind: 'group',
    presets: ['ops', 'all'],
    minWidth: 96,
    sortable: true,
  },
  {
    id: 'rule-factory',
    index: 'rule-factory',
    label: '生产工厂',
    kind: 'rule-factory',
    presets: ['ops', 'all'],
    minWidth: 102,
    sortable: true,
  },
  {
    id: 'rule-craft',
    index: 'rule-craft',
    label: '工艺',
    kind: 'rule-craft',
    presets: ['ops', 'all'],
    minWidth: 112,
  },
  {
    id: 'purchasePrice',
    index: 'purchasePrice',
    label: '采购单价',
    kind: 'monthly-cost',
    presets: ['ops', 'all'],
    numeric: true,
    minWidth: 100,
  },
  {
    id: 'unitFreight',
    index: 'unitFreight',
    label: '单件运费',
    kind: 'monthly-cost',
    presets: ['ops', 'all'],
    numeric: true,
    minWidth: 100,
  },
  {
    id: 'total',
    index: 'total',
    label: '单件成本',
    kind: 'monthly-cost',
    presets: ['ops', 'all'],
    numeric: true,
    minWidth: 104,
  },
  {
    id: 'rule-quantity',
    index: 'rule-quantity',
    label: '每售采购件数',
    kind: 'rule-quantity',
    presets: ['all'],
    numeric: true,
    minWidth: 98,
  },
  {
    id: 'group-key',
    index: 0,
    label: '分组键',
    kind: 'group',
    presets: ['all'],
    minWidth: 96,
    sortable: true,
  },
  {
    id: 'material',
    index: 6,
    label: '材质',
    kind: 'material',
    presets: ['specs', 'all'],
    minWidth: 120,
    sortable: true,
  },
  {
    id: 'weight',
    index: productWeightColumn,
    label: '重量（g）',
    kind: 'number',
    presets: ['specs', 'all'],
    numeric: true,
    minWidth: 92,
    sortable: true,
  },
  ...productMeasurements.map(({ index, label }) => ({
    id: `dim-${index}`,
    index,
    label: label + '（mm）',
    kind: 'number',
    presets: ['specs', 'all'] as const,
    numeric: true,
    minWidth: 88,
    sortable: true,
  })),
  {
    id: 'label-price',
    index: 7,
    label: '含贴标单价',
    kind: 'number',
    presets: ['specs', 'all'],
    numeric: true,
    minWidth: 96,
    sortable: true,
  },
  {
    id: 'actions',
    index: 'actions',
    label: '操作',
    kind: 'actions',
    presets: ['ops', 'specs', 'all'],
    sticky: 'right',
    minWidth: 168,
    lockVisible: true,
  },
]

const noProducts: AttributeRow[] = []
const statePath = '/order-sorting/state'
const itemSavePath = '/order-sorting/product-data/item'
const batchItemsSavePath = '/order-sorting/product-data/batch-items'
const productFilters = [
  { key: 'group', index: 0, label: '分组键', all: '全部分组' },
  { key: 'owner', index: 1, label: '运营', all: '全部运营' },
  { key: 'material', index: 6, label: '材质', all: '全部材质' },
] as const
const emptyFilters = { group: '', owner: '', material: '' }
const pendingPageSize = 25
const pendingSalesPath = '/order-sorting/product-data/pending-sales'
const salesTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

type ItemSaveResult = {
  revision: number
  updatedAt: number
  index: number | null
  row: AttributeRow | null
  totalRows: number
}

type BatchSaveResult = {
  revision: number
  updatedAt: number
  updatedCount: number
  insertedCount: number
  totalRows: number
  rows: AttributeRow[]
}

type InlineEditState = {
  rowIndex: number
  colIndex: number
  draft: string
  lowRisk: boolean
}

type CellSaveState = {
  key: string
  status: 'saving' | 'saved' | 'error'
  message?: string
}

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

function isRowJimei(row: AttributeRow) {
  const code = String(row[2] ?? '')
    .trim()
    .toUpperCase()
  const sku = String(row[3] ?? '')
    .trim()
    .toUpperCase()
  return code.startsWith('HUJM') || /J1T/i.test(code) || /J1T/i.test(sku)
}

type ProductRowEntry = {
  row: AttributeRow
  index: number
  detail: AttributeRow
}

function rowKeyOf(entry: ProductRowEntry) {
  return `${entry.index}-${entry.detail[2] ?? ''}`
}

export function ProductDataPage() {
  const { admin, edit } = useAccess()
  const { params } = useLocation()
  const queryClient = useQueryClient()
  const toast = useToastList()
  const packDate = params.get('packDate')
  const visibleViews = edit ? views : views.slice(0, 1)
  const view = visibleViews.find(({ id }) => id === params.get('view'))?.id ?? 'products'

  const [columnPreset, setColumnPreset] = useState<ColumnPreset>('ops')
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(() => new Set())
  const [columnMenuOpen, setColumnMenuOpen] = useState(false)
  const [density, setDensity] = useState<DataTableDensity>('compact')
  const [sort, setSort] = useState<DataTableSort | null>(null)
  const [pageSize, setPageSize] = useState(25)
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkFactory, setBulkFactory] = useState<ProductFactory | ''>('')
  const [pasteOpen, setPasteOpen] = useState(false)
  const [detailRowIndex, setDetailRowIndex] = useState<number | null>(null)

  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null)
  const [cellStatus, setCellStatus] = useState<CellSaveState | null>(null)
  const columnMenuRef = useRef<HTMLDivElement>(null)
  const inlineInputRef = useRef<HTMLInputElement>(null)
  const productSearchId = useId()

  const inlineRowIndex = inlineEdit?.rowIndex ?? null
  const inlineColIndex = inlineEdit?.colIndex ?? null
  useEffect(() => {
    if (inlineRowIndex === null || inlineColIndex === null) return
    const frame = requestAnimationFrame(() => inlineInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [inlineRowIndex, inlineColIndex])

  useEffect(() => {
    if (!columnMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (!columnMenuRef.current?.contains(event.target as Node)) {
        setColumnMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [columnMenuOpen])

  const presetColumns = columns.filter(
    (column) =>
      column.presets.includes(columnPreset) &&
      (column.kind === 'monthly-cost'
        ? admin
        : edit || typeof column.index === 'number' || column.index === 'actions'),
  )
  const visibleColumns = presetColumns.filter(
    (column) => column.lockVisible || !hiddenColumns.has(column.id),
  )

  const [costMonth, setCostMonth] = useState(() => params.get('costMonth') || currentCostMonth())
  const [costStore, setCostStore] = useState(() => (params.get('costStore') || 'U2').toUpperCase())
  const costStoreId = useId()
  const [customStoreMode, setCustomStoreMode] = useState(
    () =>
      !!params.get('costStore') &&
      !knownCostStores.includes(params.get('costStore')!.toUpperCase() as 'U2' | 'U4'),
  )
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
  const ruleByProductCode = useMemo(
    () => new Map(fulfillmentRules.data?.map((rule) => [rule.code, rule])),
    [fulfillmentRules.data],
  )

  const [busy, setBusy] = useState('')
  const [feedbackView, setFeedbackView] = useState(view)
  const [error, setError] = useState<Error | null>(null)
  const [message, setMessage] = useState('')
  const [attrFile, setAttrFile] = useState<File | null>(null)
  const [templateFile, setTemplateFile] = useState<File | null>(null)
  const [importKey, setImportKey] = useState(0)
  const [search, setSearch] = useState(() => params.get('search') ?? '')
  const [filters, setFilters] = useState(emptyFilters)
  const [teamFilter, setTeamFilter] = useState('')
  const [factoryFilter, setFactoryFilter] = useState('')
  const [craftFilter, setCraftFilter] = useState('')
  const [gapFilter, setGapFilter] = useState('')
  const [page, setPage] = useState(0)
  const [productList, setProductList] = useState<'catalog' | 'pending'>(() =>
    params.get('tab') === 'pending' ? 'pending' : 'catalog',
  )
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
    const qSearch = params.get('search')
    const qMonth = params.get('costMonth')
    const qStore = params.get('costStore')
    if (qSearch !== null) {
      setSearch(qSearch)
      setPage(0)
    }
    if (qMonth && /^\d{4}-\d{2}$/.test(qMonth)) setCostMonth(qMonth)
    if (qStore) {
      const upper = qStore.toUpperCase()
      setCostStore(upper)
      setCustomStoreMode(!knownCostStores.includes(upper as 'U2' | 'U4'))
    }
  }, [params])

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
      await state.refetch()
      void invalidatePackClassification(queryClient)
      void queryClient.invalidateQueries({ queryKey: [pendingSalesPath] })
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
    setFeedbackView(view)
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
      const saved = await request<ItemSaveResult>(itemSavePath, {
        revision: editor.revision,
        index: editor.index,
        row: next,
        fulfillmentRule,
        salesPrefix,
      })
      queryClient.setQueryData<SortingState>([statePath], (current) => {
        if (!current?.config) return current
        const nextRows = [...current.config.rows]
        if (next === null && editor.index !== null) {
          nextRows.splice(editor.index, 1)
        } else if (saved.row) {
          if (editor.index === null) nextRows.push(saved.row)
          else nextRows[editor.index] = saved.row
        }
        return {
          ...current,
          config: {
            ...current.config,
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            rows: nextRows,
          },
        }
      })
    }
    if (next && editor.index === null && productList === 'catalog') {
      clearFilters()
      setPage(Math.floor(savedRows.length / pageSize))
    }
    const text = next === undefined ? '销量归属已保存。' : next ? '产品资料已保存。' : '产品资料已移除。'
    setMessage(text)
    toast.push(text, 'success')
    setEditor(null)
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: [fulfillmentRulePath] }),
      queryClient.invalidateQueries({ queryKey: [salesPrefixesPath] }),
      queryClient.invalidateQueries({ queryKey: ['/order-sorting/product-data/sales-attributions'] }),
      queryClient.invalidateQueries({ queryKey: [pendingSalesPath] }),
      invalidatePackClassification(queryClient),
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => String(queryKey[0]).startsWith(fulfillmentRulePath + '/pending/'),
      }),
    ])
  }

  async function applyBatchItems(
    items: { index: number | null; row: AttributeRow }[],
    summaryPrefix = '批量保存完成',
  ) {
    if (!config) throw new Error('尚未初始化产品清单。')
    const saved = await request<BatchSaveResult>(batchItemsSavePath, {
      revision: config.revision,
      items,
    })
    queryClient.setQueryData<SortingState>([statePath], (current) => {
      if (!current?.config) return current
      return {
        ...current,
        config: {
          ...current.config,
          revision: saved.revision,
          updatedAt: saved.updatedAt,
          rows: saved.rows,
        },
      }
    })
    setFeedbackView('products')
    const summary = `${summaryPrefix}：更新 ${saved.updatedCount} 条、新增 ${saved.insertedCount} 条（版本 v${saved.revision}）。`
    setMessage(summary)
    toast.push(summary, 'success')
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['/order-sorting/product-data/sales-attributions'] }),
      queryClient.invalidateQueries({ queryKey: [pendingSalesPath] }),
      invalidatePackClassification(queryClient),
    ])
  }

  /**
   * Inline cell save with strict distinction between:
   * - low-risk fields (name, material): optimistic TanStack Query cache update with automatic rollback on failure;
   * - critical fields (weight): server-validated revision check before marking saved.
   */
  async function commitInlineEdit(active: InlineEditState) {
    if (!config) return
    const target = savedRows[active.rowIndex]
    if (!target) {
      setInlineEdit(null)
      return
    }
    const base = splitLegacyProductMeasurements(target)
    const nextRow: AttributeRow = Array.from(
      { length: productAttributeColumns },
      (_, i) => base[i] ?? null,
    )
    const rawTrimmed = active.draft.trim()
    let parsedValue: string | number | null = rawTrimmed || null

    if (active.colIndex === productWeightColumn) {
      const parsedWeight = weightGrams(rawTrimmed)
      if (parsedWeight === undefined) {
        const msg = '重量请输入大于 0 的数值（单位 g）。'
        setCellStatus({ key: `${active.rowIndex}:${active.colIndex}`, status: 'error', message: msg })
        toast.push(msg, 'danger')
        return
      }
      parsedValue = parsedWeight
    }

    if ((nextRow[active.colIndex] ?? null) === parsedValue) {
      setInlineEdit(null)
      return
    }
    nextRow[active.colIndex] = parsedValue

    const cellKey = `${active.rowIndex}:${active.colIndex}`
    setCellStatus({ key: cellKey, status: 'saving' })

    let previousSnapshot: SortingState | undefined
    if (active.lowRisk) {
      await queryClient.cancelQueries({ queryKey: [statePath] })
      previousSnapshot = queryClient.getQueryData<SortingState>([statePath])
      queryClient.setQueryData<SortingState>([statePath], (current) => {
        if (!current?.config) return current
        const optimisticRows = [...current.config.rows]
        optimisticRows[active.rowIndex] = nextRow
        return {
          ...current,
          config: { ...current.config, rows: optimisticRows },
        }
      })
      setInlineEdit(null)
    }

    try {
      const saved = await request<ItemSaveResult>(itemSavePath, {
        revision: config.revision,
        index: active.rowIndex,
        row: nextRow,
      })
      queryClient.setQueryData<SortingState>([statePath], (current) => {
        if (!current?.config || !saved.row) return current
        const confirmedRows = [...current.config.rows]
        confirmedRows[active.rowIndex] = saved.row
        return {
          ...current,
          config: {
            ...current.config,
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            rows: confirmedRows,
          },
        }
      })
      if (!active.lowRisk) setInlineEdit(null)
      setCellStatus({ key: cellKey, status: 'saved' })
      toast.push(`已更新 ${String(nextRow[2] ?? '')}（v${saved.revision}）`, 'success')
      void queryClient.invalidateQueries({ queryKey: [pendingSalesPath] })
      window.setTimeout(() => {
        setCellStatus((cur) => (cur?.key === cellKey && cur.status === 'saved' ? null : cur))
      }, 1800)
    } catch (failure) {
      if (active.lowRisk && previousSnapshot) {
        queryClient.setQueryData([statePath], previousSnapshot)
        // Restore draft so user never loses typed input on rollback
        setInlineEdit(active)
      }
      const msg = failure instanceof Error ? failure.message : '表内保存失败，请重试。'
      setCellStatus({ key: cellKey, status: 'error', message: msg })
      setError(new Error(msg))
      toast.push(msg, 'danger')
    }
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
    setFeedbackView(view)
    openProduct(exact?.index ?? null, exact?.row ?? ['HUC', null, code, sample ?? null], {
      focusFactory: true,
      suggestion,
    })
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
    setFeedbackView(view)
    openProduct(index < 0 ? null : index, index < 0 ? [] : savedRows[index], {
      ...(index < 0 ? { sales: item } : {}),
      salesOnly: index < 0,
    })
  }

  async function quickAssignSalesOperator(item: ProductSalesRow, nextOperator: string) {
    if (!config || item.rowIndex == null || item.rowIndex < 0) return
    const targetRow = savedRows[item.rowIndex]
    if (!targetRow) return
    const nextRow = [...targetRow]
    nextRow[1] = nextOperator.trim() || null
    const saved = await request<ItemSaveResult>(itemSavePath, {
      revision: config.revision,
      index: item.rowIndex,
      row: nextRow,
    })
    queryClient.setQueryData<SortingState>([statePath], (current) => {
      if (!current?.config || !saved.row) return current
      const nextRows = [...current.config.rows]
      nextRows[item.rowIndex!] = saved.row
      return {
        ...current,
        config: {
          ...current.config,
          revision: saved.revision,
          updatedAt: saved.updatedAt,
          rows: nextRows,
        },
      }
    })
    void queryClient.invalidateQueries({ queryKey: ['/order-sorting/product-data/sales-attributions'] })
    void queryClient.invalidateQueries({ queryKey: [pendingSalesPath] })
  }

  function editPendingProduct(item: PendingSalesProduct, useSeriesCode?: string) {
    setFeedbackView('products')
    setError(null)
    try {
      const existing = matchAttribute(item.sku, savedRows)
      const code = useSeriesCode || item.code
      openProduct(
        existing ? savedRows.indexOf(existing) : null,
        existing ?? [null, null, code, item.sku, item.name],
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
    setCraftFilter('')
    setGapFilter('')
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

  function displayTeam(row: AttributeRow): 'a' | 'b' | 'c' | 'jimei' | undefined {
    if (isRowJimei(row)) return 'jimei'
    const code = String(row[2] ?? '')
      .trim()
      .toUpperCase()
    const group = String(row[0] ?? '')
      .trim()
      .toUpperCase()
    return assignedTeam(row) ?? (isCGroupProduct(code, group) ? 'c' : undefined)
  }

  const products = useMemo<ProductRowEntry[]>(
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
    for (const { detail, index } of products) {
      const prefix = String(detail[2] ?? '')
        .trim()
        .toUpperCase()
      const team = displayTeam(detail)
      if (prefix && team) {
        const existing = salesRows.get(prefix)
        salesRows.set(prefix, {
          prefix,
          team: team === 'jimei' ? 'c' : team,
          isJimei: team === 'jimei',
          name: existing?.name || String(detail[4] ?? '').trim(),
          operator: existing?.operator || productOperator(detail),
          matchedCount: (existing?.matchedCount ?? 0) + 1,
          rowIndex: existing?.rowIndex ?? index,
        })
      }
    }
    for (const item of salesPrefixes.data ?? [])
      if (!salesRows.has(item.prefix)) {
        const matchedCount = products.filter(({ detail }) =>
          isSkuInProductCode(
            String(detail[2] ?? '')
              .trim()
              .toUpperCase(),
            item.prefix,
          ),
        ).length
        salesRows.set(item.prefix, {
          ...item,
          isJimei: item.prefix.toUpperCase().startsWith('HUJM') || /J1T/i.test(item.prefix),
          matchedCount,
          rowIndex: null,
        })
      }
  }

  const term = search.trim().toLowerCase()
  const activeFilters = Boolean(
    term ||
      teamFilter ||
      factoryFilter ||
      craftFilter ||
      gapFilter ||
      Object.values(filters).some(Boolean),
  )

  const filtered = products.filter(({ detail }) => {
    if (
      !productFilters.every(
        ({ key, index }) => !filters[key] || filterValue(detail, index) === filters[key],
      )
    ) {
      return false
    }
    if (teamFilter && displayTeam(detail) !== teamFilter) return false
    const rule = matchedRule(detail)
    const factory = resolvedProductFactory(detail, rule)
    if (factoryFilter && (factory ?? 'unassigned') !== factoryFilter) return false
    if (craftFilter) {
      if (craftFilter === 'unassigned' && rule?.craft) return false
      if (craftFilter !== 'unassigned' && rule?.craft !== craftFilter) return false
    }
    if (gapFilter) {
      const hasOwner = Boolean(productOperator(detail))
      const hasWeight = detail[productWeightColumn] != null && detail[productWeightColumn] !== ''
      const hasDims = productMeasurements.some(
        ({ index }) => detail[index] != null && detail[index] !== '',
      )
      if (gapFilter === 'missing-owner' && hasOwner) return false
      if (gapFilter === 'missing-factory' && factory) return false
      if (gapFilter === 'missing-craft' && (rule?.craft || rule?.excluded)) return false
      if (gapFilter === 'missing-weight' && hasWeight) return false
      if (gapFilter === 'missing-dims' && hasDims) return false
    }
    if (!term) return true
    return (
      detail.some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(term),
      ) || Boolean(productOperator(detail)?.toLowerCase().includes(term))
    )
  })

  const sorted = (() => {
    if (!sort) return filtered
    const col = columns.find((c) => c.id === sort.columnId)
    if (!col) return filtered
    const dir = sort.direction === 'asc' ? 1 : -1
    const extract = (entry: ProductRowEntry): string | number => {
      if (col.index === 'sales-team') return displayTeam(entry.detail) ?? ''
      if (col.index === 'rule-factory')
        return resolvedProductFactory(entry.detail, matchedRule(entry.detail)) ?? ''
      if (typeof col.index === 'number') {
        const val = entry.detail[col.index]
        if (col.numeric) {
          const n = Number(val)
          return Number.isFinite(n) ? n : -1
        }
        return filterValue(entry.detail, col.index)
      }
      return ''
    }
    return [...filtered].sort((a, b) => {
      const va = extract(a)
      const vb = extract(b)
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir
      return String(va).localeCompare(String(vb), 'zh-CN', { numeric: true }) * dir
    })
  })()

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = sorted.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const registeredStore = costStore.trim().toUpperCase()
  const validCostMonth = /^\d{4}-\d{2}$/.test(costMonth)
  const detailEntry = detailRowIndex !== null ? products[detailRowIndex] : undefined
  const detailCode = detailEntry
    ? String(detailEntry.detail[2] ?? '')
        .trim()
        .toUpperCase()
    : ''
  const visibleCodes = [
    ...new Set(
      [
        ...visible.map(({ detail }) =>
          String(detail[2] ?? '')
            .trim()
            .toUpperCase(),
        ),
        detailCode,
      ].filter(Boolean),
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

  const pendingSeriesCount = useMemo(() => {
    const items = pendingSales.data ?? []
    return new Set(items.map((item) => item.seriesKey || deriveSeriesKey(item.sku, item.code))).size
  }, [pendingSales.data])

  const selectedEntries = useMemo(
    () => visible.filter((entry) => selectedIds.has(rowKeyOf(entry))),
    [visible, selectedIds],
  )

  async function bulkApplyFactory() {
    if (!bulkFactory || !selectedEntries.length) return
    await perform(`正在批量更新 ${selectedEntries.length} 条工厂归属`, async () => {
      const payload = selectedEntries.map(({ index, detail }) => {
        const next: AttributeRow = Array.from(
          { length: productAttributeColumns },
          (_, i) => detail[i] ?? null,
        )
        next[productFactoryColumn] = bulkFactory
        return { index, row: next }
      })
      await applyBatchItems(payload, `已批量设置工厂「${bulkFactory}」`)
      setSelectedIds(new Set())
      setBulkFactory('')
    })
  }

  async function copySelectedTsv() {
    if (!selectedEntries.length) return
    const tsv = serializeProductRowsToTsv(selectedEntries.map((entry) => entry.detail))
    try {
      await navigator.clipboard.writeText(tsv)
      toast.push(
        `已复制 ${selectedEntries.length} 条产品资料到剪贴板（可直接粘贴至 Excel）。`,
        'success',
      )
    } catch {
      toast.push('浏览器未授予剪贴板权限，请使用「导出清单」。', 'warning')
    }
  }

  function renderInlineEditableCell(
    entry: ProductRowEntry,
    colIndex: number,
    lowRisk: boolean,
    display: string,
  ) {
    const key = `${entry.index}:${colIndex}`
    const isEditing = inlineEdit?.rowIndex === entry.index && inlineEdit?.colIndex === colIndex
    const status = cellStatus?.key === key ? cellStatus : null

    if (isEditing) {
      return (
        <input
          ref={inlineInputRef}
          className="erp-inline-cell-input"
          aria-label={`表内编辑 ${String(entry.detail[2] ?? '')}`}
          value={inlineEdit.draft}
          onChange={(event) => setInlineEdit({ ...inlineEdit, draft: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void commitInlineEdit(inlineEdit)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              setInlineEdit(null)
              setCellStatus(null)
            }
          }}
          onBlur={() => void commitInlineEdit(inlineEdit)}
        />
      )
    }

    if (!edit) {
      return <span title={display}>{display || '—'}</span>
    }

    const startEditing = () => {
      if (busy) return
      setInlineEdit({
        rowIndex: entry.index,
        colIndex,
        draft: display,
        lowRisk,
      })
      setCellStatus(null)
    }

    return (
      <button
        type="button"
        className="erp-inline-cell"
        title={`${display || '空'}（双击或按 Enter 表内编辑）`}
        onDoubleClick={startEditing}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            startEditing()
          }
        }}
      >
        <span>{display || '—'}</span>
        {status && (
          <span className={`erp-inline-status-chip is-${status.status}`}>
            {status.status === 'saving' ? '保存中' : status.status === 'saved' ? '已保存' : '失败'}
          </span>
        )}
      </button>
    )
  }

  const tableColumns: DataTableColumn<ProductRowEntry>[] = visibleColumns.map((col) => ({
    id: col.id,
    header: col.label,
    width: col.width,
    minWidth: col.minWidth,
    sticky: col.sticky,
    numeric: col.numeric,
    sortable: col.sortable,
    headerClassName: 'product-column-' + col.kind,
    cellClassName: 'product-column-' + col.kind,
    render: (entry) => {
      const { row, index, detail } = entry
      const code = String(detail[2] ?? '')
        .trim()
        .toUpperCase()
      const rule = matchedRule(detail)
      const team = displayTeam(detail)
      const factory = resolvedProductFactory(detail, rule)
      const costRows = costsByCode.get(code) ?? []
      const costCell = (field: 'purchasePrice' | 'unitFreight' | 'total') =>
        !code || !registeredStore || !validCostMonth
          ? '—'
          : monthlyCosts.isLoading
            ? '加载中…'
            : monthlyCosts.error
              ? '读取失败'
              : productMonthlyCostValue(costRows, field)

      if (col.index === 'actions') {
        return (
          <div className="actions product-row-actions">
            <Button
              size="xs"
              variant="ghost"
              aria-label={`查看详情 ${code || '第' + (index + 2) + '行'}`}
              onClick={() => setDetailRowIndex(index)}
            >
              <Eye size={13} aria-hidden="true" />
              详情
            </Button>
            {edit && (
              <button
                type="button"
                className="secondary"
                disabled={!!busy || editorLoading}
                aria-label={`编辑资料 ${code || '第' + (index + 2) + '行'}`}
                onClick={() => openProduct(index, row)}
              >
                编辑
              </button>
            )}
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
            {edit && !factory && fulfillmentRules.isSuccess && (
              <button
                type="button"
                className="secondary"
                disabled={!!busy || editorLoading}
                aria-label={`设置工厂 ${code}`}
                onClick={() => openProduct(index, row, { focusFactory: true })}
              >
                设工厂
              </button>
            )}
          </div>
        )
      }

      if (col.index === 2) {
        return (
          <button
            type="button"
            className="product-code-trigger"
            title={`查看 ${code || '产品'} 详情抽屉`}
            onClick={() => setDetailRowIndex(index)}
          >
            <span>{filterValue(detail, 2) || '—'}</span>
          </button>
        )
      }

      if (col.index === 4) {
        return renderInlineEditableCell(entry, 4, true, filterValue(detail, 4))
      }
      if (col.index === 6) {
        return renderInlineEditableCell(entry, 6, true, filterValue(detail, 6))
      }
      if (col.index === productWeightColumn) {
        return renderInlineEditableCell(
          entry,
          productWeightColumn,
          false,
          filterValue(detail, productWeightColumn),
        )
      }

      if (col.index === 'sales-team') {
        return team === 'jimei' ? (
          <StatusBadge tone="teal" dot>
            集美
          </StatusBadge>
        ) : team ? (
          <StatusBadge tone={team === 'c' ? 'info' : 'neutral'} dot>
            {skuTeamNames[team]}
          </StatusBadge>
        ) : (
          '—'
        )
      }
      if (col.index === 'rule-factory') {
        return factory ?? <span className="muted">未设置</span>
      }
      if (col.index === 'rule-craft') {
        return !rule ? (
          <span className="muted">—</span>
        ) : rule.excluded ? (
          <span className="dispatch-state">已排除</span>
        ) : (
          <>
            {rule.craft ?? '—'}
            {rule.pod && <span className="product-pod-chip">八点半</span>}
          </>
        )
      }
      if (col.index === 'rule-quantity') {
        return !rule || rule.excluded ? '—' : String(rule.piecesPerSale ?? 1)
      }
      if (col.index === 'purchasePrice' || col.index === 'unitFreight' || col.index === 'total') {
        return costCell(col.index)
      }
      if (typeof col.index === 'number') {
        const text = filterValue(detail, col.index)
        return <span title={text}>{text || '—'}</span>
      }
      return '—'
    },
  }))

  return (
    <div className="product-data-page">
      <header className="product-data-header">
        <div className="product-data-title">
          <div>
            <h1>产品资料管理</h1>
          </div>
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
                  <Button size="sm" disabled={!config || !!busy} onClick={() => void exportRows()}>
                    <Download size={14} aria-hidden="true" /> 导出清单
                  </Button>
                  {edit && (
                    <>
                      <Tooltip content="从 Excel 复制多行粘贴，逐行预览字段变更并原子写入">
                        <Button
                          size="sm"
                          disabled={!config || !!busy || editorLoading}
                          onClick={() => setPasteOpen(true)}
                        >
                          <ClipboardPaste size={14} aria-hidden="true" /> 批量粘贴
                        </Button>
                      </Tooltip>
                      <Button
                        size="sm"
                        disabled={!!busy || editorLoading}
                        onClick={() => maintainSalesPrefix()}
                      >
                        新增销量归属
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!config || !!busy || editorLoading}
                        onClick={() => {
                          setProductList('catalog')
                          openProduct(null, [])
                        }}
                      >
                        <Plus size={14} aria-hidden="true" /> 新增产品
                      </Button>
                    </>
                  )}
                </div>
              }
            >
              <div className="panel-body product-list-body">
                <div className="product-top-strip">
                  {edit && (
                    <fieldset className="product-segment" aria-label="产品资料列表">
                      <button
                        type="button"
                        aria-pressed={productList === 'catalog'}
                        onClick={() => setProductList('catalog')}
                      >
                        全部产品
                        <span>{products.length}</span>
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
                            {pendingSeriesCount > 0 && pendingSeriesCount < pendingSales.data.length
                              ? `${pendingSeriesCount} 系列 / ${pendingSales.data.length}`
                              : pendingSales.data.length}
                          </span>
                        )}
                      </button>
                    </fieldset>
                  )}

                  {productList === 'catalog' && (
                    <div className="product-top-strip-right">
                      <fieldset className="product-preset-pills" aria-label="表格列视图">
                        {(
                          [
                            ['ops', '运营常用'],
                            ['specs', '规格尺寸'],
                            ['all', '全部字段'],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className="secondary"
                            aria-pressed={columnPreset === id}
                            onClick={() => setColumnPreset(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </fieldset>

                      <div className="product-table-controls">
                        <Button
                          size="sm"
                          variant="subtle"
                          aria-label={density === 'compact' ? '切换为舒适行高' : '切换为紧凑行高'}
                          onClick={() =>
                            setDensity((d) => (d === 'compact' ? 'comfortable' : 'compact'))
                          }
                        >
                          <Rows3 size={13} aria-hidden="true" />
                          {density === 'compact' ? '紧凑行高' : '标准行高'}
                        </Button>

                        <div className="erp-popover-wrap" ref={columnMenuRef}>
                          <Button
                            size="sm"
                            variant="subtle"
                            aria-expanded={columnMenuOpen}
                            onClick={() => setColumnMenuOpen((open) => !open)}
                          >
                            <Columns3 size={13} aria-hidden="true" />
                            列显示
                          </Button>
                          {columnMenuOpen && (
                            <fieldset className="erp-popover" aria-label="列可见性控制">
                              <div className="erp-popover-title">切换当前视图可见列</div>
                              {presetColumns
                                .filter((col) => !col.lockVisible)
                                .map((col) => {
                                  const shown = !hiddenColumns.has(col.id)
                                  return (
                                    <Checkbox
                                      key={col.id}
                                      checked={shown}
                                      label={col.label}
                                      onChange={(checked) => {
                                        setHiddenColumns((prev) => {
                                          const next = new Set(prev)
                                          if (checked) next.delete(col.id)
                                          else next.add(col.id)
                                          return next
                                        })
                                      }}
                                    />
                                  )
                                })}
                            </fieldset>
                          )}
                        </div>
                      </div>

                      {admin && (
                        <fieldset className="product-cost-capsule" aria-label="月度成本筛选">
                          <label className="cost-capsule-field">
                            <span>成本月份</span>
                            <input
                              aria-label="成本月份"
                              type="month"
                              value={costMonth}
                              onChange={(event) => setCostMonth(event.target.value)}
                            />
                          </label>
                          <label className="cost-capsule-field" htmlFor={costStoreId}>
                            <span>成本店铺</span>
                            {customStoreMode ? (
                              <input
                                id={costStoreId}
                                aria-label="成本店铺"
                                type="text"
                                maxLength={80}
                                value={costStore}
                                onChange={(event) => setCostStore(event.target.value)}
                                onBlur={() => {
                                  if (
                                    knownCostStores.includes(
                                      costStore.trim().toUpperCase() as 'U2' | 'U4',
                                    )
                                  ) {
                                    setCostStore(costStore.trim().toUpperCase())
                                    setCustomStoreMode(false)
                                  }
                                }}
                              />
                            ) : (
                              <select
                                id={costStoreId}
                                aria-label="成本店铺"
                                value={costStore}
                                onChange={(event) => {
                                  if (event.target.value === '__custom__') {
                                    setCustomStoreMode(true)
                                  } else {
                                    setCostStore(event.target.value)
                                  }
                                }}
                              >
                                <option value="U2">U2</option>
                                <option value="U4">U4</option>
                                <option value="__custom__">其他店铺…</option>
                              </select>
                            )}
                          </label>
                          <button
                            type="button"
                            className="secondary"
                            aria-label="下载成本模板"
                            disabled={!!busy || !registeredStore || !validCostMonth}
                            onClick={() =>
                              void perform('正在生成成本模板', () =>
                                downloadMonthlyCostTemplate(registeredStore, costMonth),
                              )
                            }
                          >
                            <Download size={14} aria-hidden="true" /> 成本模板
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            disabled={!!busy}
                            onClick={() => setCostImportOpen(true)}
                          >
                            批量导入成本
                          </button>
                        </fieldset>
                      )}
                    </div>
                  )}
                </div>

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
                    <div className="product-filter-card">
                      <fieldset className="product-filter-bar" aria-label="产品筛选">
                        <label className="product-filter-search" htmlFor={productSearchId}>
                          搜索产品
                          <Input
                            id={productSearchId}
                            type="search"
                            aria-label="搜索产品"
                            icon={<Search size={14} aria-hidden="true" />}
                            value={search}
                            placeholder="产品代码、SKU、品名或运营"
                            onChange={(event) => {
                              setSearch(event.target.value)
                              setPage(0)
                            }}
                            onClear={() => {
                              setSearch('')
                              setPage(0)
                            }}
                          />
                        </label>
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
                              <option value="c">C组</option>
                              <option value="jimei">集美</option>
                              <option value="a">A组</option>
                              <option value="b">B组</option>
                            </select>
                          </label>
                        )}
                        <label>
                          运营
                          <select
                            aria-label="运营筛选"
                            value={filters.owner}
                            onChange={(event) => {
                              setFilters({ ...filters, owner: event.target.value })
                              setPage(0)
                            }}
                          >
                            <option value="">全部运营</option>
                            {filters.owner && !options[1].includes(filters.owner) && (
                              <option>{filters.owner}</option>
                            )}
                            {options[1].map((value) => (
                              <option key={value}>{value}</option>
                            ))}
                          </select>
                        </label>
                        {edit && (
                          <>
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
                            <label>
                              工艺{' '}
                              <select
                                aria-label="工艺筛选"
                                value={craftFilter}
                                onChange={(event) => {
                                  setCraftFilter(event.target.value)
                                  setPage(0)
                                }}
                              >
                                <option value="">全部工艺</option>
                                {crafts.map((craft) => (
                                  <option key={craft}>{craft}</option>
                                ))}
                                <option value="unassigned">未设置工艺</option>
                              </select>
                            </label>
                            <label>
                              资料完整度{' '}
                              <select
                                aria-label="资料完整度筛选"
                                value={gapFilter}
                                onChange={(event) => {
                                  setGapFilter(event.target.value)
                                  setPage(0)
                                }}
                              >
                                <option value="">全部资料</option>
                                <option value="missing-owner">缺归属运营</option>
                                <option value="missing-factory">缺生产工厂</option>
                                <option value="missing-craft">缺生产工艺</option>
                                <option value="missing-weight">缺重量</option>
                                <option value="missing-dims">缺长宽高尺寸</option>
                              </select>
                            </label>
                          </>
                        )}
                        <button
                          type="button"
                          className="secondary product-more-filter-btn"
                          aria-expanded={moreFiltersOpen}
                          onClick={() => setMoreFiltersOpen((open) => !open)}
                        >
                          <SlidersHorizontal size={14} aria-hidden="true" />
                          更多筛选
                          {(filters.group || filters.material) && <span className="filter-dot" />}
                        </button>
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
                      {moreFiltersOpen && (
                        <fieldset
                          className="product-filter-bar product-filter-more"
                          aria-label="扩展筛选"
                        >
                          <label>
                            分组键
                            <select
                              aria-label="分组键筛选"
                              value={filters.group}
                              onChange={(event) => {
                                setFilters({ ...filters, group: event.target.value })
                                setPage(0)
                              }}
                            >
                              <option value="">全部分组</option>
                              {filters.group && !options[0].includes(filters.group) && (
                                <option>{filters.group}</option>
                              )}
                              {options[0].map((value) => (
                                <option key={value}>{value}</option>
                              ))}
                            </select>
                          </label>
                          <label>
                            材质
                            <select
                              aria-label="材质筛选"
                              value={filters.material}
                              onChange={(event) => {
                                setFilters({ ...filters, material: event.target.value })
                                setPage(0)
                              }}
                            >
                              <option value="">全部材质</option>
                              {filters.material && !options[2].includes(filters.material) && (
                                <option>{filters.material}</option>
                              )}
                              {options[2].map((value) => (
                                <option key={value}>{value}</option>
                              ))}
                            </select>
                          </label>
                        </fieldset>
                      )}
                    </div>

                    <div className="product-results-bar">
                      <div className="product-results" aria-live="polite">
                        <strong>
                          {activeFilters ? `${filtered.length} / ${products.length}` : products.length}
                        </strong>{' '}
                        个产品
                        {edit && (
                          <span className="muted" style={{ marginLeft: 8 }}>
                            · 双击名称/材质/重量可表内快改，点击产品代码展开详情抽屉
                          </span>
                        )}
                      </div>
                      {admin && (
                        <span className="muted product-cost-context-hint">
                          成本口径：{registeredStore || '—'} · {costMonth}
                        </span>
                      )}
                    </div>

                    {edit && selectedEntries.length > 0 && (
                      <section className="erp-bulk-bar" aria-label="批量操作栏">
                        <span>
                          当前页已选 <strong>{selectedEntries.length}</strong>{' '}
                          条产品（仅作用于当前页已选项）
                        </span>
                        <div className="erp-bulk-actions">
                          <SelectField
                            size="sm"
                            aria-label="批量目标工厂"
                            value={bulkFactory}
                            onChange={(event) =>
                              setBulkFactory(event.target.value as ProductFactory | '')
                            }
                            options={[
                              { value: '', label: '批量设生产工厂…' },
                              ...productFactories.map((f) => ({ value: f, label: f })),
                            ]}
                          />
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={!bulkFactory || !!busy}
                            onClick={() => void bulkApplyFactory()}
                          >
                            应用到已选 {selectedEntries.length} 条
                          </Button>
                          <Button size="sm" onClick={() => void copySelectedTsv()}>
                            <ClipboardCopy size={13} aria-hidden="true" />
                            复制为 TSV
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
                            清空已选
                          </Button>
                        </div>
                      </section>
                    )}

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

                    <DataTable
                      ariaLabel="产品资料表"
                      wrapClassName="product-table"
                      rows={visible}
                      columns={tableColumns}
                      getRowId={rowKeyOf}
                      density={density}
                      sort={sort}
                      onSortChange={(next) => {
                        setSort(next)
                        setPage(0)
                      }}
                      selectable={edit}
                      selectedIds={selectedIds}
                      onToggleRow={(id, checked) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev)
                          if (checked) next.add(id)
                          else next.delete(id)
                          return next
                        })
                      }}
                      onTogglePage={(ids, checked) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev)
                          for (const id of ids) {
                            if (checked) next.add(id)
                            else next.delete(id)
                          }
                          return next
                        })
                      }}
                      empty={{
                        kind: activeFilters ? 'filtered' : 'empty',
                        title: activeFilters ? '当前筛选下没有产品' : '暂无产品资料',
                        description: activeFilters
                          ? '可以放宽筛选条件或一键重置当前筛选。'
                          : '请导入属性清单或新增第一条产品档案。',
                        action: activeFilters ? (
                          <Button size="sm" onClick={clearFilters}>
                            清除全部筛选
                          </Button>
                        ) : undefined,
                      }}
                      pagination={{
                        page: currentPage,
                        pageSize,
                        total: sorted.length,
                        onPageChange: (nextPage) => setPage(nextPage),
                        onPageSizeChange: (nextSize) => {
                          setPageSize(nextSize)
                          setPage(0)
                        },
                        metaLeft: config ? <span>清单版本 v{config.revision}</span> : null,
                      }}
                    />
                  </>
                )}
              </div>
            </Panel>
          )}

          {detailEntry && (
            <ProductDetailSheet
              open={detailRowIndex !== null}
              row={detailEntry.detail}
              code={detailCode}
              team={displayTeam(detailEntry.detail)}
              operator={productOperator(detailEntry.detail)}
              factory={resolvedProductFactory(detailEntry.detail, matchedRule(detailEntry.detail))}
              rule={matchedRule(detailEntry.detail)}
              admin={admin}
              edit={edit}
              costStore={registeredStore}
              costMonth={costMonth}
              costRows={costsByCode.get(detailCode) ?? []}
              onEdit={() => {
                const target = detailEntry
                setDetailRowIndex(null)
                openProduct(target.index, target.row)
              }}
              onEditCost={() => {
                const sample = String(detailEntry.detail[3] ?? '')
                  .trim()
                  .toUpperCase()
                setCostTarget({
                  code: detailCode,
                  name: String(detailEntry.detail[4] ?? '').trim(),
                  sample: sample === detailCode ? '' : sample,
                })
              }}
              onClose={() => setDetailRowIndex(null)}
            />
          )}

          {edit && pasteOpen && (
            <ProductBatchPasteDialog
              rows={savedRows}
              onApply={(items) => applyBatchItems(items, 'Excel 批量粘贴写入完成')}
              onClose={() => setPasteOpen(false)}
            />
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
                toast.push('月度成本已保存。', 'success')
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
                const msg = `成本导入完成，新增 ${inserted} 条、更新 ${updated} 条、无变化 ${unchanged} 条。`
                setMessage(msg)
                toast.push(msg, 'success')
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
              teamOwners={teamOwners.data}
              loading={editorLoading}
              error={
                salesPrefixes.error ?? attributions.error ?? fulfillmentRules.error ?? teamOwners.error
              }
              onMaintain={maintainSalesPrefix}
              onQuickAssignOperator={quickAssignSalesOperator}
            />
          )}
          {edit && (
            <div hidden={view !== 'import'}>
              <Panel
                title="导入清单与模板"
                extra={
                  config && (
                    <div className="actions">
                      <span className="muted">当前生效版本 v{config.revision}</span>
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
                        <Download size={14} aria-hidden="true" /> 下载当前模板
                      </button>
                    </div>
                  )
                }
              >
                <div className="panel-body stack">
                  <p className="muted">
                    选择文件后保存。导入清单会替换 ERP 当前清单；仅更换模板时，已有属性不变。清单由 ERP
                    维护，不自动写回共享盘。
                  </p>
                  <div className="sorting-imports-grid" key={importKey}>
                    <FileDropZone
                      label="导入产品属性清单"
                      ariaLabel="导入产品属性清单"
                      hint="仅支持 .xlsx，不超过 6 MB；替换当前产品资料主表"
                      accept=".xlsx"
                      file={attrFile}
                      disabled={!!busy}
                      onSelect={setAttrFile}
                    />
                    <FileDropZone
                      label="导入分拣模板"
                      ariaLabel="导入分拣模板"
                      hint="仅支持含订单明细与原始订单双工作表的 .xlsx 模板"
                      accept=".xlsx"
                      file={templateFile}
                      disabled={!!busy}
                      onSelect={setTemplateFile}
                    />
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
                  </div>
                </div>
              </Panel>
            </div>
          )}
        </>
      )}

      <ToastStack items={toast.items} onDismiss={toast.dismiss} />
    </div>
  )
}

type PendingSeriesGroup = {
  seriesKey: string
  team: PendingSalesProduct['team']
  items: PendingSalesProduct[]
  totalUnits: number
  latestSeenAt: string
  missingNameCount: number
  missingOwnerCount: number
  knownName: string | null
  leadItem: PendingSalesProduct
}

const pendingTeamLabels: Record<
  NonNullable<PendingSalesProduct['team']>,
  { label: string; tone: string }
> = {
  c: { label: 'C组', tone: 'blue' },
  jimei: { label: '集美', tone: 'teal' },
  a: { label: 'A组', tone: 'slate' },
  b: { label: 'B组', tone: 'slate' },
}

function PendingSalesList({
  products,
  canEdit,
  onEdit,
}: {
  products: PendingSalesProduct[]
  canEdit: boolean
  onEdit: (product: PendingSalesProduct, useSeriesCode?: string) => void
}) {
  const [search, setSearch] = useState('')
  const [gap, setGap] = useState('')
  const [team, setTeam] = useState('')
  const [mode, setMode] = useState<'series' | 'sku'>('series')
  const [sortBy, setSortBy] = useState<'units' | 'count' | 'recent'>('units')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [page, setPage] = useState(0)

  const term = search.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      products.filter((item) => {
        const seriesKey = item.seriesKey || deriveSeriesKey(item.sku, item.code)
        if (team && (item.team ?? 'unassigned') !== team) return false
        if (gap && !(gap === 'name' ? item.missingName : item.missingOwner)) return false
        if (!term) return true
        return [item.sku, item.code, seriesKey, item.name].some((value) =>
          value?.toLowerCase().includes(term),
        )
      }),
    [products, team, gap, term],
  )

  const seriesGroups = useMemo<PendingSeriesGroup[]>(() => {
    const map = new Map<string, PendingSalesProduct[]>()
    for (const item of filtered) {
      const key = item.seriesKey || deriveSeriesKey(item.sku, item.code)
      const list = map.get(key) ?? []
      list.push(item)
      map.set(key, list)
    }
    const groups: PendingSeriesGroup[] = []
    for (const [seriesKey, items] of map.entries()) {
      const sortedItems = [...items].sort((a, b) => b.units - a.units || a.sku.localeCompare(b.sku))
      const totalUnits = sortedItems.reduce((sum, i) => sum + i.units, 0)
      const latestSeenAt = sortedItems.reduce((max, i) => (i.seenAt > max ? i.seenAt : max), '')
      groups.push({
        seriesKey,
        team: sortedItems.find((i) => i.team)?.team ?? null,
        items: sortedItems,
        totalUnits,
        latestSeenAt,
        missingNameCount: sortedItems.filter((i) => i.missingName).length,
        missingOwnerCount: sortedItems.filter((i) => i.missingOwner).length,
        knownName: sortedItems.find((i) => i.name)?.name ?? null,
        leadItem: sortedItems[0],
      })
    }
    return groups.sort((a, b) => {
      if (sortBy === 'count') return b.items.length - a.items.length || b.totalUnits - a.totalUnits
      if (sortBy === 'recent')
        return b.latestSeenAt.localeCompare(a.latestSeenAt) || b.totalUnits - a.totalUnits
      return b.totalUnits - a.totalUnits || b.items.length - a.items.length
    })
  }, [filtered, sortBy])

  const activeTotal = mode === 'series' ? seriesGroups.length : filtered.length
  const pageCount = Math.max(1, Math.ceil(activeTotal / pendingPageSize))
  const currentPage = Math.min(page, pageCount - 1)

  function toggleSeries(key: string) {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  return (
    <>
      <div className="product-filter-row">
        <fieldset className="product-filter-bar" aria-label="待补销量资料筛选">
          <label className="product-filter-search">
            搜索待补系列或 SKU{' '}
            <span>
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                placeholder="系列前缀、SKU、产品代码或名称"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(0)
                }}
              />
            </span>
          </label>
          <label>
            归属主体{' '}
            <select
              value={team}
              onChange={(event) => {
                setTeam(event.target.value)
                setPage(0)
              }}
            >
              <option value="">全部主体</option>
              <option value="c">C组</option>
              <option value="jimei">集美</option>
              <option value="a">A组</option>
              <option value="b">B组</option>
              <option value="unassigned">未归组</option>
            </select>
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
          {mode === 'series' && (
            <label>
              排序{' '}
              <select
                value={sortBy}
                onChange={(event) => {
                  setSortBy(event.target.value as 'units' | 'count' | 'recent')
                  setPage(0)
                }}
              >
                <option value="units">按销量降序</option>
                <option value="count">按待补 SKU 数</option>
                <option value="recent">按最近出单</option>
              </select>
            </label>
          )}
        </fieldset>
        <fieldset className="product-view-toggle" aria-label="待补资料展示模式">
          <button
            type="button"
            className="secondary"
            aria-pressed={mode === 'series'}
            onClick={() => {
              setMode('series')
              setPage(0)
            }}
          >
            <Layers size={14} aria-hidden="true" /> 按系列聚合
          </button>
          <button
            type="button"
            className="secondary"
            aria-pressed={mode === 'sku'}
            onClick={() => {
              setMode('sku')
              setPage(0)
            }}
          >
            <List size={14} aria-hidden="true" /> 按 SKU 平铺
          </button>
        </fieldset>
      </div>

      <p className="product-results" aria-live="polite">
        共 <strong>{seriesGroups.length}</strong> 个产品系列（合并 <strong>{filtered.length}</strong>{' '}
        个待补 SKU）· 补齐系列资料即可一次性覆盖同系列变体
      </p>

      {!filtered.length ? (
        <p className="sorting-empty">
          {products.length ? '当前筛选下没有待补 SKU' : '暂无待补销量资料'}
        </p>
      ) : mode === 'series' ? (
        <section className="pending-series-list" aria-label="按系列聚合的待补销量资料">
          {seriesGroups
            .slice(currentPage * pendingPageSize, (currentPage + 1) * pendingPageSize)
            .map((group) => {
              const isOpen = !!expanded[group.seriesKey]
              const teamMeta = group.team ? pendingTeamLabels[group.team] : null
              return (
                <article key={group.seriesKey} className="pending-series-card">
                  <div className="pending-series-head">
                    <button
                      type="button"
                      className="pending-series-info"
                      aria-expanded={isOpen}
                      aria-label={`展开系列 ${group.seriesKey}`}
                      onClick={() => toggleSeries(group.seriesKey)}
                    >
                      <span className="pending-series-chevron" aria-hidden="true">
                        {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      </span>
                      <span className="pending-series-content">
                        <span className="pending-series-title-row">
                          <strong className="product-code">{group.seriesKey}</strong>
                          {teamMeta && (
                            <span className={`sales-team-pill tone-${teamMeta.tone}`}>
                              {teamMeta.label}
                            </span>
                          )}
                          <span className="pending-series-count">{group.items.length} 个 SKU</span>
                          {group.knownName && (
                            <span className="pending-series-name">{group.knownName}</span>
                          )}
                        </span>
                        <span className="pending-series-meta">
                          <span className="product-gap-tags">
                            {group.missingNameCount > 0 && (
                              <span className="product-gap-tag">
                                缺品名{group.items.length > 1 ? ` (${group.missingNameCount})` : ''}
                              </span>
                            )}
                            {group.missingOwnerCount > 0 && (
                              <span className="product-gap-tag">
                                缺运营{group.items.length > 1 ? ` (${group.missingOwnerCount})` : ''}
                              </span>
                            )}
                          </span>
                          <span className="muted">
                            近统计合计 <strong>{group.totalUnits}</strong> 件 · 最近出单{' '}
                            {group.latestSeenAt ? salesTime.format(new Date(group.latestSeenAt)) : '—'}
                          </span>
                        </span>
                      </span>
                    </button>
                    <div className="actions">
                      <button
                        type="button"
                        className="primary pending-series-fill-btn"
                        disabled={!canEdit}
                        onClick={() => onEdit(group.leadItem, group.seriesKey)}
                      >
                        {group.items.length > 1 ? '按系列补资料' : '补资料'}
                      </button>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="pending-series-children">
                      <table>
                        <thead>
                          <tr>
                            <th>子 SKU</th>
                            <th>当前品名</th>
                            <th>缺项</th>
                            <th>最近统计销量</th>
                            <th>单独操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.items.map((item) => (
                            <tr key={item.sku}>
                              <td>
                                <span className="product-code">{item.sku}</span>
                              </td>
                              <td>{item.name || '—'}</td>
                              <td>
                                <div className="product-gap-tags">
                                  {item.missingName && <span className="product-gap-tag">缺品名</span>}
                                  {item.missingOwner && <span className="product-gap-tag">缺运营</span>}
                                </div>
                              </td>
                              <td>
                                {item.units} 件 ·{' '}
                                <span className="muted">{salesTime.format(new Date(item.seenAt))}</span>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={!canEdit}
                                  onClick={() => onEdit(item)}
                                >
                                  单独补录
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </article>
              )
            })}
        </section>
      ) : (
        <div className="table-wrap product-rule-table">
          <table aria-label="待补销量资料">
            <thead>
              <tr>
                <th>SKU / 归属系列</th>
                <th>品名</th>
                <th>缺失资料</th>
                <th>最近统计销量</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered
                .slice(currentPage * pendingPageSize, (currentPage + 1) * pendingPageSize)
                .map((item) => (
                  <tr key={item.sku}>
                    <td>
                      <strong className="product-code">{item.sku}</strong>
                      <small className="sorting-filename">
                        系列 {item.seriesKey || deriveSeriesKey(item.sku, item.code)}
                      </small>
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
                      <small className="sorting-filename">
                        {salesTime.format(new Date(item.seenAt))}
                      </small>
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
