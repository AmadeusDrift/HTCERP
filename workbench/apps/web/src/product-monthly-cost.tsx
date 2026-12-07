import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import {
  addNullableMicros,
  MAX_MONTHLY_COST_UNITS,
  microsToNumber,
  parseToMicros,
} from '../../../packages/contracts/money'
import { Dialog, ErrorBox, Field, Loading, request } from './ui'

const costPath = '/order-sorting/product-data/monthly-costs'
export const monthlyCostQueryKey = [costPath] as const
export type ProductMonthlyCost = {
  sku: string
  productCode: string | null
  purchasePrice: number | null
  unitFreight: number | null
  currency: string | null
  revision: number | null
  tax?: 'inclusive' | 'exclusive' | 'unknown' | null
}
type CostRows = { rows: ProductMonthlyCost[] }
export type MonthlyCostTarget = { code: string; name: string; sample: string }

export function currentCostMonth() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts()
  return (
    parts.find((part) => part.type === 'year')?.value +
    '-' +
    parts.find((part) => part.type === 'month')?.value
  )
}

export function useProductMonthlyCosts(
  store: string,
  month: string,
  productCodes: string[],
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...monthlyCostQueryKey, 'products', store, month, productCodes],
    queryFn: () => request<CostRows>(costPath + '/by-products', { store, month, productCodes }),
    enabled: enabled && !!store && /^\d{4}-\d{2}$/.test(month) && productCodes.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const amount = (value: number | null, currency: string | null) =>
  value === null ? '未登记' : money.format(value) + (currency ? ' ' + currency : '')
