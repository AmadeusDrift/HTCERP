import { useEffect, useRef, useState } from 'react'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import type { AttributeRow } from '../../../packages/order-sorting/rules'
import {
  type ProductFactory,
  productFactories,
  productFactory,
  productFactoryColumn,
} from '../../../packages/product-data/factory'
import {
  measurementMm,
  productAttributeColumns,
  productMeasurements,
  productWeightColumn,
  splitLegacyProductMeasurements,
  weightGrams,
} from '../../../packages/product-data/measurements'
import type { PendingSalesProduct } from '../../../packages/product-data/sales-gaps'
import { isCGroupProduct, isSkuInProductCode } from '../../../packages/product-data/sku'
import {
  type ProductTeam,
  type ProductTeamOwners,
  productTeamKeys,
  type SalesSkuTeamChange,
  type SkuTeamPrefix,
  skuTeamNames,
} from '../../../packages/product-data/team-prefixes'
import {
  ProductPrintDimensions,
  printDimensionsValue,
  readPrintDimensions,
} from './product-print-dimensions'
import { Dialog, ErrorBox, PageLink } from './ui'

const crafts = ['UV', '水晶标', '烫画', '帆布画'] as const

export function ProductDataEditor({
  row,
  isNew,
  pending,
  currentRule,
  inheritedRule,
  suggestedRule,
  ruleCodes,
  focusFactory,
  initialSales,
  inferredTeam,
  teamOwners,
  salesOnly,
  onSave,
  onRemove,
  onClose,
}: {
  row: AttributeRow
  isNew: boolean
  pending?: PendingSalesProduct
  currentRule?: FulfillmentRule
  inheritedRule?: FulfillmentRule
  suggestedRule?: Pick<FulfillmentRule, 'factory' | 'craft' | 'pod'>
  ruleCodes: string[]
  focusFactory?: boolean
  initialSales?: SkuTeamPrefix
  inferredTeam?: SkuTeamPrefix['team']
  teamOwners?: ProductTeamOwners
  salesOnly?: boolean
  onSave: (
    row: AttributeRow | undefined,
    rule?: FulfillmentRule,
    sales?: SalesSkuTeamChange,
  ) => Promise<void>
  onRemove: () => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState<AttributeRow>(() => {
    const legacy = splitLegacyProductMeasurements(row)
    return Array.from({ length: productAttributeColumns }, (_, index) => legacy[index] ?? null)
  })
  const [error, setError] = useState<Error | null>(null)
  const [saving, setSaving] = useState(false)
  const [rule, setRule] = useState<FulfillmentRule>(() => {
    if (currentRule) return currentRule
    const base = suggestedRule ?? inheritedRule
    return { code: '', factory: null, craft: null, pod: false, ...base, version: undefined }
  })
  const storedFactory = productFactory(draft[productFactoryColumn])
  const [selectedFactory, setSelectedFactory] = useState<ProductFactory | ''>(
    () =>
      currentRule?.factory ?? storedFactory ?? inheritedRule?.factory ?? suggestedRule?.factory ?? '',
  )
  const factorySelect = useRef<HTMLSelectElement>(null)
  useEffect(() => {
    if (!focusFactory) return
    const frame = requestAnimationFrame(() => factorySelect.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [focusFactory])
  const [ruleChanged, setRuleChanged] = useState(!currentRule && !!suggestedRule)
  const [testSku, setTestSku] = useState('')
  const [crystalDimensions, setCrystalDimensions] = useState(() => readPrintDimensions(row[11]))
  const [heatDimensions, setHeatDimensions] = useState(() => readPrintDimensions(row[12], true))
  const [salesPrefix, setSalesPrefix] = useState(initialSales?.prefix)
  const [selectedTeam, setSelectedTeam] = useState<'' | ProductTeam>()
  const code = String(draft[2] ?? '')
    .trim()
    .toUpperCase()
  const group = String(draft[0] ?? '')
    .trim()
    .toUpperCase()
  const sampleSku = String(draft[3] ?? '')
    .trim()
    .toUpperCase()
  const defaultJimei =
    code.startsWith('HUJM') ||
    code.startsWith('H4JM') ||
    sampleSku.startsWith('HUJM') ||
    sampleSku.startsWith('H4JM') ||
    /J1T/i.test(code) ||
    /J1T/i.test(sampleSku)
  const salesTeam =
    selectedTeam ??
    initialSales?.team ??
    inferredTeam ??
    (defaultJimei ? 'jimei' : isCGroupProduct(code, group) ? 'c' : '')
  const cGroup = !salesOnly && (!!currentRule || isCGroupProduct(code, group, salesTeam || undefined))
  const availableOwners = salesTeam ? (teamOwners?.[salesTeam] ?? []) : []
  const selectedOwner = String(draft[1] ?? '')
  const includeRule = ruleChanged && Boolean(rule.excluded || (selectedFactory && rule.craft))
  const match =
    testSku.trim() &&
    [code, ...ruleCodes]
      .sort((a, b) => b.length - a.length)
      .find((value) => value && isSkuInProductCode(testSku.trim().toUpperCase(), value))
  function changeRule(update: Partial<FulfillmentRule>) {
    setRule((current) => ({ ...current, ...update }))
    setRuleChanged(true)
  }

  function set(index: number, value: string) {
    setDraft((current) => current.map((item, i) => (i === index ? value || null : item)))
  }
  function field(
    index: number,
    label: string,
    options?: { numeric?: boolean; required?: boolean; wide?: boolean },
  ) {
    return (
      <label className={options?.wide ? 'product-editor-wide' : undefined}>
        {label}
        <input
          inputMode={options?.numeric ? 'decimal' : undefined}
          required={options?.required}
          readOnly={index === 2 && !!currentRule}
          value={String(draft[index] ?? '')}
          onChange={(event) => set(index, event.target.value)}
        />
      </label>
    )
  }
  async function save() {
    const next = [...draft]
    next[productFactoryColumn] = selectedFactory || null
    for (const { index, label } of productMeasurements) {
      const value = measurementMm(next[index])
      if (value === undefined) {
        setError(new Error(`${label}请输入大于 0 的数值，单位 mm。`))
        return
      }
      next[index] = value
    }
    const parsedWeight = weightGrams(next[productWeightColumn])
    if (parsedWeight === undefined) {
      setError(new Error('重量请输入大于 0 的数值，单位 g。'))
      return
    }
    next[productWeightColumn] = parsedWeight
    const price = next[7]
    if (
      typeof price === 'string' &&
      price.trim() &&
      !price.startsWith('=') &&
      Number.isFinite(Number(price))
    ) {
      next[7] = Number(price)
    }
    try {
      if (cGroup && !rule.excluded && rule.craft === '水晶标')
        next[11] = printDimensionsValue(crystalDimensions)
      if (cGroup && !rule.excluded && rule.craft === '烫画')
        next[12] = printDimensionsValue(heatDimensions, true)
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('请核对印花尺寸。'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      const effectiveRule =
        includeRule && cGroup
          ? {
              ...rule,
              code,
              factory: selectedFactory || null,
              ...(rule.excluded ? { factory: null, craft: null, pod: false } : {}),
            }
          : undefined
      const prefix = (salesPrefix ?? code).trim().toUpperCase()
      const previousTeam = initialSales?.team
      const salesChange =
        salesTeam && (salesOnly || (selectedTeam && selectedTeam !== (previousTeam ?? inferredTeam)))
          ? { prefix, team: salesTeam, previousTeam }
          : undefined
      await onSave(salesOnly ? undefined : next, effectiveRule, salesChange)
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('保存产品资料失败，请重试。'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      title={
        salesOnly
          ? '维护产品销量归属'
          : pending
            ? '补充销量产品资料'
            : isNew
              ? '新增产品'
              : '编辑产品资料'
      }
      className="product-editor"
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="dialog-body product-editor-fields">
          <ErrorBox error={error} />
          {!salesOnly && (
            <>
              {pending && (
                <div className="product-editor-fields">
                  <div className="product-gap-tags">
                    {pending.missingName && <span className="product-gap-tag">缺品名</span>}
                    {pending.missingOwner && <span className="product-gap-tag">缺运营</span>}
                  </div>
                  {!isNew && pending.sku !== row[3] && (
                    <p className="muted product-sales-source">销量 SKU {pending.sku}</p>
                  )}
                </div>
              )}
              <div className="product-editor-grid">
                {field(2, '产品代码', { required: true })}
                {field(4, '名称')}
                <label>
                  生产工厂{' '}
                  <select
                    ref={factorySelect}
                    value={selectedFactory}
                    required={cGroup && !rule.excluded && Boolean(rule.craft)}
                    onChange={(event) => {
                      const factory = productFactory(event.target.value) ?? ''
                      setSelectedFactory(factory)
                      changeRule({ piecesPerSale: factory === '高璐工厂' ? rule.piecesPerSale : 1 })
                    }}
                  >
                    <option value="">未设置工厂</option>
                    {productFactories.map((factory) => (
                      <option key={factory}>{factory}</option>
                    ))}
                  </select>
                </label>
                {field(0, '分组键')}
                {field(3, 'SKU 示例', { wide: true })}
                {field(6, '材质')}
                {field(7, '含贴标单价', { numeric: true })}
              </div>
            </>
          )}
          <fieldset className="product-editor-fulfillment">
            <legend>销量归属</legend>
            <div className="product-editor-grid">
              <label>
                运营组{' '}
                <select
                  value={salesTeam}
                  required={salesOnly}
                  onChange={(event) => {
                    const value = event.target.value
                    const team = productTeamKeys.includes(value as ProductTeam)
                      ? (value as ProductTeam)
                      : ''
                    setSelectedTeam(team)
                    if (
                      team !== salesTeam &&
                      teamOwners &&
                      (!team || !teamOwners[team].includes(selectedOwner))
                    )
                      set(1, '')
                  }}
                >
                  <option value="" disabled={!!initialSales || !!inferredTeam}>
                    不设置
                  </option>
                  <option value="a">A组</option>
                  <option value="b">B组</option>
                  <option value="c">C组</option>
                  <option value="jimei">集美</option>
                </select>
              </label>
              {!salesOnly && (
                <label>
                  归属运营{' '}
                  <select value={selectedOwner} onChange={(event) => set(1, event.target.value)}>
                    <option value="">未分配</option>
                    {selectedOwner && !availableOwners.includes(selectedOwner) && (
                      <option value={selectedOwner} disabled>
                        {selectedOwner}（原归属）
                      </option>
                    )}
                    {availableOwners.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
              )}
              {!salesOnly && salesTeam && teamOwners && availableOwners.length === 0 && (
                <div className="product-owner-setup-hint product-editor-wide">
                  <span>「{skuTeamNames[salesTeam]}」尚未配置运营账号，暂无法选择个人运营。</span>
                  <PageLink
                    className="product-owner-setup-link"
                    href="/settings?tab=product-owners"
                    onClick={onClose}
                  >
                    前往设置配置账号 →
                  </PageLink>
                </div>
              )}
              <label>
                归属 SKU 前缀{' '}
                <input
                  value={salesPrefix ?? code}
                  required={!!salesTeam && (!!selectedTeam || salesOnly)}
                  maxLength={120}
                  readOnly={!salesOnly || !!initialSales}
                  onChange={(event) => setSalesPrefix(event.target.value)}
                />
              </label>
            </div>
          </fieldset>
          {!salesOnly && (
            <>
              {cGroup && (
                <fieldset className="product-editor-fulfillment">
                  <legend>C 组分拣</legend>
                  <div className="product-gap-tags">
                    {!rule.excluded && !rule.craft && <span className="product-gap-tag">待补工艺</span>}
                    <span className="muted">生产工厂可先保存，工艺补齐后用于分拣。</span>
                  </div>
                  <label className="product-rule-check">
                    <input
                      type="checkbox"
                      checked={!!rule.excluded}
                      onChange={(event) => changeRule({ excluded: event.target.checked })}
                    />{' '}
                    排除本商品
                  </label>
                  <div className="product-editor-grid">
                    <label>
                      工艺{' '}
                      <select
                        value={rule.craft ?? ''}
                        disabled={rule.excluded}
                        required={!!currentRule?.craft && !rule.excluded}
                        onChange={(event) => {
                          const craft = (event.target.value || null) as FulfillmentRule['craft']
                          changeRule({ craft, pod: craft === 'UV' || (craft === '帆布画' && rule.pod) })
                        }}
                      >
                        <option value="">选择工艺</option>
                        {crafts.map((craft) => (
                          <option key={craft}>{craft}</option>
                        ))}
                      </select>
                    </label>
                    {selectedFactory === '高璐工厂' && rule.craft && !rule.excluded && (
                      <label>
                        每售一件采购件数{' '}
                        <input
                          type="number"
                          min="1"
                          step="1"
                          required
                          value={rule.piecesPerSale ?? 1}
                          onChange={(event) =>
                            changeRule({ piecesPerSale: event.target.valueAsNumber || undefined })
                          }
                        />
                      </label>
                    )}
                    {rule.craft && (
                      <label className="product-rule-check">
                        <input
                          type="checkbox"
                          checked={
                            !rule.excluded &&
                            (rule.pod || (selectedFactory === '高璐工厂' && rule.craft === 'UV'))
                          }
                          disabled={
                            rule.excluded ||
                            (selectedFactory === '高璐工厂' && rule.craft === 'UV') ||
                            (rule.craft !== 'UV' && rule.craft !== '帆布画')
                          }
                          onChange={(event) => changeRule({ pod: event.target.checked })}
                        />{' '}
                        同时加入八点半
                      </label>
                    )}
                  </div>
                  <label>
                    试匹配 SKU{' '}
                    <input
                      value={testSku}
                      placeholder="输入一条完整 SKU"
                      onChange={(event) => setTestSku(event.target.value)}
                    />
                  </label>
                  {testSku.trim() && (
                    <output aria-live="polite">
                      {match === code
                        ? '这条规则会命中该 SKU。'
                        : match
                          ? `该 SKU 会命中 ${match}。`
                          : '没有规则命中该 SKU。'}
                    </output>
                  )}
                </fieldset>
              )}
              {cGroup && !rule.excluded && rule.craft === '水晶标' && (
                <ProductPrintDimensions value={crystalDimensions} onChange={setCrystalDimensions} />
              )}
              {cGroup && !rule.excluded && rule.craft === '烫画' && (
                <ProductPrintDimensions heat value={heatDimensions} onChange={setHeatDimensions} />
              )}
              <fieldset className="product-editor-dimensions">
                <legend>尺寸与重量</legend>
                {productMeasurements.map(({ index, label }) => (
                  <div key={index}>{field(index, `${label}（mm）`, { numeric: true })}</div>
                ))}
                <div>{field(productWeightColumn, '重量（g）', { numeric: true })}</div>
              </fieldset>
              <div className="product-editor-grid">{field(5, '规格描述', { wide: true })}</div>
              <div className="product-editor-grid">
                {field(8, '包装方式')}
                {field(9, '配件')}
                {field(10, '备注', { wide: true })}
              </div>
            </>
          )}
        </div>
        <div className="panel-end product-editor-actions">
          {!isNew && !pending && !salesOnly && (
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={() => {
                if (!window.confirm(`移除 ${code} 的产品资料？`)) return
                setSaving(true)
                void onRemove()
                  .catch((failure) =>
                    setError(failure instanceof Error ? failure : new Error('移除失败，请重试。')),
                  )
                  .finally(() => setSaving(false))
              }}
            >
              移除此条资料
            </button>
          )}
          <div className="actions">
            <button type="button" className="secondary" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? '保存中…' : '保存产品资料'}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
