-- 136: AI audit context, budgets, proposals hardening, voice jobs.
ALTER TABLE ai_turns ADD COLUMN user_id TEXT;
ALTER TABLE ai_turns ADD COLUMN token_id INTEGER;
ALTER TABLE ai_turns ADD COLUMN store_uuid TEXT;
ALTER TABLE ai_turns ADD COLUMN cost_kop INTEGER;
ALTER TABLE ai_turns ADD COLUMN error_code TEXT;
ALTER TABLE ai_tool_runs ADD COLUMN correlation_id TEXT;
ALTER TABLE ai_tool_runs ADD COLUMN user_id TEXT;
ALTER TABLE ai_tool_runs ADD COLUMN token_id INTEGER;
ALTER TABLE ai_tool_runs ADD COLUMN store_uuid TEXT;
ALTER TABLE ai_tool_runs ADD COLUMN error_code TEXT;
ALTER TABLE ai_threads ADD COLUMN owner_id TEXT;
ALTER TABLE ai_threads ADD COLUMN store_uuids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE ai_proposals ADD COLUMN base_state_hash TEXT;
ALTER TABLE ai_proposals ADD COLUMN expires_at INTEGER;
ALTER TABLE ai_proposals ADD COLUMN idempotency_key TEXT;
ALTER TABLE ai_proposals ADD COLUMN undo_json TEXT;
ALTER TABLE ai_proposals ADD COLUMN error_code TEXT;
CREATE INDEX IF NOT EXISTS idx_ai_tool_runs_corr ON ai_tool_runs(correlation_id);
CREATE TABLE IF NOT EXISTS ai_usage_daily (
  scope_kind TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  day TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_kop INTEGER NOT NULL DEFAULT 0,
  stt_seconds INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope_kind, scope_id, day)
);
CREATE TABLE IF NOT EXISTS ai_stt_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  store_uuid TEXT,
  status TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  duration_ms INTEGER,
  latency_ms INTEGER,
  error_code TEXT,
  audio_deleted_at INTEGER,
  created_at INTEGER NOT NULL
);
