-- 150: saved customer cart/order templates ("Заказать снова"/"Любимые").
CREATE TABLE IF NOT EXISTS customer_order_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT 'Любимый заказ',
  store_id INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customer_order_templates_user ON customer_order_templates(user_id, updated_at DESC);
