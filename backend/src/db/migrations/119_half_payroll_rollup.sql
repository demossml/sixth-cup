-- 119: half-month payments, month rollup summary and paid-day guard.
ALTER TABLE payroll_postings ADD COLUMN posting_kind TEXT NOT NULL DEFAULT 'half_payment';
ALTER TABLE payroll_postings ADD COLUMN payment_amount_kop INTEGER;
ALTER TABLE payroll_postings ADD COLUMN summary_amount_kop INTEGER;
ALTER TABLE payroll_postings ADD COLUMN rollup_of_json TEXT;
ALTER TABLE payroll_postings ADD COLUMN reversed_posting_id INTEGER;

CREATE TABLE IF NOT EXISTS payroll_paid_days (
  store_uuid TEXT NOT NULL,
  day TEXT NOT NULL,
  period_id INTEGER NOT NULL,
  posting_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, day)
);
CREATE INDEX IF NOT EXISTS idx_paid_days_period ON payroll_paid_days(period_id);
CREATE INDEX IF NOT EXISTS idx_paid_days_posting ON payroll_paid_days(posting_id);
