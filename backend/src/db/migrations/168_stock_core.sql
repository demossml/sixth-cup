-- 168: stock core exceptions and ledger reconciliation support.
CREATE TABLE IF NOT EXISTS stock_exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  doc_type TEXT,
  doc_id TEXT,
  store_uuid TEXT,
  stock_item_id INTEGER,
  product_uuid TEXT,
  details_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  resolution_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_stock_exceptions_status ON stock_exceptions(status, created_at);
CREATE INDEX IF NOT EXISTS idx_stock_exceptions_doc ON stock_exceptions(doc_type, doc_id);
