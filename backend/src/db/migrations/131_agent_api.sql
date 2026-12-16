-- 131: external agent API tokens and timesheet change proposals.
CREATE TABLE IF NOT EXISTS agent_api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  store_uuids_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_agent_tokens_hash ON agent_api_tokens(token_hash);

CREATE TABLE IF NOT EXISTS agent_change_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_id INTEGER NOT NULL,
  store_uuid TEXT NOT NULL,
  month TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT,
  reason TEXT,
  changes_json TEXT NOT NULL,
  diff_json TEXT NOT NULL,
  base_state_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,
  decided_by TEXT,
  decided_at INTEGER,
  decision_note TEXT,
  applied_at INTEGER,
  error_text TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_proposals_status ON agent_change_proposals(status, store_uuid, month);
CREATE INDEX IF NOT EXISTS idx_agent_proposals_token ON agent_change_proposals(token_id, created_at);
