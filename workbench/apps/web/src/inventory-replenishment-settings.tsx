import { useState } from 'react'
import { Dialog, ErrorBox, Field, Form, Loading, Notice, Panel, useData, useWrite } from './ui'
import './inventory-replenishment-settings.css'

const api = '/inventory-sync/automatic'
type Band = { min: number; max: number | null; target: number }
type Rules = { days: number; bands: Band[]; revision: number }
type RuleRow = { id: string; min: string; max: string; target: string }
type Draft = { days: string; rows: RuleRow[]; revision: number }
type Blocked = { seller: string | null; rows: { sku: string; appliesToVariants: boolean }[] }
type Listed = {
  seller: string | null
  rows: { sku: string; name: string | null }[]
  next: string | null
}

function draftFrom(rules: Rules): Draft {
  return {
    days: String(rules.days),
    revision: rules.revision,
    rows: rules.bands.map((row, index) => ({
      id: String(index),
      min: String(row.min),
      max: row.max === null ? '' : String(row.max),
      target: String(row.target),
    })),
  }
}

function SalesRules() {
  const data = useData<Rules>(api + '/sales-rules')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saved, setSaved] = useState<Rules | null>(null)
  const save = useWrite<Rules>((rules) => {
    setSaved(rules)
    setDraft(null)
  })
  const rules = saved && saved.revision >= (data.data?.revision ?? 0) ? saved : data.data
  const form = draft ?? (rules && draftFrom(rules))
  function edit(next: Draft) {
    save.reset()
    setDraft(next)
  }
  return (
    <Panel title="补货规则">
      <div className="panel-body stack">
        <ErrorBox error={data.error} />
        {!form && !data.error && <Loading />}
        {form && (
          <Form
            className="stack"
            onSubmit={() =>
              save.mutate({
                path: api + '/sales-rules',
                body: {
                  revision: form.revision,
                  days: Number(form.days),
                  bands: form.rows.map((row) => ({
                    min: Number(row.min),
                    max: row.max === '' ? null : Number(row.max),
                    target: Number(row.target),
                  })),
                },
              })
            }
          >
            <div className="inventory-window">
              <Field label="统计周期（天）">
                <input
                  type="number"
                  required
                  min={1}
                  max={30}
                  step={1}
                  value={form.days}
                  disabled={save.isPending}
                  onChange={(event) => edit({ ...form, days: event.target.value })}
                />
              </Field>
            </div>
            <p className="muted">
              按统计周期内未取消订单的售出件数计算。区间包含两端，上限留空表示不限。
            </p>
            <div className="stack inventory-rule-list">
              {form.rows.map((row, index) => {
                const editField = (field: 'min' | 'max' | 'target', value: string) =>
                  edit({
                    ...form,
                    rows: form.rows.map((item) =>
                      item.id === row.id ? { ...item, [field]: value } : item,
                    ),
                  })
                return (
                  <fieldset className="inventory-rule-row" key={row.id} disabled={save.isPending}>
                    <legend className="inventory-visually-hidden">销量区间 {index + 1}</legend>
                    <Field label="销量下限（件）">
                      <input
                        type="number"
                        required
                        min={1}
                        step={1}
                        value={row.min}
                        onChange={(event) => editField('min', event.target.value)}
                      />
                    </Field>
                    <Field label="销量上限（件）">
                      <input
                        type="number"
                        min={row.min || 1}
                        step={1}
                        placeholder="不限"
                        value={row.max}
                        onChange={(event) => editField('max', event.target.value)}
                      />
                    </Field>
                    <Field label="补到（件）">
                      <input
                        type="number"
                        required
                        min={1}
                        step={1}
                        value={row.target}
                        onChange={(event) => editField('target', event.target.value)}
                      />
                    </Field>
                    <button
                      type="button"
                      className="secondary"
                      disabled={form.rows.length === 1}
                      aria-label={`移除销量区间 ${index + 1}`}
                      onClick={() =>
                        edit({ ...form, rows: form.rows.filter((item) => item.id !== row.id) })
                      }
                    >
                      移除
                    </button>
                  </fieldset>
                )
              })}
            </div>
            <div className="actions">
              <button type="submit" className="primary" disabled={!draft || save.isPending}>
                保存补货规则
              </button>
              <button
                type="button"
                className="secondary"
                disabled={save.isPending || form.rows.length >= 20}
                onClick={() =>
                  edit({
                    ...form,
                    rows: [...form.rows, { id: crypto.randomUUID(), min: '', max: '', target: '' }],
                  })
                }
              >
                添加销量区间
              </button>
              {draft && (
                <button
                  type="button"
                  className="secondary"
                  disabled={save.isPending}
                  onClick={() => {
                    setDraft(null)
                    save.reset()
                    void data.refetch()
                  }}
                >
                  取消修改
                </button>
              )}
            </div>
            <ErrorBox error={save.error} />
            {save.isSuccess && <Notice success>已保存。新规则从下一次启动的巡查生效。</Notice>}
          </Form>
        )}
      </div>
    </Panel>
  )
}

