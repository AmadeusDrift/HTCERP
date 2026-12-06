import { enqueueDelivery, sendGroupDelivery } from '../group-notifications/delivery'
import { type GroupNotificationBindings, serviceGroup } from '../group-notifications/model'
import { buildTkWorkbook, hongKongDay, tkSheetOrder } from './ledger'
import { renderTkTablePng } from './table-image'

export type TkPushBindings = GroupNotificationBindings & {
  ARCHIVE: R2Bucket
}

export interface TkPushSettingsRow {
  autoPush: boolean
  windowDays: number
  lastPushedDay: string | null
  lastPushedAt: number | null
  lastDeliveryId: string | null
}

export async function readTkPushSettings(db: D1Database): Promise<TkPushSettingsRow> {
  const row = await db
    .prepare(
      `SELECT auto_push AS autoPush, window_days AS windowDays, last_pushed_day AS lastPushedDay,
       last_pushed_at AS lastPushedAt, last_delivery_id AS lastDeliveryId
       FROM tk_sales_push_settings WHERE singleton=1`,
    )
    .first<{
      autoPush: number
      windowDays: number
      lastPushedDay: string | null
      lastPushedAt: number | null
      lastDeliveryId: string | null
    }>()
  return {
    autoPush: (row?.autoPush ?? 1) === 1,
    windowDays: row?.windowDays ?? 14,
    lastPushedDay: row?.lastPushedDay ?? null,
    lastPushedAt: row?.lastPushedAt ?? null,
    lastDeliveryId: row?.lastDeliveryId ?? null,
  }
}

export async function sendTkSalesReport(
  env: TkPushBindings,
  options: {
    groupId: string
    trial: boolean
    endDay?: string
    windowDays?: number
    reason: 'auto' | 'manual' | 'trial'
  },
) {
  const settings = await readTkPushSettings(env.DB)
  const windowDays = options.windowDays ?? settings.windowDays
  const workbook = await buildTkWorkbook(env.DB, {
    windowDays,
    endDay: options.endDay,
  })
  const runToken = crypto.randomUUID()
  const r2Refs: string[] = []

  for (let i = 0; i < tkSheetOrder.length; i++) {
    const sheetId = tkSheetOrder[i]
    const png = await renderTkTablePng(workbook, sheetId)
    const key = `tk-sales/reports/${workbook.windowEnd}/${runToken}/${i + 1}-${sheetId}.png`
    await env.ARCHIVE.put(key, png, {
      httpMetadata: { contentType: 'image/png' },
    })
    r2Refs.push(`r2:${key}`)
  }

  const deliveryId = `tk-sales-${options.reason}-${workbook.windowEnd}-${runToken}`
  await enqueueDelivery(env.DB, {
    id: deliveryId,
    service: 'tk-sales',
    groupId: options.groupId,
    accountId: null,
    trial: options.trial,
    phase: 'image',
    content: `TK 三店销量图片日报（${workbook.windowStart} ~ ${workbook.windowEnd}，共 4 张）`,
    image: JSON.stringify(r2Refs),
  }).run()

  await sendGroupDelivery(env, deliveryId)

  const state = await env.DB.prepare(
    'SELECT status, error, image FROM notification_deliveries WHERE id=?',
  )
    .bind(deliveryId)
    .first<{ status: string; error: string | null; image: string | null }>()

  const status = state?.status ?? 'unknown'
  const remaining =
    status === 'sent'
      ? 0
      : state?.image?.startsWith('[')
        ? (JSON.parse(state.image) as string[]).length
        : state?.image
          ? 1
          : 0
  const imagesSent = Math.max(0, r2Refs.length - remaining)

  if (!options.trial && status === 'sent') {
    const now = Date.now()
    const pushDay = options.endDay ?? hongKongDay(now)
    await env.DB.prepare(
      `UPDATE tk_sales_push_settings
       SET last_pushed_day=?, last_pushed_at=?, last_delivery_id=?, updated_at=?
       WHERE singleton=1`,
    )
      .bind(pushDay, now, deliveryId, now)
      .run()
  }

  return {
    deliveryId,
    status,
    error: state?.error ?? null,
    imagesSent,
    totalImages: r2Refs.length,
    windowStart: workbook.windowStart,
    windowEnd: workbook.windowEnd,
  }
}

export async function maybeAutoPushTkSales(env: TkPushBindings, syncTimestamp: number) {
  const settings = await readTkPushSettings(env.DB)
  if (!settings.autoPush) return null
  const today = hongKongDay(syncTimestamp)
  if (settings.lastPushedDay === today) return null

  const group = await serviceGroup(env.DB, 'tk-sales')
  if (!group || !group.enabled) return null

  // Reserve push day atomically so concurrent uploads don't double-send
  const claimed = await env.DB.prepare(
    `UPDATE tk_sales_push_settings
     SET last_pushed_day=?, updated_at=?
     WHERE singleton=1 AND auto_push=1 AND (last_pushed_day IS NULL OR last_pushed_day<>?)
     RETURNING singleton`,
  )
    .bind(today, syncTimestamp, today)
    .first()
  if (!claimed) return null

  try {
    const result = await sendTkSalesReport(env, {
      groupId: group.id,
      trial: false,
      windowDays: settings.windowDays,
      reason: 'auto',
    })
    if (result.status !== 'sent') {
      // Release lock so retry or manual sync can succeed later today
      await env.DB.prepare(
        `UPDATE tk_sales_push_settings SET last_pushed_day=NULL, last_delivery_id=?, updated_at=?
         WHERE singleton=1 AND last_pushed_day=?`,
      )
        .bind(result.deliveryId, Date.now(), today)
        .run()
    }
    return result
  } catch (error) {
    await env.DB.prepare(
      `UPDATE tk_sales_push_settings SET last_pushed_day=NULL, updated_at=?
       WHERE singleton=1 AND last_pushed_day=?`,
    )
      .bind(Date.now(), today)
      .run()
    throw error
  }
}
