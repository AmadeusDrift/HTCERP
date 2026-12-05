import { useState } from 'react'
import type { MonthlyCostSheetRow } from '../../../packages/product-data/monthly-cost-workbook'
import { download } from './order-sorting-files'
import { Dialog, ErrorBox, Field, request } from './ui'

const path = '/order-sorting/product-data/monthly-costs'
const pageSize = 25
const statusLabel = { create: '新增', update: '更新', unchanged: '无变化', error: '待修正' } as const
type ReviewRow = Omit<MonthlyCostSheetRow, 'productCode' | 'currency'> & {
  productCode?: string | null
  currency?: string | null
  status: keyof typeof statusLabel
  revision: number | null
  message?: string
  previous?: { purchasePrice: number | null; unitFreight: number | null; currency: string | null }
}
type SheetIssue = { row: number; message: string }
type Preview = { entries: MonthlyCostSheetRow[]; rows: ReviewRow[]; issues: SheetIssue[] }
export type MonthlyCostImportResult = { inserted: number; updated: number; unchanged: number }

export async function downloadMonthlyCostTemplate(store: string, month: string) {
  const { createMonthlyCostTemplate } = await import(
    '../../../packages/product-data/monthly-cost-workbook'
  )
  download(await createMonthlyCostTemplate(store, month), '月度成本导入模板.xlsx')
}

const number = (value: number | null | undefined) => value ?? '—'
function amountChange(previous: number | null | undefined, next: number | null) {
  return previous !== undefined && previous !== next
    ? `${number(previous)} → ${number(next)}`
    : number(next)
}

export function ProductMonthlyCostImport({
  onSaved,
  onClose,
}: {
  onSaved: (result: MonthlyCostImportResult) => void
  onClose: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [page, setPage] = useState(0)
  const totals = { create: 0, update: 0, unchanged: 0, error: preview?.issues.length ?? 0 }
  for (const row of preview?.rows ?? []) totals[row.status]++
  const canSave =
    !!preview?.entries.length && preview.rows.length === preview.entries.length && totals.error === 0
  const entries = (preview?.rows ?? []).filter((row) => !errorsOnly || row.status === 'error')
  const issues = preview?.issues ?? []
  const issueCounts = new Map<string, number>()
  const display = [
    ...entries.map((row) => ({ key: `row-${row.row}`, line: row.row, row })),
    ...issues.map((issue) => {
      const base = `${issue.row}-${issue.message}`
      const n = (issueCounts.get(base) ?? 0) + 1
      issueCounts.set(base, n)
      return { key: `issue-${base}-${n}`, line: issue.row, issue }
    }),
  ].sort((first, second) => first.line - second.line)
  const pages = Math.max(1, Math.ceil(display.length / pageSize))

  async function inspect() {
    if (!file) return
    setBusy('preview')
    setPreview(null)
    setError(null)
    setPage(0)
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > 6_000_000) {
        throw new Error('请选择不超过 6 MB 的 .xlsx 成本工作簿。')
      }
      const { parseMonthlyCostWorkbook } = await import(
        '../../../packages/product-data/monthly-cost-workbook'
      )
      const { rows: entries, issues } = await parseMonthlyCostWorkbook(
        new Uint8Array(await file.arrayBuffer()),
      )
      if (!entries.length && !issues.length) throw new Error('工作簿里还没有可以导入的成本。')
      const result = entries.length
        ? await request<{ rows: ReviewRow[] }>(path + '/import-preview', {
            fileName: file.name,
            rows: entries,
          })
        : { rows: [] }
      setErrorsOnly(issues.length > 0 || result.rows.some((row) => row.status === 'error'))
      setPreview({ entries, rows: result.rows, issues })
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('读取成本工作簿失败。'))
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    if (!file || !preview || !canSave) return
    setBusy('save')
    setError(null)
    try {
      const reviewed = new Map(preview.rows.map((row) => [row.row, row]))
      const result = await request<MonthlyCostImportResult>(path + '/import', {
        fileName: file.name,
        rows: preview.entries.map((row) => ({
          ...row,
          revision: reviewed.get(row.row)?.revision ?? null,
          expectedProductCode: reviewed.get(row.row)?.productCode ?? undefined,
        })),
      })
      onSaved(result)
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error('导入失败，请重新预览。'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog
      title="批量导入月度成本"
      className="product-monthly-cost-import"
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <div className="panel-body product-monthly-cost-form">
        <Field
          label="成本工作簿"
          hint="使用下载的 .xlsx 模板，每行一个店铺、SKU 和月份，单次最多 5,000 行。"
        >
          <input
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={!!busy}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null)
              event.currentTarget.value = ''
              setPreview(null)
              setError(null)
            }}
          />
        </Field>
        {file && <p className="product-cost-file-name">{file.name}</p>}
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={!file || !!busy}
            onClick={() => void inspect()}
          >
            {busy === 'preview' ? '正在核对…' : preview ? '重新预览' : '预览导入'}
          </button>
        </div>
        <ErrorBox error={error} />
        {preview && (
          <>
            <div className="product-list-toolbar" aria-live="polite">
              <span>
                新增 {totals.create} 条 · 更新 {totals.update} 条 · 无变化 {totals.unchanged} 条 · 待修正{' '}
                {totals.error} 条
              </span>
              {totals.error > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={errorsOnly}
                    onChange={(event) => {
                      setErrorsOnly(event.target.checked)
                      setPage(0)
                    }}
                  />{' '}
                  只看待修正
                </label>
              )}
            </div>
            {totals.error > 0 && <p className="muted">请按 Excel 行号修正后重新选择文件。</p>}
            {display.length > 0 && (
              <div className="table-wrap product-monthly-cost-review">
                <table aria-label="月度成本导入预览">
                  <thead>
                    <tr>
                      <th scope="col">Excel 行号</th>
                      <th scope="col">店铺</th>
                      <th scope="col">月份</th>
                      <th scope="col">SKU</th>
                      <th scope="col">产品代码</th>
                      <th scope="col">采购单价</th>
                      <th scope="col">单件运费</th>
                      <th scope="col">币种</th>
                      <th scope="col">核对结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {display.slice(page * pageSize, (page + 1) * pageSize).map((entry) =>
                      'issue' in entry ? (
                        <tr key={entry.key}>
                          <td>{entry.line}</td>
                          <td colSpan={8}>待修正 · {entry.issue.message}</td>
                        </tr>
                      ) : (
                        <tr key={entry.key}>
                          <td>{entry.line}</td>
                          <td>{entry.row.store}</td>
                          <td>{entry.row.month}</td>
                          <td>{entry.row.sku}</td>
                          <td>{entry.row.productCode || '—'}</td>
                          <td>
                            {amountChange(entry.row.previous?.purchasePrice, entry.row.purchasePrice)}
                          </td>
                          <td>{amountChange(entry.row.previous?.unitFreight, entry.row.unitFreight)}</td>
                          <td>{entry.row.currency || '—'}</td>
                          <td>
                            {statusLabel[entry.row.status]}
                            {entry.row.message && ' · ' + entry.row.message}
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            )}
            {pages > 1 && (
              <div className="actions product-monthly-cost-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  上一页
                </button>
                <span>
                  {page + 1} / {pages}
                </span>
                <button
                  type="button"
                  className="secondary"
                  disabled={page + 1 >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  下一页
                </button>
              </div>
            )}
          </>
        )}
        <div className="actions product-monthly-cost-actions">
          <button type="button" className="secondary" disabled={!!busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canSave || !!busy}
            onClick={() => void save()}
          >
            {busy === 'save' ? '正在导入…' : '确认导入'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
