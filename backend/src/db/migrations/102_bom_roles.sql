-- Роли товара для BOM-first:
--  • монопродукт — товар, которому техкарта не нужна (молоко, упаковка); флаг можно задать
--    группой по умолчанию и переопределить на товаре;
--  • ingредиент склада — явная связь «этот товар = этот ингредиент», чтобы имя базового молока
--    на кассе бралось из данных, а не из кода.
-- Все значения NULL по умолчанию = поведение как раньше (ничего не читается устройствами).
ALTER TABLE categories ADD COLUMN default_is_mono INTEGER NULL;
ALTER TABLE products ADD COLUMN is_mono INTEGER NULL;
ALTER TABLE products ADD COLUMN stock_item_id INTEGER NULL REFERENCES stock_items(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_products_stock_item ON products(stock_item_id);
