-- Комбо = обычный товар (`products`) с флагом + состав отдельными строками.
-- В Эвотор уходит ОДНА позиция (uuid самого комбо), состав на кассе не разбирается.
ALTER TABLE products ADD COLUMN is_combo INTEGER NOT NULL DEFAULT 0;
-- Применять комбо автоматически, когда в корзине все его компоненты (v1: по умолчанию да).
ALTER TABLE products ADD COLUMN combo_auto_apply INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS combo_components (
  combo_product_id INTEGER NOT NULL,
  component_product_id INTEGER NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (combo_product_id, component_product_id),
  FOREIGN KEY (combo_product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (component_product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_combo_components_combo ON combo_components(combo_product_id);
CREATE INDEX IF NOT EXISTS idx_products_is_combo ON products(is_combo);
