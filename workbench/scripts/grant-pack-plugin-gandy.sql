-- Apply separately after migration 0077. Running again keeps the original grant timestamp.
UPDATE accounts SET position='operations_lead'
WHERE username='gandy' COLLATE NOCASE AND active=1 AND role='operator';

INSERT INTO inventory_pack_access(account_id,capability,granted_at)
SELECT id,'pack_orders',unixepoch()*1000
FROM accounts
WHERE username='gandy' COLLATE NOCASE AND active=1 AND role<>'admin'
ON CONFLICT(account_id) DO NOTHING;

SELECT a.username,a.role,a.position,p.capability
FROM inventory_pack_access p JOIN accounts a ON a.id=p.account_id
WHERE a.username='gandy' COLLATE NOCASE AND a.active=1 AND a.role<>'admin';
