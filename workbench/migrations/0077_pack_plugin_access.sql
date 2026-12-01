CREATE TABLE inventory_pack_access (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  capability TEXT NOT NULL CHECK (capability = 'pack_orders'),
  granted_at INTEGER NOT NULL
);

CREATE TABLE inventory_pack_connection_grants (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL REFERENCES inventory_pack_access(account_id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL, scope_json TEXT NOT NULL, challenge TEXT NOT NULL,
  name TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  device_id TEXT NOT NULL UNIQUE
);

CREATE TABLE inventory_pack_devices (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES inventory_pack_access(account_id) ON DELETE CASCADE,
  owner_auth_version INTEGER NOT NULL,
  scope_json TEXT NOT NULL, paired_at INTEGER NOT NULL, last_seen INTEGER,
  revoked_at INTEGER
);
