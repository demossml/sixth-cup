-- Правила выбора для группы допов.
--
-- Группа допов — это категория каталога (`categories`), состав — товары с `category_id`.
-- Раньше правила (режим/min/max/подпись «без») жили только в легаси-справочнике
-- `addon_groups`; для галок категорий их негде было задать. Переносим те же поля
-- на категорию: значения по умолчанию совпадают с текущим поведением
-- (multiple, min 0, max 1), поэтому выдача кассе не меняется.
ALTER TABLE categories ADD COLUMN selection_mode TEXT NOT NULL DEFAULT 'multiple';
ALTER TABLE categories ADD COLUMN min_select INTEGER NOT NULL DEFAULT 0;
ALTER TABLE categories ADD COLUMN max_select INTEGER NOT NULL DEFAULT 1;
ALTER TABLE categories ADD COLUMN zero_label TEXT;
