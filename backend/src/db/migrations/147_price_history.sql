-- 147: stage 3 menu/techcard/price history (additive).
CREATE TABLE IF NOT EXISTS price_change_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'manual',
  reason TEXT,
  actor TEXT,
  status TEXT NOT NULL DEFAULT 'applied',
  rolled_back_from_batch_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS price_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES price_change_batches(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL DEFAULT 'product',
  product_id INTEGER NOT NULL,
  entity_id INTEGER NOT NULL,
  old_price INTEGER,
  new_price INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_price_changes_product ON price_changes(product_id, created_at);
CREATE INDEX IF NOT EXISTS idx_price_changes_batch ON price_changes(batch_id);
