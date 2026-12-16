-- 127: explicit deletion/exclusion of a factual timesheet shift.
CREATE TABLE IF NOT EXISTS timesheet_fact_deletions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  day TEXT NOT NULL,
  employee_uuid TEXT NOT NULL,
  employee_name TEXT,
  reason TEXT,
  deleted_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_uuid, day, employee_uuid)
);
CREATE INDEX IF NOT EXISTS idx_timesheet_fact_deletions_store_day ON timesheet_fact_deletions(store_uuid, day);
