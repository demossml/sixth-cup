-- Drinkit: Кофепасс — оффер подписки. Продаётся как обычная строка заказа,
-- поэтому ссылается на скрытый SKU в products (создаётся при сохранении оффера).

CREATE TABLE IF NOT EXISTS coffee_pass_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  subtitle TEXT,
  price INTEGER NOT NULL,
  drinks_count INTEGER NOT NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  store_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_coffee_pass_active ON coffee_pass_offers(active, sort_order, id);
