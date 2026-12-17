-- 146: stage 2 additive tables (price lists, stop list, partial acceptances, transfers).
CREATE TABLE IF NOT EXISTS supplier_price_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  store_uuid TEXT,
  valid_from TEXT,
  valid_to TEXT,
  currency TEXT NOT NULL DEFAULT 'RUB',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS supplier_price_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  price_list_id INTEGER NOT NULL REFERENCES supplier_price_lists(id) ON DELETE CASCADE,
  stock_item_id INTEGER REFERENCES stock_items(id),
  supplier_sku TEXT,
  item_name TEXT NOT NULL,
  unit TEXT,
  price_kop INTEGER NOT NULL,
  min_qty REAL NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_supplier_price_items_list ON supplier_price_items(price_list_id);
CREATE TABLE IF NOT EXISTS product_stop_list (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  store_uuid TEXT,
  reason TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'admin',
  active_from INTEGER NOT NULL,
  active_to INTEGER,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_stop_list_product ON product_stop_list(product_id, store_uuid, active_to);
CREATE TABLE IF NOT EXISTS purchase_acceptances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  store_uuid TEXT,
  status TEXT NOT NULL DEFAULT 'posted',
  notes TEXT,
  accepted_by TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_acceptance_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  acceptance_id INTEGER NOT NULL REFERENCES purchase_acceptances(id) ON DELETE CASCADE,
  invoice_line_id INTEGER NOT NULL REFERENCES purchase_invoice_lines(id),
  qty REAL NOT NULL,
  unit_cost_kop INTEGER NOT NULL,
  expires_at INTEGER,
  lot_code TEXT,
  batch_id INTEGER
);
CREATE TABLE IF NOT EXISTS stock_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_store_uuid TEXT,
  to_store_uuid TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  posted_at INTEGER
);
CREATE TABLE IF NOT EXISTS stock_transfer_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id),
  qty REAL NOT NULL
);
