export { AssistantWorkflow } from './assistant-workflow'

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { scheduleCaptainPage } from '../../../packages/captainbi/scheduled'
import {
  shirtPriceBatchPrefix,
  shirtPriceBatchWorkflow,
} from '../../../packages/connections/amazon-price-batches'
import {
  drainGroupNotifications,
  sendGroupDelivery,
} from '../../../packages/group-notifications/delivery'
import {
  archiveInfringementHistory,
  previewInfringement,
  queueInfringements,
  scanInfringements,
} from '../../../packages/group-notifications/infringement'
import { InventoryAutomatic } from '../../../packages/inventory-sync/automatic'
import {
  assessInventoryDelta,
  inventoryDeltaWorkflow,
  scheduleInventoryDelta,
} from '../../../packages/inventory-sync/inventory-delta'
import {
  inventoryOrderHistoryWorkflow,
  launchInventoryOrderHistory,
} from '../../../packages/inventory-sync/order-history'
import { sourceConnection, sourceErrorCode } from '../../../packages/inventory-sync/source'
import {
  inventoryPatrolWorkflow,
  scheduleInventoryPatrol,
  seedInventoryAutomatic,
} from '../../../packages/inventory-sync/source-jobs'
import { runAmazonComparison } from '../../../packages/operations/amazon-comparison'
import { runAssistantOperation } from '../../../packages/operations/assistant-actions'
import {
  activeContext,
  discoverPage,
  finish,
  followDecision,
  refreshFocus,
  researchStep,
  stepOnce,
  storedResult,
} from '../../../packages/operations/execution'
import { runSchedule } from '../../../packages/operations/jobs'
import type { OpsBindings } from '../../../packages/operations/model'
import { getRun } from '../../../packages/operations/model'
import { Stop } from '../../../packages/operations/providers'
import { advanceQueue } from '../../../packages/operations/queue'
import {
  dispatchWorkflowPrefix,
  fulfillmentDispatchWorkflow,
} from '../../../packages/order-sorting/fulfillment-dispatch'
import { schedulePartnerSales } from '../../../packages/partner-api/scheduled'
import {
  remoteDailySalesPrefix,
  remoteDailySalesWorkflow,
  scheduleRemoteDailySales,
} from '../../../packages/remote-amazon/daily-sales'
import {
  remoteFeePrefix,
  remoteFeeWorkflow,
  scheduleRemoteFeeReports,
} from '../../../packages/remote-amazon/fees'
import { scheduleRemoteInventoryExport } from '../../../packages/remote-amazon/inventory-export'
import {
  remoteInventoryWorkflow,
  remotePatrolPrefix,
} from '../../../packages/remote-amazon/inventory-snapshot'
import {
  remotePerformanceIdentity,
  scheduleRemotePerformance,
} from '../../../packages/remote-amazon/performance'
import {
  remoteStockDeltaPrefix,
  remoteStockDeltaWorkflow,
} from '../../../packages/remote-amazon/stock-delta'
import {
  type GroupAFbaMode,
  type GroupAFbaSlot,
  groupAFbaWorkflow,
  scheduleGroupAFbaFees,
} from '../../../packages/store-sales/a-fba-fees'
import { feeDay, shirtFeeTick } from '../../../packages/store-sales/c-shirt-fees'
import { prepareCachedInventory } from '../../../packages/store-sales/cached-files'
import { syncLatestCatalogSnapshotFromRuns } from '../../../packages/store-sales/catalog-snapshots'
import { lastSalesDay } from '../../../packages/store-sales/daily'
import {
  haulHistoryArchivePrefix,
  haulHistoryArchiveWorkflow,
} from '../../../packages/store-sales/history-archive'
import {
  inventoryExportMergeWorkflow,
  inventoryReportWorkflow,
  isU2InventoryMergeWorkflow,
  isU2InventoryReportWorkflow,
  prepareCachedRollingInventory,
  scheduleInventoryExportMerge,
  scheduleRollingInventory,
} from '../../../packages/store-sales/inventory-refresh'
import {
  dailySalesWorkflow,
  needsSalesCacheRefresh,
  scheduleAdditionalSales,
  scheduleDailySales,
  scheduleGroupASales,
} from '../../../packages/store-sales/jobs'
import { syncWeeklyFeesFromR2Snapshots } from '../../../packages/store-sales/performance-settings'
import { launchPerformanceSync, performanceSyncWorkflow } from '../../../packages/store-sales/sync'
import {
  auditWorkflow,
  launchAudit,
  remoteTitleAuditPrefix,
  scheduleRemoteTitleAudit,
} from '../../../packages/title-audit/jobs'
import { scheduleTkSalesTick } from '../../../packages/tk-orders/notifications'
import {
  probeWeeklyReviewCounts,
  remoteWeeklyFeedbackPrefix,
  scheduleRemoteWeeklyFeedback,
  scheduleWeeklyFeedback,
  weeklyFeedbackWorkflow,
} from '../../../packages/weekly-feedback/jobs'
import { previewWeeklyLowRatings } from '../../../packages/weekly-feedback/low-ratings'
import { expandedScreen, type Seed } from './expanded-screen'
import { screenReportProduct } from './report-price-screen'