function ListedSkuPicker({ blocked, close }: { blocked: Blocked; close: () => void }) {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [pages, setPages] = useState<string[]>([''])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const params = new URLSearchParams({ query: search })
  const after = pages.at(-1)
  if (after) params.set('after', after)
  const listing = useData<Listed>(api + '/listed-skus?' + params)
  const save = useWrite<Blocked>(close)
  const isBlocked = (sku: string) =>
    blocked.rows.some(
      (row) =>
        row.sku === sku ||
        (row.appliesToVariants &&
          (sku.toUpperCase() === row.sku || sku.toUpperCase().startsWith(row.sku + '-'))),
    )
  const differentSeller = listing.data && listing.data.seller !== blocked.seller
  function toggle(sku: string, on: boolean) {
    setSelected((previous) => {
      const next = new Set(previous)
      if (on) next.add(sku)
      else next.delete(sku)
      return next
    })
  }
  return (
    <Dialog
      title="从产品上架表选择 SKU"
      className="inventory-sku-dialog"
      onClose={() => {
        if (!save.isPending) close()
      }}
    >
      <div className="panel-body stack">
        <Form
          className="inventory-sku-search"
          onSubmit={() => {
            setSearch(query.trim())
            setPages([''])
          }}
        >
          <Field label="搜索 SKU">
            <input
              type="search"
              value={query}
              maxLength={512}
              onChange={(event) => setQuery(event.target.value)}
            />
          </Field>
          <button type="submit" className="secondary">
            搜索
          </button>
        </Form>
        <ErrorBox error={listing.error || save.error} />
        {differentSeller && <Notice>当前店铺已切换，请重新打开选品窗口。</Notice>}
        {!listing.data && !listing.error && <Loading />}
        {listing.data &&
          !differentSeller &&
          (listing.data.rows.length > 0 ? (
            <div className="inventory-sku-results">
              <table aria-label="上架商品">
                <thead>
                  <tr>
                    <th scope="col">禁补</th>
                    <th scope="col">SKU</th>
                    <th scope="col">商品名称</th>
                  </tr>
                </thead>
                <tbody>
                  {listing.data.rows.map((row) => {
                    const existing = isBlocked(row.sku)
                    return (
                      <tr key={row.sku}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`禁补 ${row.sku}`}
                            checked={existing || selected.has(row.sku)}
                            disabled={
                              existing ||
                              save.isPending ||
                              (selected.size >= 200 && !selected.has(row.sku))
                            }
                            onChange={(event) => toggle(row.sku, event.target.checked)}
                          />
                        </td>
                        <td>{row.sku}</td>
                        <td>{row.name ?? '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p>{search ? '没有匹配的上架 SKU。' : '暂无可选 SKU。上架清单随库存巡查同步。'}</p>
          ))}
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={pages.length === 1}
            onClick={() => setPages((previous) => previous.slice(0, -1))}
          >
            上一页
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!listing.data?.next}
            onClick={() => {
              const next = listing.data?.next
              if (next) setPages((previous) => [...previous, next])
            }}
          >
            下一页
          </button>
        </div>
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={!selected.size || save.isPending || !listing.data || differentSeller}
            onClick={() =>
              save.mutate({
                path: api + '/blocked-skus',
                body: { seller: blocked.seller, add: [...selected] },
              })
            }
          >
            加入禁补清单{selected.size ? `（${selected.size}）` : ''}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!selected.size || save.isPending}
            onClick={() => setSelected(new Set())}
          >
            清除选择
          </button>
          <span className="muted" aria-live="polite">
            已选 {selected.size} 个 SKU{selected.size === 200 ? ' · 已达本批上限' : ''}
          </span>
        </div>
      </div>
    </Dialog>
  )
}

function BlockedSkus() {
  const data = useData<Blocked>(api + '/blocked-skus')
  const update = useWrite<Blocked>()
  const [open, setOpen] = useState(false)
  const blocked = data.data
  return (
    <Panel title="禁止补货 SKU">
      <div className="panel-body stack">
        <ErrorBox error={data.error || update.error} />
        {!blocked && !data.error && <Loading />}
        {blocked && (
          <>
            <p className="muted">已禁补 SKU 跳过自动补货。已发出上传许可的批次继续按原文件核对。</p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={!blocked.seller || update.isPending}
                onClick={() => setOpen(true)}
              >
                从产品上架表选择
              </button>
              <span className="muted">已禁补 {blocked.rows.length} 项</span>
            </div>
            {blocked.rows.length > 0 && (
              <div className="inventory-sku-results">
                <table aria-label="禁补清单">
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col">范围</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {blocked.rows.map((row) => (
                      <tr key={row.sku}>
                        <td>{row.sku}</td>
                        <td>{row.appliesToVariants ? '含变体' : '单个 SKU'}</td>
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            disabled={update.isPending}
                            aria-label={`解除 ${row.sku} 禁补`}
                            onClick={() =>
                              update.mutate({
                                path: api + '/blocked-skus',
                                body: { seller: blocked.seller, remove: [row.sku] },
                              })
                            }
                          >
                            解除禁补
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {update.isSuccess && <Notice success>已解除禁补。后续按补货规则重新评估。</Notice>}
            {open && (
              <ListedSkuPicker
                blocked={blocked}
                close={() => {
                  update.reset()
                  setOpen(false)
                }}
              />
            )}
          </>
        )}
      </div>
    </Panel>
  )
}

export function InventoryReplenishmentSettings() {
  return (
    <>
      <SalesRules />
      <BlockedSkus />
    </>
  )
}
