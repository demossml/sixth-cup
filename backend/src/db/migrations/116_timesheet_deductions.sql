-- 116: hourly rate change metadata, deductions, pay default and directory sync state.
ALTER TABLE staff_pay_rates ADD COLUMN change_mode TEXT NOT NULL DEFAULT 'from_date';
ALTER TABLE staff_pay_rates ADD COLUMN reason TEXT;
ALTER TABLE staff_pay_rates ADD COLUMN source_doc TEXT;

CREATE TABLE IF NOT EXISTS store_pay_settings (
  store_uuid TEXT PRIMARY KEY,
  default_hourly_rate_kop INTEGER CHECK(default_hourly_rate_kop IS NULL OR default_hourly_rate_kop > 0),
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS timesheet_deductions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  staff_id INTEGER NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  evotor_employee_uuid TEXT,
  amount_kop INTEGER NOT NULL CHECK(amount_kop > 0),
  kind TEXT NOT NULL CHECK(kind IN ('fine','depremirovanie','material_damage','other')),
  reason TEXT NOT NULL,
  basis_doc TEXT,
  business_date TEXT NOT NULL,
  target_period_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
  employee_ack_at INTEGER,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER,
  cancelled_by TEXT,
  cancelled_at INTEGER,
  cancel_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_deductions_store_period
  ON timesheet_deductions(store_uuid, target_period_key, status);
CREATE INDEX IF NOT EXISTS idx_deductions_staff
  ON timesheet_deductions(store_uuid, staff_id, business_date);

ALTER TABLE payroll_postings ADD COLUMN gross_amount_kop INTEGER;
ALTER TABLE payroll_postings ADD COLUMN deductions_kop INTEGER;
ALTER TABLE payroll_postings ADD COLUMN net_amount_kop INTEGER;

CREATE TABLE IF NOT EXISTS evotor_directory_sync_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  last_synced_at INTEGER,
  last_ok INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  stores INTEGER NOT NULL DEFAULT 0,
  devices INTEGER NOT NULL DEFAULT 0,
  employees INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
