-- 110: кассовая дисциплина (отдельно от loyalty_ops/sales_receipts).
-- Факты из Evotor Cloud documents: OPEN/CLOSE_SESSION, CASH_INCOME/OUTCOME, PAYMENT-транзакции SELL/PAYBACK.
CREATE TABLE IF NOT EXISTS cash_shifts (
  store_uuid TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_number TEXT,
  device_uuid TEXT,
  opened_at INTEGER,
  opened_by_uuid TEXT,
  opened_by_code INTEGER,
  opened_by_name TEXT,
  closed_at INTEGER,
  closed_by_uuid TEXT,
  closed_by_code INTEGER,
  closed_by_name TEXT,
  revenue_kop INTEGER,
  cash_close_kop INTEGER,
  opening_float_kop INTEGER,
  status TEXT NOT NULL DEFAULT 'UNKNOWN',
  source TEXT NOT NULL DEFAULT 'poll',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, session_id)
);
CREATE INDEX IF NOT EXISTS idx_cash_shifts_store_time ON cash_shifts(store_uuid, opened_at);
CREATE INDEX IF NOT EXISTS idx_cash_shifts_status ON cash_shifts(store_uuid, status);

CREATE TABLE IF NOT EXISTS cash_operations (
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  session_id TEXT,
  session_number TEXT,
  device_uuid TEXT,
  type TEXT NOT NULL, -- SELL, PAYBACK, CASH_INCOME, CASH_OUTCOME, OPEN_SESSION, CLOSE_SESSION
  occurred_at INTEGER NOT NULL,
  local_day TEXT NOT NULL,
  local_hour INTEGER NOT NULL,
  employee_uuid TEXT,
  employee_code INTEGER,
  employee_name_snapshot TEXT,
  total_kop INTEGER NOT NULL DEFAULT 0,
  cash_kop INTEGER NOT NULL DEFAULT 0,
  card_kop INTEGER NOT NULL DEFAULT 0,
  other_kop INTEGER NOT NULL DEFAULT 0,
  unknown_kop INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER,
  category_name TEXT,
  receiver TEXT,
  fiscal_document_number TEXT,
  base_doc_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_cash_ops_store_time ON cash_operations(store_uuid, occurred_at);
CREATE INDEX IF NOT EXISTS idx_cash_ops_session ON cash_operations(store_uuid, session_id);
CREATE INDEX IF NOT EXISTS idx_cash_ops_type ON cash_operations(store_uuid, type, occurred_at);

CREATE TABLE IF NOT EXISTS cash_payments (
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  method TEXT NOT NULL, -- cash | card | sbp | other | unknown
  system_code TEXT,
  system_name TEXT,
  amount_kop INTEGER NOT NULL,
  PRIMARY KEY (store_uuid, doc_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_cash_payments_doc ON cash_payments(store_uuid, doc_id);

CREATE TABLE IF NOT EXISTS cash_manual_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  receiver TEXT,
  category_id INTEGER,
  category_name TEXT,
  comment TEXT,
  author TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cash_notes_doc ON cash_manual_notes(store_uuid, doc_id);

CREATE TABLE IF NOT EXISTS cash_backfill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  docs_seen INTEGER NOT NULL DEFAULT 0,
  docs_ingested INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_cash_backfill_store ON cash_backfill_runs(store_uuid, started_at);
