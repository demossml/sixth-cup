-- 164: external API v2: request audit, approvals, idempotency, events and webhooks.
CREATE TABLE IF NOT EXISTS external_api_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id INTEGER,
  key_prefix TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  query_json TEXT,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  ip TEXT,
  reason TEXT,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_external_requests_key_time ON external_api_requests(key_id, created_at);
CREATE INDEX IF NOT EXISTS idx_external_requests_time ON external_api_requests(created_at);
CREATE INDEX IF NOT EXISTS idx_external_requests_status_time ON external_api_requests(status, created_at);

CREATE TABLE IF NOT EXISTS external_api_approvals (
  id TEXT PRIMARY KEY,
  key_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_external_approvals_key ON external_api_approvals(key_id, created_at);

CREATE TABLE IF NOT EXISTS external_api_idempotency (
  key_id INTEGER NOT NULL,
  idem_key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body TEXT NOT NULL,
  content_type TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key_id, idem_key)
);
CREATE INDEX IF NOT EXISTS idx_external_idem_expires ON external_api_idempotency(expires_at);

CREATE TABLE IF NOT EXISTS event_types (
  type TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  schema_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (type, version)
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  store_uuid TEXT,
  sequence INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_store_time ON events(store_uuid, occurred_at);
CREATE INDEX IF NOT EXISTS idx_events_type_time ON events(type, occurred_at);
CREATE INDEX IF NOT EXISTS idx_events_time ON events(occurred_at);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id TEXT PRIMARY KEY,
  key_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  event_types_json TEXT NOT NULL,
  store_uuids_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhooks_key ON webhook_subscriptions(key_id, active);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_status INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  UNIQUE (subscription_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_pending ON webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_sub ON webhook_deliveries(subscription_id, created_at);

CREATE TABLE IF NOT EXISTS webhook_delivery_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  response_status INTEGER,
  duration_ms INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_attempts_delivery ON webhook_delivery_attempts(delivery_id, created_at);
