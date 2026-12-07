CREATE TABLE daily_sales_team_members_next (
  team TEXT NOT NULL CHECK(team IN ('a','b','c','jimei')),
  account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts(id)
);
INSERT INTO daily_sales_team_members_next(team, account_id)
SELECT team, account_id FROM daily_sales_team_members;
DROP TABLE daily_sales_team_members;
ALTER TABLE daily_sales_team_members_next RENAME TO daily_sales_team_members;

CREATE TABLE sku_team_prefixes_next (
  seller TEXT NOT NULL,
  marketplace TEXT NOT NULL,
  prefix TEXT NOT NULL CHECK(length(prefix)>0),
  team TEXT NOT NULL CHECK(team IN ('a','b','c','jimei')),
  PRIMARY KEY(seller,marketplace,prefix)
);
INSERT INTO sku_team_prefixes_next(seller, marketplace, prefix, team)
SELECT
  seller,
  marketplace,
  prefix,
  CASE
    WHEN team = 'c' AND (
      UPPER(prefix) LIKE 'HUJM%'
      OR UPPER(prefix) LIKE 'H4JM%'
      OR UPPER(prefix) LIKE '%J1T%'
    ) THEN 'jimei'
    ELSE team
  END
FROM sku_team_prefixes;
DROP TABLE sku_team_prefixes;
ALTER TABLE sku_team_prefixes_next RENAME TO sku_team_prefixes;

CREATE TABLE daily_sales_sku_teams_next (
  sku TEXT PRIMARY KEY,
  team TEXT NOT NULL CHECK(team IN ('a','b','c','jimei'))
);
INSERT INTO daily_sales_sku_teams_next(sku, team)
SELECT
  sku,
  CASE
    WHEN team = 'c' AND (
      UPPER(sku) LIKE 'HUJM%'
      OR UPPER(sku) LIKE 'H4JM%'
      OR UPPER(sku) LIKE '%J1T%'
    ) THEN 'jimei'
    ELSE team
  END
FROM daily_sales_sku_teams;
DROP TABLE daily_sales_sku_teams;
ALTER TABLE daily_sales_sku_teams_next RENAME TO daily_sales_sku_teams;