const total = (purchasePrice: number | null, unitFreight: number | null) => {
  const purchaseMicros = parseToMicros(purchasePrice, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
  const freightMicros = parseToMicros(unitFreight, { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
  if (purchaseMicros == null || freightMicros == null) return null
  return microsToNumber(addNullableMicros(purchaseMicros, freightMicros))
}

export function productMonthlyCostValue(
  rows: ProductMonthlyCost[],
  field: 'purchasePrice' | 'unitFreight' | 'total',
) {
  const values = new Set(
    rows.map((row) =>
      amount(field === 'total' ? total(row.purchasePrice, row.unitFreight) : row[field], row.currency),
    ),
  )
  return values.size > 1 ? '按 SKU 查看' : (values.values().next().value ?? '未登记')
}

function readAmount(value: string) {
  if (!value.trim()) return null
  const micros = parseToMicros(value.trim(), { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
  if (micros === undefined) {
    throw new Error('请输入非负金额，最多保留 6 位小数。')
  }
  return microsToNumber(micros)
}

function CostForm({
  row,
  target,
  store,
  month,
  onSaved,
  onClose,
}: {
  row: ProductMonthlyCost
  target: MonthlyCostTarget
  store: string
  month: string
  onSaved: () => void
  onClose: () => void
}) {
  const [purchase, setPurchase] = useState(row.purchasePrice?.toString() ?? '')
  const [freight, setFreight] = useState(row.unitFreight?.toString() ?? '')
  const [currency, setCurrency] = useState(row.currency ?? 'CNY')
  const [error, setError] = useState<Error | null>(null)
  const [saving, setSaving] = useState(false)
  const previewPurchase = purchase.trim()
    ? parseToMicros(purchase.trim(), { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
    : null
  const previewFreight = freight.trim()
    ? parseToMicros(freight.trim(), { maxWholeUnits: MAX_MONTHLY_COST_UNITS })
    : null
  const cost =
    previewPurchase != null && previewFreight != null
      ? microsToNumber(addNullableMicros(previewPurchase, previewFreight))
      : null

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await request<ProductMonthlyCost>(costPath, {
        store,
        month,
        sku: row.sku,
        productCode: target.code,
        currency: currency.trim().toUpperCase(),
        purchasePrice: readAmount(purchase),
        unitFreight: readAmount(freight),
        revision: row.revision,
        tax: row.tax ?? null,
      })
      onSaved()
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('月度成本保存失败。'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="product-monthly-cost-form"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <fieldset disabled={saving}>
        <Field label="采购单价">
          <input
            inputMode="decimal"
            value={purchase}
            onChange={(event) => setPurchase(event.target.value)}
          />
        </Field>
        <Field label="单件运费">
          <input
            inputMode="decimal"
            value={freight}
            onChange={(event) => setFreight(event.target.value)}
          />
        </Field>
        <Field label="币种">
          <input
            required
            maxLength={3}
            pattern="[a-zA-Z]{3}"
            value={currency}
            onChange={(event) => setCurrency(event.target.value.toUpperCase())}
          />
        </Field>
        <div className="product-monthly-cost-total">
          <span>单件成本</span>
          <output>
            {cost !== null && Number.isFinite(cost) && cost >= 0 ? amount(cost, currency) : '—'}
          </output>
        </div>
      </fieldset>
      <ErrorBox error={error} />
      <div className="actions product-monthly-cost-actions">
        <button type="button" className="secondary" disabled={saving} onClick={onClose}>
          取消
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {saving ? '正在保存…' : '保存月度成本'}
        </button>
      </div>
    </form>
  )
}

export function ProductMonthlyCostEditor({
  target,
  store,
  month,
  records,
  onSaved,
  onClose,
}: {
  target: MonthlyCostTarget
  store: string
  month: string
  records: ProductMonthlyCost[]
  onSaved: () => void
  onClose: () => void
}) {
  const optionsId = useId()
  const suggestedSku =
    records.find((record) => record.sku === target.sample)?.sku ?? records[0]?.sku ?? target.sample
  const [sku, setSku] = useState(suggestedSku)
  const [selectedSku, setSelectedSku] = useState(suggestedSku)
  const inputSku = sku.trim().toUpperCase()
  const lookup = useQuery({
    queryKey: [costPath, 'sku', store, month, selectedSku],
    queryFn: async () =>
      (await request<CostRows>(costPath + '/lookup', { store, month, skus: [selectedSku] })).rows[0],
    enabled: !!selectedSku,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const options = [...new Set([target.sample, ...records.map((row) => row.sku)].filter(Boolean))]
  const row = inputSku === selectedSku ? lookup.data : undefined
  const linkedElsewhere = row?.productCode && row.productCode !== target.code
  return (
    <Dialog title="登记月度成本" onClose={onClose} className="product-monthly-cost-editor">
      <div className="panel-body product-monthly-cost-form">
        <p className="muted">{[target.name, target.code, store, month].filter(Boolean).join(' · ')}</p>
        <Field label="子 SKU">
          <input
            list={optionsId}
            maxLength={256}
            value={sku}
            onChange={(event) => {
              setSku(event.target.value)
              const key = event.target.value.trim().toUpperCase()
              if (options.includes(key)) setSelectedSku(key)
            }}
            onBlur={() => setSelectedSku(inputSku)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                setSelectedSku(inputSku)
              }
            }}
          />
        </Field>
        <datalist id={optionsId}>
          {options.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
        {inputSku && inputSku !== selectedSku && (
          <button type="button" className="secondary" onClick={() => setSelectedSku(inputSku)}>
            读取该 SKU
          </button>
        )}
        {selectedSku && inputSku === selectedSku && lookup.isFetching && <Loading />}
        {inputSku === selectedSku && (
          <ErrorBox
            error={lookup.error}
            retry={() => {
              void lookup.refetch()
            }}
          />
        )}
        {linkedElsewhere && (
          <p role="alert">该 SKU 的月度成本已关联产品 {row.productCode}，请从对应产品登记。</p>
        )}
        {row && !lookup.isFetching && !linkedElsewhere && (
          <CostForm
            key={[row.sku, row.revision].join(':')}
            row={row}
            target={target}
            store={store}
            month={month}
            onSaved={onSaved}
            onClose={onClose}
          />
        )}
      </div>
    </Dialog>
  )
}
