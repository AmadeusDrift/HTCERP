import { z } from 'zod'
import { PublicError } from '../contracts/errors'
import { parseToCents } from '../contracts/money'
import { remoteFeeSnapshotKey, type Snapshot, snapshotKey } from './c-shirt-fees'
import { daysBefore } from './report'

export type FeeMonitorSeries = {
  code: string
  label: string
  prefixes: string[]
  enabled: boolean
}

export type PerformanceSettings = {
  id: number
  effectiveFrom: string
  usdToCny: number
  referralFeeRate: number
  defaultFulfillmentFeeUsd: number
  storageFeeUsdPerCuft: number
  newProductDays: number
  newProductDailyTarget: number
  safetyDays: number
  urgentDays: number
  leadTimeDays: number
  overstockDays: number
  slowSaleAgeDays: number
  feeMonitorSeries: FeeMonitorSeries[]
  updatedBy: string
  updatedAt: string
}

export type WeeklyFulfillmentFee = {
  shop: 'U2' | 'U4'
  seriesCode: string
  seriesLabel: string
  effectiveWeek: string
  weekStart: string
  weekEnd: string
  avgFeeCents: number
  sampleCount: number
  source: 'auto' | 'manual'
  updatedBy: string
  updatedAt: string
}

export const defaultFeeMonitorSeries: FeeMonitorSeries[] = [
  {
    code: 'shirt',
    label: 'T恤',
    prefixes: ['HUC.TX-BLACK-', 'HUBTX-BLACK-'],
    enabled: true,
  },
  {
    code: 'frame',
    label: '三联帆布内框画 1624',
    prefixes: ['HUC.SLNKH-1624-', 'HUC.SLNKFBH-1624-'],
    enabled: true,
  },
]

export const defaultPerformanceSettings: PerformanceSettings = {
  id: 0,
  effectiveFrom: '2026-01-01',
  usdToCny: 6.7,
  referralFeeRate: 0.15,
  defaultFulfillmentFeeUsd: 0.5,
  storageFeeUsdPerCuft: 0.4,
  newProductDays: 15,
  newProductDailyTarget: 0.2,
  safetyDays: 14,
  urgentDays: 7,
  leadTimeDays: 7,
  overstockDays: 60,
  slowSaleAgeDays: 30,
  feeMonitorSeries: defaultFeeMonitorSeries,
  updatedBy: 'system',
  updatedAt: '2026-12-05T00:00:00.000Z',
}

type SettingsRow = {
  id: number
  effective_from: string
  usd_to_cny: number
  referral_fee_rate: number
  default_fulfillment_fee_usd: number
  storage_fee_usd_per_cuft: number
  new_product_days: number
  new_product_daily_target: number
  safety_days: number
  urgent_days: number
  lead_time_days: number
  overstock_days: number
  slow_sale_age_days: number
  fee_monitor_series_json: string
  updated_by: string
  updated_at: string
}

const seriesSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9._-]+$/),
  label: z.string().trim().min(1).max(60),
  prefixes: z
    .array(
      z
        .string()
        .trim()
        .min(2)
        .max(60)
        .transform((v) => v.toUpperCase()),
    )
    .min(1)
    .max(20),
  enabled: z.boolean().default(true),
})

const settingsInputSchema = z
  .object({
    effectiveFrom: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    usdToCny: z.number().gt(0).max(50),
    referralFeeRate: z.number().min(0).lt(1),
    defaultFulfillmentFeeUsd: z.number().min(0).max(100),
    storageFeeUsdPerCuft: z.number().min(0).max(50),
    newProductDays: z.number().int().min(1).max(180),
    newProductDailyTarget: z.number().min(0).max(100),
    safetyDays: z.number().int().min(1).max(180),
    urgentDays: z.number().int().min(1).max(90),
    leadTimeDays: z.number().int().min(0).max(90),
    overstockDays: z.number().int().min(1).max(365),
    slowSaleAgeDays: z.number().int().min(1).max(365),
    feeMonitorSeries: z.array(seriesSchema).max(30),
  })
  .strict()

