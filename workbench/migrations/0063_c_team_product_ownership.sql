CREATE TABLE sku_team_prefixes (
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  prefix TEXT NOT NULL CHECK(length(prefix)>0),
  team TEXT NOT NULL CHECK(team IN ('a','b','c')),
  PRIMARY KEY(seller,marketplace,prefix)
);

INSERT INTO sku_team_prefixes(seller,marketplace,prefix,team)
SELECT r.seller,r.marketplace,r.pattern,'c' FROM weekly_feedback_owner_rules r
JOIN accounts a ON a.id=r.account_id
WHERE lower(a.username)='peter' AND r.match_type='prefix'
  AND r.pattern IN ('HUBTX-','HUC.','HUCTCGJ','HUCWKH');

INSERT INTO notification_infringement_team_mentions(team,account_id)
SELECT 'C组',a.id FROM accounts a WHERE lower(a.username)='peter' AND a.active=1
  AND a.role IN ('operator','admin')
  AND EXISTS (SELECT 1 FROM notification_routes r JOIN notification_group_members m ON m.group_id=r.group_id
    JOIN weekly_feedback_members w ON w.account_id=m.account_id
    WHERE r.service='infringement' AND m.enabled=1 AND m.account_id=a.id AND trim(w.userid)<>'')
ON CONFLICT(team) DO NOTHING;
