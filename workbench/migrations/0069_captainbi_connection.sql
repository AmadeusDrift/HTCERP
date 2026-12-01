CREATE TABLE captainbi_connection (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  last_auth_at TEXT,
  last_discovered_at TEXT,
  discovery_attempt INTEGER NOT NULL DEFAULT 0,
  token_nonce TEXT,
  token_ciphertext TEXT,
  token_expires INTEGER
);

CREATE TABLE captainbi_stores (
  revision TEXT NOT NULL,
  id INTEGER NOT NULL,
  seller TEXT NOT NULL,
  site_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  country TEXT NOT NULL,
  currency TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1)),
  channel_hash TEXT NOT NULL,
  channel_nonce TEXT NOT NULL,
  channel_ciphertext TEXT NOT NULL,
  discovery_attempt INTEGER NOT NULL,
  last_auto_day TEXT,
  auto_target_day TEXT,
  auto_error TEXT,
  last_auto_tick INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(revision,id)
);

CREATE TABLE captainbi_usage (
  day TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL CHECK(attempts>=0)
);