const weeklyFeeInputSchema = z
  .object({
    shop: z.enum(['U2', 'U4']),
    seriesCode: z.string().trim().min(1).max(40),
    seriesLabel: z.string().trim().min(1).max(60),
    effectiveWeek: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    avgFeeUsd: z.number().min(0).max(100),
    sampleCount: z.number().int().min(0).max(100000).optional(),
  })
  .strict()

function mapSettings(row: SettingsRow): PerformanceSettings {
  let series = defaultFeeMonitorSeries
  try {
    const parsed = z.array(seriesSchema).safeParse(JSON.parse(row.fee_monitor_series_json))
    if (parsed.success) series = parsed.data
  } catch {
    series = defaultFeeMonitorSeries
  }
  return {
    id: row.id,
    effectiveFrom: row.effective_from,
    usdToCny: row.usd_to_cny,
    referralFeeRate: row.referral_fee_rate,
    defaultFulfillmentFeeUsd: row.default_fulfillment_fee_usd,
    storageFeeUsdPerCuft: row.storage_fee_usd_per_cuft,
    newProductDays: row.new_product_days,
    newProductDailyTarget: row.new_product_daily_target,
    safetyDays: row.safety_days,
    urgentDays: row.urgent_days,
    leadTimeDays: row.lead_time_days,
    overstockDays: row.overstock_days,
    slowSaleAgeDays: row.slow_sale_age_days,
    feeMonitorSeries: series,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  }
}

export async function currentPerformanceSettings(
  db: D1Database,
  asOfDate = new Date().toISOString().slice(0, 10),
): Promise<PerformanceSettings> {
  const row = await db
    .prepare(
      `SELECT * FROM performance_settings
       WHERE effective_from <= ?
       ORDER BY effective_from DESC, id DESC LIMIT 1`,
    )
    .bind(asOfDate)
    .first<SettingsRow>()
  if (row) return mapSettings(row)
  const fallback = await db
    .prepare('SELECT * FROM performance_settings ORDER BY effective_from ASC, id ASC LIMIT 1')
    .first<SettingsRow>()
  return fallback ? mapSettings(fallback) : defaultPerformanceSettings
}

export async function listPerformanceSettingsHistory(db: D1Database): Promise<PerformanceSettings[]> {
  const { results } = await db
    .prepare('SELECT * FROM performance_settings ORDER BY effective_from DESC, id DESC LIMIT 20')
    .all<SettingsRow>()
  return results.length ? results.map(mapSettings) : [defaultPerformanceSettings]
}

