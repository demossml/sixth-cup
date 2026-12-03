-- Какие группы опций показывать в карточке товара (PWA и касса).
-- NULL = «не настроено» → показываем все группы схемы (легаси-поведение, бэкфилл не нужен).
-- Массив ключей, например ["milk","syrup","sprinkle"] — только эти группы.
-- Ключ 'milk' — блок схемы молока; остальные — addon_groups.key / modifier group_key.
ALTER TABLE products ADD COLUMN visible_addon_groups TEXT;
-- Фолбэк для карточки с размерами: действует, если у конкретного SKU значение не задано.
ALTER TABLE product_groups ADD COLUMN visible_addon_groups TEXT;
