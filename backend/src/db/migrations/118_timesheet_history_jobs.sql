-- 118: background jobs for historical Evotor documents -> timesheet facts.
CREATE TABLE IF NOT EXISTS timesheet_history_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'period',
  status TEXT NOT NULL DEFAULT 'queued',
  total_stores INTEGER NOT NULL DEFAULT 0,
  total_windows INTEGER NOT NULL DEFAULT 0,
  done_windows INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  ingested INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  error_text TEXT,
  result_json TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ts_history_jobs_status ON timesheet_history_jobs(status, created_at);
