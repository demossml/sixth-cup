-- Drinkit: питательность и признак декафа для карточки товара.
-- Время приготовления уже есть в products.recipe_seconds — не дублируем.

ALTER TABLE products ADD COLUMN caffeine_mg REAL;
ALTER TABLE products ADD COLUMN is_decaf INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_products_decaf ON products(is_decaf, sort_order);
