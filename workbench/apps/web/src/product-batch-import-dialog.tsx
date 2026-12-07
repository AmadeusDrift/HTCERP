import { useQueryClient } from '@tanstack/react-query'
import { Download, FileSpreadsheet, Upload } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import type { AttributeRow } from '../../../packages/order-sorting/rules'
import {
  type BatchFulfillmentRuleUpdate,
  type BatchSkuIdentityUpdate,
  type BatchTeamPrefixUpdate,
  buildProductBatchImportPlan,
  countProductBatchTemplateRows,
  createProductBatchTemplate,
  type ProductBatchImportItem,
  type ProductBatchImportPlan,
  type ProductBatchTemplateMode,
  parseProductBatchFile,
} from '../../../packages/product-data/batch-workbook'
import type { PendingSalesProduct } from '../../../packages/product-data/sales-gaps'
import type { ProductSkuIdentity } from '../../../packages/product-data/sales-identities'
import type { ProductTeamOwners, SkuTeamPrefix } from '../../../packages/product-data/team-prefixes'
import { Button, Checkbox, DialogModal, StatusBadge } from './components/ui'
import { FileDropZone } from './file-drop-zone'
import { fulfillmentRulePath } from './fulfillment-pack'
import { download } from './order-sorting-files'
import { invalidatePackClassification } from './order-sorting-queries'
import { salesPrefixesPath } from './product-sales-prefixes'
import { ErrorBox, request, useData } from './ui'

const skuIdentitiesPath = '/order-sorting/product-data/sku-identities'
const skuIdentitiesBatchPath = '/order-sorting/product-data/sku-identities/batch'
const teamPrefixesBatchPath = '/order-sorting/product-data/team-prefixes/batch'
const fulfillmentRulesBatchPath = '/order-sorting/fulfillment-rules/batch'
const pageSize = 30
const maxFileBytes = 8_000_000

const statusMetaMap: Record<
  ProductBatchImportItem['status'],
  { label: string; tone: 'info' | 'success' | 'neutral' | 'danger' }
> = {
  update: { label: '更新', tone: 'info' },
  create: { label: '新增', tone: 'success' },
  unchanged: { label: '无变化', tone: 'neutral' },
  error: { label: '待修正', tone: 'danger' },
}

