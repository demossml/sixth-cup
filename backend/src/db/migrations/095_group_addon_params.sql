-- Параметры группы добавок (как «группы модификаторов» в iiko / Quick Resto):
--   is_addon    — группа участвует в схемах добавок (иначе это просто справочник);
--   min_select  — минимум выбранных (1 = «обязательно выбрать», 0 = можно без добавки);
--   max_select  — максимум разных добавок из группы.
-- Порядок вывода слева направо — существующая колонка sort_order.
ALTER TABLE addon_groups ADD COLUMN is_addon INTEGER NOT NULL DEFAULT 1;
ALTER TABLE addon_groups ADD COLUMN min_select INTEGER NOT NULL DEFAULT 0;
ALTER TABLE addon_groups ADD COLUMN max_select INTEGER NOT NULL DEFAULT 1;

-- Уже существующие группы получают min_select=0, max_select=1 (по умолчанию из ALTER):
-- владелец поднимает лимит в карточке группы.
