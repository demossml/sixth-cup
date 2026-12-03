-- Группы добавок — только реальные данные.
--
-- До этой миграции `addon_groups` содержала 7 групп, засеянных из спеки Drinkit
-- (087_topping_groups_media.sql). Владелец их не создавал: в его данных есть группы
-- syrup / topping / milk / other — это `modifiers.group_key`.
--
-- 1) добавляем подпись для zero-option («Без сиропа») — раньше она была зашита в коде;
ALTER TABLE addon_groups ADD COLUMN zero_label TEXT;

-- 2) создаём группы, которые реально используются добавками
INSERT OR IGNORE INTO addon_groups(key, label, sort_order, active, selection_mode, icon_key, zero_label)
SELECT lower(m.group_key),
       CASE lower(m.group_key)
         WHEN 'syrup' THEN 'Сиропы'
         WHEN 'topping' THEN 'Топпинги'
         WHEN 'other' THEN 'Прочее'
         WHEN 'sprinkle' THEN 'Посыпки'
         WHEN 'foam' THEN 'Пенки и муссы'
         WHEN 'sugar' THEN 'Сахар'
         ELSE upper(substr(m.group_key, 1, 1)) || substr(lower(m.group_key), 2)
       END,
       100 + COUNT(*),
       1,
       'multiple',
       CASE lower(m.group_key)
         WHEN 'milk' THEN 'Milk'
         WHEN 'syrup' THEN 'CupSoda'
         WHEN 'sprinkle' THEN 'Sparkles'
         WHEN 'foam' THEN 'Milk'
         ELSE 'Coffee'
       END,
       CASE lower(m.group_key)
         WHEN 'syrup' THEN 'Без сиропа'
         WHEN 'topping' THEN 'Без топпинга'
         WHEN 'milk' THEN 'Обычное молоко'
         WHEN 'sugar' THEN 'Без сахара'
         ELSE NULL
       END
  FROM modifiers m
 WHERE COALESCE(TRIM(m.group_key), '') <> ''
   -- молоко — отдельная схема (milk_schemes), а не группа добавок; extra — служебный ключ нормализации
   AND lower(m.group_key) NOT IN ('milk', 'extra')
 GROUP BY lower(m.group_key);

-- 2b) подписи zero-option для уже существующих групп (сиропы/топпинги засеяны раньше)
UPDATE addon_groups
   SET zero_label = CASE key
     WHEN 'syrup' THEN 'Без сиропа'
     WHEN 'topping' THEN 'Без топпинга'
     WHEN 'sugar' THEN 'Без сахара'
   END
 WHERE zero_label IS NULL AND key IN ('syrup', 'topping', 'sugar');

-- 3) удаляем засеянные группы, в которых нет ни одной добавки, нет опций в схемах
--    и которые не отмечены галками ни в одной карточке.
DELETE FROM addon_groups
 WHERE key IN ('sprinkle', 'foam', 'protein_milk', 'butter', 'sugar', 'extra')
   AND NOT EXISTS (SELECT 1 FROM modifiers m WHERE lower(m.group_key) = addon_groups.key)
   AND NOT EXISTS (SELECT 1 FROM modifier_scheme_options o WHERE lower(o.group_key) = addon_groups.key)
   AND NOT EXISTS (
     SELECT 1 FROM products p
      WHERE p.visible_addon_groups IS NOT NULL
        AND p.visible_addon_groups LIKE '%"' || addon_groups.key || '"%'
   );
