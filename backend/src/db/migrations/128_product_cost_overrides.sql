-- 128: manual per-product unit cost fallback + product -> stock item link for invoice fallback.
CREATE TABLE IF NOT EXISTS product_cost_overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  store_uuid TEXT NOT NULL DEFAULT '',
  cost_kop INTEGER NOT NULL CHECK (cost_kop >= 0),
  reason TEXT,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE(product_id, store_uuid)
);

CREATE TABLE IF NOT EXISTS product_cost_stock_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  store_uuid TEXT NOT NULL DEFAULT '',
  qty REAL NOT NULL DEFAULT 1 CHECK (qty > 0),
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at INTEGER NOT NULL,
  UNIQUE(product_id, stock_item_id, store_uuid)
);
