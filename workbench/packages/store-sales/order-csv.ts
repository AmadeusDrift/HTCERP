import type { Actor } from '../../apps/api/src/access'
import { csvRow } from './cached-files'
import { visibleOrderRows } from './export-ownership'

type OrderLine = {
  order_id: string
  item_id: string
  purchased_at: string
  updated_at: string
  sku: string | null
  asin: string | null
  title: string
  status: string | null
  quantity: number
  cancelled: number
  item_cents: number | null
}

export async function orderCsv(
  db: D1Database,
  actor: Actor,
  identity: { seller: string; revision: string },
  start: string,
  end: string,
) {
  const { results } = await db
    .prepare(`SELECT order_id,item_id,purchased_at,updated_at,sku,asin,title,status,quantity,cancelled,item_cents FROM performance_order_lines
    WHERE seller=? AND connection_revision=? AND purchased_at>=? AND purchased_at<? ORDER BY purchased_at,order_id,item_id`)
    .bind(identity.seller, identity.revision, start, end)
    .all<OrderLine>()
  const rows = await visibleOrderRows(db, actor, identity.seller, results)
  return (
    '\ufeff' +
    csvRow([
      '订单号',
      '订单行号',
      '下单时间（UTC）',
      '更新时间（UTC）',
      'SKU',
      'ASIN',
      '商品名称',
      '订单状态',
      '订购件数',
      '已取消',
      '商品金额（USD）',
    ]) +
    rows
      .map((r) =>
        csvRow([
          r.order_id,
          r.item_id,
          r.purchased_at,
          r.updated_at,
          r.sku,
          r.asin,
          r.title,
          r.status,
          r.quantity,
          r.cancelled ? '是' : '否',
          r.item_cents === null ? null : (r.item_cents / 100).toFixed(2),
        ]),
      )
      .join('')
  )
}
