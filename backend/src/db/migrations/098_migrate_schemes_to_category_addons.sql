-- Перенос схем добавок на галки групп каталога.
--
-- У товаров с modifier_scheme_id состав допов задавался схемой. Теперь канон —
-- product_addon_categories: галки «настоящих» групп (categories), а состав читается
-- из товаров группы. Миграция переводит существующие схемы в галки по категориям
-- и снимает modifier_scheme_id там, где перенос состоялся.
--
-- Идемпотентно: повторный запуск ничего не меняет (INSERT OR IGNORE, условие NOT NULL).
-- Таблицы схем НЕ удаляются — runtime fallback остаётся для карточек без галок.

CREATE TEMP TABLE IF NOT EXISTS _scheme_targets AS
SELECT p.id AS productId, p.modifier_scheme_id AS schemeId,
       p.category_id AS ownCategory, p.group_id AS groupId
  FROM products p
 WHERE p.modifier_scheme_id IS NOT NULL
UNION
SELECT s.id, g.modifier_scheme_id, s.category_id, s.group_id
  FROM products s
  JOIN product_groups g ON g.id = s.group_id
 WHERE g.modifier_scheme_id IS NOT NULL
   AND s.modifier_scheme_id IS NULL;

-- Категории, которые даёт схема: опции-товары и опции-модификаторы (через товар-зеркало).
-- Молоко живёт в молочных схемах (LEGACY_MILK_GROUP_KEY) и в допы не переносится.
CREATE TEMP TABLE IF NOT EXISTS _scheme_categories AS
SELECT DISTINCT t.productId AS productId, prod.category_id AS categoryId
  FROM _scheme_targets t
  JOIN (
        SELECT scheme_id, product_id, modifier_id, group_key FROM modifier_scheme_options
        UNION ALL
        SELECT scheme_id, product_id, modifier_id, group_key FROM modifier_scheme_items
       ) o ON o.scheme_id = t.schemeId
  LEFT JOIN modifiers m ON m.id = o.modifier_id
  JOIN products prod
    ON prod.id = COALESCE(o.product_id, m.linked_product_id)
 WHERE prod.category_id IS NOT NULL
   AND prod.category_id <> COALESCE(t.ownCategory, -1)
   AND lower(COALESCE(o.group_key, 'extra')) NOT IN ('milk', 'молоко');

INSERT OR IGNORE INTO product_addon_categories(product_id, category_id, sort_order, created_at)
SELECT productId, categoryId, 0, CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM _scheme_categories;

-- Настройка карточки действует на все её размеры (SKU).
INSERT OR IGNORE INTO product_addon_categories(product_id, category_id, sort_order, created_at)
SELECT sib.id, l.category_id, l.sort_order, l.created_at
  FROM product_addon_categories l
  JOIN products p ON p.id = l.product_id AND p.group_id IS NOT NULL
  JOIN products sib ON sib.group_id = p.group_id;

-- 3b: снимаем modifier_scheme_id только там, где перенос уже дал галки.
UPDATE products
   SET modifier_scheme_id = NULL
 WHERE modifier_scheme_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM product_addon_categories l WHERE l.product_id = products.id);

UPDATE product_groups
   SET modifier_scheme_id = NULL
 WHERE modifier_scheme_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM products p WHERE p.group_id = product_groups.id)
   AND NOT EXISTS (
         SELECT 1 FROM products p
          WHERE p.group_id = product_groups.id
            AND NOT EXISTS (SELECT 1 FROM product_addon_categories l WHERE l.product_id = p.id)
       );

DROP TABLE IF EXISTS _scheme_categories;
DROP TABLE IF EXISTS _scheme_targets;