type WorkflowInput = {
  runId: string
  salesTick?: number
  repairWeeklyFeedback?: boolean
  resolveWeeklyFeedbackListings?: boolean
  reviewCountQueryId?: string
  previewLowRatings?: boolean
  filterLowRatings?: boolean
  reportScreen?: { productId: string; query: string }
  expandSeeds?: Seed[]
}
export class ResearchWorkflow extends WorkflowEntrypoint<OpsBindings, WorkflowInput> {
  async run(event: WorkflowEvent<WorkflowInput>, step: WorkflowStep) {
    const id = event.payload.runId
    if (id.startsWith(dispatchWorkflowPrefix))
      return fulfillmentDispatchWorkflow(this.env, step, id.slice(dispatchWorkflowPrefix.length))
    if (isU2InventoryReportWorkflow(id)) return inventoryReportWorkflow(this.env, step, id)
    if (isU2InventoryMergeWorkflow(id)) return inventoryExportMergeWorkflow(this.env, step, id)
    if (id.startsWith(shirtPriceBatchPrefix)) return shirtPriceBatchWorkflow(this.env, step, id)
    if (id.startsWith('inventory-delta-assess-')) return assessInventoryDelta(this.env, step)
    if (id.startsWith('inventory-delta-')) return inventoryDeltaWorkflow(this.env, id, step)
    if (id.startsWith('inventory-plan-'))
      return seedInventoryAutomatic(this.env, id.slice('inventory-plan-'.length), step)
    if (id.startsWith('performance-sync-')) return performanceSyncWorkflow(this.env, step, id)
    if (id.startsWith(haulHistoryArchivePrefix)) return haulHistoryArchiveWorkflow(this.env, step, id)
    if (id.startsWith('inventory-history-')) return inventoryOrderHistoryWorkflow(this.env, id, step)
    if (id.startsWith(remotePatrolPrefix)) return remoteInventoryWorkflow(this.env, id, step)
    if (id.startsWith(remoteFeePrefix)) return remoteFeeWorkflow(this.env, step, id)
    if (id.startsWith(remoteStockDeltaPrefix)) return remoteStockDeltaWorkflow(this.env, id, step)
    if (id.startsWith(remoteDailySalesPrefix)) return remoteDailySalesWorkflow(this.env, step, id)
    if (id.startsWith('inventory-patrol-')) return inventoryPatrolWorkflow(this.env, id, step)
    if (id === 'weekly-feedback-review-count-probe')
      return probeWeeklyReviewCounts(this.env, step, event.payload.reviewCountQueryId)
    if (id.startsWith('weekly-feedback-') && event.payload.previewLowRatings)
      return previewWeeklyLowRatings(this.env, step, id)
    const cSalesResend = /^group-notification-resend-c-(\d{13})$/.exec(id)
    if (cSalesResend) {
      await step.do('send-c-sales-resend', async () => {
        const deliveryId = `daily-sales-c/daily-sales-slot-${cSalesResend[1]}/confirmed-name-resend`
        const queued = await this.env.DB.prepare(`SELECT 1 FROM notification_deliveries
          WHERE id=? AND service='daily-sales-c' AND trial=0 AND status='queued'`)
          .bind(deliveryId)
          .first()
        if (queued) await sendGroupDelivery(this.env, deliveryId)
      })
      return
    }
    if (id.startsWith('group-notification-trial-')) {
      await step.do('send-group-trial', async () => {
        const { results } = await this.env.DB.prepare(
          'SELECT id FROM notification_deliveries WHERE trial=1 AND (id=? OR id GLOB ?) ORDER BY id',
        )
          .bind(id, id + '/*')
          .all<{ id: string }>()
        for (const delivery of results) await sendGroupDelivery(this.env, delivery.id)
      })
      return
    }
    const dailySale =
      /^daily-sales-(auto|preview|backfill)-(\d{4}-\d{2}-\d{2})(?:-([\da-f-]{36}))?$/.exec(id)
    if (dailySale)
      return dailySalesWorkflow(
        this.env,
        step,
        id,
        dailySale[2],
        dailySale[1] !== 'preview',
        event.payload.salesTick,
      )
    const groupAFba =
      /^group-a-fba-fees-(auto|send|preview)-(\d{4}-\d{2}-\d{2})(?:-(morning|afternoon|[\da-f-]{36}))?$/.exec(
        id,
      )
    if (groupAFba) {
      const mode = groupAFba[1] as GroupAFbaMode
      const slot: GroupAFbaSlot = groupAFba[3] === 'afternoon' ? 'afternoon' : 'morning'
      return groupAFbaWorkflow(this.env, step, id, groupAFba[2], mode, slot)
    }
    const salesSlot = /^daily-sales-slot-(?:(?:ab|extra|a)-)?(\d{13})$/.exec(id)
    if (salesSlot) {
      const tick = Number(salesSlot[1])
      return dailySalesWorkflow(this.env, step, id, lastSalesDay(tick), true, tick)
    }
    if (id === 'infringement-history-20261113') return archiveInfringementHistory(this.env, step, id)
    if (id.startsWith('infringement-backfill-')) {
      const tick = Number(id.slice('infringement-backfill-'.length))
      if (!Number.isSafeInteger(tick) || tick <= 0) throw new Error('Invalid infringement backfill time')
      return scanInfringements(this.env, step, tick, event.instanceId)
    }
    if (id.startsWith('infringement-preview-')) {
      const sku = id.slice('infringement-preview-'.length)
      if (!sku.trim() || sku.length > 120) throw new Error('Invalid preview SKU')
      return step.do('preview-infringement', () => previewInfringement(this.env, sku))
    }
    if (id.startsWith('group-notification-tick-')) {
      const tick = Number(id.slice('group-notification-tick-'.length))
      await scanInfringements(this.env, step, tick, event.instanceId)
      await step.do('enqueue-infringement-notifications', () => queueInfringements(this.env))
      await step.do('send-group-notifications', () => drainGroupNotifications(this.env))
      return
    }
    if (id.startsWith('weekly-feedback-') || id.startsWith(remoteWeeklyFeedbackPrefix))
      return weeklyFeedbackWorkflow(
        this.env,
        id,
        step,
        event.payload.repairWeeklyFeedback === true ||
          event.payload.resolveWeeklyFeedbackListings === true,
        event.payload.resolveWeeklyFeedbackListings === true,
        event.payload.filterLowRatings === true,
      )
    if (id.startsWith('title-audit-') || id.startsWith(remoteTitleAuditPrefix))
      return auditWorkflow(this.env, id, step)
    const operation = await step.do(
      'read-explicit-operation-v1',
      async () => JSON.parse((await getRun(this.env.DB, id)).inputs_json).operation ?? null,
    )
    if (operation) return runAssistantOperation(this.env, id, event.instanceId, step)
    if (event.payload.expandSeeds) return expandedScreen(this.env, id, event.payload.expandSeeds, step)
    const screen = event.payload.reportScreen
    if (screen)
      return step.do('screen-archived-product', { retries: { limit: 2, delay: '20 seconds' } }, () =>
        screenReportProduct(this.env, id, screen.productId, screen.query),
      )
    const data = await step.do('load-pinned-strategy-v1', async () => {
      const context = await activeContext(this.env, id, event.instanceId)
      if (!context) return null
      const { env, ...rest } = context
      const plan = await storedResult(env.DB, id, 'plan')
      if (!plan) throw new Error('缺少缓存证据计划')
      return {
        ...rest,
        ids: plan.categoryIds as string[],
        focus: (plan.focus as { id: string }[]).map((p) => p.id),
      }
    })
    if (!data) return
    const c = { ...data, env: this.env }
    let summary = '',
      stop = ''
    // Every possible paid request has its own Workflow checkpoint and persistent D1 reservation.
    const execute = async (key: string, title: string, fn: Parameters<typeof stepOnce>[3]) => {
      const outcome = await step.do(
        key,
        { retries: { limit: 0, delay: '1 second' }, timeout: '25 minutes' },
        async () => {
          try {
            const result = await stepOnce(c, key, title, fn)
            return {
              stop: '',
              exhausted: result.exhausted === true,
              route: String(result.choice ?? ''),
              summary: String(result.summary ?? ''),
            }
          } catch (error) {
            return {
              stop: error instanceof Stop ? error.message : '步骤执行异常，请检查后补跑',
              exhausted: false,
              route: '',
              summary: '',
            }
          }
        },
      )
      stop = outcome.stop
      return outcome
    }
    try {
      if (c.job.kind === 'discovery') {
        let pages = 0,
          tracked = 0
        for (let page = 1; page <= c.settings.pageLimit; page++) {
          const { exhausted } = await execute('search-' + page, '发现商品 · 第 ' + page + ' 页', () =>
            discoverPage(c, page, c.ids),
          )
          if (stop) break
          pages++
          if (exhausted) break
        }
        for (const product of c.focus) {
          if (stop) break
          await execute('focus-' + product.split(':')[2], '更新重点商品 ' + product.split(':')[2], () =>
            refreshFocus(c, product),
          )
          if (!stop) tracked++
        }
        const q = await step.do('queue-by-sales-tier-v1', async () =>
          advanceQueue(this.env, c.job, c.settings, c.input, stop),
        )
        const first = await step.do('catalog-first-observations-v1', async () => {
          // Immutable insertion order distinguishes a newly added product from a new snapshot.
          const row = await this.env.DB.prepare(`SELECT COUNT(*) AS n FROM job_seen q
            WHERE run_id=? AND tier IS NOT NULL AND (SELECT evidence_ref FROM product_snapshots p
              WHERE p.product_id=q.product_id ORDER BY p.rowid LIMIT 1) LIKE ?`)
            .bind(id, 'jobs/' + id + '/%')
            .first<{ n: number }>()
          return row?.n ?? 0
        })
        summary = `已处理 ${pages} 个发现页，${q.total} 件达标，首次入库 ${first} 件，复访 ${q.total - first} 件。更新 ${tracked} 件重点商品，关联 ${q.submitted} 个本轮研究任务。`
        if (q.legacyComparisonsPending)
          summary += `另有 ${q.legacyComparisonsPending} 份复用的既有研究尚缺 Amazon 对照，可进入原研究补查。`
      } else {
        const modelStep = (kind: 'decision' | 'terra') =>
          execute(kind, kind === 'decision' ? 'Decisions 证据分流' : 'Terra 机会研究', async () => {
            const plan = await storedResult(this.env.DB, id, 'plan')
            if (!plan) throw new Stop('缺少缓存研究快照')
            return researchStep(c, kind, plan)
          })
        const { route } = await modelStep('decision')
        if (!stop && (route === 'research' || route === 'observe' || route === 'review')) {
          const amazon = await execute('amazon-compare', 'Amazon 美国站竞品对照', async () => {
            const [plan, decision] = await Promise.all([
              storedResult(this.env.DB, id, 'plan'),
              storedResult(this.env.DB, id, 'decision'),
            ])
            if (!plan || !decision) throw new Stop('缺少锁定的研究快照或分流结果')
            return runAmazonComparison(this.env, c.job, plan, decision)
          })
          if (!stop && route === 'research') await modelStep('terra')
          if (!stop) await execute('review-task', '人工复核与观察', () => followDecision(c, route))
          summary =
            amazon.summary +
            (route === 'research'
              ? '已生成 Terra 研究报告，待人工复核。'
              : route === 'review'
                ? 'Decisions 判定需人工补证，已生成复核待办。'
                : 'Decisions 建议继续观察，已生成观察待办。')
        } else if (!stop) {
          stop = '缺少可识别的 Decisions 分流结果'
        }
      }
    } catch {
      stop = '后台工作流中断，已保留步骤及费用记录，请补跑'
    }
    await step.do('finalize-v1', async () => {
      await finish(
        this.env,
        id,
        c.attempt,
        !stop,
        stop ? [stop, c.job.kind === 'discovery' ? summary : ''].filter(Boolean).join('。') : summary,
      )
    })
  }
}
export default {
  async scheduled(event: ScheduledController, env: OpsBindings, ctx: ExecutionContext) {
    if (event.cron === '*/5 * * * *') {
      // U4 Seller Flex inventory patrol & stock delta remain disabled,
      // while hourly U4 FBA inventory CSV export stays aligned with U2 rolling inventory.
      ctx.waitUntil(scheduleRemoteInventoryExport(env.DB, event.scheduledTime))
      ctx.waitUntil(scheduleTkSalesTick(env, event.scheduledTime).catch(() => null))
      ctx.waitUntil(scheduleRollingInventory(env, event.scheduledTime))
      ctx.waitUntil(prepareCachedRollingInventory(env))
      ctx.waitUntil(scheduleInventoryExportMerge(env, event.scheduledTime))
      ctx.waitUntil(prepareCachedInventory(env))
      ctx.waitUntil(scheduleCaptainPage(env, event.scheduledTime))
      ctx.waitUntil(
        Promise.all([
          shirtFeeTick(env, event.scheduledTime),
          shirtFeeTick(env, event.scheduledTime, 'frame'),
        ]).then(() =>
          Promise.all([
            syncWeeklyFeesFromR2Snapshots(env.DB, env.ARCHIVE, 'U2', feeDay(event.scheduledTime)).catch(
              () => null,
            ),
            syncWeeklyFeesFromR2Snapshots(env.DB, env.ARCHIVE, 'U4', feeDay(event.scheduledTime)).catch(
              () => null,
            ),
          ]),
        ),
      )
      ctx.waitUntil(scheduleGroupAFbaFees(env, event.scheduledTime))
      // Half-hour sales slots are handled by the separate half-hour cron.
      if (new Date(event.scheduledTime).getUTCMinutes() % 30 !== 0) {
        ctx.waitUntil(scheduleDailySales(env, event.scheduledTime))
        ctx.waitUntil(scheduleGroupASales(env, event.scheduledTime))
      }
      // The normal half-hour sync stops three minutes before its tick.
      ctx.waitUntil(
        needsSalesCacheRefresh(env, event.scheduledTime - 5 * 60000).then((needed) => {
          if (needed) return launchPerformanceSync(env, event.scheduledTime)
        }),
      )
      await scheduleInventoryPatrol(env, event.scheduledTime)
      const automatic = new InventoryAutomatic(env)
      await automatic.plan(event.scheduledTime, 500)
      await automatic
        .refreshPriorityStock()
        .catch((error: unknown) => console.warn(sourceErrorCode(error, 'PRIORITY_STOCK_REFRESH_FAILED')))
      await automatic.prune()
      await automatic.reconcile(event.scheduledTime)
      await scheduleInventoryDelta(env, event.scheduledTime)
      const automaticSettings = await env.DB.prepare(
        'SELECT enabled FROM inventory_automatic_settings WHERE singleton=1',
      ).first<{ enabled: number }>()
      await launchInventoryOrderHistory(env, automaticSettings?.enabled === 1, event.scheduledTime)
      return
    }
    if (event.cron === '*/30 * * * *') {
      ctx.waitUntil(scheduleRemotePerformance(env.DB, event.scheduledTime))
      ctx.waitUntil(scheduleRemoteTitleAudit(env, event.scheduledTime))
      ctx.waitUntil(scheduleRemoteWeeklyFeedback(env, event.scheduledTime))
      ctx.waitUntil(scheduleRemoteFeeReports(env, event.scheduledTime))
      ctx.waitUntil(scheduleRemoteDailySales(env, event.scheduledTime))
      ctx.waitUntil(
        (async () => {
          const [u2Source, u4Scope] = await Promise.all([
            sourceConnection(env).catch(() => null),
            remotePerformanceIdentity(env.DB).catch(() => null),
          ])
          await Promise.all([
            u2Source
              ? syncLatestCatalogSnapshotFromRuns(
                  env.DB,
                  env.ARCHIVE,
                  'U2',
                  u2Source.identity.seller,
                ).catch(() => null)
              : Promise.resolve(),
            u4Scope
              ? syncLatestCatalogSnapshotFromRuns(env.DB, env.ARCHIVE, 'U4', u4Scope.seller).catch(
                  () => null,
                )
              : Promise.resolve(),
          ])
        })(),
      )
      await Promise.all([
        launchPerformanceSync(env, event.scheduledTime),
        scheduleWeeklyFeedback(env, event.scheduledTime),
        scheduleDailySales(env, event.scheduledTime),
        scheduleGroupASales(env, event.scheduledTime),
        scheduleAdditionalSales(env, event.scheduledTime),
        schedulePartnerSales(env, event.scheduledTime),
        (async () => {
          const store = await env.DB.prepare(
            'SELECT seller FROM title_audit_store WHERE singleton=1 AND enabled=1',
          ).first<{ seller: string }>()
          if (store) await launchAudit(env, store.seller, event.scheduledTime)
        })(),
        (async () => {
          const group = await env.DB.prepare(
            'SELECT 1 FROM notification_groups WHERE enabled=1 LIMIT 1',
          ).first()
          if (group) {
            const id = 'group-notification-tick-' + event.scheduledTime
            await env.RUNNER.create({ id, params: { runId: id } })
          }
        })(),
      ])
      return
    }
    await runSchedule(env, event.scheduledTime)
  },
  fetch() {
    return new Response('Not found', { status: 404 })
  },
} satisfies ExportedHandler<OpsBindings>
