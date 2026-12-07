import type { ErpDataset } from './erp-dataset'

export const erpRules = [
  {
    path: 'rules/sku-operators',
    permission: 'erp.ownership_rules.read',
    scope: 'seller',
    sql: `SELECT o.sku, a.username AS operator, o.source, o.updated_at,
      (a.active=1 AND a.role IN ('operator','admin')) AS operator_active
      FROM weekly_feedback_owners o JOIN accounts a ON a.id=o.account_id
      WHERE o.seller=?1 AND o.marketplace='ATVPDKIKX0DER'
      ORDER BY o.sku COLLATE BINARY`,
  },
  {
    path: 'rules/operator-matches',
    permission: 'erp.ownership_rules.read',
    scope: 'seller',
    sql: `SELECT r.match_type, r.pattern, r.priority, a.username AS operator,
      (a.active=1 AND a.role IN ('operator','admin')) AS operator_active
      FROM weekly_feedback_owner_rules r JOIN accounts a ON a.id=r.account_id
      WHERE r.seller=?1 AND r.marketplace='ATVPDKIKX0DER'
      AND NOT EXISTS(SELECT 1 FROM sku_team_prefixes t
        WHERE t.seller=r.seller AND t.marketplace=r.marketplace AND t.prefix=r.pattern AND t.team IN ('c','jimei') AND r.match_type='prefix')
      UNION ALL
      SELECT 'prefix',prefix,0,CASE team WHEN 'jimei' THEN '集美' ELSE upper(team)||'组' END,1 FROM sku_team_prefixes
      WHERE seller=?1 AND marketplace='ATVPDKIKX0DER'
      ORDER BY priority,match_type,pattern COLLATE BINARY`,
  },
  {
    path: 'rules/sku-teams',
    permission: 'erp.ownership_rules.read',
    sql: `SELECT sku,team FROM daily_sales_sku_teams ORDER BY sku COLLATE BINARY`,
  },
  {
    path: 'rules/operator-teams',
    permission: 'erp.ownership_rules.read',
    sql: `SELECT a.username AS operator, m.team,
      (a.active=1 AND a.role IN ('operator','admin')) AS operator_active
      FROM daily_sales_team_members m JOIN accounts a ON a.id=m.account_id
      ORDER BY a.username COLLATE BINARY,m.account_id`,
  },
] satisfies readonly ErpDataset[]
