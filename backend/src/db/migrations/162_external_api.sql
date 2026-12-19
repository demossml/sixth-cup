-- 162: external service API keys and request audit log.
CREATE TABLE IF NOT EXISTS external_api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  store_uuids_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  rate_limit_rpm INTEGER NOT NULL DEFAULT 120,
  last_used_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS external_api_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id INTEGER,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER,
  duration_ms INTEGER,
  ip TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_external_api_log_key_time ON external_api_log(key_id, created_at);
