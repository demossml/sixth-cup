-- 123: explicit approval for planned-vs-actual employee replacements.
CREATE TABLE IF NOT EXISTS timesheet_replacement_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  day TEXT NOT NULL,
  plan_staff_id INTEGER NOT NULL,
  fact_employee_uuid TEXT NOT NULL,
  fact_employee_name TEXT,
  status TEXT NOT NULL DEFAULT 'approved',
  reason_code TEXT,
  reason_detail TEXT,
  approved_by TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_uuid, day, plan_staff_id, fact_employee_uuid)
);
CREATE INDEX IF NOT EXISTS idx_timesheet_repl_approvals_store_day
  ON timesheet_replacement_approvals(store_uuid, day);
