-- 135: generic assistant proposals (document drafts etc.); approval applies via existing services.
CREATE TABLE IF NOT EXISTS ai_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  store_uuid TEXT,
  title TEXT NOT NULL,
  summary TEXT,
  reason TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_by TEXT,
  decided_at INTEGER,
  applied_at INTEGER,
  error_text TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_proposals_status ON ai_proposals(status, created_at);
