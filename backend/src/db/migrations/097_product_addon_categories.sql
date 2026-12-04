-- Допы по «настоящим» группам каталога.
--
-- Владелец заводит группы в «Каталог → Группы» (таблица `categories`), товар лежит в группе
-- через `products.category_id`. Карточка отмечает галками ЧУЖИЕ группы, и товары этих групп
-- становятся дополнительными опциями. Отдельный справочник групп для этой фичи не нужен.
CREATE TABLE IF NOT EXISTS product_addon_categories (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_product_addon_categories_cat ON product_addon_categories(category_id);
