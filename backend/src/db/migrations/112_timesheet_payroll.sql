-- 112: полноценный табель, план/факт смен, шаблоны, корректировки факта и зарплата.
-- Аддитивно: старые staff_* таблицы и cash_* факты не переписываются.

ALTER TABLE staff_schedule_days ADD COLUMN store_uuid TEXT;
ALTER TABLE staff_schedule_days ADD COLUMN updated_by TEXT;
ALTER TABLE staff_schedule_days ADD COLUMN updated_at INTEGER;
ALTER TABLE staff_schedule_days ADD COLUMN source TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE staff_schedule_days ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_schedule_store_day ON staff_schedule_days(store_uuid, day);

CREATE TABLE IF NOT EXISTS staff_schedule_publications (
  store_uuid TEXT NOT NULL,
  month TEXT NOT NULL,
  published_at INTEGER,
  published_by TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (store_uuid, month)
);

CREATE TABLE IF NOT EXISTS staff_schedule_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedule_templates_store ON staff_schedule_templates(store_uuid);

CREATE TABLE IF NOT EXISTS staff_schedule_template_days (
  template_id INTEGER NOT NULL REFERENCES staff_schedule_templates(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK(weekday BETWEEN 0 AND 6),
  status TEXT NOT NULL DEFAULT 'off',
  start_hm TEXT,
  end_hm TEXT,
  PRIMARY KEY(template_id, weekday)
);

CREATE TABLE IF NOT EXISTS timesheet_actual_overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  business_day TEXT NOT NULL,
  source_kind TEXT NOT NULL,              -- cash_shift | sales_docs | manual | hours
  source_ref TEXT,                        -- session_id / doc_id / null
  original_employee_uuid TEXT,
  effective_employee_uuid TEXT,
  effective_employee_name TEXT,
  minutes_override INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  payroll_include INTEGER NOT NULL DEFAULT 1,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',  -- active | reverted
  superseded_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ts_override_store_day
  ON timesheet_actual_overrides(store_uuid, business_day, status);

CREATE TABLE IF NOT EXISTS staff_pay_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  staff_id INTEGER NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  evotor_employee_uuid TEXT,
  hourly_rate_kop INTEGER NOT NULL CHECK(hourly_rate_kop > 0),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pay_rates_staff
  ON staff_pay_rates(store_uuid, staff_id, effective_from);

CREATE TABLE IF NOT EXISTS payroll_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,               -- YYYY-MM-1 | YYYY-MM-2
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | approved
  approved_by TEXT,
  approved_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_uuid, period_key)
);

CREATE TABLE IF NOT EXISTS payroll_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
