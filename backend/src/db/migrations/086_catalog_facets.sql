-- Drinkit: подкатегории и настройка фильтра «без кофеина» на экране категории.

ALTER TABLE categories ADD COLUMN parent_id INTEGER REFERENCES categories(id);
ALTER TABLE categories ADD COLUMN decaf_filter INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id, sort_order);
