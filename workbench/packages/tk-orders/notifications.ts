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
    pushDay?: string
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
    const pushDay = options.pushDay ?? options.endDay ?? hongKongDay(now)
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

export const tkScheduledWindowStartMinutes = 16 * 60 + 50 // 16:50 HK (allows slight early run before 17:00)
export const tkScheduledPushMinutes = 17 * 60 // 17:00 HK daily report window
export const tkMissingAlertMinutes = 17 * 60 + 15 // 17:15 HK missing-sync @peter watchdog
export const tkMissingAlertCutoffMinutes = 22 * 60 // 22:00 HK alert cutoff

export function hongKongClock(timestamp = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp))
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const hour = Number(map.hour)
  const minute = Number(map.minute)
  return {
    day: `${map.year}-${map.month}-${map.day}`,
    minutes: hour * 60 + minute,
    time: `${map.hour}:${map.minute}`,
  }
}

function formatBeijingTime(timestamp: number | null) {
  if (!timestamp) return '暂无成功记录'
  const clock = hongKongClock(timestamp)
  return `${clock.day} ${clock.time}（北京时间）`
}

export async function maybeAutoPushTkSales(env: TkPushBindings, syncTimestamp: number) {
  const settings = await readTkPushSettings(env.DB)
  if (!settings.autoPush) return null
  const clock = hongKongClock(syncTimestamp)
  // Ignore daytime manual syncs before the 17:00 scheduled window so they don't consume today's formal push slot.
  if (clock.minutes < tkScheduledWindowStartMinutes) return null
  const today = clock.day
  if (settings.lastPushedDay === today) return null

  const group = await serviceGroup(env.DB, 'tk-sales')
  if (!group || !group.enabled) return null

  // Reserve push day atomically so concurrent uploads or cron ticks don't double-send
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
      pushDay: today,
      windowDays: settings.windowDays,
      reason: 'auto',
    })
    if (result.status !== 'sent') {
      // Release lock so cron retry or manual sync can succeed later today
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

interface CollectorWatchRow {
  paired_at: number | null
  synced_at: number | null
  last_attempt_at: number | null
  last_state: string | null
  last_error_code: string | null
  last_error_detail: string | null
}

/**
 * ERP-side 17:00 scheduled follow-up tick (called every 5 minutes by xuanpin-jobs):
 * 1. If today's 17:00 collection result arrived in ERP but hasn't been pushed yet, generate & push the 4 PNGs.
 * 2. If it is past 17:15 (before 22:00) and today's 17:00 collection still hasn't arrived, send a WeCom text
 *    alert mentioning @peter (once per day) with failure diagnostics if available.
 */
export async function scheduleTkSalesTick(env: TkPushBindings, now = Date.now()) {
  const clock = hongKongClock(now)
  if (clock.minutes < tkScheduledPushMinutes) return { action: 'before-window' as const }

  const [settings, group, collector] = await Promise.all([
    readTkPushSettings(env.DB),
    serviceGroup(env.DB, 'tk-sales'),
    env.DB.prepare(
      `SELECT paired_at, synced_at, last_attempt_at, last_state, last_error_code, last_error_detail
       FROM tk_order_collector WHERE singleton=1`,
    ).first<CollectorWatchRow>(),
  ])

  if (!settings.autoPush || !group || !group.enabled) return { action: 'disabled' as const }
  if (!collector?.paired_at) return { action: 'unpaired' as const }
  if (settings.lastPushedDay === clock.day) return { action: 'already-pushed' as const }

  const syncedClock = collector.synced_at ? hongKongClock(collector.synced_at) : null
  const hasTodayScheduledSync =
    syncedClock !== null &&
    syncedClock.day === clock.day &&
    syncedClock.minutes >= tkScheduledWindowStartMinutes

  if (hasTodayScheduledSync) {
    const pushed = await maybeAutoPushTkSales(env, now)
    return { action: 'pushed' as const, pushed }
  }

  if (clock.minutes < tkMissingAlertMinutes) return { action: 'waiting-for-sync' as const }
  if (clock.minutes >= tkMissingAlertCutoffMinutes) return { action: 'after-alert-window' as const }

  const alertDeliveryId = `tk-sales-missing-alert-${clock.day}`
  const attemptClock = collector.last_attempt_at ? hongKongClock(collector.last_attempt_at) : null
  const attemptedInWindow =
    attemptClock !== null &&
    attemptClock.day === clock.day &&
    attemptClock.minutes >= tkScheduledWindowStartMinutes

  const lines: string[] = []
  if (attemptedInWindow && collector.last_state === 'failed') {
    lines.push('【TK 自动采集失败提醒】')
    lines.push(`今日（${clock.day}）17:00 TK 三店自动采集执行失败，ERP 未收到最新订单数据，请及时处理。`)
    if (collector.last_error_code) lines.push(`失败代码：${collector.last_error_code}`)
    if (collector.last_error_detail) lines.push(`诊断详情：${collector.last_error_detail}`)
  } else {
    lines.push('【TK 自动采集未回传提醒】')
    lines.push(
      `今日（${clock.day}）已过 17:15，ERP 仍未收到 17:00 的 TK 三店自动采集结果，请检查采集电脑、浏览器及插件状态。`,
    )
    if (attemptedInWindow && collector.last_state === 'running') {
      lines.push(`当前状态：插件于 ${attemptClock.time} 启动采集，至今尚未回传完成`)
    } else {
      lines.push('当前状态：17:00 后未收到插件回传或状态上报')
    }
  }
  lines.push(`上次成功同步：${formatBeijingTime(collector.synced_at)}`)
  lines.push('补采上传后 ERP 会自动处理并补发今日 4 张报表图：https://htcerp.app/tk-sales')

  const nowIso = new Date(now).toISOString()
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO notification_deliveries
     (id,service,group_id,account_id,trial,content,image,phase,status,created_at,updated_at)
     VALUES(?,'tk-sales',?,NULL,0,?,NULL,'text','queued',?,?)
     RETURNING id`,
  )
    .bind(alertDeliveryId, group.id, lines.join('\n'), nowIso, nowIso)
    .first()
  if (!inserted) return { action: 'alert-already-sent' as const, deliveryId: alertDeliveryId }

  await sendGroupDelivery(env, alertDeliveryId)
  return { action: 'alert-sent' as const, deliveryId: alertDeliveryId }
}
