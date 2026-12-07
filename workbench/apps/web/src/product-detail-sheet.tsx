import { Boxes, Edit3, Factory, Layers, Package, ReceiptText, Ruler } from 'lucide-react'
import { useState } from 'react'
import type { FulfillmentRule } from '../../../packages/order-sorting/fulfillment-rules'
import type { AttributeRow } from '../../../packages/order-sorting/rules'
import type { ProductFactory } from '../../../packages/product-data/factory'
import { productWeightColumn } from '../../../packages/product-data/measurements'
import type { ProductSkuIdentity } from '../../../packages/product-data/sales-identities'
import { type ProductTeam, skuTeamNames } from '../../../packages/product-data/team-prefixes'
import { Button, Sheet, StatusBadge, Tabs, Tooltip } from './components/ui'
import type { ProductMonthlyCost } from './product-monthly-cost'
import { useData } from './ui'

type DetailTab = 'overview' | 'cost' | 'links'

export function ProductDetailSheet({
  open,
  row,
  code,
  team,
  operator,
  factory,
  rule,
  admin,
  edit,
  costStore,
  costMonth,
  costRows,
  onEdit,
  onEditCost,
  onClose,
}: {
  open: boolean
  row: AttributeRow | null
  code: string
  team?: ProductTeam
  operator?: string
  factory?: ProductFactory | null
  rule?: FulfillmentRule
  admin: boolean
  edit: boolean
  costStore: string
  costMonth: string
  costRows: readonly ProductMonthlyCost[]
  onEdit: () => void
  onEditCost: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<DetailTab>('overview')
  const identities = useData<ProductSkuIdentity[]>(
    '/order-sorting/product-data/sku-identities',
    open && edit && tab === 'links',
  )

  if (!open || !row) return null

  const name = String(row[4] ?? '').trim()
  const sampleSku = String(row[3] ?? '').trim()
  const groupKey = String(row[0] ?? '').trim()
  const specDesc = String(row[5] ?? '').trim()
  const material = String(row[6] ?? '').trim()
  const labelPrice = row[7]
  const packaging = String(row[8] ?? '').trim()
  const accessories = String(row[9] ?? '').trim()
  const notes = String(row[10] ?? '').trim()
  const crystalSize = String(row[11] ?? '').trim()
  const heatArea = String(row[12] ?? '').trim()
  const thickness = row[13]
  const length = row[14]
  const width = row[15]
  const height = row[16]
  const weight = row[productWeightColumn]

  const matchedIdentities = (identities.data ?? []).filter(
    (id) =>
      id.code.toUpperCase() === code.toUpperCase() ||
      id.prefixes.some((p) => code.toUpperCase().startsWith(p.toUpperCase())),
  )

  const completenessChecks = [
    { label: '名称', ok: Boolean(name) },
    { label: '归属运营', ok: Boolean(operator) },
    { label: '生产工厂', ok: Boolean(factory) },
    { label: '重量', ok: weight != null && weight !== '' },
    { label: '长宽高', ok: length != null || width != null || height != null },
  ]
  const completeCount = completenessChecks.filter((c) => c.ok).length

  const tabItems = [
    { id: 'overview' as const, label: '基础与工艺' },
    ...(admin ? [{ id: 'cost' as const, label: '月度成本', count: costRows.length }] : []),
    ...(edit ? [{ id: 'links' as const, label: '同品与扩展' }] : []),
  ]

  return (
    <Sheet
      open={open}
      title={name || code || '产品详情'}
      subtitle={
        <div className="actions wrap" style={{ marginTop: 4, gap: 6 }}>
          <code style={{ fontFamily: 'var(--erp-font-mono)', fontSize: 12 }}>{code || '—'}</code>
          <Tooltip content="结构化产品主数据稳定标识">
            <StatusBadge tone="neutral">prod:{code || '—'}</StatusBadge>
          </Tooltip>
          {team ? (
            <StatusBadge tone={team === 'jimei' ? 'teal' : team === 'c' ? 'info' : 'neutral'} dot>
              {skuTeamNames[team]}
            </StatusBadge>
          ) : null}
          {factory ? (
            <StatusBadge tone="neutral">{factory}</StatusBadge>
          ) : (
            <StatusBadge tone="warning" dot>
              未设工厂
            </StatusBadge>
          )}
        </div>
      }
      onClose={onClose}
      footer={
        <>
          <span className="muted">
            档案完整度：{completeCount}/{completenessChecks.length} 项
          </span>
          <div className="actions">
            {admin && code && (
              <Button size="sm" onClick={onEditCost}>
                <ReceiptText size={13} aria-hidden="true" />
                登记月度成本
              </Button>
            )}
            {edit && (
              <Button variant="primary" size="sm" onClick={onEdit}>
                <Edit3 size={13} aria-hidden="true" />
                编辑完整资料
              </Button>
            )}
          </div>
        </>
      }
    >
      <Tabs
        ariaLabel="产品详情分页"
        items={tabItems}
        value={tabItems.some((item) => item.id === tab) ? tab : 'overview'}
        onChange={setTab}
      />

      {tab === 'overview' && (
        <div className="stack" style={{ gap: 10 }}>
          <section className="product-sheet-completeness" aria-label="档案完整度检查">
            {completenessChecks.map((check) => (
              <StatusBadge key={check.label} tone={check.ok ? 'success' : 'warning'} dot>
                {check.label}
                {check.ok ? '已填' : '缺失'}
              </StatusBadge>
            ))}
          </section>
          <section className="product-sheet-card">
            <h3 className="product-sheet-heading">
              <Package size={14} aria-hidden="true" />
              主档核心信息
            </h3>
            <dl className="product-sheet-dl">
              <div>
                <dt>产品代码</dt>
                <dd>{code || '—'}</dd>
              </div>
              <div>
                <dt>SKU 示例</dt>
                <dd>{sampleSku || '—'}</dd>
              </div>
              <div>
                <dt>分组键</dt>
                <dd>{groupKey || '—'}</dd>
              </div>
              <div>
                <dt>归属运营</dt>
                <dd>{operator || <span className="muted">未分配</span>}</dd>
              </div>
              <div>
                <dt>材质</dt>
                <dd>{material || '—'}</dd>
              </div>
              <div>
                <dt>含贴标单价</dt>
                <dd style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {labelPrice != null && labelPrice !== '' ? String(labelPrice) : '—'}
                </dd>
              </div>
              <div>
                <dt>包装方式</dt>
                <dd>{packaging || '—'}</dd>
              </div>
              <div>
                <dt>配件</dt>
                <dd>{accessories || '—'}</dd>
              </div>
              <div className="product-sheet-span2">
                <dt>规格描述</dt>
                <dd>{specDesc || '—'}</dd>
              </div>
              <div className="product-sheet-span2">
                <dt>备注</dt>
                <dd>{notes || '—'}</dd>
              </div>
            </dl>
          </section>

          <section className="product-sheet-card">
            <h3 className="product-sheet-heading">
              <Ruler size={14} aria-hidden="true" />
              结构化尺寸与重量
            </h3>
            <dl className="product-sheet-dl product-sheet-metrics">
              <div>
                <dt>重量</dt>
                <dd>{weight != null && weight !== '' ? `${weight} g` : '—'}</dd>
              </div>
              <div>
                <dt>厚度</dt>
                <dd>{thickness != null && thickness !== '' ? `${thickness} mm` : '—'}</dd>
              </div>
              <div>
                <dt>长</dt>
                <dd>{length != null && length !== '' ? `${length} mm` : '—'}</dd>
              </div>
              <div>
                <dt>宽</dt>
                <dd>{width != null && width !== '' ? `${width} mm` : '—'}</dd>
              </div>
              <div>
                <dt>高</dt>
                <dd>{height != null && height !== '' ? `${height} mm` : '—'}</dd>
              </div>
            </dl>
          </section>

          <section className="product-sheet-card">
            <h3 className="product-sheet-heading">
              <Factory size={14} aria-hidden="true" />
              生产与 C 组分拣规则
            </h3>
            <dl className="product-sheet-dl">
              <div>
                <dt>生产工厂</dt>
                <dd>{factory || <StatusBadge tone="warning">未设置</StatusBadge>}</dd>
              </div>
              <div>
                <dt>分拣工艺</dt>
                <dd>
                  {!rule ? (
                    <span className="muted">无独立规则</span>
                  ) : rule.excluded ? (
                    <StatusBadge tone="neutral">已排除</StatusBadge>
                  ) : (
                    <span className="actions" style={{ gap: 6 }}>
                      <span>{rule.craft ?? '—'}</span>
                      {rule.pod && <StatusBadge tone="info">八点半</StatusBadge>}
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt>每售采购件数</dt>
                <dd>{!rule || rule.excluded ? '—' : `${rule.piecesPerSale ?? 1} 件`}</dd>
              </div>
              <div>
                <dt>印花尺寸参数</dt>
                <dd>{crystalSize || heatArea || '—'}</dd>
              </div>
            </dl>
          </section>
        </div>
      )}

      {tab === 'cost' && admin && (
        <div className="stack" style={{ gap: 12 }}>
          <div className="spread">
            <span className="muted">
              当前核算口径：{costStore} · {costMonth}
            </span>
            <Button size="sm" variant="subtle" onClick={onEditCost}>
              登记 / 更新子 SKU 成本
            </Button>
          </div>
          {costRows.length > 0 ? (
            <div className="erp-table-scroll" style={{ maxHeight: 340 }}>
              <table className="erp-table erp-table--compact" aria-label="子 SKU 月度成本明细">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th className="is-numeric">采购单价</th>
                    <th className="is-numeric">单件运费</th>
                    <th>币种</th>
                    <th>版本</th>
                  </tr>
                </thead>
                <tbody>
                  {costRows.map((item) => (
                    <tr key={item.sku}>
                      <td style={{ fontWeight: 600 }}>{item.sku}</td>
                      <td className="is-numeric">
                        {item.purchasePrice !== null ? item.purchasePrice.toFixed(2) : '未登记'}
                      </td>
                      <td className="is-numeric">
                        {item.unitFreight !== null ? item.unitFreight.toFixed(2) : '未登记'}
                      </td>
                      <td>{item.currency ?? '—'}</td>
                      <td className="is-numeric">v{item.revision ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="product-sheet-card">
              <p className="muted">
                当前店铺（{costStore}）在 {costMonth}{' '}
                尚未登记月度成本。未登记金额将严格按未知（NULL）处理，不会按 0 混入利润。
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'links' && edit && (
        <div className="stack" style={{ gap: 12 }}>
          <section className="product-sheet-card">
            <h3 className="product-sheet-heading">
              <Layers size={14} aria-hidden="true" />
              关联同品 SKU 归组
            </h3>
            {identities.isLoading ? (
              <p className="muted">正在读取同品 SKU 关系…</p>
            ) : matchedIdentities.length > 0 ? (
              <div className="stack" style={{ gap: 8 }}>
                {matchedIdentities.map((item) => (
                  <div key={item.code} className="product-sheet-link-item">
                    <strong>
                      {item.code} · {item.name}
                    </strong>
                    <div className="muted">
                      完整 SKU：{item.skus.length ? item.skus.join('、') : '无'}
                    </div>
                    <div className="muted">
                      前缀规则：{item.prefixes.length ? item.prefixes.join('、') : '无'}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">当前产品暂无额外登记的同品 SKU 归组，默认按产品代码前缀匹配。</p>
            )}
          </section>

          <section className="product-sheet-card">
            <h3 className="product-sheet-heading">
              <Boxes size={14} aria-hidden="true" />
              后续扩展边界（P2）
            </h3>
            <p className="muted">
              印花资产图库复用关联、工艺 BOM 物料消耗及自有仓库实物流水已预留至 P2
              迭代，当前不展示虚构数据。
            </p>
          </section>
        </div>
      )}
    </Sheet>
  )
}