export function ProductBatchImportDialog({
  rows,
  pendingSales = [],
  fulfillmentRules = [],
  salesPrefixes = [],
  teamOwners,
  onApplyAttributes,
  onCompleted,
  onClose,
}: {
  rows: readonly AttributeRow[]
  pendingSales?: readonly PendingSalesProduct[]
  fulfillmentRules?: readonly FulfillmentRule[]
  salesPrefixes?: readonly SkuTeamPrefix[]
  teamOwners?: ProductTeamOwners
  onApplyAttributes: (
    items: { index: number | null; row: AttributeRow }[],
    summaryPrefix: string,
  ) => Promise<{ updatedCount: number; insertedCount: number } | void>
  onCompleted?: (summary: string) => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const identitiesQuery = useData<ProductSkuIdentity[]>(skuIdentitiesPath)
  const identities = identitiesQuery.data ?? []

  const [file, setFile] = useState<File | null>(null)
  const [grid, setGrid] = useState<string[][] | null>(null)
  const [parsing, setParsing] = useState(false)
  const [exporting, setExporting] = useState<ProductBatchTemplateMode | null>(null)
  const [saving, setSaving] = useState(false)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [page, setPage] = useState(0)
  const [error, setError] = useState<Error | null>(null)

  const templateStats = useMemo(
    () => countProductBatchTemplateRows(rows, pendingSales, fulfillmentRules, salesPrefixes),
    [rows, pendingSales, fulfillmentRules, salesPrefixes],
  )

  const plan: ProductBatchImportPlan | null = useMemo(
    () =>
      grid ? buildProductBatchImportPlan(grid, rows, identities, fulfillmentRules, salesPrefixes) : null,
    [grid, rows, identities, fulfillmentRules, salesPrefixes],
  )

  const attributeActionable = useMemo(
    () =>
      (plan?.items ?? []).filter(
        (item): item is ProductBatchImportItem & { nextRow: AttributeRow } =>
          item.attributeChanged && item.nextRow !== null && item.status !== 'error',
      ),
    [plan],
  )

  const skuIdentityUpdates = useMemo<BatchSkuIdentityUpdate[]>(
    () =>
      (plan?.items ?? [])
        .filter((item) => item.status !== 'error' && item.skuIdentityUpdate !== null)
        .map((item) => item.skuIdentityUpdate as BatchSkuIdentityUpdate),
    [plan],
  )

  const teamPrefixUpdates = useMemo<BatchTeamPrefixUpdate[]>(
    () =>
      (plan?.items ?? [])
        .filter((item) => item.status !== 'error' && item.teamPrefixUpdate !== null)
        .map((item) => item.teamPrefixUpdate as BatchTeamPrefixUpdate),
    [plan],
  )

  const fulfillmentRuleUpdates = useMemo<BatchFulfillmentRuleUpdate[]>(
    () =>
      (plan?.items ?? [])
        .filter((item) => item.status !== 'error' && item.fulfillmentRuleUpdate !== null)
        .map((item) => item.fulfillmentRuleUpdate as BatchFulfillmentRuleUpdate),
    [plan],
  )

  const visibleItems = useMemo(() => {
    const items = plan?.items ?? []
    return errorsOnly ? items.filter((item) => item.status === 'error') : items
  }, [plan, errorsOnly])

  const totalPages = Math.max(1, Math.ceil(visibleItems.length / pageSize))
  const currentPage = Math.min(page, totalPages - 1)
  const pageItems = visibleItems.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const actionableCount = (plan?.counts.update ?? 0) + (plan?.counts.create ?? 0)
  const busy = parsing || saving || exporting !== null
  const canCommit =
    !busy &&
    !identitiesQuery.isLoading &&
    plan !== null &&
    plan.counts.error === 0 &&
    (attributeActionable.length > 0 ||
      skuIdentityUpdates.length > 0 ||
      teamPrefixUpdates.length > 0 ||
      fulfillmentRuleUpdates.length > 0)

  async function handleExport(mode: ProductBatchTemplateMode) {
    setExporting(mode)
    setError(null)
    try {
      const bytes = await createProductBatchTemplate({
        mode,
        rows,
        identities,
        pendingSales: mode === 'blank' ? [] : pendingSales,
        fulfillmentRules,
        salesPrefixes,
        teamOwners,
      })
      const stamp = new Date().toISOString().slice(0, 10)
      const filename =
        mode === 'incomplete'
          ? `产品资料补全模板_缺资料_${stamp}.xlsx`
          : mode === 'all'
            ? `产品资料补全模板_全部_${stamp}.xlsx`
            : `产品资料导入空白模板_${stamp}.xlsx`
      download(bytes, filename)
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('导出补全模板失败，请重试。'))
    } finally {
      setExporting(null)
    }
  }

  async function handleSelectFile(nextFile: File | null) {
    setFile(nextFile)
    setGrid(null)
    setError(null)
    setPage(0)
    setErrorsOnly(false)
    if (!nextFile) return
    if (!/\.(xlsx|csv)$/i.test(nextFile.name)) {
      setError(new Error('仅支持上传 .xlsx 或 .csv 格式的表格文件。'))
      return
    }
    if (nextFile.size > maxFileBytes) {
      setError(new Error('文件不能超过 8 MB，请拆分后导入。'))
      return
    }
    setParsing(true)
    try {
      const { grid: parsedGrid } = await parseProductBatchFile(
        nextFile.name,
        new Uint8Array(await nextFile.arrayBuffer()),
      )
      if (parsedGrid.length <= 1) {
        throw new Error('表格里没有可导入的数据行（至少需要表头 + 1 行数据）。')
      }
      const nextPlan = buildProductBatchImportPlan(
        parsedGrid,
        rows,
        identities,
        fulfillmentRules,
        salesPrefixes,
      )
      setGrid(parsedGrid)
      setErrorsOnly(nextPlan.counts.error > 0)
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('读取表格失败，请确认文件未损坏。'))
    } finally {
      setParsing(false)
    }
  }

  async function handleCommit() {
    if (!canCommit || !plan) return
    setSaving(true)
    setError(null)
    try {
      const parts: string[] = []
      if (attributeActionable.length > 0) {
        const saved = await onApplyAttributes(
          attributeActionable.map((item) => ({ index: item.rowIndex, row: item.nextRow })),
          '表格批量导入完成',
        )
        if (saved) {
          parts.push(`更新 ${saved.updatedCount} 条、新增 ${saved.insertedCount} 条产品资料`)
        } else {
          parts.push(`保存 ${attributeActionable.length} 条产品资料`)
        }
      }

      if (teamPrefixUpdates.length > 0) {
        const res = await request<{ savedCount: number; prefixes: SkuTeamPrefix[] }>(
          teamPrefixesBatchPath,
          { items: teamPrefixUpdates },
        )
        queryClient.setQueryData<SkuTeamPrefix[]>([salesPrefixesPath], res.prefixes)
        void queryClient.invalidateQueries({
          queryKey: ['/order-sorting/product-data/sales-attributions'],
        })
        if (res.savedCount > 0) parts.push(`更新 ${res.savedCount} 条运营组`)
      }

      if (fulfillmentRuleUpdates.length > 0) {
        const res = await request<{ savedCount: number; rules: FulfillmentRule[] }>(
          fulfillmentRulesBatchPath,
          { items: fulfillmentRuleUpdates },
        )
        queryClient.setQueryData<FulfillmentRule[]>([fulfillmentRulePath], res.rules)
        void invalidatePackClassification(queryClient)
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) => String(queryKey[0]).startsWith(`${fulfillmentRulePath}/pending/`),
        })
        if (res.savedCount > 0) parts.push(`更新 ${res.savedCount} 条分拣规则`)
      }

      if (skuIdentityUpdates.length > 0) {
        const res = await request<{
          createdCount: number
          updatedCount: number
          unchangedCount: number
          items: ProductSkuIdentity[]
        }>(skuIdentitiesBatchPath, {
          items: skuIdentityUpdates.map((entry) => ({
            code: entry.code,
            name: entry.name,
            skus: entry.mergedSkus,
            prefixes: entry.mergedPrefixes,
          })),
        })
        queryClient.setQueryData<ProductSkuIdentity[]>([skuIdentitiesPath], res.items)
        void queryClient.invalidateQueries({ queryKey: ['/order-sorting/product-data/pending-sales'] })
        const changedGroups = res.createdCount + res.updatedCount
        if (changedGroups > 0) parts.push(`同步 ${changedGroups} 组多 SKU 关联`)
      }

      const finalSummary = parts.length ? `批量导入完成：${parts.join('，')}。` : '批量导入完成。'
      onCompleted?.(finalSummary)
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('批量导入失败，请刷新后重试。'))
    } finally {
      setSaving(false)
    }
  }

  const incompleteTotal = templateStats.incompleteRows + templateStats.pendingSalesRows

  return (
    <DialogModal
      title="批量导入产品资料（Excel / CSV）"
      subtitle="导出的 Excel 模板已为运营组、归属运营、生产工厂、工艺及八点半/排除分拣内置下拉选项；留空单元格保留原值。"
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <span className="muted">
            {plan
              ? `共识别 ${plan.items.length} 行：更新 ${plan.counts.update}、新增 ${plan.counts.create}${plan.counts.ruleUpdates ? `、分拣规则 ${plan.counts.ruleUpdates}` : ''}${plan.counts.skuLinkUpdates ? `、多 SKU ${plan.counts.skuLinkUpdates}` : ''}（跳过 ${plan.counts.unchanged} 条无变化）`
              : '上传填写好的 .xlsx 或 .csv 文件后自动生成变更预览'}
          </span>
          <div className="actions">
            <Button disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!canCommit}
              onClick={() => void handleCommit()}
            >
              {saving ? '正在导入…' : `确认导入 ${actionableCount} 条`}
            </Button>
          </div>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <ErrorBox error={error || identitiesQuery.error} />

        <section
          className="stack"
          aria-label="导出补全模板"
          style={{
            gap: 8,
            padding: 12,
            borderRadius: 8,
            background: 'var(--erp-surface-subtle)',
            border: '1px solid var(--erp-border)',
          }}
        >
          <div className="spread wrap" style={{ gap: 8 }}>
            <strong style={{ fontSize: 13 }}>第一步：导出带下拉选项的补全模板</strong>
            <span className="muted" style={{ fontSize: 12 }}>
              缺项标黄；运营组/运营/工厂/工艺/八点半/排除分拣均支持直接下拉选择
            </span>
          </div>
          <div className="actions wrap" style={{ gap: 8 }}>
            <Button
              size="sm"
              variant="primary"
              loading={exporting === 'incomplete'}
              disabled={busy || identitiesQuery.isLoading}
              onClick={() => void handleExport('incomplete')}
            >
              <Download size={13} aria-hidden="true" />
              导出缺资料模板（{incompleteTotal} 条
              {templateStats.pendingSalesRows > 0
                ? `，含待补销量 ${templateStats.pendingSalesRows} 条`
                : ''}
              ）
            </Button>
            <Button
              size="sm"
              loading={exporting === 'all'}
              disabled={busy || identitiesQuery.isLoading}
              onClick={() => void handleExport('all')}
            >
              <FileSpreadsheet size={13} aria-hidden="true" />
              导出全部产品（{templateStats.allRows} 条）
            </Button>
            <Button
              size="sm"
              variant="subtle"
              loading={exporting === 'blank'}
              disabled={busy}
              onClick={() => void handleExport('blank')}
            >
              下载空白模板
            </Button>
          </div>
        </section>

        <section className="stack" aria-label="上传表格文件" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Upload size={13} aria-hidden="true" />
            第二步：上传填好的 Excel（.xlsx）或 CSV（.csv）
          </strong>
          <FileDropZone
            label="产品资料补全表格"
            ariaLabel="上传产品资料补全表格"
            hint="支持 .xlsx / .csv，单次最多 2,000 行、不超过 8 MB。留空保留原值，多 SKU 自动增量合并。"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            file={file}
            disabled={busy}
            resetOnChange
            onSelect={(nextFile) => void handleSelectFile(nextFile)}
          />
        </section>

        {parsing && (
          <p className="muted" role="status">
            正在解析表格并校验字段、选项与 SKU 关联冲突…
          </p>
        )}

        {plan && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="spread wrap" style={{ gap: 8 }}>
              <div className="actions wrap" aria-live="polite" style={{ gap: 6 }}>
                <StatusBadge tone="info" dot>
                  更新 {plan.counts.update}
                </StatusBadge>
                <StatusBadge tone="success" dot>
                  新增 {plan.counts.create}
                </StatusBadge>
                {plan.counts.teamUpdates > 0 && (
                  <StatusBadge tone="info" dot>
                    运营组 {plan.counts.teamUpdates}
                  </StatusBadge>
                )}
                {plan.counts.ruleUpdates > 0 && (
                  <StatusBadge tone="info" dot>
                    分拣规则 {plan.counts.ruleUpdates}
                  </StatusBadge>
                )}
                {plan.counts.skuLinkUpdates > 0 && (
                  <StatusBadge tone="info" dot>
                    多 SKU 关联 {plan.counts.skuLinkUpdates}
                  </StatusBadge>
                )}
                <StatusBadge tone="neutral">无变化 {plan.counts.unchanged}</StatusBadge>
                {plan.counts.error > 0 && (
                  <StatusBadge tone="danger" dot>
                    待修正 {plan.counts.error}
                  </StatusBadge>
                )}
              </div>
              {plan.counts.error > 0 && (
                <Checkbox
                  checked={errorsOnly}
                  label="只看待修正行"
                  onChange={(checked) => {
                    setErrorsOnly(checked)
                    setPage(0)
                  }}
                />
              )}
            </div>

            <div className="erp-table-scroll" style={{ maxHeight: 300 }}>
              <table className="erp-table erp-table--compact" aria-label="批量导入预览表">
                <thead>
                  <tr>
                    <th>行号</th>
                    <th>产品代码</th>
                    <th>状态</th>
                    <th>变更明细 / 多 SKU 关联 / 校验说明</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((item) => {
                    const meta = statusMetaMap[item.status]
                    return (
                      <tr key={`${item.lineNumber}-${item.code}`}>
                        <td className="is-numeric">{item.lineNumber}</td>
                        <td style={{ fontWeight: 600 }}>{item.code}</td>
                        <td>
                          <StatusBadge tone={meta.tone} dot>
                            {meta.label}
                          </StatusBadge>
                        </td>
                        <td style={{ whiteSpace: 'normal', minWidth: 300 }}>
                          {item.message ? (
                            <span style={{ color: 'var(--erp-danger-ink)' }}>{item.message}</span>
                          ) : (
                            <div className="actions wrap" style={{ gap: 6 }}>
                              {item.changes.map((c) => (
                                <span
                                  key={c.field}
                                  style={{
                                    fontSize: 11.5,
                                    padding: '1px 6px',
                                    borderRadius: 4,
                                    background: 'var(--erp-surface-subtle)',
                                    border: '1px solid var(--erp-border)',
                                  }}
                                >
                                  {c.label}：{c.before} → <strong>{c.after}</strong>
                                </span>
                              ))}
                              {item.skuIdentityUpdate && (
                                <span
                                  style={{
                                    fontSize: 11.5,
                                    padding: '1px 6px',
                                    borderRadius: 4,
                                    background: 'var(--erp-info-surface, #eff6ff)',
                                    border: '1px solid var(--erp-border)',
                                  }}
                                >
                                  同品关联：
                                  {[
                                    item.skuIdentityUpdate.addedSkus.length
                                      ? `+${item.skuIdentityUpdate.addedSkus.length} 完整SKU`
                                      : null,
                                    item.skuIdentityUpdate.addedPrefixes.length
                                      ? `+${item.skuIdentityUpdate.addedPrefixes.length} 前缀`
                                      : null,
                                    !item.skuIdentityUpdate.addedSkus.length &&
                                    !item.skuIdentityUpdate.addedPrefixes.length
                                      ? `更新名称为「${item.skuIdentityUpdate.name}」`
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join('、')}
                                </span>
                              )}
                              {!item.changes.length && !item.skuIdentityUpdate && (
                                <span className="muted">与当前档案一致</span>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="spread" style={{ fontSize: 12 }}>
                <span className="muted">
                  第 {currentPage + 1} / {totalPages} 页（共 {visibleItems.length} 行）
                </span>
                <div className="actions" style={{ gap: 6 }}>
                  <Button
                    size="sm"
                    disabled={currentPage === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    上一页
                  </Button>
                  <Button
                    size="sm"
                    disabled={currentPage >= totalPages - 1}
                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </DialogModal>
  )
}
