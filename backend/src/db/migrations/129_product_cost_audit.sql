-- 129: audit manual product cost changes.
CREATE TABLE IF NOT EXISTS product_cost_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL,
  store_uuid TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  old_cost_kop INTEGER,
  new_cost_kop INTEGER,
  reason TEXT,
  actor TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_product_cost_audit_product ON product_cost_audit(product_id, created_at);
