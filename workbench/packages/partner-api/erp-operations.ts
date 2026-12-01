import type { ErpDataset } from './erp-dataset'

// The selection and comparison tables are workspace-wide. Jobs linked to a
// private assistant investigation (including its discovery children) stay private.
const sharedJob = `NOT EXISTS (
  SELECT 1 FROM assistant_job_links a WHERE a.job_id IN (j.id,j.parent_id)
)`
const feedbackStore = "r.seller=?1 AND r.marketplace='ATVPDKIKX0DER'"

export const erpOperations = [
  {
    path: 'catalog-products',
    permission: 'erp.selection.read',
    sql: `SELECT id,platform,market,external_id,title,title_cn,category_id,category_name,
      min_price,max_price,currency,total_sold,day_sold,week_sold,month_sold,rating,review_count,
      brand,on_sale_at,updated_at,fetched_at
      FROM products ORDER BY updated_at DESC,id`,
  },
  {
    path: 'catalog-observations',
    permission: 'erp.selection.read',
    sql: `SELECT product_id,observed_at,min_price,total_sold,day_sold,week_sold,month_sold,
      rating,review_count,currency,fetched_at
      FROM observations ORDER BY observed_at DESC,product_id,evidence_ref`,
  },
  {
    path: 'selection-candidates',
    permission: 'erp.selection.read',
    sql: `SELECT c.product_id,p.platform,p.market,p.title,c.stage,c.updated_at
      FROM candidates c JOIN products p ON p.id=c.product_id
      ORDER BY c.updated_at DESC,c.product_id`,
  },
  {
    path: 'selection-history',
    permission: 'erp.selection.read',
    sql: `SELECT id,product_id,stage,created_at FROM feedback ORDER BY created_at DESC,id DESC`,
  },
  {
    path: 'selection-jobs',
    permission: 'erp.selection.read',
    sql: `SELECT j.id,j.parent_id,j.kind,j.status,j.strategy_version,j.created_at,j.updated_at
      FROM job_runs j WHERE ${sharedJob} ORDER BY j.created_at DESC,j.id DESC`,
  },
  {
    path: 'selection-job-steps',
    permission: 'erp.selection.read',
    sql: `SELECT s.run_id,s.step_key,s.status,s.updated_at
      FROM job_steps s JOIN job_runs j ON j.id=s.run_id
      WHERE ${sharedJob} ORDER BY s.updated_at DESC,s.run_id,s.step_key`,
  },
  {
    path: 'selection-job-products',
    permission: 'erp.selection.read',
    sql: `SELECT q.run_id,q.product_id,q.child_id,q.tier,q.first_page,q.total_sold,q.exclusion_reason
      FROM job_seen q JOIN job_runs j ON j.id=q.run_id
      WHERE ${sharedJob} ORDER BY q.run_id,q.product_id`,
  },
  {
    path: 'selection-reports',
    permission: 'erp.selection_reports.read',
    sql: `SELECT r.run_id,r.kind,r.day,json_extract(r.report_json,'$.createdAt') AS created_at,
      json_extract(r.report_json,'$.examined') AS examined,
      json_extract(r.report_json,'$.matched') AS matched
      FROM admin_daily_reports r JOIN job_runs j ON j.id=r.run_id
      WHERE ${sharedJob} ORDER BY r.day DESC,r.run_id,r.kind`,
  },
  {
    path: 'selection-report-products',
    permission: 'erp.selection_reports.read',
    sql: `SELECT r.run_id,r.kind,r.day,json_extract(p.value,'$.id') AS product_id,
      json_extract(p.value,'$.title') AS title,json_extract(p.value,'$.price') AS price,
      json_extract(p.value,'$.sold') AS sold,json_extract(p.value,'$.daily') AS daily,
      json_extract(p.value,'$.today') AS today,json_extract(p.value,'$.yesterday') AS yesterday,
      json_extract(p.value,'$.snapshotAt') AS snapshot_at
      FROM admin_daily_reports r JOIN job_runs j ON j.id=r.run_id
      JOIN json_each(r.report_json,'$.items') p WHERE p.type='object' AND ${sharedJob}
      ORDER BY r.day DESC,r.run_id,r.kind,p.key`,
  },
  {
    path: 'comparison-matches',
    permission: 'erp.comparison.read',
    sql: `SELECT product_id,asin,status,reviewed_at FROM amazon_matches ORDER BY product_id,asin`,
  },
  {
    path: 'comparison-prices',
    permission: 'erp.comparison.read',
    sql: `SELECT id,product_id,asin,price,currency,shipping,status,fetched_at
      FROM amazon_prices ORDER BY fetched_at DESC,id DESC`,
  },
  {
    path: 'comparison-runs',
    permission: 'erp.comparison.read',
    sql: `SELECT a.id,a.run_id,a.product_id,
      json_extract(a.result_json,'$.sourcePrice') AS source_price,
      json_extract(a.result_json,'$.sourceCurrency') AS source_currency,
      json_extract(a.result_json,'$.sourceSold') AS source_sold,
      json_extract(a.result_json,'$.checkedAt') AS checked_at,
      json_extract(a.result_json,'$.status') AS status
      FROM amazon_auto_comparisons a JOIN job_runs j ON j.id=a.run_id
      WHERE a.result_json IS NOT NULL AND ${sharedJob} ORDER BY checked_at DESC,a.id`,
  },
  {
    path: 'comparison-candidates',
    permission: 'erp.comparison.read',
    sql: `SELECT a.id AS comparison_id,a.run_id,a.product_id,
      json_extract(i.value,'$.asin') AS asin,json_extract(i.value,'$.title') AS title,
      json_extract(i.value,'$.rank') AS rank,json_extract(i.value,'$.rankCategory') AS rank_category,
      json_extract(i.value,'$.price') AS price,json_extract(i.value,'$.shipping') AS shipping,
      json_extract(i.value,'$.priceStatus') AS price_status
      FROM amazon_auto_comparisons a JOIN job_runs j ON j.id=a.run_id
      JOIN json_each(a.result_json,'$.candidates') i WHERE i.type='object' AND ${sharedJob}
      ORDER BY a.id,i.key`,
  },
  {
    path: 'title-audit-runs',
    permission: 'erp.title_audit.read',
    scope: 'seller',
    sql: `SELECT id,scope,started,finished,status,version,window_start_ms,window_end_ms
      FROM title_audit_runs WHERE seller=?1 ORDER BY started DESC,id DESC`,
  },
  {
    path: 'title-audit-results',
    permission: 'erp.title_audit.read',
    scope: 'seller',
    sql: `SELECT i.run,i.sku,i.asin,i.title,i.verdict,i.disposition
      FROM title_audit_rows i JOIN title_audit_runs r ON r.id=i.run
      WHERE r.seller=?1 ORDER BY i.run,i.sku`,
  },
  {
    path: 'title-audit-hits',
    permission: 'erp.title_audit.read',
    scope: 'seller',
    sql: `SELECT i.run,i.sku,json_extract(h.value,'$.term') AS term,
      json_extract(h.value,'$.verdict') AS verdict,
      json_extract(h.value,'$.start') AS start_position,json_extract(h.value,'$.end') AS end_position
      FROM title_audit_rows i JOIN title_audit_runs r ON r.id=i.run
      JOIN json_each(CASE WHEN json_valid(i.hits) THEN i.hits END) h
      WHERE r.seller=?1 AND h.type='object' ORDER BY i.run,i.sku,h.key`,
  },
  {
    path: 'title-audit-terms',
    permission: 'erp.title_audit.read',
    sql: `SELECT id,name,family,created_at FROM title_audit_terms ORDER BY id`,
  },
  {
    path: 'infringement-listings',
    permission: 'erp.infringement.read',
    scope: 'seller',
    sql: `SELECT sku,asin,title,listed_at,changed_at,
      json_array_length(CASE WHEN json_valid(fingerprint) THEN fingerprint END) AS issue_count
      FROM notification_infringements WHERE seller=?1 ORDER BY changed_at DESC,sku`,
  },
  {
    path: 'infringement-events',
    permission: 'erp.infringement.read',
    scope: 'seller',
    sql: `SELECT id,sku,observed_at FROM notification_infringement_events
      WHERE seller=?1 ORDER BY observed_at DESC,id`,
  },
  {
    path: 'infringement-issues',
    permission: 'erp.infringement.read',
    scope: 'seller',
    sql: `SELECT i.sku,i.asin,i.changed_at,
      json_extract(CASE WHEN json_valid(f.value) THEN f.value END,'$[0]') AS issue_code,
      json_extract(CASE WHEN json_valid(f.value) THEN f.value END,'$[3]') AS exemption_status,
      json_extract(CASE WHEN json_valid(f.value) THEN f.value END,'$[4]') AS exemption_expires_at
      FROM notification_infringements i
      JOIN json_each(CASE WHEN json_valid(i.fingerprint) THEN i.fingerprint END) f
      WHERE i.seller=?1 AND f.type IN ('array','text')
      ORDER BY i.changed_at DESC,i.sku,f.key`,
  },
  {
    path: 'weekly-feedback-runs',
    permission: 'erp.feedback.read',
    scope: 'seller',
    sql: `SELECT r.id,r.week,r.started,r.finished,r.status,r.reported,r.incomplete
      FROM weekly_feedback_runs r WHERE ${feedbackStore} ORDER BY r.started DESC,r.id DESC`,
  },
  {
    path: 'weekly-feedback-listings',
    permission: 'erp.feedback.read',
    scope: 'seller',
    sql: `SELECT l.run,l.sku,l.asin,l.title,l.role
      FROM weekly_feedback_listings l JOIN weekly_feedback_runs r ON r.id=l.run
      WHERE ${feedbackStore} ORDER BY l.run,l.sku`,
  },
  {
    path: 'weekly-feedback-results',
    permission: 'erp.feedback.read',
    scope: 'seller',
    sql: `SELECT i.run,i.asin,i.status,
      json_extract(CASE WHEN json_valid(i.data) THEN i.data END,'$.period.startDate') AS period_start,
      json_extract(CASE WHEN json_valid(i.data) THEN i.data END,'$.period.endDate') AS period_end,
      json_extract(CASE WHEN json_valid(i.data) THEN i.data END,'$.lowRatingCount') AS low_rating_count
      FROM weekly_feedback_items i JOIN weekly_feedback_runs r ON r.id=i.run
      WHERE ${feedbackStore} ORDER BY i.run,i.asin`,
  },
  {
    path: 'weekly-feedback-topics',
    permission: 'erp.feedback.read',
    scope: 'seller',
    sql: `SELECT i.run,i.asin,json_extract(t.value,'$.name') AS topic,
      json_extract(t.value,'$.mentions') AS mentions,json_extract(t.value,'$.occurrence') AS occurrence,
      json_extract(t.value,'$.impact') AS impact
      FROM weekly_feedback_items i JOIN weekly_feedback_runs r ON r.id=i.run
      JOIN json_each(CASE WHEN json_valid(i.data) THEN i.data END,'$.topics') t
      WHERE ${feedbackStore} AND t.type='object' ORDER BY i.run,i.asin,t.key`,
  },
  {
    path: 'weekly-feedback-actions',
    permission: 'erp.feedback.read',
    scope: 'seller',
    sql: `SELECT asin,topic,state,updated_at FROM weekly_feedback_actions
      WHERE seller=?1 AND marketplace='ATVPDKIKX0DER' ORDER BY updated_at DESC,asin,topic`,
  },
  {
    path: 'weekly-feedback-action-history',
    permission: 'erp.feedback.read',
    scope: 'seller',
    sql: `SELECT id,asin,topic,state,created_at FROM weekly_feedback_action_history
      WHERE seller=?1 AND marketplace='ATVPDKIKX0DER' ORDER BY created_at DESC,id`,
  },
  {
    path: 'product-review-reports',
    permission: 'erp.reviews.read',
    sql: `SELECT json_extract(report_json,'$.platform') AS platform,
      json_extract(report_json,'$.id') AS product_id,updated_at,
      json_extract(report_json,'$.data.total') AS review_total,
      json_extract(report_json,'$.data.rows') AS sampled_rows,
      json_extract(report_json,'$.data.withText') AS sampled_with_text,
      json_extract(report_json,'$.data.period.startDate') AS period_start,
      json_extract(report_json,'$.data.period.endDate') AS period_end
      FROM product_review_reports WHERE json_valid(report_json)
      ORDER BY updated_at DESC,product_key`,
  },
  {
    path: 'product-review-topics',
    permission: 'erp.reviews.read',
    sql: `SELECT json_extract(r.report_json,'$.platform') AS platform,
      json_extract(r.report_json,'$.id') AS product_id,r.updated_at,
      json_extract(t.value,'$.name') AS topic,json_extract(t.value,'$.mentions') AS mentions,
      json_extract(t.value,'$.occurrence') AS occurrence,json_extract(t.value,'$.impact') AS impact
      FROM product_review_reports r
      JOIN json_each(CASE WHEN json_valid(r.report_json) THEN r.report_json END,'$.data.topics') t
      WHERE t.type='object' ORDER BY r.updated_at DESC,r.product_key,t.key`,
  },
] satisfies readonly ErpDataset[]
