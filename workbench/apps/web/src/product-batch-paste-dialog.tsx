import { ClipboardPaste, FileSpreadsheet } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { AttributeRow } from '../../../packages/order-sorting/rules'
import { Button, Checkbox, DialogModal, StatusBadge } from './components/ui'
import { buildProductPastePlan, PASTE_TEMPLATE_SAMPLE, type PastePlanItem } from './product-data-paste'
import { ErrorBox } from './ui'

const statusBadgeMap: Record<
  PastePlanItem['status'],
  { label: string; tone: 'info' | 'success' | 'neutral' | 'danger' }
> = {
  update: { label: '更新', tone: 'info' },
  create: { label: '新增', tone: 'success' },
  unchanged: { label: '无变化', tone: 'neutral' },
  error: { label: '待修正', tone: 'danger' },
}

export function ProductBatchPasteDialog({
  rows,
  onApply,
  onClose,
}: {
  rows: readonly AttributeRow[]
  onApply: (items: { index: number | null; row: AttributeRow }[]) => Promise<void>
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const plan = useMemo(() => buildProductPastePlan(text, rows), [text, rows])
  const actionable = useMemo(
    () =>
      plan.items.filter(
        (item): item is PastePlanItem & { nextRow: AttributeRow } =>
          (item.status === 'update' || item.status === 'create') && item.nextRow !== null,
      ),
    [plan.items],
  )
  const visibleItems = errorsOnly ? plan.items.filter((item) => item.status === 'error') : plan.items

  const canCommit = actionable.length > 0 && plan.counts.error === 0 && !saving

  async function commit() {
    if (!canCommit) return
    setSaving(true)
    setError(null)
    try {
      await onApply(actionable.map((item) => ({ index: item.rowIndex, row: item.nextRow })))
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('批量保存失败，请重试。'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogModal
      title="Excel 批量粘贴与预览校验"
      subtitle="从 Excel 或飞书表格复制多行粘贴到下方，留空单元格保留原值，系统将逐行预览字段变更并原子写入。"
      onClose={() => {
        if (!saving) onClose()
      }}
      footer={
        <>
          <span className="muted">
            {plan.items.length > 0
              ? `本次将更新 ${plan.counts.update} 条、新增 ${plan.counts.create} 条（跳过 ${plan.counts.unchanged} 条无变化）`
              : '粘贴后自动生成变更预览'}
          </span>
          <div className="actions">
            <Button disabled={saving} onClick={onClose}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!canCommit}
              onClick={() => void commit()}
            >
              {saving ? '正在原子保存…' : `确认写入 ${actionable.length} 条`}
            </Button>
          </div>
        </>
      }
    >
      <div className="stack">
        <ErrorBox error={error} />
        <div className="spread wrap">
          <span className="muted">
            支持带中文表头（产品代码、名称、归属运营、生产工厂、材质、重量、长、宽、高、厚度、含贴标单价、备注等），最多单次
            500 行。
          </span>
          <Button
            size="sm"
            variant="subtle"
            disabled={saving}
            onClick={() => setText(PASTE_TEMPLATE_SAMPLE)}
          >
            <FileSpreadsheet size={13} aria-hidden="true" />
            填入示例格式
          </Button>
        </div>

        <label className="stack" style={{ gap: 6 }}>
          <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ClipboardPaste size={13} aria-hidden="true" />
            粘贴区域（制表符 TSV 或逗号 CSV）
          </span>
          <textarea
            aria-label="粘贴产品资料表格数据"
            rows={6}
            placeholder="直接从 Excel 复制多行多列并粘贴到这里…"
            value={text}
            disabled={saving}
            onChange={(event) => {
              setText(event.target.value)
              setError(null)
            }}
          />
        </label>

        {plan.items.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="spread wrap">
              <div className="actions wrap" aria-live="polite">
                <StatusBadge tone="info" dot>
                  更新 {plan.counts.update}
                </StatusBadge>
                <StatusBadge tone="success" dot>
                  新增 {plan.counts.create}
                </StatusBadge>
                <StatusBadge tone="neutral">无变化 {plan.counts.unchanged}</StatusBadge>
                {plan.counts.error > 0 && (
                  <StatusBadge tone="danger" dot>
                    待修正 {plan.counts.error}
                  </StatusBadge>
                )}
              </div>
              {plan.counts.error > 0 && (
                <Checkbox checked={errorsOnly} label="只看待修正行" onChange={setErrorsOnly} />
              )}
            </div>

            <div className="erp-table-scroll" style={{ maxHeight: 300 }}>
              <table className="erp-table erp-table--compact" aria-label="批量粘贴预览表">
                <thead>
                  <tr>
                    <th>行号</th>
                    <th>产品代码</th>
                    <th>状态</th>
                    <th>字段变更明细 / 校验说明</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map((item) => {
                    const meta = statusBadgeMap[item.status]
                    return (
                      <tr key={`${item.lineNumber}-${item.code}`}>
                        <td className="is-numeric">{item.lineNumber}</td>
                        <td style={{ fontWeight: 600 }}>{item.code}</td>
                        <td>
                          <StatusBadge tone={meta.tone} dot>
                            {meta.label}
                          </StatusBadge>
                        </td>
                        <td style={{ whiteSpace: 'normal', minWidth: 280 }}>
                          {item.message ? (
                            <span style={{ color: 'var(--erp-danger-ink)' }}>{item.message}</span>
                          ) : item.changes.length > 0 ? (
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
                            </div>
                          ) : (
                            <span className="muted">与当前档案一致</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </DialogModal>
  )
}
