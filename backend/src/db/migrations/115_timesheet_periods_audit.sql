-- 115: timesheet periods, immutable snapshots, payroll postings, audit log and late-fact alerts.
CREATE TABLE IF NOT EXISTS timesheet_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  revision INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER,
  closed_by TEXT,
  posted_at INTEGER,
  posted_by TEXT,
  current_snapshot_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_uuid, period_key)
);
CREATE INDEX IF NOT EXISTS idx_timesheet_periods_store ON timesheet_periods(store_uuid, period_start, period_end);

CREATE TABLE IF NOT EXISTS timesheet_period_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  revision INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE(period_id, revision)
);

CREATE TABLE IF NOT EXISTS payroll_postings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  snapshot_id INTEGER NOT NULL REFERENCES timesheet_period_snapshots(id),
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,
  amount_kop INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  export_format TEXT,
  export_path TEXT,
  external_ref TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  posted_at INTEGER,
  reversed_by INTEGER
);

CREATE TABLE IF NOT EXISTS timesheet_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  actor TEXT NOT NULL,
  actor_role TEXT,
  revision INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timesheet_audit_store ON timesheet_audit_log(store_uuid, period_key, created_at);

CREATE TABLE IF NOT EXISTS timesheet_period_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  store_uuid TEXT NOT NULL,
  kind TEXT NOT NULL,
  day TEXT,
  employee_uuid TEXT,
  source_kind TEXT,
  source_ref TEXT,
  minutes INTEGER,
  payload_json TEXT,
  detected_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);

-- Migrate legacy payroll_periods rows (if any) to the new canonical table.
INSERT OR IGNORE INTO timesheet_periods(store_uuid, period_key, kind, period_start, period_end, status, revision, created_at, updated_at)
SELECT store_uuid,
  CASE WHEN period_key LIKE '%-all' THEN substr(period_key, 1, 7) ELSE period_key END,
  CASE WHEN period_key LIKE '%-1' THEN 'half_1' WHEN period_key LIKE '%-2' THEN 'half_2' ELSE 'month' END,
  period_start, period_end,
  CASE WHEN status = 'approved' THEN 'closed' ELSE 'draft' END,
  0, COALESCE(updated_at, CAST(strftime('%s','now') AS INTEGER) * 1000),
  COALESCE(updated_at, CAST(strftime('%s','now') AS INTEGER) * 1000)
FROM payroll_periods;