export async function savePerformanceSettings(
  db: D1Database,
  raw: unknown,
  actor: string,
): Promise<PerformanceSettings> {
  const parsed = settingsInputSchema.safeParse(raw)
  if (!parsed.success) {
    throw new PublicError('INVALID_INPUT', '业绩核算参数无效，请检查汇率、费率与阈值范围。', 400)
  }
  const data = parsed.data
  if (data.urgentDays > data.safetyDays) {
    throw new PublicError('INVALID_INPUT', '紧急预警天数不能大于安全库存天数。', 400)
  }
  const now = new Date().toISOString()
  const effectiveFrom = data.effectiveFrom ?? now.slice(0, 10)
  const inserted = await db
    .prepare(`INSERT INTO performance_settings(
      effective_from,usd_to_cny,referral_fee_rate,default_fulfillment_fee_usd,storage_fee_usd_per_cuft,
      new_product_days,new_product_daily_target,safety_days,urgent_days,lead_time_days,
      overstock_days,slow_sale_age_days,fee_monitor_series_json,updated_by,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
    .bind(
      effectiveFrom,
      data.usdToCny,
      data.referralFeeRate,
      data.defaultFulfillmentFeeUsd,
      data.storageFeeUsdPerCuft,
      data.newProductDays,
      data.newProductDailyTarget,
      data.safetyDays,
      data.urgentDays,
      data.leadTimeDays,
      data.overstockDays,
      data.slowSaleAgeDays,
      JSON.stringify(data.feeMonitorSeries),
      actor,
      now,
    )
    .first<SettingsRow>()
  return inserted ? mapSettings(inserted) : currentPerformanceSettings(db, effectiveFrom)
}

/** Given YYYY-MM-DD, returns the Monday-Sunday window of that calendar week. */
export function isoWeekWindow(day: string): {
  effectiveWeek: string
  weekStart: string
  weekEnd: string
} {
  const d = new Date(day + 'T12:00:00Z')
  const weekday = d.getUTCDay() // 0=Sun, 1=Mon, ...
  const diffToMonday = weekday === 0 ? 6 : weekday - 1
  const monday = new Date(d.getTime() - diffToMonday * 86_400_000)
  const sunday = new Date(monday.getTime() + 6 * 86_400_000)
  const weekStart = monday.toISOString().slice(0, 10)
  const weekEnd = sunday.toISOString().slice(0, 10)
  return { effectiveWeek: weekStart, weekStart, weekEnd }
}

export function matchFeeMonitorSeries(
  sku: string,
  seriesList: readonly FeeMonitorSeries[],
): FeeMonitorSeries | null {
  const upper = sku.trim().toUpperCase()
  for (const series of seriesList) {
    if (!series.enabled) continue
    if (series.prefixes.some((prefix) => upper.startsWith(prefix.toUpperCase()))) {
      return series
    }
  }
  return null
}

type WeeklyFeeRow = {
  shop: 'U2' | 'U4'
  series_code: string
  series_label: string
  effective_week: string
  week_start: string
  week_end: string
  avg_fee_cents: number
  sample_count: number
  source: 'auto' | 'manual'
  updated_by: string
  updated_at: string
}

function mapWeeklyFee(row: WeeklyFeeRow): WeeklyFulfillmentFee {
  return {
    shop: row.shop,
    seriesCode: row.series_code,
    seriesLabel: row.series_label,
    effectiveWeek: row.effective_week,
    weekStart: row.week_start,
    weekEnd: row.week_end,
    avgFeeCents: row.avg_fee_cents,
    sampleCount: row.sample_count,
    source: row.source,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  }
}

export async function listWeeklyFulfillmentFees(
  db: D1Database,
  shop?: 'U2' | 'U4',
): Promise<WeeklyFulfillmentFee[]> {
  const sql = shop
    ? 'SELECT * FROM product_weekly_fulfillment_fees WHERE shop=? ORDER BY effective_week DESC, series_code ASC LIMIT 120'
    : 'SELECT * FROM product_weekly_fulfillment_fees ORDER BY effective_week DESC, shop ASC, series_code ASC LIMIT 200'
  const stmt = shop ? db.prepare(sql).bind(shop) : db.prepare(sql)
  const { results } = await stmt.all<WeeklyFeeRow>()
  return results.map(mapWeeklyFee)
}

export async function saveManualWeeklyFulfillmentFee(
  db: D1Database,
  raw: unknown,
  actor: string,
): Promise<WeeklyFulfillmentFee> {
  const parsed = weeklyFeeInputSchema.safeParse(raw)
  if (!parsed.success) {
    throw new PublicError('INVALID_INPUT', '周尾程配送费参数无效。', 400)
  }
  const data = parsed.data
  const window = isoWeekWindow(data.effectiveWeek)
  const now = new Date().toISOString()
  const cents = parseToCents(data.avgFeeUsd, { roundExcessDecimals: true })
  if (cents == null) {
    throw new PublicError('INVALID_INPUT', '周尾程配送费金额无效。', 400)
  }
  await db
    .prepare(`INSERT INTO product_weekly_fulfillment_fees(
      shop,series_code,series_label,effective_week,week_start,week_end,
      avg_fee_cents,sample_count,source,updated_by,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(shop,series_code,effective_week) DO UPDATE SET
      series_label=excluded.series_label,
      avg_fee_cents=excluded.avg_fee_cents,
      sample_count=excluded.sample_count,
      source='manual',
      updated_by=excluded.updated_by,
      updated_at=excluded.updated_at`)
    .bind(
      data.shop,
      data.seriesCode,
      data.seriesLabel,
      window.effectiveWeek,
      window.weekStart,
      window.weekEnd,
      cents,
      data.sampleCount ?? 0,
      'manual',
      actor,
      now,
    )
    .run()
  return {
    shop: data.shop,
    seriesCode: data.seriesCode,
    seriesLabel: data.seriesLabel,
    effectiveWeek: window.effectiveWeek,
    weekStart: window.weekStart,
    weekEnd: window.weekEnd,
    avgFeeCents: cents,
    sampleCount: data.sampleCount ?? 0,
    source: 'manual',
    updatedBy: actor,
    updatedAt: now,
  }
}

/**
 * Computes trailing 7-day average FBA delivery fee from archived fee monitor snapshots
 * and writes into the current week slot without overwriting historical weeks or manual overrides.
 */
export async function syncWeeklyFeesFromR2Snapshots(
  db: D1Database,
  archive: R2Bucket,
  shop: 'U2' | 'U4',
  asOfDay: string,
): Promise<WeeklyFulfillmentFee[]> {
  const window = isoWeekWindow(asOfDay)
  const builtIn = [
    { code: 'shirt' as const, label: 'T恤' },
    { code: 'frame' as const, label: '三联帆布内框画 1624' },
  ]
  const saved: WeeklyFulfillmentFee[] = []
  const now = new Date().toISOString()
  for (const item of builtIn) {
    const samples: number[] = []
    for (let offset = 0; offset < 7; offset++) {
      const day = daysBefore(asOfDay, offset)
      const key = shop === 'U4' ? remoteFeeSnapshotKey(day, item.code) : snapshotKey(day, item.code)
      const obj = await archive.get(key)
      if (!obj) continue
      try {
        const snap = (await obj.json()) as Snapshot
        for (const row of snap.rows ?? []) {
          if (typeof row.cents === 'number' && Number.isFinite(row.cents) && row.cents >= 0) {
            samples.push(row.cents)
          }
        }
      } catch {
        // Ignore malformed historical snapshot
      }
    }
    if (!samples.length) continue
    const avgCents = Math.round(samples.reduce((sum, v) => sum + v, 0) / samples.length)
    await db
      .prepare(`INSERT INTO product_weekly_fulfillment_fees(
        shop,series_code,series_label,effective_week,week_start,week_end,
        avg_fee_cents,sample_count,source,updated_by,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(shop,series_code,effective_week) DO UPDATE SET
        series_label=excluded.series_label,
        avg_fee_cents=excluded.avg_fee_cents,
        sample_count=excluded.sample_count,
        updated_by=excluded.updated_by,
        updated_at=excluded.updated_at
      WHERE product_weekly_fulfillment_fees.source='auto'`)
      .bind(
        shop,
        item.code,
        item.label,
        window.effectiveWeek,
        window.weekStart,
        window.weekEnd,
        avgCents,
        samples.length,
        'auto',
        'system',
        now,
      )
      .run()
    saved.push({
      shop,
      seriesCode: item.code,
      seriesLabel: item.label,
      effectiveWeek: window.effectiveWeek,
      weekStart: window.weekStart,
      weekEnd: window.weekEnd,
      avgFeeCents: avgCents,
      sampleCount: samples.length,
      source: 'auto',
      updatedBy: 'system',
      updatedAt: now,
    })
  }
  return saved
}

export function resolveFulfillmentFeeCents(
  weeklyFees: readonly WeeklyFulfillmentFee[],
  shop: 'U2' | 'U4',
  sku: string,
  saleDate: string,
  settings: PerformanceSettings,
): { cents: number; source: 'weekly-auto' | 'weekly-manual' | 'default'; seriesLabel: string | null } {
  const series = matchFeeMonitorSeries(sku, settings.feeMonitorSeries)
  if (series) {
    const targetWeek = isoWeekWindow(saleDate).effectiveWeek
    let matched: WeeklyFulfillmentFee | null = null
    for (const fee of weeklyFees) {
      if (fee.shop !== shop || fee.seriesCode !== series.code) continue
      if (fee.effectiveWeek <= targetWeek) {
        if (!matched || fee.effectiveWeek > matched.effectiveWeek) matched = fee
      }
    }
    if (matched) {
      return {
        cents: matched.avgFeeCents,
        source: matched.source === 'manual' ? 'weekly-manual' : 'weekly-auto',
        seriesLabel: matched.seriesLabel,
      }
    }
  }
  return {
    cents: parseToCents(settings.defaultFulfillmentFeeUsd, { roundExcessDecimals: true }) ?? 0,
    source: 'default',
    seriesLabel: series?.label ?? null,
  }
}
